# The signed-in person's identity key ("account key" in the app): the key
# pair their collection keys are wrapped to, and which devices may open it.
# Every change is signed by the key's signing half, which only devices the
# person approved hold, and checked here; the server can store and drop
# these values but cannot make them.
#
#   GET    /identity_key                every version, this device's grant,
#                                       the person's devices and the
#                                       workspace's other members' keys
#   POST   /identity_key                the first key, or a new one after a reset
#   DELETE /identity_key                reset: retire the key and every
#                                       collection key wrapped to it
#   PUT    /identity_key/rotate         replace the key, keeping some devices
#   POST   /identity_key/grants         approve devices
#   POST   /identity_key/signatures     sign other members' keys
class Api::V1::IdentityKeysController < Api::V1::BaseController
  GRANT_FIELDS = %w[ephemeral_public_key wrapped_key wrapped_signing_key certificate].freeze
  KEY_FIELDS = %w[encryption_public_key signing_public_key recovery_public_key self_signature recovery_check rotation_signature].freeze

  before_action :require_device
  rescue_from CollectionKeyGrants::Invalid do |e|
    render json: { error: e.message }, status: :unprocessable_entity
  end

  def show
    current = identity.identity_key
    render json: {
      identity_id: identity.id,
      keys: identity.identity_keys.order(:version).map { key_json(_1) },
      grant: current&.grants&.find_by(session: Current.session)&.then { grant_json(_1) },
      recovery_grant: current&.recovery_grant&.then { grant_json(_1) },
      devices: devices.map { device_json(_1, approvals) },
      members: members.map { member_json(_1) },
      collection_keys: current ? current.collection_keys.map { collection_key_json(_1) } : []
    }
  end

  def create
    identity.with_lock do
      raise CollectionKeyGrants::Invalid, "an account key already exists; reset it first" if identity.identity_key
      version = (identity.identity_keys.maximum(:version) || 0) + 1
      key = identity.identity_keys.create!(key_params.merge(version: version, rotation_signature: nil))
      add_grants(key, [ grant_params(params.require(:grant)).merge("session_id" => Current.session.id) ])
      add_recovery_grant(key)
      raise CollectionKeyGrants::Invalid, "the first device must hold the whole key" unless key.full_grant_for?(Current.session)
      # Keys this device held itself before account keys move to the new key.
      moved = add_collection_keys(key, params[:collection_keys], granter: Current.session)
      moved.each { |grant| Current.session.collection_keys.where(grant.slice(:account_id, :extension_id, :collection, :key_version)).delete_all }
      render json: key_json(key), status: :created
    end
  rescue ActiveRecord::RecordInvalid => e
    render json: { error: e.record.errors.full_messages.to_sentence }, status: :unprocessable_entity
  end

  def destroy
    identity.with_lock do
      key = identity.identity_key or return head(:no_content)
      # Any signed-in device could otherwise throw away a key the person
      # still holds on another device.
      if !key.full_grant_for?(Current.session) && key.grants.where.not(session_id: nil).where.not(wrapped_signing_key: nil).exists?
        raise CollectionKeyGrants::Invalid, "a device that holds the account key is still signed in; reset from it, or sign it out first"
      end
      retire(key)
    end
    head :no_content
  end

  def rotate
    identity.with_lock do
      old = identity.identity_key or raise CollectionKeyGrants::Invalid, "there is no account key to replace"
      require_full_grant(old)
      revoked = identity.sessions.where(id: Array(params[:revoke_session_ids]))
      raise CollectionKeyGrants::Invalid, "the session making this change cannot revoke itself" if revoked.include?(Current.session)
      # A device opens only keys its own account key signed, so only those
      # can be asked of it again.
      held = old.collection_keys.where(signer_id: old.id).to_a
      signed = old.signatures_made.to_a
      # Its collection keys stay until the new ones are in: a disabled
      # extension's current key version is read from them.
      retire(old, keep_signatures: true, keep_collection_keys: true)
      key = identity.identity_keys.create!(key_params.merge(version: old.version + 1, recovery_check: nil))
      add_grants(key, Array(params.require(:grants)).map { grant_params(_1) })
      add_recovery_grant(key)
      raise CollectionKeyGrants::Invalid, "the new key must be granted to this device" unless key.full_grant_for?(Current.session)
      added = add_collection_keys(key, params[:collection_keys])
      missing = held.reject { |h| added.any? { |a| a.slice(:account_id, :extension_id, :collection, :key_version) == h.slice(:account_id, :extension_id, :collection, :key_version) } }
      missing.select! { |h| h.account.extension_installs.find_by(extension_id: h.extension_id)&.key_version(h.collection) == h.key_version }
      raise CollectionKeyGrants::Invalid, "the new key must also hold #{missing.map { "#{_1.extension_id}'s #{_1.collection}" }.uniq.join(', ')}" if missing.any?
      old.collection_keys.delete_all
      resigned = add_signatures(key, params[:signatures]).map(&:subject_id)
      # Members of other workspaces were not listed to the device, so the old
      # key's signatures on them stay until the device signs them again.
      IdentityKeySignature.where(id: signed.select { resigned.include?(_1.subject_id) }.map(&:id)).delete_all
      revoked.destroy_all
      render json: key_json(key)
    end
  rescue ActiveRecord::RecordInvalid => e
    render json: { error: e.record.errors.full_messages.to_sentence }, status: :unprocessable_entity
  end

  def grants
    created = identity.with_lock do
      key = identity.identity_key or raise CollectionKeyGrants::Invalid, "there is no account key"
      add_grants(key, Array(params.require(:grants)).map { grant_params(_1) })
    end
    render json: created.map { grant_json(_1) }, status: :created
  rescue ActiveRecord::RecordInvalid => e
    render json: { error: e.record.errors.full_messages.to_sentence }, status: :unprocessable_entity
  rescue ActiveRecord::RecordNotUnique
    render json: { error: "that device is already approved" }, status: :unprocessable_entity
  end

  def signatures
    made = identity.with_lock do
      key = identity.identity_key or raise CollectionKeyGrants::Invalid, "there is no account key"
      add_signatures(key, params.require(:signatures))
    end
    render json: made.map { _1.slice(:id, :signer_id, :subject_id, :signature) }, status: :created
  rescue ActiveRecord::RecordInvalid => e
    render json: { error: e.record.errors.full_messages.to_sentence }, status: :unprocessable_entity
  rescue ActiveRecord::RecordNotUnique
    render json: { error: "that key was signed at the same time; reload and try again" }, status: :unprocessable_entity
  end

  private

  def identity
    Current.identity
  end

  # Only the person's own app sessions manage the key; a token that carries
  # keys or a scoped token never does.
  def require_device
    session_record = Current.session
    return if session_record.full? && !session_record.key_token? && session_record.public_key.present?
    render json: { error: "only a signed-in device with a registered key can manage the account key" }, status: :forbidden
  end

  def require_full_grant(key)
    raise CollectionKeyGrants::Invalid, "this device does not hold the account key" unless key.full_grant_for?(Current.session)
  end

  def devices
    identity.sessions.where(secret_digest: nil).where.not(public_key: nil).order(:created_at)
  end

  # Members of the open workspace other than the signed-in person.
  def members
    account.users.where.not(identity_id: identity.id).includes(identity: :identity_keys).order(:created_at)
  end

  def retire(key, keep_signatures: false, keep_collection_keys: false)
    key.update!(retired_at: Time.current)
    key.grants.delete_all
    key.collection_keys.delete_all unless keep_collection_keys
    key.signatures_made.delete_all unless keep_signatures
  end

  def key_params
    raw = params.require(:key)
    raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    raise CollectionKeyGrants::Invalid, "key must be an object" unless raw.is_a?(Hash)
    raw.stringify_keys.slice(*KEY_FIELDS)
  end

  def grant_params(raw)
    raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    raise CollectionKeyGrants::Invalid, "each grant must be an object" unless raw.is_a?(Hash)
    raw.stringify_keys.slice(*GRANT_FIELDS, "session_id")
  end

  def add_grants(key, raw_grants)
    raw_grants.map do |raw|
      session_record = identity.sessions.find_by(id: raw["session_id"]) or raise CollectionKeyGrants::Invalid, "unknown device #{raw['session_id']}"
      raise CollectionKeyGrants::Invalid, "#{session_record.name || 'that device'} is already approved" if key.grants.exists?(session: session_record)
      key.grants.create!(raw.except("session_id").merge("session" => session_record))
    end
  end

  def add_recovery_grant(key)
    key.grants.create!(grant_params(params.require(:recovery_grant)).except("session_id", "certificate"))
  end

  # Collection keys wrapped to `key`, in any of the person's workspaces.
  def add_collection_keys(key, raw_grants, granter: nil)
    Array(raw_grants).group_by { (_1.respond_to?(:to_unsafe_h) ? _1.to_unsafe_h : _1).to_h.stringify_keys["account_id"] }.flat_map do |account_id, grants|
      workspace = Current.user.accounts.find_by(id: account_id) or raise CollectionKeyGrants::Invalid, "unknown workspace #{account_id}"
      CollectionKeyGrants.new(workspace, identity, granter: granter, signer: key).add!(grants.map { (_1.respond_to?(:to_unsafe_h) ? _1.to_unsafe_h : _1).to_h.merge("identity_key_id" => key.id) })
    end
  end

  def add_signatures(key, raw_signatures)
    Array(raw_signatures).map do |raw|
      raw = (raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw).to_h.stringify_keys
      subject = IdentityKey.current.find_by(id: raw["subject_id"]) or raise CollectionKeyGrants::Invalid, "unknown account key #{raw['subject_id']}"
      shared = Current.user.accounts.joins(:users).exists?(users: { identity_id: subject.identity_id })
      raise CollectionKeyGrants::Invalid, "you can only sign the keys of people you share a workspace with" unless shared
      IdentityKeySignature.where(signer: key, subject: subject).delete_all
      IdentityKeySignature.create!(signer: key, subject: subject, signature: raw["signature"])
    end
  end

  def key_json(key)
    key.slice(:id, :identity_id, :version, :encryption_public_key, :signing_public_key, :recovery_public_key, :self_signature,
      :rotation_signature, :recovery_check, :retired_at)
  end

  def grant_json(grant)
    grant.slice(:id, :identity_key_id, :session_id, :ephemeral_public_key, :wrapped_key, :wrapped_signing_key, :certificate)
  end

  def approvals
    @approvals ||= (key = identity.identity_key) ? key.grants.where.not(session_id: nil).index_by(&:session_id) : {}
  end

  def device_json(session_record, approvals)
    grant = approvals[session_record.id]
    session_record.slice(:id, :kind, :name, :user_agent, :public_key, :created_at, :last_used_at)
      .merge(current: session_record == Current.session, approved: grant.present?, signing: !!grant&.signing?, certificate: grant&.certificate)
  end

  # Another member's key history and every signature the signed-in person's
  # keys made on it, so a device can follow rotations from a key it trusts.
  def member_json(user)
    theirs = user.identity.identity_keys.sort_by(&:version)
    { identity_id: user.identity_id, name: user.name, email_address: user.identity.email_address,
      keys: theirs.map { key_json(_1) },
      signatures: theirs.flat_map { signatures_by_me.fetch(_1.id, []) }.map { _1.slice(:signer_id, :subject_id, :signature) } }
  end

  def signatures_by_me
    @signatures_by_me ||= IdentityKeySignature.where(signer_id: identity.identity_keys.select(:id)).group_by(&:subject_id)
  end

  def collection_key_json(grant)
    grant.slice(:id, :identity_key_id, :account_id, :extension_id, :collection, :key_version, :ephemeral_public_key, :wrapped_key, :signer_id, :signature)
  end
end
