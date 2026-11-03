class Integrations::GoogleCalendar::Sync
  TASK_PROPERTY = "aquamarine_task_id"

  def initialize(connection)
    @connection = connection
    @account = connection.account
  end

  def pull
    events, token = client.list_events(sync_token: @connection.sync_cursor)
    events.each { |event| apply_remote(event) }
    @connection.mark_synced!(cursor: token || @connection.sync_cursor)
    ensure_watch
  end

  def push(record, action)
    return unless record.is_a?(Task)
    return unless Integrations.setting(@connection, "push_tasks")
    link = @connection.link_for(record)

    if action == "deleted" || record.scheduled_at.nil? || record.done?
      return unless link
      client.delete_event(link.external_id)
      link.destroy!
    elsif link
      client.update_event(link.external_id, event_attributes(record))
      link.update!(pushed_at: Time.current)
    else
      event = client.insert_event(event_attributes(record))
      @connection.sync_links.create!(record: record, external_id: event.id, pushed_at: Time.current)
    end
  end

  def handle_event(_payload)
    pull
  end

  # Registers a push channel when the server is reachable over https; polling
  # covers the rest.
  def ensure_watch
    return unless Aquamarine.scheme == "https"
    expires_at = @connection.setting("channel_expires_at")&.then { Time.zone.parse(_1) }
    return if expires_at && expires_at > 1.day.from_now

    channel_id = SecureRandom.uuid
    token = SecureRandom.hex(16)
    address = Rails.application.routes.url_helpers.integrations_google_calendar_notifications_url(**Aquamarine.url_options)
    channel = client.watch(address, channel_id: channel_id, token: token)
    old = @connection.settings.slice("channel_id", "channel_resource_id")
    @connection.update!(settings: @connection.settings.merge(
      "channel_id" => channel_id, "channel_token" => token, "channel_resource_id" => channel.resource_id,
      "channel_expires_at" => Time.zone.at(channel.expiration.to_i / 1000).iso8601
    ))
    client.stop(old["channel_id"], old["channel_resource_id"]) if old["channel_id"].present?
  end

  private

  def client
    @client ||= @connection.client
  end

  def apply_remote(event)
    link = @connection.sync_links.find_by(external_id: event.id)
    if event.status == "cancelled"
      link&.record&.then { |r| r.is_a?(CalendarEvent) ? delete_quietly(r) : r.update!(scheduled_at: nil) && link.destroy! }
      return
    end

    starts, ends, all_day = times_for(event)
    return unless starts && ends

    if link&.record.is_a?(Task)
      task = link.record
      task.skip_sync = true
      task.update!(scheduled_at: starts, duration_minutes: [ ((ends - starts) / 60).round, 1 ].max)
      link.update!(pulled_at: Time.current)
    elsif event.extended_properties&.private&.dig(TASK_PROPERTY)
      # Pushed by another Aquamarine install of the same account; ignore.
    else
      calendar_event = link&.record || @account.calendar_events.new(source: "google")
      calendar_event.skip_sync = true
      calendar_event.assign_attributes(title: event.summary.presence || "(No title)", starts_at: starts, ends_at: ends, all_day: all_day,
        location: event.location, meeting_url: event.hangout_link || event.conference_data&.entry_points&.first&.uri)
      calendar_event.save!
      link ||= @connection.sync_links.create!(record: calendar_event, external_id: event.id)
      link.update!(pulled_at: Time.current, external_version: event.etag)
    end
  end

  def delete_quietly(record)
    record.skip_sync = true
    record.destroy!
  end

  def times_for(event)
    if event.start&.date
      from = Time.zone.parse(event.start.date.to_s)
      [ from, Time.zone.parse(event.end.date.to_s), true ]
    else
      [ event.start&.date_time&.in_time_zone, event.end&.date_time&.in_time_zone, false ]
    end
  end

  def event_attributes(task)
    {
      summary: task.title,
      description: task.notes.presence,
      start: Google::Apis::CalendarV3::EventDateTime.new(date_time: task.scheduled_at.iso8601),
      end: Google::Apis::CalendarV3::EventDateTime.new(date_time: task.scheduled_end.iso8601),
      extended_properties: Google::Apis::CalendarV3::Event::ExtendedProperties.new(private: { TASK_PROPERTY => task.id })
    }
  end
end
