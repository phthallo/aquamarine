class Integrations::Slack::Sync
  TITLE_LENGTH = 140

  def initialize(connection)
    @connection = connection
    @account = connection.account
  end

  # Pull: every message the user marked with the capture emoji becomes a task.
  def pull
    emoji = Integrations.setting(@connection, "emoji").to_s.delete(":")
    client.reactions.each do |item|
      next unless item["type"] == "message"
      next unless Array(item.dig("message", "reactions")).any? { |r| r["name"] == emoji }
      capture_message(item["channel"], item["message"])
    end
    @connection.mark_synced!
  end

  # Push: completing a captured task replies in its thread when enabled.
  def push(record, action)
    return unless record.is_a?(Task) && action == "updated" && record.done? && record.saved_change_to_status?
    return unless Integrations.setting(@connection, "reply_on_done")
    link = @connection.link_for(record) or return
    channel, ts = link.external_id.split(":", 2)
    client.post(channel, "Done: #{record.title}", thread_ts: ts)
    link.update!(pushed_at: Time.current)
  end

  # Everyone in the Slack team sends events here; only the person who
  # connected this workspace captures into it.
  def handle_event(payload)
    actor = payload.dig("command", "user_id") || payload.dig("event", "user")
    return if actor.blank? || actor != @connection.setting("user_id")
    case payload["type"]
    when "slash_command" then capture_text(payload.dig("command", "text"))
    when "event_callback"
      event = payload["event"] || {}
      emoji = Integrations.setting(@connection, "emoji").to_s.delete(":")
      if event["type"] == "reaction_added" && event["reaction"] == emoji && event.dig("item", "type") == "message"
        message = client.message(event.dig("item", "channel"), event.dig("item", "ts"))
        capture_message(event.dig("item", "channel"), message) if message
      end
    end
  end

  def post_daily_plan(day)
    channel = Integrations.setting(@connection, "plan_channel").to_s
    return if channel.blank?
    lines = day.scheduled_tasks.open.map { |t| "• #{t.scheduled_at.strftime('%H:%M')} #{t.title}" }
    return if lines.empty?
    client.post(channel, "Plan for #{day.date.strftime('%A %-d %B')}:\n#{lines.join("\n")}")
  end

  private

  def client
    @client ||= @connection.client
  end

  def capture_text(text)
    return if text.blank?
    Capture.run!(@account, text, source: "api")
  end

  def capture_message(channel, message)
    ts = message["ts"] or return
    external_id = "#{channel}:#{ts}"
    return if @connection.sync_links.exists?(external_id: external_id)

    text = message["text"].to_s.strip
    return if text.blank?
    permalink = client.permalink(channel, ts)
    task = @account.tasks.new(title: text.truncate(TITLE_LENGTH), notes: [ text, permalink ].compact.join("\n\n"))
    task.skip_sync = true
    task.save!
    @connection.sync_links.create!(record: task, external_id: external_id, pulled_at: Time.current)
    task
  end
end
