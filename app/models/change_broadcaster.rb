# One place decides what a change means for each client: a row in the change
# log for pollers and a Turbo Stream for connected browsers.
module ChangeBroadcaster
  STREAMED = %w[Task Project Page Routine Notification CalendarEvent].freeze

  def self.broadcast(record, action)
    return unless STREAMED.include?(record.class.name)
    Turbo::StreamsChannel.broadcast_refresh_later_to(record.account, "changes")
    WebhookDispatcher.dispatch(record, action)
  end
end
