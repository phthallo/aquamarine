// What came of a run, in the same words wherever a run is listed.
import { sentText } from "./ai_session";
import { runSets } from "./needs";
import type { Store } from "./store";
import type { AiAction, AiRun, FailureCause, RunFailure } from "./types";

const MODELS = { label: "Models", href: "#/settings/models-and-tools/models" };
const LIMITS = { label: "Models and tools", href: "#/settings/models-and-tools" };
const SERVERS = { label: "MCP servers", href: "#/settings/models-and-tools/mcp-servers" };
const USE_AI = { label: "Behaviour", href: "#/settings/behaviour" };

// Causes that the same request meets again: the page that fixes each, or none.
const FIXES: Partial<Record<FailureCause, { label: string; href: string } | null>> = {
  key: MODELS, model: MODELS, balance: MODELS, limit: LIMITS, ai_off: USE_AI, access: null, gone: null, too_long: null, refused: null,
  sign_in: SERVERS, service: SERVERS, step: null, unable: null
};
// The server's refusal of an ask or an add that needs a setting first ("Add an
// AI provider in Settings > Models and tools first."), as its words without the
// page's name and that page. Only the sentence tells, as older servers send no more.
export function settingFirst(error: string) {
  const [, words, page] = /^([^.]+) in Settings > (Models and tools|Behaviour) first\.$/.exec(error) ?? [];
  const fix = page && (page === USE_AI.label ? USE_AI : MODELS);
  return fix ? { text: `${words} first.`, label: `Settings, ${fix.label}`, href: fix.href } : null;
}
// Whether the run fails again until its workflow is changed.
export const needsEdit = (run: { failure?: RunFailure | null }) => run.failure?.cause === "step" || run.failure?.cause === "unable";
// `workflow`: the id of the run's workflow, where it can be opened.
export const fixOf = (run: { failure?: RunFailure | null }, workflow?: string) => {
  const { cause, service } = run.failure ?? {};
  if (workflow && needsEdit(run)) return { label: "Edit workflow", href: `#/workflows?workflow=${workflow}&edit=1` };
  if (service && (cause === "sign_in" || cause === "service")) return { label: cause === "service" ? "Integrations" : "Reconnect", href: `#/settings/integrations/${service}` };
  return cause && FIXES[cause];
};
// An error that stands beside a link to the page in Settings that it names.
export const withoutPage = (error: string) => error.replace(/ in Settings (?:> (?:Models and tools|Behaviour)|› Integrations › [^.]+)(?=[.,])/, "");

// Whether "Try again" is offered for a run: it failed on something that can
// pass, and a new run would not make changes a second time that are in place
// or may be at a service that didn't confirm them, or that a device is about
// to save, by it or by another try of it. The
// server refuses the same ones (`may_repeat`). `actions` are its latest. It
// stands beside the link to a service, for after the sign-in, and in a `chat`
// beside the Models link too, because the message would have to be typed again.
export const mayRetry = (run: AiRun, actions: AiAction[], chat = false) =>
  run.status === "failed" && !run.retrying && !run.tried_again
  && (fixOf(run) === undefined || run.failure?.cause === "sign_in" || run.failure?.cause === "service" || (chat && fixOf(run) === MODELS))
  && !actions.some((a) => a.status === "applied" || a.unconfirmed_at || (a.status === "proposed" && a.auto_apply));

// A run's error without the outputs of the steps before the one that stopped,
// and its cause in one line (`workflow_steps::cause`).
export const withoutOutputs = (error: string) => /(?:^|\n)(Step \d+ stopped: .*)$/.exec(error.trim())?.[1] ?? error;
export const causeOf = (error: string) => withoutOutputs(error).trim().split("\n")[0]!.trim();

export interface RunFacts {
  status: "running" | "done" | "failed" | "stopped";
  // The server starts a failed run again by itself.
  retrying?: boolean | undefined;
  // It ended with a question that is in Needs you.
  asks?: boolean | undefined;
  // Its changes by what became of them, without the notifications it sent.
  // `saving` are those of `made` that a device has yet to save.
  proposed: number;
  // Those of `proposed` have a card in Needs you.
  inNeeds?: boolean | undefined;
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
export const asSentence = (error: string) => (/[.!?…]”?$/.test(error) ? error : `${error}.`);

export const NO_CHANGES = "No changes";
// In place of a count, where the changes are decided on a card there.
export const IN_NEEDS = "In Needs you";

// The first of these that applies.
export function runResult(run: RunFacts): RunResult {
  const review = run.proposed ? (run.inNeeds ? IN_NEEDS : `${run.proposed} to review`) : undefined;
  const failed = run.failed ? `${run.failed} failed` : undefined;
  const open = [review, failed].filter(Boolean).join(", ");
  const sent = run.sent ? sentText(run.sent) : undefined;
  if (run.status === "running") return { text: "Running" };
  if (run.status === "failed" && run.retrying) return { text: "Tries again in 5 min", tone: "review" };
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
  return { text: NO_CHANGES, tone: "quiet" };
}

// How a run stands, in a few words, and whether it waits for the member (`open`,
// so its row starts open). `text` is the `result` with what else came of the run (`also`).
export function runState(store: Store, r: AiRun): { text: string; result: string; also?: string | undefined; tone?: "warn" | "error"; open: boolean } {
  const latest = r.actions.map((a) => store.ai.latest(a));
  const count = (wanted: (a: AiAction) => boolean) => latest.filter(wanted).length;
  const saved = (a: AiAction) => a.status === "applied" || (a.status === "proposed" && !!a.auto_apply);
  const told = (a: AiAction) => a.tool === "notify_me";
  const proposed = count((a) => a.status === "proposed" && !a.auto_apply);
  const { text, tone, also } = runResult({
    status: r.status === "cancelled" ? "stopped" : r.status,
    retrying: r.retrying,
    asks: r.asks,
    proposed,
    inNeeds: proposed > 0 && runSets(store, r).length > 0,
    failed: count((a) => a.status === "failed"),
    made: count((a) => saved(a) && !told(a)),
    saving: count((a) => a.status === "proposed" && saved(a) && !told(a)),
    undone: count((a) => a.status === "undone"),
    dismissed: count((a) => a.status === "rejected"),
    sent: count((a) => saved(a) && told(a))
  });
  const more = also && also.charAt(0).toLowerCase() + also.slice(1);
  return {
    text: more ? `${text}, ${more}` : text,
    result: text,
    also: more,
    open: proposed > 0 || !!r.asks,
    ...(tone === "review" ? { tone: "warn" } : tone === "failed" && { tone: "error" })
  };
}
