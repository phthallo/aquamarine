// How a linked record shows wherever the app draws one: its icon, its name,
// whether it can be read, and what opening it does. The Links graph, the
// reference chips in notes and canvas cards all draw records from here.
import { createResource, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { LucideProps } from "lucide-solid";
import type { Store } from "../store";
import type { Nav } from "../screens/shell";
import { coreIcon, parseCoreRef, referencePill, savedPill, type Pill } from "../links";
import { hostFor } from "../extensions/hosts";
import { EXTENSION_ICONS, iconElement } from "../extensions/icons";
import { openRecord } from "../screens/open_reference";
import { useStore } from "../solid";

// "<extension>/<record id>" split at its first slash.
function parts(ref: string): [string, string] {
  const slash = ref.indexOf("/");
  return [ref.slice(0, slash), ref.slice(slash + 1)];
}

const named = (name: string | null | undefined) => (name && Object.hasOwn(EXTENSION_ICONS, name) ? EXTENSION_ICONS[name] : null);

// The icon of the record `ref`: its kind's for a note, task, event, project
// or routine, else the one its extension's reference claim names.
export function recordIcon(store: Store, ref: string, label: string): Component<LucideProps> | null {
  const [extensionId, recordId] = parts(ref);
  if (parseCoreRef(ref)) return named(savedPill(store, extensionId, recordId, label).icon);
  return named(hostFor(store)?.referenceFor(extensionId, label)?.icon);
}

// Writes a pill into a chip drawn outside Solid, as the note editors'
// reference chips are: the record's icon and name when its claim has an
// icon, else the label as saved, prefix and all. Null shows that the record
// cannot be read (deleted, or its extension is off): the saved label stays,
// muted, since the note's own text already holds it.
export function fillPill(el: HTMLElement, pill: Pill | null, saved: string) {
  el.classList.toggle("missing", pill == null);
  el.title = pill == null ? `${saved} cannot be read right now` : "";
  const icon = pill && iconElement(pill.icon);
  if (icon) el.replaceChildren(icon, pill!.text);
  else el.textContent = pill?.text ?? saved;
}

// Draws the icons of the task links in `root` again where the task was
// completed or reopened since, as the note editor draws a link only once.
export function refreshTaskIcons(root: HTMLElement, pillOf: (href: string, saved: string) => Pill) {
  for (const el of root.querySelectorAll<HTMLElement>('a.ref[data-ref^="aquamarine/task-"]')) {
    const was = el.querySelector(".ref-icon");
    const icon = was && iconElement(pillOf(`aquamarine:${el.dataset.ref}`, el.dataset.label ?? "").icon);
    if (icon && icon.innerHTML !== was.innerHTML) was.replaceWith(icon);
  }
}

// A linked record as a chip that opens it: the saved name at once, then the
// record's current name, or the missing style when it cannot be read.
// `record` is "<extension>/<record id>"; Solid keeps `ref` for elements.
export function RecordCard(props: { store: Store; nav: Pick<Nav, "go">; record: string; label: string; class?: string | undefined; onOpen?: (() => void) | undefined }) {
  const first = () => { const [e, r] = parts(props.record); return savedPill(props.store, e, r, props.label); };
  const [live] = createResource(() => [props.record, props.label] as const, ([ref, label]) => {
    const [e, r] = parts(ref);
    return referencePill(props.store, e, r, label).catch(() => null);
  });
  const store = useStore(props.store);
  const icon = () => { const core = parseCoreRef(props.record); return core ? coreIcon(store(), core.kind, core.id) : pill()?.icon; };
  const pill = (): Pill | null => (live.state === "ready" ? live() ?? null : first());
  return (
    <a href="#" class={`ref record-card${pill() ? "" : " missing"}${props.class ? ` ${props.class}` : ""}`} data-ref={props.record}
      title={pill() ? undefined : `${props.label} cannot be read right now`}
      onClick={(e) => {
        e.preventDefault();
        const [extensionId, recordId] = parts(props.record);
        openRecord(props.store, props.nav, extensionId, recordId, props.label);
        props.onOpen?.();
      }}>
      <Show when={pill() && named(icon())}>{(icon) => <span class="ref-icon"><Dynamic component={icon()} size={16} aria-hidden="true" /></span>}</Show>
      {pill()?.text ?? props.label}
    </a>
  );
}
