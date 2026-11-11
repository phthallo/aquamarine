# Checks and stores wrapped collection keys a device sends for key holders:
# the current identity key of a workspace member, or a token of the signed-in
# person that carries keys. A key goes only to a collection that is end-to-end
# encrypted, at its current key version.
class CollectionKeyGrants
  class Invalid < StandardError; end

  FIELDS = %w[session_id token_public_key identity_key_id extension_id collection key_version ephemeral_public_key wrapped_key signature].freeze

  # Whether `session` can open a collection key: through its person's
  # current identity key, or through a key it holds itself (a token, or a
  # device from before identity keys).
  def self.holds?(session, account, extension_id, collection, version)
    keys = CollectionKey.where(account: account).for_collection(extension_id, collection).where(key_version: version)
    return true if keys.where(session: session).exists?
    key = session.identity.identity_key
    key.present? && key.grants.where(session: session).exists? && keys.where(identity_key: key).exists?
  end

  # Key tokens of the workspace's members, the signed-in person's included,
  # that hold one of its keys. A re-key wraps the new key for those that
  # held the old one, so another member's token keeps working.
  def self.member_tokens(account)
    Session.where(identity_id: account.users.select(:identity_id), id: CollectionKey.where(account: account).select(:session_id))
      .where.not(secret_digest: nil).where.not(public_key: nil)
  end

  # With `granter`, every grant must be for a key that session holds: the
  # server cannot check a wrapped key, so otherwise a session without the
  # key could make a holder of its own and receive the next re-key. A key
  # for an identity key must carry `signer`'s signature.
  def initialize(account, identity, granter: nil, signer: identity.identity_key)
    @account = account
    @identity = identity
    @granter = granter
    @signer = signer
  end

  # Grants for an existing collection key version; raises Invalid.
  def add!(raw_grants, sessions: @identity.sessions)
    raise Invalid, "grants must be a list" unless raw_grants.is_a?(Array)
    ActiveRecord::Base.transaction do
      raw_grants.map { |raw| build(raw, sessions).tap(&:save!) }
    end
  rescue ActiveRecord::RecordInvalid => e
    raise Invalid, e.record.errors.full_messages.to_sentence
  rescue ActiveRecord::RecordNotUnique
    raise Invalid, "a key holder already has that key"
  end

  def build(raw, sessions)
    attrs = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    raise Invalid, "each grant must be an object" unless attrs.is_a?(Hash)
    attrs = attrs.stringify_keys.slice(*FIELDS)
    holder = holder_for(attrs, sessions)
    extension_id, collection = attrs["extension_id"].to_s, attrs["collection"].to_s
    current = current_version(extension_id, collection)
    unless attrs["key_version"].to_i == current
      raise Invalid, "key version must be #{current}, the collection's current key"
    end
    if @granter && !self.class.holds?(@granter, @account, extension_id, collection, current)
      raise Invalid, "this device can only pass on keys it holds"
    end
    CollectionKey.new(attrs.except("session_id", "token_public_key", "identity_key_id").merge(holder).merge("account" => @account))
  end

  private

  # A disabled extension has no install but keeps its records and keys, so
  # its newest stored key stays current.
  def current_version(extension_id, collection)
    install = @account.extension_installs.find_by(extension_id: extension_id)
    version = install ? install.key_version(collection) : CollectionKey.where(account: @account).for_collection(extension_id, collection).maximum(:key_version)
    version or raise Invalid, "#{extension_id}'s #{collection} is not end-to-end encrypted"
  end

  def holder_for(attrs, sessions)
    if attrs["identity_key_id"].present?
      raise Invalid, "a key has exactly one holder" if attrs["session_id"].present?
      # Shared lock: a concurrent reset or rotation cannot retire the key
      # between this check and the insert.
      key = IdentityKey.current.lock("FOR SHARE").find_by(id: attrs["identity_key_id"]) or raise Invalid, "unknown or retired account key #{attrs['identity_key_id']}"
      raise Invalid, "that account key's owner is not a member of this workspace" unless @account.users.exists?(identity_id: key.identity_id)
      return { "identity_key" => key, "signer" => @signer }
    end
    raise Invalid, "a key has exactly one holder" if attrs["session_id"].present? && attrs["token_public_key"].present?
    # Another member's token is named by its public key, so devices never
    # learn its id.
    session = if attrs["token_public_key"].present?
      sessions.where.not(identity_id: @identity.id).find_by(public_key: attrs["token_public_key"].to_s)
    else
      sessions.where(identity_id: @identity.id).find_by(id: attrs["session_id"])
    end
    session or raise Invalid, "unknown key holder #{attrs['session_id'] || 'token'}"
    raise Invalid, "only a token that carries keys can hold them itself; devices hold them through the account key" unless session.key_token?
    raise Invalid, "a token bound to another workspace cannot hold this workspace's keys" if session.account_id && session.account_id != @account.id
    { "session" => session }
  end
end
