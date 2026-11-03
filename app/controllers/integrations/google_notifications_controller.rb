class Integrations::GoogleNotificationsController < Integrations::InboundController
  def create
    state = request.headers["X-Goog-Resource-State"]
    return head :ok if state == "sync"
    InboundEvent.receive!("google_calendar", {
      "channel_id" => request.headers["X-Goog-Channel-ID"], "resource_id" => request.headers["X-Goog-Resource-ID"], "state" => state
    }, external_id: "#{request.headers['X-Goog-Channel-ID']}:#{request.headers['X-Goog-Message-Number']}")
    head :ok
  end

  private

  # Google signs nothing; the channel id and token must match a stored connection.
  def verify_signature
    channel_id = request.headers["X-Goog-Channel-ID"].to_s
    token = request.headers["X-Goog-Channel-Token"].to_s
    connection = Connection.where(provider: "google_calendar").where("settings->>'channel_id' = ?", channel_id).first
    reject unless connection && ActiveSupport::SecurityUtils.secure_compare(connection.setting("channel_token").to_s, token)
  end
end
