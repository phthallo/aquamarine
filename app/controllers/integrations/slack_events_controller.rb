class Integrations::SlackEventsController < Integrations::InboundController
  def create
    payload = JSON.parse(raw_body)
    if payload["type"] == "url_verification"
      return render plain: payload["challenge"]
    end
    InboundEvent.receive!("slack", payload, external_id: payload["event_id"])
    head :ok
  rescue JSON::ParserError
    head :bad_request
  end

  def command
    InboundEvent.receive!("slack", { "type" => "slash_command", "command" => params.to_unsafe_h.slice("team_id", "user_id", "text", "channel_id", "response_url", "trigger_id") },
      external_id: params[:trigger_id])
    render json: { response_type: "ephemeral", text: "Added to your Aquamarine inbox." }
  end

  private

  def verify_signature
    secret = Aquamarine.provider(:slack)&.dig(:signing_secret) or return reject
    timestamp = request.headers["X-Slack-Request-Timestamp"].to_s
    return reject if timestamp.blank? || (Time.now.to_i - timestamp.to_i).abs > 300
    expected = "v0=" + OpenSSL::HMAC.hexdigest("SHA256", secret, "v0:#{timestamp}:#{raw_body}")
    reject unless ActiveSupport::SecurityUtils.secure_compare(expected, request.headers["X-Slack-Signature"].to_s)
  end
end
