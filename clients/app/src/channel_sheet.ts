// The sheet of an agent's question or plan in a channel (docs/behaviour/ai/channels.md).
// What the member presses stays on this device, beside what is typed in Channels,
// until the one press that answers the question sends it. Loaded with the first one.
import { untrack } from "solid-js";
import { fits, pressed, type Held } from "./answer_sheet";
import type { Channels, Question } from "./channels";
import type { AnswerSheet, SheetPicks } from "./types";

// `of`: the version of the sheet that `last` is of. The day comes first, by which
// channels.ts drops it.
type Kept = Pick<AnswerSheet, "picks" | "last"> & { of: number };

// As it is now: with the picks that still fit, as the agent can send another one.
export function sheetOf(channels: Channels, q: Question): AnswerSheet {
  const sheet = q.sheet!, text = channels.picked(q)[0]();
  let kept: Kept | undefined;
  try { kept = JSON.parse(text.slice(24)) as Kept; } catch { /* none yet */ }
  if (!kept) return sheet;
  const picks = Object.fromEntries(Object.entries(kept.picks ?? {}).filter(([part, pick]) => pick && fits(sheet, part, pick.value))) as SheetPicks;
  return { ...sheet, picks, ...(kept.of === sheet.v && kept.last && { last: kept.last }) };
}

export const picks = (channels: Channels, q: Question) => untrack(() => Object.fromEntries(Object.entries(sheetOf(channels, q).picks ?? {}).map(([part, pick]) => [part, pick!.value])));

// `question`: as it is known now.
export const heldSheet = (channels: Channels, question: () => Question) => ({
  id: untrack(question).id,
  sheet: () => sheetOf(channels, question()),
  pressed: (press) => {
    const q = untrack(question), now = untrack(() => sheetOf(channels, q));
    // A press counts as newer also when the clock went back.
    const at = "part" in press ? Math.max(Date.now(), (now.picks?.[press.part]?.at ?? 0) + 1) : Date.now();
    const { picks = null, last } = pressed(now, press, at);
    channels.picked(q)[1](new Date(q.at).toISOString() + JSON.stringify({ picks, ...(last && { last }), of: q.sheet!.v } satisfies Kept));
  }
}) as Held;
