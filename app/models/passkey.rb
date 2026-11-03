class Passkey < ApplicationRecord
  belongs_to :identity

  validates :external_id, :public_key, presence: true
  validates :name, length: { maximum: 80 }

  before_validation { self.name = name.presence || "Passkey" }

  def self.registration_options(identity)
    WebAuthn::Credential.options_for_create(
      user: { id: identity.webauthn_id, name: identity.email_address, display_name: identity.user&.name || identity.email_address },
      exclude: identity.passkeys.pluck(:external_id),
      authenticator_selection: { resident_key: "preferred", user_verification: "preferred" }
    )
  end

  def self.authentication_options
    WebAuthn::Credential.options_for_get(user_verification: "preferred")
  end

  # Verifies a registration response and stores the credential. Raises
  # WebAuthn::Error when the response does not match the challenge.
  def self.register(identity, response, challenge:, name: nil)
    credential = WebAuthn::Credential.from_create(response)
    credential.verify(challenge)
    identity.passkeys.create!(
      external_id: credential.id,
      public_key: credential.public_key,
      sign_count: credential.sign_count,
      name: name
    )
  end

  # Verifies an assertion and returns the passkey, or nil when it does not verify.
  def self.authenticate(response, challenge:)
    credential = WebAuthn::Credential.from_get(response)
    passkey = find_by(external_id: credential.id) or return nil
    credential.verify(challenge, public_key: passkey.public_key, sign_count: passkey.sign_count)
    passkey.update!(sign_count: credential.sign_count)
    passkey
  rescue WebAuthn::Error
    nil
  end
end
