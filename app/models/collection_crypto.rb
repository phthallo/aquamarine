# The encryption shared with the client (clients/app/src/collection_crypto.ts);
# both sides must produce and read the same bytes.
#
# Encrypted value: "v1.<iv>.<ciphertext+tag>", base64url without padding,
# AES-256-GCM with a 12-byte IV and a 16-byte tag. Every value binds
# associated data naming what it is, so a ciphertext moved to another
# record, collection or key version fails to decrypt.
#
# A collection key reaches a key holder (a device or a token) wrapped to
# that holder's P-256 public key: ECDH with a one-time key pair, HKDF-SHA256
# over the shared secret, then AES-GCM. A token's private key is stored
# encrypted under HKDF-SHA256 of the token's secret, which only the token's
# holder has.
module CollectionCrypto
  class Error < StandardError; end

  VERSION = "v1"
  KEY_BYTES = 32
  IV_BYTES = 12
  TAG_BYTES = 16
  SECRET_BYTES = 32
  WRAP_INFO = "aquamarine collection key v1"
  TOKEN_INFO = "aquamarine token private key v1"

  module_function

  def encrypt(key, plaintext, aad)
    cipher = OpenSSL::Cipher.new("aes-256-gcm").encrypt
    cipher.key = key
    iv = cipher.random_iv
    cipher.auth_data = aad
    body = cipher.update(plaintext) + cipher.final
    [ VERSION, encode(iv), encode(body + cipher.auth_tag(TAG_BYTES)) ].join(".")
  end

  def decrypt(key, value, aad)
    version, iv, body = value.to_s.split(".", 3)
    raise Error, "unknown encryption format" unless version == VERSION && iv && body
    iv = decode(iv)
    body = decode(body)
    raise Error, "malformed ciphertext" unless iv.bytesize == IV_BYTES && body.bytesize >= TAG_BYTES
    cipher = OpenSSL::Cipher.new("aes-256-gcm").decrypt
    cipher.key = key
    cipher.iv = iv
    cipher.auth_tag = body.byteslice(-TAG_BYTES, TAG_BYTES)
    cipher.auth_data = aad
    cipher.update(body.byteslice(0, body.bytesize - TAG_BYTES)) + cipher.final
  rescue OpenSSL::Cipher::CipherError, ArgumentError
    raise Error, "could not decrypt"
  end

  def well_formed?(value)
    version, iv, body = value.to_s.split(".", 3)
    version == VERSION && decode(iv.to_s).bytesize == IV_BYTES && decode(body.to_s).bytesize > TAG_BYTES
  rescue ArgumentError
    false
  end

  def hkdf(ikm, salt:, info:)
    OpenSSL::KDF.hkdf(ikm, salt: salt, info: info, length: KEY_BYTES, hash: "SHA256")
  end

  def record_aad(account_id:, extension_id:, collection:, record_id:, key_version:)
    [ "record", account_id, extension_id, collection, record_id, key_version ].join("|")
  end

  def grant_aad(public_key:, extension_id:, collection:, key_version:)
    [ "grant", public_key, extension_id, collection, key_version ].join("|")
  end

  # The messages an identity key's signing key signs (ECDSA P-256 SHA-256,
  # DER, base64url). The desktop app signs the same strings in
  # clients/app/src-tauri/src/keys/messages.rs.
  def identity_key_message(identity_id:, version:, encryption_public_key:, signing_public_key:, recovery_public_key:)
    [ "identity-key", identity_id, version, encryption_public_key, signing_public_key, recovery_public_key ].join("|")
  end

  def device_message(identity_id:, version:, session_id:, public_key:, signing:)
    [ "device", identity_id, version, session_id, public_key, signing ? "full" : "decrypt" ].join("|")
  end

  def verification_message(identity_id:, version:, encryption_public_key:, signing_public_key:)
    [ "verify", identity_id, version, encryption_public_key, signing_public_key ].join("|")
  end

  def key_token_message(account_id:, public_key:)
    [ "key-token", account_id, public_key ].join("|")
  end

  def collection_grant_message(account_id:, extension_id:, collection:, key_version:, public_key:, ephemeral_public_key:, wrapped_key:)
    [ "collection-key", account_id, extension_id, collection, key_version, public_key, ephemeral_public_key, wrapped_key ].join("|")
  end

  def identity_grant_aad(public_key:, identity_id:, version:, part:)
    [ "identity", public_key, identity_id, version, part ].join("|")
  end

  def verify(public_key, signature, message)
    key = OpenSSL::PKey.read(decode(public_key.to_s))
    key.verify("SHA256", decode(signature.to_s), message)
  rescue OpenSSL::PKey::PKeyError, ArgumentError
    false
  end

  def digest(secret)
    OpenSSL::Digest::SHA256.hexdigest(secret)
  end

  # The key that encrypts a token's private key, from the token's secret.
  def token_key(secret, public_key)
    hkdf(secret, salt: public_key, info: TOKEN_INFO)
  end

  def public_key?(encoded)
    key = OpenSSL::PKey.read(decode(encoded.to_s))
    key.is_a?(OpenSSL::PKey::EC) && key.group.curve_name == "prime256v1" && !key.private?
  rescue OpenSSL::PKey::PKeyError, ArgumentError
    false
  end

  # Opens a collection key wrapped to `private_key` (an OpenSSL::PKey::EC).
  def unwrap(private_key, recipient_public_key:, ephemeral_public_key:, wrapped_key:, aad:)
    ephemeral = OpenSSL::PKey.read(decode(ephemeral_public_key))
    shared = private_key.derive(ephemeral)
    key = hkdf(shared, salt: decode(ephemeral_public_key), info: "#{WRAP_INFO}|#{recipient_public_key}")
    decrypt(key, wrapped_key, aad)
  rescue OpenSSL::PKey::PKeyError
    raise Error, "could not unwrap"
  end

  def encode(bytes)
    Base64.urlsafe_encode64(bytes, padding: false)
  end

  def decode(text)
    Base64.urlsafe_decode64(text)
  end
end
