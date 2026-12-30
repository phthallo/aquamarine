// The offer to turn a kind of suggestion off: on the line that a dismissal
// leaves, after 5 dismissals of the kind in 14 days with none accepted, and not
// again for 60 days. The kinds are those with a switch in Settings › Models and
// tools, under their names there.
import type { Store } from "./store";
import type { PolicyKind } from "./suggest_policy";
import { mistakeChecksOn, saveAutonomy, saveMistakeChecks, savedAutonomy, suggestionCounts } from "./suggest_setting";

export type SwitchedKind = PolicyKind | "check";
export const KIND_LABEL: Record<PolicyKind, string> = { link: "Links", task: "Tasks", event: "Events", note: "Notes", person: "People", file: "Filing journal entries" };
export const CHECKS_LABEL = "Point out mistakes";

const DAY = 86_400_000;
const DISMISSALS = 5;
const nameOf = (kind: SwitchedKind) => (kind === "check" ? CHECKS_LABEL : KIND_LABEL[kind]);
const isOn = (store: Store, kind: SwitchedKind) => (kind === "check" ? mistakeChecksOn(store) : savedAutonomy(store)[kind] !== "off");

export interface OffOffer { kind: SwitchedKind; label: string }

// The offer for the first of `kinds` that is due, which counts as shown.
// `uncounted`: the kinds of dismissals that are not counted yet.
export function offerOff(store: Store, kinds: SwitchedKind[], uncounted: SwitchedKind[] = []): OffOffer | null {
  const now = Date.now();
  const offered = (store.preferences.suggest_off_offered ?? {}) as Partial<Record<SwitchedKind, string>>;
  const kind = [...new Set(kinds)].find((k) => {
    const counts = suggestionCounts(store)[k];
    const since = (at: string | null | undefined, days: number) => !!at && now - Date.parse(at) < days * DAY;
    const recent = (counts?.dismissed_at ?? []).filter((at) => since(at, 14)).length + uncounted.filter((u) => u === k).length;
    return recent >= DISMISSALS && !since(counts?.accepted_at, 14) && !since(offered[k], 60) && isOn(store, k);
  });
  if (!kind) return null;
  void store.updatePreferences({ suggest_off_offered: { ...offered, [kind]: new Date(now).toISOString() } });
  return { kind, label: `Turn off ${nameOf(kind)}` };
}

// Turns the kind off. Answers what to say, and the undo.
export function turnOff(store: Store, kind: SwitchedKind): { text: string; undo: () => void } {
  const text = `${nameOf(kind)} turned off`;
  if (kind === "check") {
    saveMistakeChecks(store, false);
    return { text, undo: () => saveMistakeChecks(store, true) };
  }
  const was = savedAutonomy(store)[kind];
  saveAutonomy(store, kind, "off");
  return { text, undo: () => saveAutonomy(store, kind, was) };
}
