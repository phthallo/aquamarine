# Decides which changes leave the change log: clients poll the log itself,
# and the record types listed here also go out to the account's webhooks.
module ChangeBroadcaster
  STREAMED = %w[Task Project Page Routine Notification CalendarEvent].freeze

  def self.broadcast(record, action)
    return unless STREAMED.include?(record.class.name)
    WebhookDispatcher.dispatch(record, action)
  end
end
