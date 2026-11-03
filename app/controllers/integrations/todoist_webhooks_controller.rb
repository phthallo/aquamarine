class Integrations::TodoistWebhooksController < Integrations::InboundController
  def create
    payload = JSON.parse(raw_body)
    InboundEvent.receive!("todoist", payload, external_id: request.headers["X-Todoist-Delivery-ID"].presence)
    head :ok
  rescue JSON::ParserError
    head :bad_request
  end

  private

  def verify_signature
    secret = Aquamarine.provider(:todoist)&.dig(:client_secret) or return reject
    expected = Base64.strict_encode64(OpenSSL::HMAC.digest("SHA256", secret, raw_body))
    reject unless ActiveSupport::SecurityUtils.secure_compare(expected, request.headers["X-Todoist-Hmac-SHA256"].to_s)
  end
end
