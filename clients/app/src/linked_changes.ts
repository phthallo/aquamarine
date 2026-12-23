// How the changes of one set hang together: which use what another makes,
// and which are two halves of one.
import { createContext } from "solid-js";
import { itemLabel, madeIdsUsed } from "./ai_session";
import type { AiAction } from "./types";

// Moving one time of a repeating event is two changes that don't name each
// other: the series skips that day, and a new event takes its place. One
// without the other loses that time or doubles it.
function halves(series: AiAction, moved: AiAction): boolean {
  const { id, excluded_dates: skipped } = series.arguments;
  const { series_id: of, original_date: day } = moved.arguments;
  return series.tool === "events_update" && moved.tool === "events_create" && !!of && of === id && Array.isArray(skipped) && skipped.includes(day);
}
const oneMove = (a: AiAction, b: AiAction) => halves(a, b) || halves(b, a);

// The ids of the changes in `actions` that use what `id` makes, however
// far down, or with `up`, the ones `id` uses. The halves of a move use each
// other, unless `moves` is false.
export function linked(actions: AiAction[], id: string, up = false, moves = true): Set<string> {
  const uses = new Map(actions.map((a) => [a.id, [...madeIdsUsed(a), ...(moves ? actions.filter((b) => oneMove(a, b)).map((b) => b.id) : [])]]));
  const found = new Set<string>();
  const visit = (at: string) => {
    const next = up ? uses.get(at) ?? [] : actions.filter((a) => uses.get(a.id)?.includes(at)).map((a) => a.id);
    for (const other of next) {
      if (found.has(other) || other === id) continue;
      found.add(other);
      visit(other);
    }
  };
  visit(id);
  return found;
}

// The ids of `ids` and of every change that uses what one of them makes.
export const withUsers = (actions: AiAction[], ids: string[]): Set<string> => new Set(ids.flatMap((id) => [id, ...linked(actions, id)]));

// For each change whose own time has not passed, but which uses one of
// `past`: the line on its row that says so.
export function usesTexts(actions: AiAction[], past: AiAction[]): Map<string, string> {
  const own = new Set(past.map((a) => a.id));
  const texts = new Map<string, string>();
  for (const event of past) {
    const users = linked(actions, event.id), using = linked(actions, event.id, false, false);
    for (const a of actions) {
      if (users.has(a.id) && !own.has(a.id) && !texts.has(a.id)) texts.set(a.id, `${using.has(a.id) ? "Uses" : "Goes with"} ${itemLabel(event)}`);
    }
  }
  return texts;
}

// The `usesTexts` of the set that a row is in.
export const UsesPassed = createContext<() => Map<string, string>>(() => new Map());

// What accepting leaves out: `past`, events whose time has passed, and
// `users`, the changes that use them. Up to two are named.
export function leftOutText(past: AiAction[], users: AiAction[]): string {
  if (past.length + users.length < 3) {
    const names = past.map(itemLabel);
    // The halves of a move have the same name.
    const others = users.map(itemLabel).filter((name) => !names.includes(name));
    return `Leaves out ${[...names.map((name) => `${name} (passed)`), ...others].join(" and ")}.`;
  }
  const using = users.length ? ` and ${users.length} ${users.length === 1 ? "change that uses" : "changes that use"} ${past.length === 1 ? "it" : "them"}` : "";
  return `Leaves out ${past.length} past ${past.length === 1 ? "event" : "events"}${using}.`;
}

// Said when every change left has passed or uses one of `past`.
export const passedText = (past: AiAction[]): string =>
  past.length > 2 ? `${past.length} events have passed.` : `${past.map(itemLabel).join(" and ")} ${past.length === 1 ? "has" : "have"} passed.`;
