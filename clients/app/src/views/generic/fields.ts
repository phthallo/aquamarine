import type { ViewField } from "./types";

// The fields of the app's own view sources. sources.ts fills in the
// options that depend on the workspace (projects, folders); a blueprint's
// saved views are checked against the ids (importers/blueprint_views.ts).

const TASK_STATUS = [{ value: "inbox", label: "Unscheduled" }, { value: "planned", label: "Planned" }, { value: "done", label: "Done" }, { value: "wont_do", label: "Won't do" }];
const PRIORITY = [{ value: "0", label: "None" }, { value: "1", label: "Low" }, { value: "2", label: "Medium" }, { value: "3", label: "High" }];
const COLUMNS = ["Backlog", "Next", "Doing", "Done"].map((label, i) => ({ value: String(i), label }));

export const OWN_FIELDS: Record<"tasks" | "notes" | "events", ViewField[]> = {
  tasks: [
    { id: "title", label: "Title", type: "text" },
    { id: "status", label: "Status", type: "choice", options: TASK_STATUS },
    { id: "priority", label: "Priority", type: "choice", options: PRIORITY },
    { id: "column", label: "Board column", type: "choice", options: COLUMNS },
    { id: "project", label: "Project", type: "choice", options: [] },
    { id: "tags", label: "Tags", type: "tags" },
    { id: "day", label: "Day", type: "date" },
    { id: "due_on", label: "Due", type: "date" },
    { id: "scheduled_at", label: "Scheduled", type: "datetime" },
    { id: "duration", label: "Minutes", type: "number" }
  ],
  notes: [
    { id: "title", label: "Title", type: "text" },
    { id: "folder", label: "Folder", type: "choice", options: [] },
    { id: "tags", label: "Tags", type: "tags" },
    { id: "edited", label: "Edited", type: "datetime" }
  ],
  events: [
    { id: "title", label: "Title", type: "text" },
    { id: "starts_at", label: "Starts", type: "datetime" },
    { id: "ends_at", label: "Ends", type: "datetime" },
    { id: "all_day", label: "All day", type: "boolean" },
    { id: "location", label: "Location", type: "text" },
    { id: "tags", label: "Tags", type: "tags" }
  ]
};
