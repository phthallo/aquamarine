# Checks and stores wrapped collection keys a device sends for key holders.
# A key goes only to a holder of the same identity, for a collection that is
# end-to-end encrypted, at its current key version.
class CollectionKeyGrants
  class Invalid < StandardError; end

  FIELDS = %w[session_id extension_id collection key_version ephemeral_public_key wrapped_key].freeze

  def initialize(account, identity)
    @account = account
    @identity = identity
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
    session = sessions.find_by(id: attrs["session_id"]) or raise Invalid, "unknown key holder #{attrs['session_id']}"
    raise Invalid, "#{session.name || 'that session'} has no public key" if session.public_key.blank?
    raise Invalid, "a token bound to another workspace cannot hold this workspace's keys" if session.account_id && session.account_id != @account.id
    install = @account.extension_installs.find_by(extension_id: attrs["extension_id"]) or raise Invalid, "unknown extension #{attrs['extension_id']}"
    raise Invalid, "#{install.extension_id}'s #{attrs['collection']} is not end-to-end encrypted" unless install.encrypted?(attrs["collection"])
    unless attrs["key_version"].to_i == install.key_version(attrs["collection"])
      raise Invalid, "key version must be #{install.key_version(attrs['collection'])}, the collection's current key"
    end
    CollectionKey.new(attrs.merge("session" => session, "account" => @account).except("session_id"))
  end
end
