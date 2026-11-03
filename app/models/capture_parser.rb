# Reads dates, durations, priorities, tags and project keywords out of one
# line of text. Rule based; the matched fragments are removed from the title.
class CaptureParser
  WEEKDAYS = %w[monday tuesday wednesday thursday friday saturday sunday].freeze

  def initialize(line, account:, today: Time.zone.today)
    @line = line.to_s
    @account = account
    @today = today
  end

  def parse
    title = @line.dup
    result = { due_on: nil, duration_minutes: nil, priority: 0, tags: [], project: nil }

    title = title.gsub(/(?:^|\s)(\d{1,3})\s?(m|min|mins|minutes?)\b/i) { result[:duration_minutes] = $1.to_i; "" }
    title = title.gsub(/(?:^|\s)(\d{1,2}(?:\.\d)?)\s?(h|hr|hrs|hours?)\b/i) { result[:duration_minutes] = ($1.to_f * 60).round; "" }
    title = title.gsub(/(?:^|\s)(!{1,3})(?=\s|$)/) { result[:priority] = $1.length; "" }
    title = title.gsub(/(?:^|\s)#([\w-]+)/) { consume_hashtag($1, result); "" }
    title = title.gsub(/\b(\d{4}-\d{2}-\d{2})\b/) { result[:due_on] = Date.parse($1) rescue nil; "" }
    title = title.gsub(/\b(today|tomorrow|tmr|tmrw)\b/i) { result[:due_on] = $1.downcase == "today" ? @today : @today + 1; "" }
    title = title.gsub(/\b(?:on\s+|next\s+)?(#{WEEKDAYS.join('|')})\b/i) { result[:due_on] = next_weekday($1.downcase); "" }
    title = title.gsub(/\bnext week\b/i) { result[:due_on] = @today.next_week; "" }
    title = title.gsub(/\b(?:by|due)\s+(\d{1,2})(?:st|nd|rd|th)?\b/i) { result[:due_on] = day_of_month($1.to_i); "" }

    result[:title] = title.squeeze(" ").strip.presence || @line.strip
    result
  end

  private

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
