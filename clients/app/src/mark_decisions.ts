import type { Store } from "./store";
import { notice, noticePartly } from "./notify";
import type { AiAction } from "./types";

// Deciding changes that agents made or propose, for the marks of a note
// (screens/note_marks.tsx) and the line above it (screens/note_agent.tsx).

// BATCH_LIMIT in routes/ai/actions.rs.
const BATCH = 100;
export const FAILED = "That didn't work. Try again.";

export interface Decided {
  // The changes as they are now, and how many were decided.
  now: AiAction[];
  done: number;
  // The server answered at least once.
  answered: boolean;
  error: string | null;
  // What a request failed with.
  failure?: unknown;
}

export async function decideChanges(store: Store, ids: string[], decision: "accept" | "skip" | "undo", onDone?: (id: string) => void): Promise<Decided> {
  const out: Decided = { now: [], done: 0, answered: false, error: null };
  try {
    for (let i = 0; i < ids.length; i += BATCH) {
      const { results } = await store.api.post<{ results: { id: string; status: number; error?: string; action?: AiAction }[] }>("/ai/actions/batch", {
        ids: ids.slice(i, i + BATCH), decision, together: decision === "undo"
      });
      out.answered = true;
      out.now.push(...results.flatMap((r) => r.action ?? []));
      const failed = results.filter((r) => r.status >= 400);
      out.done += results.length - failed.length;
      for (const r of results) if (r.status < 400) onDone?.(r.id);
      if (failed.length) out.error ??= failed[0].error || FAILED;
    }
  } catch (e) {
    out.failure = e;
    out.error = (e as Error).message || FAILED;
  }
  return out;
}

// Says what came of undoing `count` changes, or of another decision, in `said`.
export function tellDecided({ now, done, error }: Decided, count: number, said?: string) {
  if (error != null) notice({ kind: "failed", text: count > 1 && done ? `${done} of ${count} changes undone. ${error}` : error });
  else if (!noticePartly(now)) notice({ text: said ?? (count === 1 ? "Undone" : `Undid ${count} changes`) });
}
