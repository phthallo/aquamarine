// What came of a run, in the same words wherever a run is listed.
import { sentText } from "./ai_session";

export interface RunFacts {
  status: "running" | "done" | "failed" | "stopped";
  // The server starts a failed run again by itself.
  retrying?: boolean | undefined;
  // It ended with a question that is in Needs you.
  asks?: boolean | undefined;
  // Its changes by what became of them, without the notifications it sent.
  // `saving` are those of `made` that a device has yet to save.
  proposed: number;
  failed: number;
  made: number;
  saving: number;
  undone: number;
  dismissed: number;
  sent: number;
}

export interface RunResult {
  text: string;
  tone?: "quiet" | "review" | "failed";
  // What else came of it, where there is room to say so.
  also?: string | undefined;
}

export const changes = (n: number) => `${n} change${n === 1 ? "" : "s"}`;

// An error that more text follows: "No model key. 2 to review".
export const asSentence = (error: string) => (/[.!?…]$/.test(error) ? error : `${error}.`);

// The first of these that applies.
export function runResult(run: RunFacts): RunResult {
  const review = run.proposed ? `${run.proposed} to review` : undefined;
  const failed = run.failed ? `${run.failed} failed` : undefined;
  const open = [review, failed].filter(Boolean).join(", ");
  const sent = run.sent ? sentText(run.sent) : undefined;
  if (run.status === "running") return { text: "Running" };
  if (run.status === "failed" && run.retrying) return { text: "Retries in 5 min", tone: "review" };
  if (run.status === "failed") return { text: "Failed", tone: "failed", also: review };
  if (run.asks) return { text: "Needs an answer", tone: "review", also: open || undefined };
  if (review) return { text: open, tone: "review" };
  if (failed) return { text: run.made ? `${changes(run.made)}, ${failed}` : failed, tone: "failed", also: run.status === "stopped" ? "Stopped" : run.saving ? "Waiting for a device" : undefined };
  if (run.status === "stopped") return { text: "Stopped", also: run.made ? undefined : sent };
  if (run.saving) return { text: "Waiting for a device" };
  if (run.made) return { text: changes(run.made) };
  if (run.dismissed) return { text: "Dismissed", tone: "quiet" };
  if (run.undone) return { text: "Undone", tone: "quiet" };
  if (sent) return { text: "Notified you" };
  return { text: "No changes", tone: "quiet" };
}
