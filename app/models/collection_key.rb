# One version of a collection's key, wrapped to one key holder's public key
# (see CollectionCrypto). The server stores it but cannot open it: the
# matching private key is on the holder's device, or encrypted under a
# token's secret.
class CollectionKey < ApplicationRecord
  belongs_to :session
  belongs_to :account

  validates :extension_id, :collection, presence: true
  validates :key_version, numericality: { only_integer: true, greater_than: 0 }
  validate :wrapped_key_is_well_formed

  def self.for_collection(extension_id, collection)
    where(extension_id: extension_id, collection: collection.to_s)
  end

  def aad
    CollectionCrypto.grant_aad(public_key: session.public_key, extension_id: extension_id, collection: collection, key_version: key_version)
  end

  private

  def wrapped_key_is_well_formed
    errors.add(:wrapped_key, "is not an encrypted value") unless CollectionCrypto.well_formed?(wrapped_key)
    errors.add(:ephemeral_public_key, "is not a P-256 public key") unless CollectionCrypto.public_key?(ephemeral_public_key)
    errors.add(:session, "has no public key") if session && session.public_key.blank?
  end
end
