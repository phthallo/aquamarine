// What the app calls the fields of tasks, notes, events and projects. A key can
// be any word a model wrote, such as "constructor", so no table inherits one.
export const FIELD_LABELS: Record<string, string> = {
  __proto__: null as never,
  title: "Title", priority: "Priority", due_on: "Due", scheduled_at: "Scheduled", duration_minutes: "Duration",
  project_id: "Project", page_id: "Linked note", parent_id: "Parent task", tags: "Tags", notes: "Notes", record_refs: "Links",
  recurrence: "Repeat", reminder_minutes: "Reminder", reminder: "Reminder", assignee_id: "Assignee", snoozed_until: "Snooze", blocked_by: "Blocked by",
  // The assistant's `tasks_update` names a member here.
  assignee: "Assignee",
  domain_id: "Domain", body: "Text", note_date: "Date", color: "Colour",
  starts_at: "Start", ends_at: "End", meeting_url: "Meeting link", excluded_dates: "Skipped dates", series_id: "Repeating event", done_start: "Done", use_custom_css: "Custom CSS"
};
// Labels that need more words inside a sentence.
const IN_WORDS: Record<string, string> = {
  __proto__: null as never,
  due_on: "due date", scheduled_on: "scheduled date", scheduled_at: "scheduled time", other_times: "times", actual_minutes: "time taken", encrypted_text: "text",
  source_anchor: "journal entry", blocked_by: "blockers", series_id: "repeating event", timezone: "time zone"
};

// A field's name inside a sentence. An extension's own keeps its words.
export const fieldWord = (key: string): string => IN_WORDS[key] ?? FIELD_LABELS[key]?.toLowerCase() ?? key.replace(/_/g, " ");
