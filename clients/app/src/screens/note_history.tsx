import { createResource, createSignal, For, Show } from "solid-js";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import type { Store } from "../store";
import type { PageVersion } from "../types";
import { diffText } from "../text_diff";
import { fmtDay, fmtTime } from "../format";
import { dayOf } from "../zone";
import { attempt, undoNote } from "../notify";
import { ApiError } from "../api";

// "Today 14:05", "11 Dec 09:30" on the workspace's clock: when the note
// held the version's text.
function when(store: Store, v: PageVersion) {
  const tz = store.pref("timezone") || undefined;
  const day = fmtDay(v.saved_at.slice(0, 10), dayOf(new Date(), tz));
  return `${day[0].toUpperCase()}${day.slice(1)} ${fmtTime(v.saved_at, store.timeFormat, tz)}`;
}

// A link to a record reads as its label; the stored text keeps the link.
const readable = (markdown: string) => markdown.replace(/\[((?:\\.|[^\]\\])*)\]\(aquamarine:[^)\s]+\)/g, "$1");

const CURRENT = "current";

// Earlier versions of a note, newest first under the current text, each
// shown against the note as it is now. Restoring saves the version as the
// note's text, with Undo.
export function openNoteHistory(store: Store, pageId: string) {
  return openDialog<void>((close) => {
    const [versions] = createResource(() => store.pageVersions(pageId));
    const [picked, setPicked] = createSignal<string | null>(null);
    const chosen = () => picked() ?? versions()?.[0]?.id ?? null;
    const [text] = createResource(() => (chosen() === CURRENT ? null : chosen()), (id) => store.pageVersion(pageId, id));
    const current = () => store.pages.get(pageId);
    const parts = () => diffText(readable(current()?.body ?? ""), readable(text()?.body ?? ""));
    const problem = (e: unknown) => (e instanceof ApiError ? e.message : "Couldn't load this note's history. Check your connection and try again.");
    const restore = async () => {
      const page = current();
      const version = text();
      if (!page || !version || page.body == null) return;
      const before = { title: page.title, body: page.body };
      if (!(await attempt(() => store.updatePage(pageId, version)))) return;
      close();
      undoNote("Restored an earlier version", () => store.updatePage(pageId, before), () => store.updatePage(pageId, version));
    };
    // Who changed the note and when; the record menu leaves History to this dialog for notes.
    const activity = () => (
      <Button variant="link" size="sm" tone="quiet" class="end h-auto p-0" onClick={() => { close(); location.hash = `#/activity/page/${pageId}`; }}>Activity for this note</Button>
    );
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="note-history max-w-[min(860px,calc(100vw-32px))]">
          <DialogTitle>History</DialogTitle>
          <Show when={!versions.error} fallback={<p class="error">{problem(versions.error)}</p>}>
            <Show when={versions()}>{(list) => <Show when={list().length !== 0} fallback={
              <>
                <EmptyState title="No earlier versions yet">Earlier text is kept when you edit this note, at most once every 10 minutes.</EmptyState>
                <div class="form-actions">{activity()}</div>
              </>
            }>
              <div class="note-history-panes">
                <ul class="note-history-list" aria-label="Versions">
                  <li>
                    <button type="button" aria-current={chosen() === CURRENT ? "true" : undefined} onClick={() => setPicked(CURRENT)}>Current</button>
                  </li>
                  <For each={list()}>{(v) => (
                    <li>
                      <button type="button" aria-current={chosen() === v.id ? "true" : undefined} onClick={() => setPicked(v.id)}>{when(store, v)}</button>
                    </li>
                  )}</For>
                </ul>
                <div class="note-history-preview">
                  <Show when={chosen() === CURRENT}>
                    <div class="note-history-diff">{readable(current()?.body ?? "")}</div>
                  </Show>
                  <Show when={chosen() !== CURRENT && !text.error} fallback={<Show when={text.error}><p class="error">{problem(text.error)}</p></Show>}>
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
              <div class="form-actions">
                <Button disabled={chosen() === CURRENT || !text() || current()?.body == null} onClick={restore}>Restore this version</Button>
                <Button variant="outline" onClick={() => close()}>Close</Button>
                {activity()}
              </div>
            </Show>}</Show>
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}
