import type { Task } from "./types";

// Done or won't do: off every list of open tasks. Only done counts as finished.
export const isClosed = (t: Pick<Task, "status">) => t.status === "done" || t.status === "wont_do";

// The Kanban column a task shows in. Ticking a card finishes or reopens the
// task without moving it, so the status decides the Done column: a finished
// task is always there, and a reopened one that was left there goes back to
// the first column.
export const columnOf = (t: Pick<Task, "status" | "board_column">) => (isClosed(t) ? 3 : (t.board_column ?? 0) === 3 ? 0 : t.board_column ?? 0);

export const isWontDo = (t: Pick<Task, "status">) => t.status === "wont_do";
