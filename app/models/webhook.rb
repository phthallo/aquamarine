# Outgoing webhooks are one of the account's extension points: any URL can be
# told about changes, signed with a per-webhook secret.
class Webhook < ApplicationRecord
  include AccountScoped

  EVENTS = %w[task.created task.updated task.completed page.updated routine_run.finished focus_session.finished].freeze

  has_secure_token :secret

  validates :url, presence: true, length: { maximum: 2000 }
  validate :url_is_http, :events_are_known

  scope :enabled, -> { where(enabled: true) }

  def subscribed?(event)
    enabled? && events.include?(event)
  end

  def signature_for(body)
    OpenSSL::HMAC.hexdigest("SHA256", secret, body)
  end

  private

  def events_are_known
    errors.add(:events, "contains an unknown event") unless (events - EVENTS).empty?
  end

  def url_is_http
    uri = URI.parse(url.to_s)
    errors.add(:url, "must start with http:// or https://") unless uri.is_a?(URI::HTTP) && uri.host.present?
  rescue URI::InvalidURIError
    errors.add(:url, "is not a valid address")
  end
end
