// What a collection made without an extension calls its records and fields,
// for the changes that an agent suggests to them.
import { createSignal } from "solid-js";
import type { Store } from "./store";
import type { AiAction } from "./types";
import { hostFor } from "./extensions/hosts";
import { keptOwn } from "./extensions/kept_views";
import type { OwnCollection } from "./extensions/own";

const TOOL = /^own_([0-9a-f]+)_/;
export const isOwnTool = (action: AiAction) => !action.remote && TOOL.test(action.tool);

// The collection whose record a change is about, as this device last had it.
export function ownOf(store: Store | undefined, action: AiAction): OwnCollection | undefined {
  if (!store || !isOwnTool(action)) return undefined;
  const id = `own-${action.tool.match(TOOL)![1]}`;
  const own = keptOwn(store).find((c) => c?.id === id);
  return own?.singular && own.schema?.properties && Array.isArray(own.order) ? own as OwnCollection : undefined;
}

export function ownLabel(own: OwnCollection | undefined, key: string): string | undefined {
  const title = own?.schema.properties[key]?.title;
  return typeof title === "string" && title ? title : undefined;
}

const PERSON = "people/";
const NAMES = new WeakMap<Store, (ref: string) => string>();

// The name of a person that a field links to: "" until it is read, which
// redraws what shows it. Undefined for any other value.
export function ownPerson(store: Store, value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith(PERSON)) return undefined;
  if (!NAMES.has(store)) NAMES.set(store, namesOf(store));
  return NAMES.get(store)!(value);
}

function namesOf(store: Store) {
  const [names, setNames] = createSignal(new Map<string, string>());
  const waiting = new Set<string>();
  let asked = new Set<string>();
  let version = store.extensionRecordsVersion;
  const read = () => {
    const host = hostFor(store);
    // People starts after the first screen.
    if (!waiting.size || !host || host.arriving("people")) return;
    const refs = [...waiting];
    waiting.clear();
    void import("./views/generic/sources").then((m) => m.personNames(store, refs))
      .then((found) => setNames((now) => new Map([...now, ...found])), () => refs.forEach((ref) => asked.delete(ref)));
  };
  store.addEventListener("change", read);
  return (ref: string) => {
    if (version !== store.extensionRecordsVersion) {
      version = store.extensionRecordsVersion;
      asked = new Set();
    }
    if (!asked.has(ref)) {
      asked.add(ref);
      waiting.add(ref);
      queueMicrotask(read);
    }
    return names().get(ref) ?? "";
  };
}
