module ApplicationHelper
  def page_title(text)
    content_for(:title) { "#{text} · Aquamarine" }
    text
  end

  def account_theme_attributes
    account = Current.account
    {
      "data-theme" => account&.theme || "system",
      "data-accent" => account&.accent || "blue",
      "data-font" => account&.font || "sans",
      "data-density" => account&.density || "comfortable"
    }
  end

  def fmt_time(time)
    return "" unless time
    time = time.in_time_zone
    Current.account&.time_format == "12h" ? time.strftime("%-I:%M %p") : time.strftime("%H:%M")
  end

  def fmt_date(date, today: Time.zone.today)
    return "" unless date
    date = date.to_date
    case date
    when today then "Today"
    when today + 1 then "Tomorrow"
    when today - 1 then "Yesterday"
    else date.year == today.year ? date.strftime("%a %-d %b") : date.strftime("%-d %b %Y")
    end
  end

  def fmt_minutes(minutes)
    minutes = minutes.to_i
    return "#{minutes} min" if minutes < 60
    hours, rest = minutes.divmod(60)
    rest.zero? ? "#{hours} h" : "#{hours} h #{rest} min"
  end

  def fmt_seconds(seconds)
    seconds = seconds.to_i.abs
    minutes, secs = seconds.divmod(60)
    format("%d:%02d", minutes, secs)
  end

  def fmt_seconds_short(seconds)
    seconds = seconds.to_i
    return "#{seconds} s" if seconds < 60
    minutes = (seconds / 60.0).round
    minutes < 60 ? "#{minutes} min" : fmt_minutes(minutes)
  end

  def nav_link(name, path, count: nil, **options)
    current = request.path == path || (path != account_root_path(Current.account) && request.path.start_with?(path))
    options["aria-current"] = "page" if current
    link_to path, options do
      concat tag.span(name)
      concat tag.span(count, class: "count") if count.to_i.positive?
    end
  end

  def flashes
    safe_join(flash.filter_map { |kind, message| tag.div(message, class: "flash #{kind}", role: kind == "alert" ? "alert" : "status") if message.present? })
  end

  def markdown(text)
    MarkdownRenderer.new(text, account: Current.account).to_html
  end

  def priority_mark(task)
    return if task.priority.to_i.zero?
    tag.span("!" * task.priority, class: "prio p#{task.priority}", title: "Priority #{task.priority}")
  end

  def project_chip(project)
    return unless project
    link_to project.name, account_project_path(Current.account, project), class: "chip proj c-#{project.color}"
  end

  def tag_chip(tag_record)
    link_to tag_record.name, account_pages_path(Current.account, tag: tag_record.name), class: "chip tag c-#{tag_record.color}"
  end

  def timezone_options
    ActiveSupport::TimeZone.all.group_by { |tz| tz.tzinfo.name }.map do |identifier, zones|
      city = identifier.split("/").last.tr("_", " ")
      zone = zones.find { |tz| tz.name == city } || zones.first
      [ zone.to_s, identifier ]
    end
  end

  def weekday_names
    Routine::DAYS
  end

  # Places timed calendar blocks side by side when they overlap. Each item is
  # [record, starts_at, ends_at]; returns [record, lane, lane_count].
  def calendar_lanes(items)
    result = []
    cluster = []
    lane_ends = []
    flush = lambda do
      result.concat(cluster.map { |(record, lane)| [ record, lane, lane_ends.size ] })
      cluster.clear
      lane_ends.clear
    end
    items.sort_by { |(_, s, _)| s }.each do |(record, s, e)|
      flush.call if lane_ends.any? && lane_ends.all? { |le| le <= s }
      lane = lane_ends.index { |le| le <= s } || lane_ends.size
      lane_ends[lane] = e
      cluster << [ record, lane ]
    end
    flush.call
    result
  end

  def shortcut_hint(keys)
    safe_join(keys.map { |k| tag.kbd(k) }, " ")
  end
end
