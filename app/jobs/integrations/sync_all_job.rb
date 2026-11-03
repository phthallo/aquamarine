# Polling fallback for every connection whose sync interval has passed. Runs
# from config/recurring.yml.
class Integrations::SyncAllJob < ApplicationJob
  queue_as :integrations

  def perform
    Connection.where(status: %w[connected error]).includes(:account).find_each do |connection|
      interval = connection.account.sync_interval_minutes.minutes
      next if connection.last_synced_at && connection.last_synced_at > interval.ago
      Integrations::SyncJob.perform_later(connection)
    end
  end
end
