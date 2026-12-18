import { createSignal } from "solid-js";

// A record an action applies to, by its kind and id ("task", "a1").
export interface RecordRef {
  kind: string;
  id: string;
}

// The records the next action applies to. A right-click selects the one
// record under it; a list with multi-select holds several.
export interface Selection {
  refs(): RecordRef[];
  has(ref: RecordRef): boolean;
  set(refs: RecordRef[]): void;
  toggle(ref: RecordRef): void;
  clear(): void;
}

const keyOf = (ref: RecordRef) => `${ref.kind}:${ref.id}`;

export function createSelection(initial: RecordRef[] = []): Selection {
  const byKey = (refs: RecordRef[]) => new Map(refs.map((r) => [keyOf(r), r]));
  const [chosen, setChosen] = createSignal(byKey(initial));
  return {
    refs: () => [...chosen().values()],
    has: (ref) => chosen().has(keyOf(ref)),
    set: (refs) => setChosen(byKey(refs)),
    toggle(ref) {
      const next = new Map(chosen());
      if (!next.delete(keyOf(ref))) next.set(keyOf(ref), ref);
      setChosen(next);
    },
    clear: () => setChosen(new Map())
  };
}
