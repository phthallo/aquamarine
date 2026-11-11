# Collection keys wrapped to the signed-in identity's key holders: devices
# that registered a public key, and tokens that carry keys. The server only
# stores and hands out wrapped keys; devices wrap and unwrap them. Scoped
# tokens have no rule in ApiScope, so only the app's own sessions get here.
#
#   GET  /collection_keys         the wrapped keys this session can open (its
#                                 own, and its account key's once the device
#                                 is approved), the members' account keys
#                                 and the tokens that carry keys, each with
#                                 the key versions it holds, and other
#                                 members' tokens that hold this
#                                 workspace's keys, for a re-key, and the
#                                 collections to re-key since a member left
#   PUT  /collection_keys/device  register this session's public key, once
#   POST /collection_keys         add wrapped keys for key holders
class Api::V1::CollectionKeysController < Api::V1::BaseController
  def index
    key = Current.identity.identity_key
    approved = key&.grants&.exists?(session: Current.session)
    own = Current.session.collection_keys.where(account: account).to_a
    own += key.collection_keys.where(account: account).to_a if approved
    tokens = Current.identity.sessions.where.not(secret_digest: nil).includes(:collection_keys).order(:created_at)
    people = IdentityKey.current.where(identity_id: account.users.select(:identity_id)).includes(:collection_keys)
    render json: {
      public_key: Current.session.public_key,
      identity_key_id: approved ? key.id : nil,
      keys: own.map { grant_json(_1) },
      holders: tokens.map { |s| serialize(s) },
      people: people.map { |p| p.slice(:id, :identity_id, :encryption_public_key).merge(collection_keys: held_by(p)) },
      member_tokens: member_tokens(key, own),
      collections_to_rekey: account.collections_to_rekey
    }
  end

  def device
    session_record = Current.session
    public_key = params.require(:public_key).to_s
    # Locked so two requests at once cannot both see no key; sending the
    # registered key again succeeds.
    conflict = session_record.with_lock do
      next session_record.public_key != public_key if session_record.public_key.present?
      session_record.update!(public_key: public_key)
      false
    end
    return render(json: { error: "this session already has a public key" }, status: :conflict) if conflict
    render json: serialize(session_record)
  end

  def create
    unless Current.identity.identity_key&.full_grant_for?(Current.session)
      return render(json: { error: "only a desktop device that holds the whole account key can pass on keys" }, status: :forbidden)
    end
    grants = CollectionKeyGrants.new(account, Current.identity, granter: Current.session).add!(Array(params.require(:grants)))
    render json: grants.map { grant_json(_1) }, status: :created
  rescue CollectionKeyGrants::Invalid => e
    render json: { error: e.message }, status: :unprocessable_entity
  end

  # Re-signs keys another member wrapped to the signed-in person's key with
  # that person's own key, after a desktop checked the member's signature,
  # so devices that trust only their own key (the web app) can use them.
  def countersign
    key = Current.identity.identity_key
    return render(json: { error: "only a desktop device that holds the whole account key can countersign" }, status: :forbidden) unless key&.full_grant_for?(Current.session)
    signed = ActiveRecord::Base.transaction do
      Array(params.require(:signatures)).map do |raw|
        grant = key.collection_keys.find(raw[:id])
        grant.update!(signer: key, signature: raw[:signature])
        grant
      end
    end
    render json: signed.map { grant_json(_1) }
  rescue ActiveRecord::RecordInvalid => e
    render json: { error: e.record.errors.full_messages.to_sentence }, status: :unprocessable_entity
  end

  private

  def grant_json(grant)
    grant.slice(:id, :session_id, :identity_key_id, :extension_id, :collection, :key_version, :ephemeral_public_key, :wrapped_key, :signer_id, :signature)
  end

  # Other members' tokens, only to a device that can re-key (it holds the
  # whole account key), and only with the collection key versions it holds
  # too. Listed by public key alone: a re-key names them by it.
  def member_tokens(key, own)
    return [] unless key&.full_grant_for?(Current.session)
    mine = own.map { _1.slice(:extension_id, :collection, :key_version) }
    CollectionKeyGrants.member_tokens(account).where.not(identity_id: Current.identity.id).includes(:collection_keys).filter_map do |s|
      held = s.collection_keys.select { _1.account_id == account.id }.map { _1.slice(:extension_id, :collection, :key_version) } & mine
      { public_key: s.public_key, certificate: s.token_certificate, signer_id: s.token_signer_id, collection_keys: held } if held.any?
    end
  end

  def held_by(identity_key)
    identity_key.collection_keys.select { _1.account_id == account.id }.map { _1.slice(:extension_id, :collection, :key_version) }
  end
end
