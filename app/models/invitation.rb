class Invitation < ApplicationRecord
  belongs_to :account
  has_secure_token

  validates :email_address, presence: true, format: { with: URI::MailTo::EMAIL_REGEXP }
  normalizes :email_address, with: -> { _1.strip.downcase }

  scope :pending, -> { where(accepted_at: nil) }

  def accept!(user)
    transaction do
      account.add_member(user)
      update!(accepted_at: Time.current)
    end
  end
end
