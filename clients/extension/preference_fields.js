// Every workspace preference with the control that edits it. The desktop
// app and the extension build their settings forms from this list so that
// no preference is editable on the web only. clients/extension/
// preference_fields.js is a copy of this file, because an extension cannot
// load files outside its own folder; a Rails test keeps the two identical.

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
  .map((day) => [day, day[0].toUpperCase() + day.slice(1, 3)]);

export const ACCENTS = [
  ["blue", "#2f6fed"], ["teal", "#0f8f8a"], ["green", "#2e9d4f"], ["amber", "#d08a00"],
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
      { key: "panels", label: "Panels", type: "segment", hint: "Rounded draws the sidebar and each pane as a separate panel with rounded corners.", options: [["flush", "Flush"], ["rounded", "Rounded"]] },
      { key: "widget_placement", label: "Widgets", type: "segment", options: [["panes", "Separate panes"], ["inside", "Inside the main panel"]] },
      { key: "start_page", label: "Start page", type: "select", options: [["today", "Today"], ["tasks", "Tasks"], ["calendar", "Calendar"], ["pages", "Pages"], ["routines", "Routines"]] },
      { key: "task_view", label: "Task view", type: "select", options: [["list", "List"], ["kanban", "Kanban"], ["grid", "Grid"], ["planner", "Planner"], ["skyline", "Skyline"], ["stream", "Stream"], ["workload", "Workload"], ["matrix", "Matrix"], ["calendar", "Calendar"]] },
      { key: "custom_css", label: "Custom CSS", type: "css", hint: "Tokens: --bg, --surface, --ink, --accent, --radius, --font." },
      { key: "custom_css_in_extensions", label: "Apply custom CSS to extension views and widgets", type: "check", hint: "Extension tabs and widgets always follow the theme. Turn on to restyle them with your CSS too." }
    ]
  },
  {
    name: "Preferences",
    fields: [
      { key: "double_click_new_tab", label: "Double-click opens in a new tab", type: "check", hint: "A single click waits a moment to tell the two apart. Turn off to open on the first click." },
      { key: "double_click_ms", label: "Double-click speed", type: "number", min: 150, max: 800, unit: "ms", hint: "How long a single click waits for a second one." }
    ]
  },
  {
    name: "Workday",
    fields: [
      { key: "work_start", label: "Start", type: "time" },
      { key: "work_end", label: "End", type: "time" },
      { key: "work_days", label: "Days", type: "checks", options: WEEKDAYS },
      { key: "timezone", label: "Timezone", type: "timezone" },
      { key: "time_format", label: "Clock", type: "segment", options: [["24h", "24-hour"], ["12h", "12-hour"]] },
      { key: "date_format", label: "Dates", type: "select", options: [["day_month", "4 Nov 2026"], ["month_day", "Nov 4 2026"], ["dmy", "04/11/2026"], ["mdy", "11/04/2026"], ["iso", "2026-11-04"]] },
      { key: "week_start", label: "Week starts", type: "segment", options: [["monday", "Monday"], ["sunday", "Sunday"]] },
      { key: "focus_minutes", label: "Focus length", type: "number", min: 5, max: 240, unit: "min" },
      { key: "break_minutes", label: "Break length", type: "number", min: 0, max: 60, unit: "min" },
      { key: "default_task_minutes", label: "Default task length", type: "number", min: 5, max: 240, unit: "min" },
      { key: "inbox_zero_required", label: "Show the inbox count on Today until it is empty", type: "check" },
      { key: "journal_sweep", label: "Tasks from the journal", type: "select", hint: "From this time, Capture lists what the day's journal says to do that isn't a task yet. Needs AI suggestions.", options: [["off", "Off"], ["17:00", "17:00"], ["18:00", "18:00"], ["19:00", "19:00"], ["20:00", "20:00"], ["21:00", "21:00"], ["22:00", "22:00"]] }
    ]
  },
  {
    name: "Notifications",
    fields: [
      { key: "daily_report_email", label: "Email tomorrow's plan at the end of the workday", type: "check" },
      { key: "weekly_report_email", label: "Email the weekly report on Sunday", type: "check" },
      { key: "routine_reminders", label: "Remind me when a routine has to start to finish on time", type: "check" },
      { key: "routine_halfway_cue", label: "Halfway cue during routine steps", type: "check" },
      { key: "sync_interval_minutes", label: "Sync integrations every", type: "number", min: 5, max: 120, unit: "min" }
    ]
  },
  {
    name: "Search answers",
    fields: [
      { key: "ai_enabled", label: "Answer questions about this workspace with Claude", type: "check", hint: "Needs an API key, below." },
      { key: "ai_model", label: "Model", type: "text" }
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
