// The record types History opens for, as the server names them. Its own
// module so the record menu can offer History without loading activity.ts.
// `record` is an extension's record, opened from `ui.history`.
export const RECORD_TYPES: Record<string, string> = { task: "Task", page: "Page", note: "Page", event: "CalendarEvent", project: "Project", routine: "Routine", record: "ExtensionRecord" };
