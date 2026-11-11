class Identity < ApplicationRecord
  has_many :passkeys, dependent: :destroy
  has_many :sessions, dependent: :destroy
  has_many :magic_links, dependent: :destroy
  has_one :user, dependent: :destroy
  has_many :identity_keys, dependent: :destroy

  def identity_key
    identity_keys.current.first
  end

  validates :email_address, presence: true, uniqueness: { case_sensitive: false },
    format: { with: URI::MailTo::EMAIL_REGEXP }
  validates :github_id, uniqueness: true, allow_nil: true

  normalizes :email_address, with: -> { _1.strip.downcase }

  def send_magic_link(purpose: "sign_in")
    magic_link = magic_links.create!(purpose: purpose)
    MagicLinkMailer.sign_in(magic_link).deliver_later
    magic_link
  end

  # WebAuthn user handle. Stable per identity and never the email address.
  def webauthn_id
    Digest::SHA256.hexdigest("aquamarine-passkey-#{id}")[0, 64]
  end
end
