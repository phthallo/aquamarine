class MagicLink < ApplicationRecord
  CODE_LENGTH = 8
  LIFETIME = 15.minutes

  belongs_to :identity

  before_create { self.code = SecureRandom.alphanumeric(CODE_LENGTH).upcase }
  before_create { self.expires_at = LIFETIME.from_now }

  scope :active, -> { where(used_at: nil).where("expires_at > ?", Time.current) }

  # A code only works with the address it was sent to, so guessing one means
  # guessing it for a known address. The claim is one conditional update, so
  # two requests racing with the same code cannot both sign in.
  def self.authenticate(code, email)
    return if code.blank? || email.blank?
    link = active.joins(:identity).find_by(code: code.to_s.strip.upcase, identities: { email_address: email.to_s.strip.downcase })
    link if link && active.where(id: link.id).update_all(used_at: Time.current) == 1
  end
end
