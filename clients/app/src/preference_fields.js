// Every workspace preference with the control that edits it. The app builds
// its settings forms from this list.

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
  .map((day) => [day, day[0].toUpperCase() + day.slice(1, 3)]);

export const ACCENTS = [
  ["orange", "#e66c27"], ["blue", "#2f6fed"], ["teal", "#0f8f8a"], ["green", "#2e9d4f"], ["amber", "#d08a00"],
  ["rose", "#d8456e"], ["violet", "#7a4de8"], ["gray", "#6b7280"]
];

// Control types: segment (a few buttons), select, accent (colour swatches),
// timezone (a select the client fills), time, number, check, checks (a list
// of checkboxes), text and css.
export const PREFERENCE_GROUPS = [
  {
    name: "Appearance",
    fields: [
      { key: "theme", label: "Theme", type: "segment", options: [["system", "System"], ["light", "Light"], ["dark", "Dark"]] },
      { key: "accent", label: "Accent", type: "accent", options: ACCENTS },
      { key: "font", label: "Font", type: "segment", options: [["sans", "Sans"], ["serif", "Serif"], ["mono", "Mono"]] },
      { key: "density", label: "Density", type: "segment", options: [["comfortable", "Comfortable"], ["compact", "Compact"]] },
      { key: "text_size", label: "Text size", type: "segment", options: [["default", "Default"], ["large", "Large"], ["larger", "Larger"]] },
      { key: "panels", label: "Panels", type: "segment", options: [["rounded", "Separate"], ["flush", "Joined"]] },
      { key: "tabs", label: "Tabs", type: "segment", options: [["text", "Text"], ["tiles", "Tiles"]] },
      { key: "start_page", label: "Start page", type: "select", options: [["today", "Today"], ["calendar", "Calendar"], ["tasks", "Lists"], ["pages", "Notes"], ["routines", "Routines"]] },
      { key: "task_view", label: "Task view", type: "select", options: [["list", "List"], ["kanban", "Kanban"], ["grid", "Grid"], ["planner", "Planner"], ["skyline", "Skyline"], ["stream", "Stream"], ["workload", "Workload"], ["matrix", "Matrix"], ["calendar", "Calendar"]] },
      { key: "custom_css", label: "Custom CSS", type: "css", hint: "Tokens: --bg, --surface, --ink, --accent, --radius, --font." },
      { key: "custom_css_in_extensions", label: "Apply custom CSS to extension views and widgets", type: "check" }
    ]
  },
  {
    name: "Preferences",
    fields: [
      { key: "double_click_new_tab", label: "Double-click opens in a new tab", type: "check", hint: "Single clicks then open a moment later." },
      { key: "double_click_ms", label: "Double-click speed", type: "number", min: 150, max: 800, unit: "ms" }
    ]
  },
  {
    name: "Workday",
    fields: [
      { key: "work_start", label: "Start", type: "time" },
      { key: "work_end", label: "End", type: "time" },
      { key: "work_days", label: "Days", type: "checks", options: WEEKDAYS, letters: true },
      { key: "ai_off_start", label: "AI doesn't schedule between", type: "time" },
      { key: "ai_off_end", label: "Until", type: "time" },
      { key: "timezone", label: "Timezone", type: "timezone" },
      { key: "time_format", label: "Clock", type: "segment", options: [["24h", "24-hour"], ["12h", "12-hour"]] },
      { key: "date_format", label: "Dates", type: "select", options: [["day_month", "4 Nov 2026"], ["month_day", "Nov 4 2026"], ["dmy", "04/11/2026"], ["mdy", "11/04/2026"], ["iso", "2026-11-04"]] },
      { key: "link_style", label: "Link style", type: "segment", hint: "Existing links stay as they are.", options: [["wikilink", "Wikilinks"], ["markdown", "Markdown"]] },
      { key: "week_start", label: "Week starts", type: "segment", options: [["monday", "Monday"], ["sunday", "Sunday"]] },
      { key: "focus_minutes", label: "Focus length", type: "number", min: 5, max: 240, unit: "min" },
      { key: "default_task_minutes", label: "Default task length", type: "number", min: 5, max: 240, unit: "min" },
      { key: "focus_floor_hours", label: "Focus time a week", type: "number", min: 0, max: 40, unit: "h", hint: "Week defender proposes Focus blocks up to this. 0 is off." },
      { key: "ask_task_actuals", label: "Ask how long finished tasks took", type: "check" },
      { key: "journal_sweep", label: "Tasks from the journal", type: "select", hint: "Needs a model.", options: [["off", "Off"], ["17:00", "17:00"], ["18:00", "18:00"], ["19:00", "19:00"], ["20:00", "20:00"], ["21:00", "21:00"], ["22:00", "22:00"]] }
    ]
  },
  {
    name: "Notifications",
    fields: [
      { key: "daily_report_email", label: "Email me today's summary at the end of the workday", type: "check" },
      { key: "weekly_report_email", label: "Email the weekly report on Sunday", type: "check" },
      { key: "event_reminder", label: "Event reminders", type: "select", options: [["off", "Off"], ["0", "When it starts"], ["5", "5 min before"], ["10", "10 min before"], ["15", "15 min before"], ["30", "30 min before"], ["60", "1 hour before"]] },
      { key: "quiet_hours", label: "Quiet hours", type: "check" },
      { key: "quiet_start", label: "From", type: "time" },
      { key: "quiet_end", label: "Until", type: "time" },
      { key: "digest", label: "Daily digest", type: "check" },
      { key: "digest_at", label: "Digest at", type: "time" },
      { key: "idle_minutes", label: "Away after", type: "number", min: 10, max: 720, unit: "min", hint: "Without using any of your devices, in work hours." },
      { key: "sync_interval_minutes", label: "Sync integrations every", type: "number", min: 5, max: 120, unit: "min" }
    ]
  },
  {
    name: "AI",
    fields: [
      { key: "asks_dates", label: "Upcoming dates", type: "check" },
      { key: "asks_people", label: "People, goals and projects", type: "check" },
      { key: "asks_periods", label: "New years and months", type: "check" },
      { key: "questions_about_me", label: "Questions about you", type: "check" },
      { key: "memory_tidy", label: "Memory tidy-ups", type: "check" },
      { key: "note_conflicts", label: "Contradicting notes", type: "check" },
      { key: "fact_look", label: "Find facts in my notes", type: "check" },
      { key: "ai_after_outside_send", label: "Send or publish after reading outside text", type: "select", hint: "Outside text: web pages, search results and other services' answers.", options: [["ask", "Ask"], ["allow", "Allow"], ["block", "Block"]] },
      { key: "ai_after_sealed_send", label: "Send or publish after reading encrypted notes", type: "select", options: [["block", "Block"], ["ask", "Ask"], ["allow", "Allow"]] },
      { key: "workflow_token_cap", label: "Monthly token limit", type: "number", min: 0, max: 1000000000, unit: "tokens", hint: "For workflows that use AI. 0 is no limit." },
      { key: "workflow_daily_runs", label: "Runs a day", type: "number", min: 0, max: 1000, unit: "runs", hint: "Of workflows that use AI, not counting ones you start. 0 is no limit." },
      { key: "background_paused", label: "Pause all", type: "check" },
      { key: "trust_after", label: "Offer Auto after", type: "number", min: 0, max: 100, unit: "accepts", hint: "In a row, with no Undo. 0 never offers." },
      { key: "ai_price_input", label: "Price per million input tokens", type: "text", hint: "Shows an estimated cost on each run." },
      { key: "ai_price_output", label: "Price per million output tokens", type: "text" }
    ]
  }
];

// Timezones the browser knows, with the current one first when it is not
// among them.
export function timezoneOptions(current) {
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  if (current && !zones.includes(current)) zones.unshift(current);
  if (!zones.includes("UTC")) zones.unshift("UTC");
  return zones.map((z) => [z, z.replace(/_/g, " ")]);
}
