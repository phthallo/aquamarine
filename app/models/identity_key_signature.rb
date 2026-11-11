# One person's signature on another person's identity key, made after the
# two compared a safety number. Devices wrap collection keys only to keys
# their own identity key signed, so the server cannot add a key of its own.
class IdentityKeySignature < ApplicationRecord
  belongs_to :signer, class_name: "IdentityKey"
  belongs_to :subject, class_name: "IdentityKey"

  validate :signature_verifies

  def self.message_for(subject)
    CollectionCrypto.verification_message(identity_id: subject.identity_id, version: subject.version,
      encryption_public_key: subject.encryption_public_key, signing_public_key: subject.signing_public_key)
  end

  private

  def signature_verifies
    return errors.add(:subject, "must be another person's key") if signer.nil? || subject.nil? || signer.identity_id == subject.identity_id
    errors.add(:signature, "does not verify with the signer's key") unless signer.signed?(signature, self.class.message_for(subject))
  end
end
