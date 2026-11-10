# One version of a person's key pair for end-to-end encrypted collections:
# an ECDH pair that collection keys are wrapped to, and an ECDSA pair that
# signs the devices and the other people's keys this person trusts. The
# private halves reach a device only wrapped to it (IdentityKeyGrant); the
# server cannot open them. A new version replaces the current one when a
# device is revoked, signed by the version before it.
class IdentityKey < ApplicationRecord
  belongs_to :identity
  has_many :grants, class_name: "IdentityKeyGrant", dependent: :delete_all
  has_many :collection_keys, dependent: :delete_all
  has_many :signatures_made, class_name: "IdentityKeySignature", foreign_key: :signer_id, dependent: :delete_all
  has_many :signatures, class_name: "IdentityKeySignature", foreign_key: :subject_id, dependent: :delete_all

  scope :current, -> { where(retired_at: nil) }

  validates :version, numericality: { only_integer: true, greater_than: 0 }
  validate :keys_are_well_formed
  validate :signatures_verify, if: -> { errors.none? }

  def message
    CollectionCrypto.identity_key_message(identity_id: identity_id, version: version, encryption_public_key: encryption_public_key,
      signing_public_key: signing_public_key, recovery_public_key: recovery_public_key)
  end

  def signed?(signature, message)
    CollectionCrypto.verify(signing_public_key, signature, message)
  end

  def previous
    identity.identity_keys.find_by(version: version - 1)
  end

  def recovery_grant
    grants.find_by(session_id: nil)
  end

  # Grants the session can open with the signing half too.
  def full_grant_for?(session)
    grants.where(session: session).where.not(wrapped_signing_key: nil).exists?
  end

  private

  def keys_are_well_formed
    %i[encryption_public_key signing_public_key recovery_public_key].each do |field|
      errors.add(field, "is not a P-256 public key") unless CollectionCrypto.public_key?(self[field])
    end
  end

  # A key made from scratch (the first, or after a reset) carries a check
  # made with the recovery code; a rotated key carries the signature of the
  # version before it instead. Devices that trust one version follow the
  # signatures forward and refuse a new root until approved again.
  def signatures_verify
    errors.add(:self_signature, "does not verify") unless signed?(self_signature, message)
    if recovery_check.present?
      errors.add(:rotation_signature, "belongs only on a rotated key") if rotation_signature.present?
    elsif version == 1
      errors.add(:recovery_check, "is required on a first key")
    else
      before = previous
      if before.nil? || !before.signed?(rotation_signature, "rotate|#{message}")
        errors.add(:rotation_signature, "does not verify with the previous version's key")
      end
    end
  end
end
