# Reads dates, clock times, repeats, places, durations, priorities, tags and
# project keywords out of one line of text. Rule based; the matched
# fragments are removed from the title. The web and desktop task editors
# call this through POST /api/v1/parse so every client parses the same way.
class CaptureParser
  WEEKDAYS = %w[monday tuesday wednesday thursday friday saturday sunday].freeze
  PRIORITY_WORDS = { "low" => 1, "med" => 2, "medium" => 2, "high" => 3 }.freeze
  REPEATS = { "day" => "daily", "daily" => "daily", "weekday" => "weekdays", "weekdays" => "weekdays",
              "week" => "weekly", "weekly" => "weekly", "month" => "monthly", "monthly" => "monthly" }.freeze

  def initialize(line, account:, today: Time.zone.today)
    @line = line.to_s
    @account = account
    @today = today
  end

  def parse
    title = @line.dup
    result = { due_on: nil, scheduled_at: nil, duration_minutes: nil, priority: 0, tags: [], project: nil, recurrence: nil, location: nil }
    clock = nil

    title = title.gsub(/\bevery\s+(#{WEEKDAYS.join('|')})s?\b/i) { result[:recurrence] = "weekly"; result[:due_on] = next_weekday($1.downcase); "" }
    title = title.gsub(/\b(?:every\s+(day|weekday|week|month)|(daily|weekdays|weekly|monthly))\b/i) { result[:recurrence] = REPEATS[($1 || $2).downcase]; "" }
    title = title.gsub(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)\b/i) { clock = [ hour12($1.to_i, $3), $2.to_i ]; "" }
    title = title.gsub(/\bat\s+(\d{1,2}):(\d{2})\b/i) { clock = [ $1.to_i, $2.to_i ]; "" }
    title = title.gsub(/(?:^|\s)(\d{1,3})\s?(m|min|mins|minutes?)\b/i) { result[:duration_minutes] = $1.to_i; "" }
    title = title.gsub(/(?:^|\s)(\d{1,2}(?:\.\d)?)\s?(h|hr|hrs|hours?)\b/i) { result[:duration_minutes] = ($1.to_f * 60).round; "" }
    title = title.gsub(/(?:^|\s)!(#{PRIORITY_WORDS.keys.join('|')})\b/i) { result[:priority] = PRIORITY_WORDS[$1.downcase]; "" }
    title = title.gsub(/(?:^|\s)(!{1,3})(?=\s|$)/) { result[:priority] = $1.length; "" }
    title = title.gsub(/(?:^|\s)#([\w-]+)/) { consume_hashtag($1, result); "" }
    title = title.gsub(/\b(\d{4}-\d{2}-\d{2})\b/) { result[:due_on] = Date.parse($1) rescue nil; "" }
    title = title.gsub(/\b(today|tomorrow|tmr|tmrw)\b/i) { result[:due_on] = $1.downcase == "today" ? @today : @today + 1; "" }
    title = title.gsub(/\b(?:on\s+|next\s+)?(#{WEEKDAYS.join('|')})\b/i) { result[:due_on] = next_weekday($1.downcase); "" }
    title = title.gsub(/\bnext week\b/i) { result[:due_on] = @today.next_week; "" }
    title = title.gsub(/\b(?:by|due)\s+(\d{1,2})(?:st|nd|rd|th)?\b/i) { result[:due_on] = day_of_month($1.to_i); "" }
    # The place runs to the end of the line or a comma, so it goes last,
    # after every other fragment has been taken out.
    title = title.gsub(/(?:^|\s)@\s?([^,]+)/) { result[:location] = $1.strip; "" }

    if clock
      day = result[:due_on] || @today
      result[:scheduled_at] = Time.zone.local(day.year, day.month, day.day, clock[0], clock[1])
    end
    result[:title] = title.squeeze(" ").strip.presence || @line.strip
    result
  end

  private

  def hour12(hour, meridiem)
    hour %= 12
    meridiem.casecmp?("pm") ? hour + 12 : hour
  end

  def consume_hashtag(word, result)
    project = @account.projects.active.detect { |p| p.keyword == word.downcase || p.name.downcase.tr(" ", "-") == word.downcase }
    if project
      result[:project] = project
    else
      result[:tags] << word
    end
  end

  def next_weekday(name)
    target = WEEKDAYS.index(name)
    offset = (target - (@today.wday - 1) % 7) % 7
    offset = 7 if offset.zero?
    @today + offset
  end

  def day_of_month(day)
    candidate = Date.new(@today.year, @today.month, [ day, 28 ].min) rescue @today
    candidate < @today ? candidate >> 1 : candidate
  end
end
