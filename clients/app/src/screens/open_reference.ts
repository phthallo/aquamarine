import type { Store } from "../store";
import type { CalendarEvent, SearchRecord } from "../types";
import type { Nav } from "./shell";
import { hostFor } from "../extensions/hosts";
import { viewRoute } from "./routes";
import { attempt, notice } from "../notify";
import { parseCoreRef, type CoreKind } from "../links";

// The editors are loaded when used: they import this file themselves.
function openCore(store: Store, nav: Pick<Nav, "go">, kind: CoreKind, id: string) {
  if (kind === "note") return nav.go(`page/${id}`);
  if (kind === "project") return nav.go(`project/${id}`);
  if (kind === "routine") return nav.go(`routines/${id}`);
  return attempt(async () => {
    if (kind === "task") return void (await import("./task_editor")).taskEditor(store, { id });
    const event = store.cachedEvents().find((e) => e.id === id) ?? await store.api.event(id);
    return void (await import("./calendar")).eventEditor(store, { event });
  });
}

// Opens an extension's record in the view its reference claim names: the
// claim whose prefix starts `label`, else the extension's first.
export function openRecord(store: Store, nav: Pick<Nav, "go">, extensionId: string, recordId: string, label = "") {
  const core = parseCoreRef(`${extensionId}/${recordId}`);
  if (core) return openCore(store, nav, core.kind, core.id);
  const host = hostFor(store);
  const claim = host?.referenceFor(extensionId, label);
  if (claim) return nav.go(viewRoute(extensionId, claim.view, recordId));
  const name = host?.states().find((s) => s.id === extensionId)?.manifest.name;
  notice({ text: name ? `Turn on ${name} under Settings, Extensions to open this.` : `This links to the ${extensionId} extension, which is not installed.` });
}

// A record Search found, in the view its manifest reference names.
export function openFoundRecord(store: Store, nav: Pick<Nav, "go">, rec: SearchRecord) {
  if (rec.note) return nav.go(`page/${rec.note.id}`);
  if (rec.view) return nav.go(viewRoute(rec.extension_id, rec.view, rec.id));
  openRecord(store, nav, rec.extension_id, rec.id);
}

// An event opens its record when an extension owns it, else its editor.
export function openEvent(store: Store, nav: Pick<Nav, "go">, e: CalendarEvent) {
  if (e.extension_id && e.record_id) return openRecord(store, nav, e.extension_id, e.record_id);
  return attempt(async () => {
    if (await (await import("./calendar")).eventEditor(store, { event: e })) store.refresh();
  });
}
