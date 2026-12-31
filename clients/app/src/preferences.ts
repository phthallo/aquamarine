// Each workspace preference when the account has not set it.
const PREFS: Record<string, string> = { theme: "system", accent: "orange", font: "sans", density: "comfortable", text_size: "default", panels: "rounded", tabs: "text", time_format: "24h", date_format: "day_month", link_style: "wikilink", start_page: "today", task_view: "list", week_start: "monday", timezone: "", journal_sweep: "18:00", journal_swept_on: "" };

// An account's preferences over the defaults.
export function preferencesOf(own: Record<string, unknown> | undefined): Record<string, unknown> {
  return { ...PREFS, ...(own || {}) };
}

// One preference as text, "" when neither the account nor the defaults set it.
export function prefOf(preferences: Record<string, unknown>, key: string) {
  return String(preferences[key] ?? PREFS[key] ?? "");
}
