# One version of a collection's key, wrapped to one key holder's public key
# (see CollectionCrypto). The holder is a person's identity key, or a token
# that carries keys. The server stores it but cannot open it: the matching
# private key is on the holder's devices, or encrypted under a token's
# secret. Rows held by a device session itself come from before identity
# keys and go away at the collection's next re-key.
class CollectionKey < ApplicationRecord
  belongs_to :session, optional: true
  belongs_to :identity_key, optional: true
  belongs_to :account
  # The identity key that signed a key wrapped to an identity key.
  belongs_to :signer, class_name: "IdentityKey", optional: true

  validates :extension_id, :collection, presence: true
  validates :key_version, numericality: { only_integer: true, greater_than: 0 }
  validate :one_holder
  validate :wrapped_key_is_well_formed
  validate :signature_verifies, if: :identity_key

  def message
    CollectionCrypto.collection_grant_message(account_id: account_id, extension_id: extension_id, collection: collection, key_version: key_version,
      public_key: holder_public_key, ephemeral_public_key: ephemeral_public_key, wrapped_key: wrapped_key)
  end

  def self.for_collection(extension_id, collection)
    where(extension_id: extension_id, collection: collection.to_s)
  end

  def holder_public_key
    identity_key ? identity_key.encryption_public_key : session&.public_key
  end

  def aad
    CollectionCrypto.grant_aad(public_key: holder_public_key, extension_id: extension_id, collection: collection, key_version: key_version)
  end

  private

  def signature_verifies
    errors.add(:signature, "does not verify with the signer's account key") unless signer && signer.signed?(signature, message)
  end

  def one_holder
    errors.add(:base, "a key has exactly one holder") unless session.nil? ^ identity_key.nil?
  end

  def wrapped_key_is_well_formed
    errors.add(:wrapped_key, "is not an encrypted value") unless CollectionCrypto.well_formed?(wrapped_key)
    errors.add(:ephemeral_public_key, "is not a P-256 public key") unless CollectionCrypto.public_key?(ephemeral_public_key)
    errors.add(:session, "has no public key") if session && session.public_key.blank?
    errors.add(:identity_key, "is retired") if identity_key&.retired_at
  end
end
