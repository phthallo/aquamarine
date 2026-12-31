import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { X } from "lucide-solid";
import { ReadingChips, type ReadingChip } from "~/ui/reading-chips";
import { IconButton } from "~/ui/icon-button";
import { anchor, rectAnchor } from "~/ui/anchored";
import { COARSE } from "~/ui/responsive";
import type { Store } from "../store";
import type { SuggestSource } from "../screens/note_suggestions";
import { addedEvent, attempt, deleteMade, errorText, madeTask, notice, Partly } from "../notify";
import { wasmReady } from "../wasm";
import { readContext, readingsWhole } from "../quick_parse";
import { asParsed, eventAttrs, taskAttrs } from "../composer_readings";
import { offerAfterPaste, type PolicyKind } from "../suggest_policy";
import { notesSealed } from "../suggest_setting";
import { isDaily } from "../link_graph";
import { coreRef } from "../link_search";
import { fmtDay } from "../format";
import { pasteOffers, type PasteOffer } from "./paste_detect";
import { cardMarkdown, linkTaskLines, placeCard, swapBack, type Swap } from "./paste_apply";
import type { PasteEditor, PasteHost, PasteRow } from "./paste";
import "../styles/paste-offers.css";

type ChipId = "text" | PasteOffer["kind"];

const policyKind = (o: PasteOffer): PolicyKind => (o.kind === "tasks" ? "task" : o.kind === "card" ? "link" : "event");
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// The offers worth a chip for this paste, by suggest_policy.ts and the
// person's settings per kind. A link card is not offered where notes are
// end-to-end encrypted: reading the page sends its address to the server.
export async function offersFor(text: string, store: Store, suggest: SuggestSource, pageId: string | null): Promise<PasteOffer[]> {
  await wasmReady;
  const cx = readContext(store);
  const page = pageId ? store.pages.get(store.serverId(pageId)) : undefined;
  const day = page && isDaily(page) ? page.title.trim() : null;
  // In another day's note, a time with no day is on that day, as for a line
  // typed there. A line with no time gets no day from its note.
  const read = (line: string) => {
    const readings = readingsWhole(line, cx);
    const timed = readings.some((r) => (r.kind === "event" && r.time) || (r.kind === "task" && r.tasks[0]?.scheduled_at));
    return timed && day && day !== cx.today ? readingsWhole(line, cx, day) : readings;
  };
  const offers = pasteOffers(text, read, cx.today);
  if (!offers.length) return [];
  const sealed = offers.some((o) => o.kind === "card") ? await notesSealed(store) : false;
  const autonomy = suggest.autonomy();
  const counts = suggest.counts();
  return offers.filter((o) => !(o.kind === "card" && sealed) && offerAfterPaste(policyKind(o), o.p, autonomy[policyKind(o)], counts[policyKind(o)]));
}

export function chipLabel(store: Store, o: PasteOffer): string {
  const today = store.today?.date || undefined;
  if (o.kind === "card") return "Link card";
  if (o.kind === "tasks") {
    if (o.items.length > 1) return `${o.items.length} tasks`;
    const t = o.items[0].task;
    const day = t.scheduled_at?.slice(0, 10) ?? t.due_on;
    const at = asParsed(store, t, null).scheduled_at;
    return day ? `Task ${capital(fmtDay(day, today))}${at ? ` ${store.clock(at)}` : ""}` : "Task";
  }
  const e = o.event;
  const attrs = eventAttrs(store, e);
  return `Event ${capital(fmtDay(e.date!, today))}${attrs.all_day ? "" : ` ${store.clock(attrs.starts_at)}`}`;
}

// Shows the row of offers under the caret, or answers null when the paste
// offers nothing. `onClosed` runs once the row is gone, however it went.
export async function openPasteOffers(text: string, host: PasteHost, suggest: SuggestSource, editor: PasteEditor, onClosed: () => void): Promise<PasteRow | null> {
  const store = host.store;
  const offers = await offersFor(text, store, suggest, host.pageId()).catch(() => []);
  const context = editor.dom();
  if (!offers.length || !context?.isConnected) return null;

  const chips: ReadingChip<ChipId>[] = [{ id: "text", label: "Text" }, ...offers.map((o) => ({ id: o.kind, label: chipLabel(store, o) }))];
  const [value, setValue] = createSignal<ChipId>("text");
  const el = document.createElement("div");
  el.className = "paste-offers";
  document.body.append(el);
  let pointer = false;
  let open = true;

  const close = () => {
    if (!open) return;
    open = false;
    window.removeEventListener("pointerdown", outside, true);
    stopAnchor();
    dispose();
    el.remove();
    onClosed();
  };
  // Leaving the row is not counted against a kind: a paste offer turned
  // down says little about the suggestions made while writing.
  const dismiss = () => {
    close();
    editor.focus();
  };
  const outside = (e: PointerEvent) => { if (!el.contains(e.target as Node)) close(); };
  window.addEventListener("pointerdown", outside, true);

  const run = (id: ChipId) => {
    const offer = offers.find((o) => o.kind === id);
    if (!offer) { dismiss(); return; }
    suggest.count(policyKind(offer), "accepted", { key: `paste|${offer.kind}`, text: "" });
    close();
    editor.focus();
    const note = noteWriter(host, editor);
    if (offer.kind === "tasks") void makeTasks(host, suggest, note, offer);
    else if (offer.kind === "event") void makeEvent(host, offer);
    else void makeCard(host, note, offer);
  };

  const dispose = render(() => (
    <div class="paste-offers-row" onPointerDown={() => { pointer = true; }}
      onKeyDown={(e) => {
        pointer = false;
        if (e.key === "Escape") { e.preventDefault(); dismiss(); }
      }}>
      <ReadingChips readings={chips} value={value()} label="Paste as"
        onChange={(id) => {
          setValue(() => id);
          if (pointer) { pointer = false; run(id); }
        }}
        onRun={() => run(value())} />
      <IconButton label="Dismiss" size="sm" onClick={dismiss}><X size={16} aria-hidden="true" /></IconButton>
    </div>
  ), el);
  const stopAnchor = anchor(rectAnchor(() => editor.caret(), context), el, "bottom-start");

  return {
    // From the editor while the row shows: Tab goes to the first offer,
    // Escape closes the row. Touch screens have no Tab; the chips are
    // tapped there.
    key(e) {
      if (e.key === "Escape" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        dismiss();
        return true;
      }
      if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || window.matchMedia?.(COARSE).matches) return false;
      e.preventDefault();
      setValue(() => offers[0].kind);
      el.querySelector<HTMLElement>(`[data-reading="${offers[0].kind}"]`)?.focus();
      return true;
    },
    close
  };
}

// Waits for the server's id of a task made here; null offline or slow.
const settled = (suggest: SuggestSource, id: string) => suggest.settled({ type: "task", id });

// Changes the note the paste went into: in its editor while that still
// shows it, else as saved on this device, as an edit from elsewhere is.
interface NoteWriter { pageId: string | null; change: (fn: (body: string) => string) => void }

function noteWriter(host: PasteHost, editor: PasteEditor): NoteWriter {
  const pageId = host.pageId();
  return {
    pageId,
    change(fn) {
      if (editor.dom()?.isConnected && host.pageId() === pageId) {
        editor.setBody(fn(editor.body()));
        return;
      }
      const body = pageId ? host.store.pages.get(host.store.serverId(pageId))?.body : null;
      if (pageId && body != null) {
        const next = fn(body);
        if (next !== body) void host.store.updatePage(pageId, { body: next });
      }
    }
  };
}

async function makeTasks(host: PasteHost, suggest: SuggestSource, note: NoteWriter, offer: Extract<PasteOffer, { kind: "tasks" }>) {
  const { store } = host;
  const pageId = note.pageId;
  const made: string[] = [];
  const ok = await attempt(async () => {
    for (const item of offer.items) made.push((await store.createTask({ ...taskAttrs(asParsed(store, item.task, null)), page_id: pageId })).id);
  });
  if (!ok) {
    for (const id of made) await store.deleteTask(store.serverId(id)).catch(() => {});
    return;
  }
  const tasks = made.map((id, i) => ({ ...madeTask(store, id), title: offer.items[i].task.title }));
  const undone = new Set<string>();
  let swaps: Swap[] = [];
  let items: { text: string; id: string }[] = [];
  const added = (list: { title: string }[]) => (list.length === 1 ? `Added task ${list[0].title}` : `Added ${list.length} tasks`);
  notice({
    text: added(tasks),
    undo: {
      run: async () => {
        const deleted = await deleteMade(store, tasks, ({ id }) => {
          undone.delete(id);
          const kept = items.filter((item) => item.id === store.serverId(id));
          if (kept.length) note.change((body) => linkTaskLines(body, kept).body);
        });
        for (const { id } of deleted) undone.add(id);
        const back = swaps.filter((s) => deleted.some(({ id }) => s.after.includes(`task-${store.serverId(id)}`)));
        if (back.length) note.change((body) => swapBack(body, back));
        return new Partly(tasks.length - deleted.length, added(deleted));
      }
    }
  });
  // Each line links its task once the task has the server's id, so the
  // link outlives this device's own id for it.
  const ids = await Promise.all(made.map((id) => settled(suggest, id)));
  items = offer.items.flatMap((item, i) => (ids[i] && !undone.has(made[i]) ? [{ text: item.text, id: ids[i]! }] : []));
  if (!items.length) return;
  note.change((body) => {
    const linked = linkTaskLines(body, items);
    swaps = linked.swaps;
    return linked.body;
  });
}

async function makeEvent(host: PasteHost, offer: Extract<PasteOffer, { kind: "event" }>) {
  const { store } = host;
  const pageId = host.pageId();
  const attrs = { ...eventAttrs(store, offer.event), ...(offer.event.title.trim() ? {} : { title: offer.line }), record_refs: pageId ? [coreRef("note", pageId)] : [] };
  let id = "";
  if (!(await attempt(() => { id = store.createEvent(attrs); }))) return;
  const added = addedEvent(store, id, attrs);
  notice({ text: `Added event ${attrs.title}`, undo: { run: added.undo, redo: added.redo } });
}

async function makeCard(host: PasteHost, note: NoteWriter, offer: Extract<PasteOffer, { kind: "card" }>) {
  const site = new URL(offer.url).hostname.replace(/^www\./, "");
  let meta;
  try {
    meta = await host.store.api.webRead(offer.url, "metadata");
  } catch (e) {
    notice({ kind: "failed", text: `Couldn't read ${site}. ${errorText(e)}`, action: { label: "Try again", run: () => void makeCard(host, note, offer) } });
    return;
  }
  const card = cardMarkdown(offer.url, meta);
  let swap: Swap | null = null;
  note.change((body) => {
    const placed = placeCard(body, offer.written, offer.url, card);
    swap = placed?.swap ?? null;
    return placed?.body ?? body;
  });
  const done = swap as Swap | null;
  if (!done) {
    notice({ kind: "failed", text: `Couldn't add the card: ${site} is gone from the note or there twice.` });
    return;
  }
  notice({ text: `Added link card ${site}`, undo: { run: () => note.change((body) => swapBack(body, [done])) } });
}
