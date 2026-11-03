class Integrations::PushJob < ApplicationJob
  queue_as :integrations
  retry_on Integrations::Error, wait: :polynomially_longer, attempts: 5

  def perform(account_id, record_type, record_id, action, changed = [])
    account = Account.find_by(id: account_id) or return
    record = action == "deleted" ? record_type.constantize.new(id: record_id, account: account) : record_type.constantize.find_by(id: record_id)
    return unless record
    record.define_singleton_method(:saved_change_to_status?) { changed.include?("status") } unless action == "deleted"

    account.connections.connected.find_each do |connection|
      Current.account = account
      Integrations.sync_for(connection).push(record, action)
    rescue Integrations::Error, Faraday::Error, Google::Apis::Error, ::Slack::Web::Api::Errors::SlackError => e
      connection.mark_error!(e.message)
      raise
    end

    # Links outlive the record so the delete can be pushed; drop them once every provider has been told.
    account.sync_links.where(record_type: record_type, record_id: record_id).delete_all if action == "deleted"
  ensure
    Current.reset
  end
end
