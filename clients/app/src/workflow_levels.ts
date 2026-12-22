// A workflow's level (routes/workflow_levels.rs): how much its runs do
// without the member.
import type { Api } from "./api";
import { fmtDayMonth, localDay, parseTime } from "./format";
import { undoNote } from "./notify";
import type { Workflow } from "./types";
import { dayOf } from "./zone";

export type Level = "off" | "suggest" | "ask" | "auto";

export const LEVELS: [Level, string][] = [["off", "Off"], ["suggest", "Suggest"], ["ask", "Ask"], ["auto", "Auto"]];

export const levelName = (level: Level) => LEVELS.find(([l]) => l === level)?.[1] ?? level;

const HINTS: Record<Level, string> = {
  off: "Doesn't run.",
  suggest: "Its changes wait as suggestions where they apply.",
  ask: "Its changes wait in Needs you.",
  auto: "Saves its changes, each with Undo. An Undo moves it back to Ask."
};
export const levelHint = (level: Level) => HINTS[level];

// "Auto since 21 Dec", in the workspace's date format and zone.
export function autoSinceText(w: Pick<Workflow, "level" | "auto_since">, tz?: string) {
  const at = w.level === "auto" ? parseTime(w.auto_since) : null;
  return at ? `Auto since ${fmtDayMonth(localDay(dayOf(at, tz)))}` : null;
}

// Moves one workflow to `level`, with Undo. `saved` gets each answer.
export async function setLevel(api: Api, w: { id: string; name: string; level: Level }, level: Level, saved: (w: Workflow) => void = () => {}) {
  saved(await api.updateWorkflow(w.id, { level }));
  undoNote(`${w.name} set to ${levelName(level)}`, async () => saved(await api.updateWorkflow(w.id, { level: w.level })));
}
