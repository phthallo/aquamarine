// What a member typed in a form whose screen they left before saving. It is
// kept in memory until the form is saved, cancelled or discarded, and the
// screen puts it back when that record's form opens again. A reload or a
// sign-out drops it.
import { COPY_FORGOTTEN, type CopyForgotten, type Store } from "./store";

export interface KeptEdits<T> {
  get(record: string): T | undefined;
  // null drops them.
  set(record: string, edits: T | null): void;
  // The records with kept edits, the one edited last first.
  records(): string[];
}

const stores = new WeakMap<Store, Map<string, Map<string, unknown>>>();

function keptIn(store: Store) {
  let kept = stores.get(store);
  if (!kept) {
    const forms = kept = new Map<string, Map<string, unknown>>();
    stores.set(store, forms);
    store.addEventListener(COPY_FORGOTTEN, (e) => {
      const gone = (e as CustomEvent<CopyForgotten>).detail;
      if (!gone) return forms.clear();
      for (const key of [...forms.keys()]) if (key.startsWith(`${gone.server}|${gone.account}|`)) forms.delete(key);
    });
  }
  return kept;
}

// `form` names the kind of form. Edits are kept for one person in one workspace.
export type KeptForm = "workflow" | "agent" | "record";
export function keptEdits<T>(store: Store, form: KeptForm): KeptEdits<T> {
  const kept = keptIn(store);
  const workspace = `${store.server}|${store.accountId}|`;
  const key = () => `${workspace}${store.personId()}|${form}`;
  return {
    get: (record) => kept.get(key())?.get(record) as T | undefined,
    set(record, edits) {
      const records = kept.get(key()) ?? new Map<string, unknown>();
      if (edits === null) {
        records.delete(record);
        if (!records.size) kept.delete(key());
        return;
      }
      // A form that opens again with its edits was not edited again.
      if (JSON.stringify(records.get(record)) === JSON.stringify(edits)) return;
      records.delete(record);
      records.set(record, edits);
      kept.delete(key());
      kept.set(key(), records);
    },
    records: () => [...(kept.get(key())?.keys() ?? [])].reverse()
  };
}

// The kind of form edited last among those with kept edits.
export function lastKeptForm(store: Store): KeptForm | undefined {
  const mine = `${store.server}|${store.accountId}|${store.personId()}|`;
  return [...keptIn(store).keys()].filter((key) => key.startsWith(mine)).at(-1)?.slice(mine.length) as KeptForm | undefined;
}
