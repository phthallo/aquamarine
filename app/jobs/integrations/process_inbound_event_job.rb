class Integrations::ProcessInboundEventJob < ApplicationJob
  queue_as :integrations

  def perform(event)
    return if event.processed_at
    connections_for(event).each do |connection|
      Current.account = connection.account
      Integrations.sync_for(connection).handle_event(event.payload)
    rescue Integrations::Error, Faraday::Error, Google::Apis::Error, ::Slack::Web::Api::Errors::SlackError => e
      connection.mark_error!(e.message)
      event.update!(error: e.message.truncate(500))
    ensure
      Current.reset
    end
    event.update!(processed_at: Time.current)
  end

  private

  def connections_for(event)
    scope = Connection.where(provider: event.provider)
    case event.provider
    when "slack"
      team = event.payload["team_id"] || event.payload.dig("command", "team_id")
      scope.where(external_account_id: team)
    when "google_calendar"
      scope.where("settings->>'channel_id' = ?", event.payload["channel_id"])
    when "todoist"
      scope.where(external_account_id: event.payload["user_id"].to_s).presence || scope
    end
  end
end
