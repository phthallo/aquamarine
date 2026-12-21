import type { Task } from "./types";

// Done or won't do: off every list of open tasks. Only done counts as finished.
export const isClosed = (t: Pick<Task, "status">) => t.status === "done" || t.status === "wont_do";

export const isWontDo = (t: Pick<Task, "status">) => t.status === "wont_do";
