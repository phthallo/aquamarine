class Session < ApplicationRecord
  KINDS = %w[browser device extension].freeze
  BROWSER_LIFETIME = 30.days

  belongs_to :identity
  has_secure_token length: 36

  validates :kind, inclusion: { in: KINDS }
  validate :scopes_are_known

  before_create :set_request_details

  scope :devices, -> { where(kind: "device") }

  def self.resume(token)
    return if token.blank?
    session = find_by(token: token) or return
    return if session.expired?
    session.touch(:last_used_at) if session.last_used_at.nil? || session.last_used_at < 10.minutes.ago
    session
  end

  def expired?
    kind == "browser" && created_at < BROWSER_LIFETIME.ago
  end

  # A token without a scope list has every scope.
  def full?
    scopes.nil?
  end

  def allows?(scope)
    full? || scopes.include?(scope)
  end

  def allows_all?(required)
    required.all? { allows?(_1) }
  end

  def allows_any?(candidates)
    candidates.any? { allows?(_1) }
  end

  def scope_list
    scopes || ApiScope::ALL
  end

  private

  def scopes_are_known
    return if scopes.nil? || ApiScope.valid?(scopes)
    errors.add(:scopes, "must be from #{ApiScope::ALL.join(', ')}")
  end

  def set_request_details
    self.user_agent ||= Current.user_agent
    self.ip_address ||= Current.ip_address
  end
end
