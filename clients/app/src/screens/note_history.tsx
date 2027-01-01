import { createEffect, createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Pencil } from "lucide-solid";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import type { Store } from "../store";
import type { Entry } from "../store/shared";
import type { Page, PageVersion } from "../types";
import { diffText } from "../text_diff";
import { unescaped } from "../references";
import { fmtDay, fmtTime } from "../format";
import { dayOf } from "../zone";
import { attempt, EditedSince, Refused, undoNote } from "../notify";
import { ApiError } from "../api";
import { NO_PAGE_KEY } from "../sealing";
import "../styles/later/note_editor.css";

// "Today 14:05", "11 Dec 09:30" on the workspace's clock: when the note
// held the version's text.
function when(store: Store, v: PageVersion) {
  const tz = store.pref("timezone") || undefined;
  const day = fmtDay(v.saved_at.slice(0, 10), dayOf(new Date(), tz));
  return `${day[0].toUpperCase()}${day.slice(1)} ${fmtTime(v.saved_at, store.timeFormat, tz)}`;
}

// A link to a record reads as its label; the stored text keeps the link.
const readable = (markdown: string) => markdown.replace(/\[((?:\\.|[^\]\\])*)\]\(aquamarine:[^)\s]+\)/g, (_, label: string) => unescaped(label));

const CURRENT = "current";
// The server's limits.
const NAMED = 20;
const NAME_MAX = 100;

// Ends a list that scrolls halfway through a row's first line of text: a cut
// between a version's name and its time would look like the end of the list.
function endInsideRow(list: HTMLElement) {
  list.style.maxHeight = "";
  const height = list.clientHeight;
  if (list.scrollHeight <= height) return;
  const rows = [...list.children] as HTMLElement[];
  const middles = rows.map((row) => {
    const name = row.querySelector("b");
    if (!name) return row.offsetTop - rows[0].offsetTop + row.offsetHeight / 2;
    const text = document.createRange();
    text.selectNodeContents(name);
    const lines = text.getClientRects().length || 1;
    return name.offsetTop - rows[0].offsetTop + name.offsetHeight / lines / 2;
  });
  const last = middles.filter((middle) => middle <= height).at(-1);
  if (last) list.style.maxHeight = `${last}px`;
}

// The field that names a version. "Save" is filled when it is the only
// main action on screen, and outlined beside "Restore this version".
function NameField(props: { name: string | undefined; filled: boolean; onSave: (name: string) => Promise<unknown>; onCancel: () => void }) {
  const [name, setName] = createSignal(props.name ?? "");
  const [busy, setBusy] = createSignal(false);
  let input!: HTMLInputElement;
  onMount(() => { input.focus(); input.select(); });
  const save = async (value: string) => {
    if (busy()) return;
    setBusy(true);
    await props.onSave(value);
    setBusy(false);
  };
  return (
    <form class="note-history-head" onSubmit={(e) => { e.preventDefault(); if (name().trim()) void save(name().trim()); }}>
      <input type="text" ref={input} aria-label="Version name" placeholder="Name" maxLength={NAME_MAX} value={name()} onInput={(e) => setName(e.currentTarget.value)}
        on:keydown={(e: KeyboardEvent) => { if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); if (!busy()) props.onCancel(); } }} />
      <Show when={props.name}><Button size="sm" variant="ghost" disabled={busy()} onClick={() => save("")}>Remove name</Button></Show>
      <Button size="sm" variant="outline" disabled={busy()} onClick={() => props.onCancel()}>Cancel</Button>
      <Button type="submit" size="sm" variant={props.filled ? "default" : "outline"} disabled={busy() || !name().trim()}>Save</Button>
    </form>
  );
}

// Earlier versions of a note, newest first under the current text, each
// shown against the note as it is now. Restoring saves the version as the
// note's text, with Undo.
export function openNoteHistory(store: Store, pageId: string) {
  return openDialog<void>((close) => {
    const [versions, { mutate }] = createResource(() => store.pageVersions(pageId));
    const [picked, setPicked] = createSignal<string | null>(null);
    const [naming, setNaming] = createSignal(false);
    const version = () => versions()?.find((v) => v.id === picked());
    const chosen = () => (picked() === CURRENT ? CURRENT : version()?.id ?? versions()?.[0]?.id ?? CURRENT);
    const shown = () => versions()?.find((v) => v.id === chosen());
    const [text] = createResource(() => (versions.error || !versions() || chosen() === CURRENT ? null : chosen()), async (id) => ({ id, ...(await store.pageVersion(pageId, id)) }));
    // The text on screen, which "Save version" names.
    const [current, setCurrent] = createSignal(store.pages.get(pageId));
    const showLatest = () => { const page = store.pages.get(pageId); if (page?.body != null) setCurrent(page); };
    const parts = () => diffText(readable(current()?.body ?? ""), readable(text()?.body ?? ""));
    const problem = (e: unknown) => (e instanceof ApiError ? e.message : "Couldn't load this note's history. Check your connection and try again.");
    const full = () => (versions() ?? []).filter((v) => v.name).length >= NAMED;
    const blank = () => !current()?.title && !current()?.body;
    const pick = (id: string) => { setNaming(false); showLatest(); setPicked(id); };
    // Counts the times the field opened, so a save knows its own.
    let fields = 0;
    const startNaming = () => { fields++; setNaming(true); };
    const stopNaming = () => {
      setNaming(false);
      queueMicrotask(() => {
        const button = document.querySelector<HTMLElement>(".note-history [data-names]:not(:disabled)");
        (button ?? document.querySelector<HTMLElement>(".note-history-list [aria-current]"))?.focus();
      });
    };
    const list = (saved: PageVersion) => mutate((all = []) =>
      all.some((v) => v.id === saved.id) ? all.map((v) => (v.id === saved.id ? saved : v)) : [saved, ...all]);
    const rename = async (id: string, name: string) => { list(await store.namePageVersion(pageId, id, name)); };
    const saveName = async (name: string) => {
      const id = chosen();
      const before = shown()?.name;
      const field = fields;
      await attempt(async () => {
        if (id === CURRENT) {
          const { title, body } = current()!;
          const saved = await store.savePageVersion(pageId, name, { title, body }).finally(showLatest);
          // Without a pick, the new row would be the one shown.
          if (picked() == null) setPicked(CURRENT);
          list(saved);
        } else {
          await rename(id, name);
          if (before && !name) undoNote(`Removed the name ${before}`, () => rename(id, before), () => rename(id, ""));
        }
        // The member may be on another version by now, typing its name.
        if (naming() && field === fields) stopNaming();
      });
    };
    const [restoring, setRestoring] = createSignal(false);
    const restore = async () => {
      const picked = text();
      if (!picked) return;
      const { id: restored, ...version } = picked;
      setRestoring(true);
      await attempt(async () => {
        let page = store.pages.get(pageId);
        // A note that changed elsewhere loses its body when the list is loaded again.
        if (page?.body == null) page = await store.loadPage(pageId);
        const { title, body } = page;
        if (body == null) throw new ApiError(403, NO_PAGE_KEY);
        if (title !== current()?.title || body !== current()?.body) {
          showLatest();
          throw new ApiError(409, "Not restored: this note changed on another device. Check the comparison, then restore again.");
        }
        // The restore as it is sent; one that the server refused is null.
        let sent: Entry | null | undefined;
        const put = () => {
          const saving = store.updatePage(pageId, version, { restored, whenRefused: () => { if (sent === entry) sent = null; } });
          const entry = sent = store.outbox.at(-1);
          return saving;
        };
        // Why Undo would lose something: what came after the restore, and
        // where the text from before it is.
        const refusal = () => {
          const refused = new EditedSince("undo");
          if (sent === null) refused.message = "The restore wasn't saved, so there is nothing to undo.";
          else if (sent?.kind === "page.update" && !store.outbox.includes(sent)) {
            // The text it replaced on the server.
            const replaced = sent.base_body;
            // The server keeps no version of a blank note.
            if (replaced === body) refused.message += title || body ? " The text from before the restore is in History." : "";
            else if (replaced !== version.body) refused.message = "Another device changed this note before the restore was saved, so undo would lose that change.";
          }
          return refused;
        };
        await put();
        close();
        let saved: Partial<Page> = version;
        const back = (verb: "undo" | "redo", next: Partial<Page>) => async () => {
          // An open editor saves what is typed, so it counts as an edit here.
          store.dispatchEvent(new Event("save-drafts"));
          let now = store.pages.get(pageId);
          if (now?.body == null) {
            now = await store.loadPage(pageId).catch((e) => {
              throw e instanceof ApiError && e.status === 404 ? new Refused("This note was deleted.") : e;
            });
          }
          // Not `Refused`: it can be undone once the device has the key.
          if (now.locked || now.body == null) throw new ApiError(403, NO_PAGE_KEY);
          if (now.title !== saved.title || now.body !== saved.body) throw verb === "undo" ? refusal() : new EditedSince(verb);
          await (verb === "redo" ? put() : store.updatePage(pageId, next));
          saved = next;
        };
        undoNote("Restored an earlier version", back("undo", { title, body }), back("redo", version));
      });
      setRestoring(false);
    };
    const fitList = (list: HTMLElement) => {
      const fit = () => endInsideRow(list);
      createEffect(() => { versions(); fit(); });
      window.addEventListener("resize", fit);
      onCleanup(() => window.removeEventListener("resize", fit));
    };
    const limit = () => <span class="muted">This note has {NAMED} named versions. Remove a name to save another.</span>;
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="note-history max-w-[min(860px,calc(100vw-32px))]">
          <DialogTitle>History</DialogTitle>
          <Show when={!versions.error} fallback={<p class="error">{problem(versions.error)}</p>}>
            <Show when={versions()}>{(list) => <>
              <div class="note-history-panes">
                <ul ref={fitList} class="note-history-list" aria-label="Versions">
                  <li>
                    <button type="button" aria-current={chosen() === CURRENT ? "true" : undefined} onClick={() => pick(CURRENT)}>Current</button>
                  </li>
                  <For each={list()} fallback={<li><EmptyState size="line" title="No earlier versions yet" /></li>}>{(v) => (
                    <li>
                      <button type="button" aria-current={chosen() === v.id ? "true" : undefined} onClick={() => pick(v.id)}>
                        <Show when={v.name}><b>{v.name}</b></Show>{when(store, v)}
                      </button>
                    </li>
                  )}</For>
                </ul>
                <div class="note-history-pane">
                  <Show when={!naming()} fallback={<NameField name={shown()?.name} filled={chosen() === CURRENT} onSave={saveName} onCancel={stopNaming} />}>
                    <div class="note-history-head">
                      <Show when={shown()} fallback={<><b>Current</b><Show when={full()}>{limit()}</Show></>}>{(v) => (
                        <Show when={v().name} fallback={<>
                          <span class="muted">{when(store, v())}</span>
                          <Show when={!full()} fallback={limit()}><Button size="sm" variant="ghost" data-names onClick={startNaming}>Add name</Button></Show>
                        </>}>
                          <b>{v().name}</b><span class="muted">{when(store, v())}</span>
                          <Show when={!v().unreadable}><IconButton label="Rename" data-names onClick={startNaming}><Pencil size={16} /></IconButton></Show>
                        </Show>
                      )}</Show>
                    </div>
                  </Show>
                  <div class="note-history-preview">
                    <Show when={chosen() === CURRENT}>
                      <div class="note-history-diff ai-diff">{readable(current()?.body ?? "")}</div>
                    </Show>
                    <Show when={chosen() !== CURRENT && !text.error} fallback={<Show when={chosen() !== CURRENT && text.error}><p class="error">{problem(text.error)}</p></Show>}>
                      <Show when={text()}>{(v) => (
                        <>
                          <Show when={v().title !== current()?.title}>
                            <p class="note-history-title ai-diff">Title <del>{current()?.title}</del> → <ins>{v().title || "Untitled"}</ins></p>
                          </Show>
                          <div class="note-history-diff ai-diff">
                            <For each={parts()}>{(p) => p.op === "eq" ? p.text : p.op === "del" ? <del>{p.text}</del> : <ins>{p.text}</ins>}</For>
                          </div>
                        </>
                      )}</Show>
                    </Show>
                  </div>
                </div>
              </div>
              <div class="form-actions">
                {/* Who changed the note and when; the record menu leaves History to this dialog for notes. */}
                <Button variant="link" size="sm" tone="quiet" class="mr-auto h-auto p-0" onClick={() => { close(); location.hash = `#/activity/page/${pageId}`; }}>Activity for this note</Button>
                <Button variant="outline" onClick={() => close()}>Close</Button>
                <Show when={chosen() === CURRENT} fallback={
                  <Button disabled={restoring() || !!text.error || !text() || current()?.body == null} onClick={restore}>Restore this version</Button>
                }>
                  <Show when={!naming()}><Button data-names disabled={full() || blank() || current()?.body == null} onClick={startNaming}>Save version</Button></Show>
                </Show>
              </div>
            </>}</Show>
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}
