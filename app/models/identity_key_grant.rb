# An identity key's private halves wrapped to one device session, or to the
# recovery key when the session is nil. A device grant carries a certificate
# from the identity key's signing half, so only a device that already holds
# that half can add another.
class IdentityKeyGrant < ApplicationRecord
  belongs_to :identity_key
  belongs_to :session, optional: true

  validate :wrapped_parts_are_well_formed
  validate :certificate_verifies, if: :session

  def signing?
    wrapped_signing_key.present?
  end

  def recipient_public_key
    session ? session.public_key : identity_key.recovery_public_key
  end

  private

  def wrapped_parts_are_well_formed
    errors.add(:ephemeral_public_key, "is not a P-256 public key") unless CollectionCrypto.public_key?(ephemeral_public_key)
    errors.add(:wrapped_key, "is not an encrypted value") unless CollectionCrypto.well_formed?(wrapped_key)
    if wrapped_signing_key.present? && !CollectionCrypto.well_formed?(wrapped_signing_key)
      errors.add(:wrapped_signing_key, "is not an encrypted value")
    end
    errors.add(:wrapped_signing_key, "is required for the recovery key") if session.nil? && !signing?
  end

  def certificate_verifies
    if session.identity_id != identity_key.identity_id || session.key_token? || session.public_key.blank?
      return errors.add(:session, "must be a device of the same person with a public key")
    end
    message = CollectionCrypto.device_message(identity_id: identity_key.identity_id, version: identity_key.version,
      session_id: session.id, public_key: session.public_key, signing: signing?)
    errors.add(:certificate, "does not verify with the account key") unless identity_key.signed?(certificate, message)
  end
end
