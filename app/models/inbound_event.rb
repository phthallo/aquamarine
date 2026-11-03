# Raw provider webhook deliveries. Stored first, processed in a job, so a
# provider retry never processes twice and a crash never loses a delivery.
class InboundEvent < ApplicationRecord
  validates :provider, inclusion: { in: Connection::PROVIDERS }

  scope :pending, -> { where(processed_at: nil) }

  def self.receive!(provider, payload, external_id: nil)
    event = create!(provider: provider, payload: payload, external_id: external_id)
    Integrations::ProcessInboundEventJob.perform_later(event)
    event
  rescue ActiveRecord::RecordNotUnique
    nil
  end
end
