# Every user-facing choice lives here and is editable in settings at runtime.
module Account::Preferences
  extend ActiveSupport::Concern

  THEMES = %w[system light dark].freeze
  ACCENTS = %w[blue teal green amber rose violet gray].freeze
  FONTS = %w[sans serif mono].freeze
  DENSITIES = %w[comfortable compact].freeze
  PANELS = %w[flush rounded].freeze
  START_PAGES = %w[today tasks calendar pages routines].freeze
  WEEK_STARTS = %w[monday sunday].freeze
  TIME_FORMATS = %w[24h 12h].freeze
  DATE_FORMATS = %w[day_month month_day dmy mdy iso].freeze
  TASK_VIEWS = %w[list kanban grid planner skyline stream workload matrix calendar].freeze

  DEFAULTS = {
    "theme" => "system",
    "accent" => "blue",
    "font" => "sans",
    "density" => "comfortable",
    "panels" => "flush",
    "start_page" => "today",
    "task_view" => "list",
    "timezone" => "UTC",
    "week_start" => "monday",
    "time_format" => "24h",
    "date_format" => "day_month",
    "work_start" => "09:00",
    "work_end" => "17:00",
    "work_days" => %w[monday tuesday wednesday thursday friday],
    "focus_minutes" => 25,
    "break_minutes" => 5,
    "default_task_minutes" => 30,
    "inbox_zero_required" => false,
    "daily_report_email" => false,
    "weekly_report_email" => true,
    "routine_reminders" => true,
    "routine_halfway_cue" => true,
    "sync_interval_minutes" => 15,
    "double_click_new_tab" => true,
    "double_click_ms" => 225,
    "custom_css" => "",
    "custom_css_in_extensions" => false,
    "ai_enabled" => false,
    "ai_model" => "claude-opus-5-5",
    "task_filter" => {},
    "layout" => {},
    "today_dashboard" => {},
    "theme_tokens" => {},
    "theme_style" => "",
    "themes" => {}
  }.freeze

  BOOLEANS = %w[inbox_zero_required daily_report_email weekly_report_email routine_reminders routine_halfway_cue ai_enabled double_click_new_tab custom_css_in_extensions].freeze
  INTEGERS = %w[focus_minutes break_minutes default_task_minutes sync_interval_minutes double_click_ms].freeze
  LISTS = %w[work_days].freeze
  # Hash preferences the clients edit in place: the global task filter
  # (string fields read by the shared task views), and the pane layout, the
  # Today dashboard, the theme token overrides and the saved themes, whose
  # shapes the clients own.
  TASK_FILTER_KEYS = %w[status tag project_id from to priority text].freeze
  HASHES = { "task_filter" => TASK_FILTER_KEYS, "layout" => nil, "today_dashboard" => nil, "theme_tokens" => nil, "themes" => nil }.freeze

  included do
    validates :theme, inclusion: { in: THEMES }
    validates :accent, inclusion: { in: ACCENTS }
    validates :font, inclusion: { in: FONTS }
    validates :density, inclusion: { in: DENSITIES }
    validates :panels, inclusion: { in: PANELS }
    validates :start_page, inclusion: { in: START_PAGES }
    validates :task_view, inclusion: { in: TASK_VIEWS }
    validates :week_start, inclusion: { in: WEEK_STARTS }
    validates :time_format, inclusion: { in: TIME_FORMATS }
    validates :date_format, inclusion: { in: DATE_FORMATS }
    validates :timezone, inclusion: { in: ActiveSupport::TimeZone.all.map(&:name) + ActiveSupport::TimeZone::MAPPING.values }
    validates :work_start, :work_end, format: { with: /\A\d{2}:\d{2}\z/ }
    validates :focus_minutes, :default_task_minutes, numericality: { in: 5..240 }
    validates :break_minutes, numericality: { in: 0..60 }
    validates :sync_interval_minutes, numericality: { in: 5..120 }
    validates :double_click_ms, numericality: { in: 150..800 }
    validates :custom_css, length: { maximum: 20_000 }
    validates :theme_style, format: { with: /\A[a-z0-9-]{0,40}\z/ }
    validates :ai_model, format: { with: /\A[\w.-]+\z/ }, length: { maximum: 80 }
    validate { errors.add(:layout, "is too large") if layout.to_json.bytesize > 50_000 }
    validate { errors.add(:today_dashboard, "is too large") if today_dashboard.to_json.bytesize > 20_000 }
    validate { errors.add(:theme_tokens, "is too large") if theme_tokens.to_json.bytesize > 5_000 }
    validate { errors.add(:themes, "is too large") if themes.to_json.bytesize > 200_000 }
    encrypts :ai_api_key
  end

  # Ask is only offered once the workspace switched it on and added a key.
  def ai_ready?
    ai_enabled && ai_api_key.present?
  end

  DEFAULTS.each_key do |key|
    define_method(key) { preference(key) }
    define_method("#{key}=") { |value| write_preference(key, value) }
  end

  def preference(key)
    value = preferences.fetch(key.to_s) { DEFAULTS.fetch(key.to_s) }
    cast_preference(key.to_s, value)
  end

  def write_preference(key, value)
    self.preferences = preferences.merge(key.to_s => cast_preference(key.to_s, value))
  end

  def work_window(date)
    tz = ActiveSupport::TimeZone[timezone]
    [ tz.parse("#{date} #{work_start}"), tz.parse("#{date} #{work_end}") ]
  end

  def work_day?(date)
    work_days.include?(date.strftime("%A").downcase)
  end

  private

  def cast_preference(key, value)
    case
    when BOOLEANS.include?(key) then ActiveModel::Type::Boolean.new.cast(value) || false
    when INTEGERS.include?(key) then value.to_i
    when LISTS.include?(key) then Array(value).map(&:to_s).reject(&:blank?)
    when HASHES.key?(key)
      hash = value.respond_to?(:to_h) ? value.to_h : {}
      HASHES[key] ? hash.slice(*HASHES[key]).transform_values { |v| v.to_s.first(200) } : hash
    else value.to_s
    end
  end
end
