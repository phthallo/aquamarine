require "test_helper"

# The device encrypts with WebCrypto (clients/app/src/collection_crypto.ts)
# and the server with OpenSSL. The "javascript" vector was made by
# clients/app/test/make_crypto_vector.ts; clients/app/test/collection_crypto.test.ts
# reads the "ruby" one.
class CollectionCryptoTest < ActiveSupport::TestCase
  VECTOR = JSON.parse(Rails.root.join("test/fixtures/files/collection_crypto_vectors.json").read)["javascript"]

  test "a token made on the device opens its private key, its grant and a record" do
    c = CollectionCrypto
    secret = c.decode(VECTOR["secret"])
    assert_equal VECTOR["secret_digest"], c.digest(secret)

    der = c.decrypt(c.token_key(secret, VECTOR["public_key"]), VECTOR["encrypted_private_key"], "token|#{VECTOR['public_key']}")
    grant = VECTOR["grant"]
    key = c.unwrap(OpenSSL::PKey.read(der), recipient_public_key: VECTOR["public_key"], ephemeral_public_key: grant["ephemeral_public_key"],
      wrapped_key: grant["wrapped_key"], aad: c.grant_aad(public_key: VECTOR["public_key"], extension_id: "recipes", collection: "recipes", key_version: 2))
    assert_equal VECTOR["key"], c.encode(key)
    assert_equal VECTOR["plaintext"], c.decrypt(key, VECTOR["record"], VECTOR["record_aad"])

    assert_raises(CollectionCrypto::Error) { c.decrypt(key, VECTOR["record"], VECTOR["record_aad"].sub("|r1|", "|r2|")) }
  end

  # Made by the desktop's Rust key core (src-tauri/src/keys/tests.rs).
  test "a grant signed by the desktop verifies" do
    rust = JSON.parse(Rails.root.join("test/fixtures/files/collection_crypto_vectors.json").read)["rust"]
    message = CollectionCrypto.collection_grant_message(**rust.slice("account_id", "extension_id", "collection", "key_version",
      "public_key", "ephemeral_public_key", "wrapped_key").symbolize_keys)
    assert_equal rust["message"], message
    assert CollectionCrypto.verify(rust["signing_public_key"], rust["signature"], message)
    assert_not CollectionCrypto.verify(rust["signing_public_key"], rust["signature"], message.sub("|2|", "|3|"))
  end
end
