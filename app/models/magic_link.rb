class MagicLink < ApplicationRecord
  CODE_LENGTH = 8
  LIFETIME = 15.minutes

  belongs_to :identity

  before_create { self.code = SecureRandom.alphanumeric(CODE_LENGTH).upcase }
  before_create { self.expires_at = LIFETIME.from_now }

  scope :active, -> { where(used_at: nil).where("expires_at > ?", Time.current) }

  def self.authenticate(code)
    return if code.blank?
    active.find_by(code: code.to_s.strip.upcase)&.tap { |link| link.update!(used_at: Time.current) }
  end
end
