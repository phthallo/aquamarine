require "google/apis/calendar_v3"

class Integrations::GoogleCalendar::Client
  def initialize(connection)
    @connection = Integrations.oauth_for("google_calendar").ensure_fresh(connection)
  end

  def service
    @service ||= Google::Apis::CalendarV3::CalendarService.new.tap do |s|
      s.authorization = Signet::OAuth2::Client.new(access_token: @connection.access_token)
      s.client_options.application_name = "Aquamarine"
    end
  end

  def calendar_id
    Integrations.setting(@connection, "calendar_id").presence || "primary"
  end

  # Returns [events, next_sync_token]. Pass the stored sync token for an
  # incremental pull; a 410 means the token expired and a full pull follows.
  def list_events(sync_token: nil, time_min: 30.days.ago, time_max: 90.days.from_now)
    events = []
    page_token = nil
    token = nil
    loop do
      args = { page_token: page_token, single_events: true, max_results: 250, show_deleted: true }
      if sync_token
        args[:sync_token] = sync_token
      else
        args[:time_min] = time_min.iso8601
        args[:time_max] = time_max.iso8601
      end
      page = service.list_events(calendar_id, **args)
      events.concat(page.items || [])
      token = page.next_sync_token if page.next_sync_token
      page_token = page.next_page_token
      break if page_token.nil?
    end
    [ events, token ]
  rescue Google::Apis::ClientError => e
    raise if sync_token.nil? || e.status_code != 410
    list_events(sync_token: nil, time_min: time_min, time_max: time_max)
  end

  def insert_event(attrs)
    service.insert_event(calendar_id, Google::Apis::CalendarV3::Event.new(**attrs))
  end

  def update_event(id, attrs)
    service.patch_event(calendar_id, id, Google::Apis::CalendarV3::Event.new(**attrs))
  end

  def delete_event(id)
    service.delete_event(calendar_id, id)
  rescue Google::Apis::ClientError => e
    raise unless [ 404, 410 ].include?(e.status_code)
  end

  def watch(address, channel_id:, token:)
    channel = Google::Apis::CalendarV3::Channel.new(id: channel_id, type: "web_hook", address: address, token: token)
    service.watch_event(calendar_id, channel)
  end

  def stop(channel_id, resource_id)
    service.stop_channel(Google::Apis::CalendarV3::Channel.new(id: channel_id, resource_id: resource_id))
  rescue Google::Apis::ClientError
    nil
  end
end
