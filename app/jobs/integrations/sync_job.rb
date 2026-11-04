class Integrations::SyncJob < ApplicationJob
  queue_as :integrations

  def perform(connection)
    return unless connection.connected? || connection.status == "error"
    Current.account = connection.account
    Integrations.sync_for(connection).pull
  rescue Integrations::Error, Faraday::Error, Google::Apis::Error, ::Slack::Web::Api::Errors::SlackError => e
    connection.mark_error!(e.message)
    connection.account.notifications.create!(kind: "sync_error", title: "#{Integrations.describe(connection.provider)[:name]} sync failed",
      body: e.message.truncate(200), path: "/#{connection.account_id}/settings/connections")
  ensure
    Current.reset
  end
end
