class DeliverWebhookJob < ApplicationJob
  queue_as :integrations
  retry_on Faraday::Error, wait: :polynomially_longer, attempts: 4
  # The host was public when saved but now resolves inward.
  discard_on OutboundUrl::Refused

  def perform(webhook, event, record_type, record_id)
    record = record_type.constantize.find_by(id: record_id)
    payload = { event: event, account_id: webhook.account_id, record_type: record_type, record_id: record_id,
                record: record && Api::V1::Serializer.serialize(record), sent_at: Time.current.iso8601 }
    body = payload.to_json
    connection = Faraday.new { OutboundUrl.faraday(_1) }
    response = connection.post(webhook.url, body, "Content-Type" => "application/json", "X-Aquamarine-Event" => event,
      "X-Aquamarine-Signature" => "sha256=#{webhook.signature_for(body)}")
    webhook.update!(last_delivered_at: Time.current, last_status: response.status)
  end
end
