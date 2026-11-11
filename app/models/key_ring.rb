# The collection keys one request may use: those wrapped to the token that
# signed it in, opened with the token's secret. Lives for one request in
# Current; nothing here is written anywhere.
class KeyRing
  def initialize(session, secret)
    @session = session
    @secret = secret
    @keys = {}
  end

  # The key for one version of a collection, or nil when the token holds none.
  def key_for(extension_id, collection, version)
    cache_key = [ extension_id, collection.to_s, version ]
    return @keys[cache_key] if @keys.key?(cache_key)
    grant = @session.collection_keys.find_by(extension_id: extension_id, collection: collection.to_s, key_version: version)
    @keys[cache_key] = grant && CollectionCrypto.unwrap(private_key, recipient_public_key: @session.public_key,
      ephemeral_public_key: grant.ephemeral_public_key, wrapped_key: grant.wrapped_key, aad: grant.aad)
  end

  def holds?(extension_id, collection, version)
    !key_for(extension_id, collection, version).nil?
  end

  def inspect
    "#<KeyRing session=#{@session.id}>"
  end
  alias to_s inspect

  private

  def private_key
    @private_key ||= begin
      key = CollectionCrypto.token_key(@secret, @session.public_key)
      der = CollectionCrypto.decrypt(key, @session.encrypted_private_key, "token|#{@session.public_key}")
      OpenSSL::PKey.read(der)
    end
  end
end
