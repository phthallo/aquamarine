// When a suggestion is shown, and when it is applied without asking, from
// how likely it is to be wanted (p), what accepting it is worth and what
// interrupting or undoing costs. Pure functions; the counts are kept by the
// caller.

// "file": where the capture chat files a journal entry besides the daily
// note. The note editor never suggests it.
export type PolicyKind = "link" | "task" | "event" | "note" | "person" | "file";
export const POLICY_KINDS: PolicyKind[] = ["link", "task", "event", "note", "person", "file"];

// The person's choice per kind in Settings; it always wins over the numbers.
// "ask" shows like "suggest", and one left unanswered when the note closes
// waits in Needs you on this device.
export type Autonomy = "off" | "suggest" | "ask" | "auto";
export const AUTONOMIES: Autonomy[] = ["off", "suggest", "ask", "auto"];

// "settle": the line or sentence is finished, the person paused, or the
// match is away from the caret. "typing": the caret is still after the
// match in an unfinished sentence.
export type Moment = "settle" | "typing";

// How many of a kind's decisions count, so old ones stop counting. The
// server's `RECENT` is the same number.
export const RECENT = 30;

// Accepted and skipped among the last RECENT suggestions of one kind, and
// those in order (`last`, oldest first, true for accepted). `streak`:
// accepted since the last skip, however long ago. `accepted_at`: the last
// time one was. `dismissed_at`: when the last 5 dismissed were.
export interface Counts { accepted: number; skipped: number; streak?: number; last?: boolean[]; accepted_at?: string | null; dismissed_at?: string[] }

const GAIN: Record<PolicyKind, number> = { link: 1, note: 1.1, person: 1.1, task: 1.3, event: 1.3, file: 1 };
// Rises link < note < person < task < event: a wrong event lands on the
// calendar and may notify, a wrong link is one keystroke to remove.
const UNDO_COST: Record<PolicyKind, number> = { link: 0.3, file: 0.4, note: 0.6, person: 0.9, task: 1.2, event: 1.6 };
const INTERRUPT_COST: Record<Moment, number> = { settle: 0.25, typing: 0.55 };
// How many decisions the model's own p counts as when the counts adjust it.
const PRIOR_WEIGHT = 10;

export function gain(kind: PolicyKind) { return GAIN[kind]; }
export function undoCost(kind: PolicyKind) { return UNDO_COST[kind]; }
export function interruptCost(moment: Moment) { return INTERRUPT_COST[moment]; }

// p moved toward this kind's accept rate: the mean of a Beta prior worth
// PRIOR_WEIGHT decisions centred on p, updated with the counts.
export function calibrate(p: number, counts: Counts | undefined) {
  const clamped = Math.min(1, Math.max(0, p));
  if (!counts) return clamped;
  const a = Math.max(0, counts.accepted);
  const s = Math.max(0, counts.skipped);
  return (clamped * PRIOR_WEIGHT + a) / (PRIOR_WEIGHT + a + s);
}

export type Decision = "hide" | "show" | "auto";

// A new person is added without asking only when at least this likely:
// a stray entry in People outlives the note it came from.
export const AUTO_PERSON_AT = 0.85;

// Below this note-context score a task or event is not suggested at all.
export const QUIET_BELOW = 0.5;

// At or above this, skips don't hide a suggestion on a finished line. The
// device shows its own matches from 0.6; the server sends from 0.35.
const CLEAR_AT = 0.5;

// `context` is how likely the line's tasks and events are the writer's own
// (see note_context.ts); below 1 nothing is applied without asking. The
// counts decide what is applied without asking and what shows mid-sentence;
// at a settle point they hide only guesses below CLEAR_AT.
export function decide(input: { kind: PolicyKind; p: number; autonomy: Autonomy; moment: Moment; counts?: Counts | undefined; context?: number }): Decision {
  if (input.autonomy === "off") return "hide";
  const context = input.context ?? 1;
  const planned = input.kind === "task" || input.kind === "event";
  if (planned && context < QUIET_BELOW) return "hide";
  const own = planned ? input.p * context : input.p;
  const p = calibrate(own, input.counts);
  if (input.autonomy === "auto" && context >= 1 && p * gain(input.kind) > (1 - p) * undoCost(input.kind) && (input.kind !== "person" || p >= AUTO_PERSON_AT)) return "auto";
  const shown = input.moment === "settle" && own >= CLEAR_AT ? Math.max(p, own) : p;
  return shown * gain(input.kind) > interruptCost(input.moment) ? "show" : "hide";
}

// Whether a paste offer (editor/paste_offers.tsx) shows in the row under
// the paste. The paste is finished, so the moment is "settle". An offer is
// applied only when picked, so "auto" shows it like "suggest"; "off" hides
// it. A link card counts as "link".
export function offerAfterPaste(kind: PolicyKind, p: number, autonomy: Autonomy, counts?: Counts): boolean {
  return decide({ kind, p, autonomy, moment: "settle", counts }) !== "hide";
}

// Whether linking the words to an existing record (likely the same thing
// with probability `same`) is worth more than making a new `kind` record
// (wanted with probability `p`). A new record that turns out to be a
// duplicate has to be undone; a wrong link is cheap to take back.
export function linkWins(kind: PolicyKind, p: number, same: number) {
  const create = p * (1 - same) * gain(kind) - same * undoCost(kind);
  const link = same * gain("link") - (1 - same) * undoCost("link");
  return link > create;
}
