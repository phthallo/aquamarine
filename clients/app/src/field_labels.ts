// What the app calls the fields of tasks, notes, events and projects.
export const FIELD_LABELS: Record<string, string> = {
  title: "Title", priority: "Priority", due_on: "Due", scheduled_at: "Scheduled", duration_minutes: "Duration",
  project_id: "Project", page_id: "Linked note", parent_id: "Parent task", tags: "Tags", notes: "Notes", record_refs: "Links",
  recurrence: "Repeat", reminder_minutes: "Reminder", assignee_id: "Assignee", snoozed_until: "Snooze", blocked_by: "Blocked by",
  // The assistant's `tasks_update` names a member here.
  assignee: "Assignee",
  body: "Text", note_date: "Date", color: "Colour",
  starts_at: "Start", ends_at: "End", meeting_url: "Meeting link", excluded_dates: "Skipped dates"
};
