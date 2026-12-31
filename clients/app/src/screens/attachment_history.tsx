// Earlier versions of a file, newest first under the current one, each
// shown beside the file as it is now: an image as itself, a PDF a page at
// a time. Restoring makes a version the file's bytes again, with Undo; the
// bytes it replaces become a version of their own.
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show } from "solid-js";
import { ChevronLeft, ChevronRight } from "lucide-solid";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { EmptyState } from "~/ui/empty-state";
import type { Store } from "../store";
import type { Attachment, AttachmentVersion } from "../attachments";
import { fileSize } from "../markdown";
import { fmtDay, fmtTime } from "../format";
import { dayOf } from "../zone";
import { ApiError } from "../api";
import { attempt, undoNote } from "../notify";
import { isImage, isPdf } from "./file_view";
import "../styles/later/note_editor.css";
import "../styles/files.css";

function when(store: Store, at: string, seconds: boolean) {
  const tz = store.pref("timezone") || undefined;
  const day = fmtDay(at.slice(0, 10), dayOf(new Date(), tz));
  let time = fmtTime(at, store.timeFormat, tz);
  // Time zones are whole minutes from UTC, so the seconds are UTC's.
  if (seconds) time = time.replace(/^\d+:\d\d/, (hm) => `${hm}:${String(new Date(at).getUTCSeconds()).padStart(2, "0")}`);
  return `${day[0]!.toUpperCase()}${day.slice(1)} ${time}`;
}

// Each version's label: its day and time, with seconds where two versions
// share a minute, and the size where they share a second too.
function versionLabels(versions: Pick<AttachmentVersion, "id" | "saved_at" | "size">[], label: (at: string, seconds: boolean) => string) {
  const count = (labels: string[]) => labels.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());
  const minutes = versions.map((v) => label(v.saved_at, false));
  const byMinute = count(minutes);
  const labels = versions.map((v, i) => (byMinute.get(minutes[i]!)! > 1 ? label(v.saved_at, true) : minutes[i]!));
  const bySecond = count(labels);
  return new Map(versions.map((v, i) => [v.id, bySecond.get(labels[i]!)! > 1 ? `${labels[i]}, ${fileSize(v.size)}` : labels[i]!]));
}

export function openAttachmentHistory(store: Store, id: string) {
  return openDialog<void>((close) => <AttachmentHistory store={store} id={id} close={close} />);
}

interface Side { label: string; bytes: Uint8Array; type: string; size: number; at: string | null }

function AttachmentHistory(props: { store: Store; id: string; close: () => void }) {
  const attachments = props.store.attachments;
  const [file, setFile] = createSignal<Attachment | null>(attachments.get(props.id));
  onCleanup(attachments.watch(() => setFile(attachments.get(props.id))));
  createEffect(() => { if (!file()) props.close(); });

  const [versions] = createResource(() => file()?.sha256 ?? file()?.size, () => attachments.versions(file()!));
  const [picked, setPicked] = createSignal<string | null>(null);
  const chosen = () => picked() ?? versions()?.[0]?.id ?? null;
  const version = () => versions()?.find((v) => v.id === chosen()) ?? null;
  const labels = createMemo(() => versionLabels(versions() ?? [], (at, seconds) => when(props.store, at, seconds)));

  const [current] = createResource(() => file() && { a: file()!, sha: file()!.sha256 ?? file()!.size }, async ({ a }): Promise<Side> =>
    ({ label: "Current", bytes: await attachments.bytes(a), type: a.content_type, size: a.size, at: null }));
  const [earlier] = createResource(() => file() && version() && { a: file()!, v: version()! }, async ({ a, v }): Promise<Side> =>
    ({ label: labels().get(v.id) ?? when(props.store, v.saved_at, false), bytes: await attachments.versionBytes(a, v), type: v.content_type, size: v.size, at: v.saved_at }));

  const problem = (e: unknown) => (e instanceof ApiError ? e.message : "Couldn't load this file's history. Check your connection and try again.");

  async function restore() {
    const a = file();
    const v = version();
    if (!a || !v) return;
    let kept = "";
    if (!(await attempt(async () => { kept = (await attachments.restore(a, v.id)).kept; }))) return;
    props.close();
    undoNote(`Restored an earlier version of ${a.name}`, () => attachments.restore(attachments.get(a.id) ?? a, kept));
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.close(); }}>
      <DialogContent class="file-history">
        <DialogTitle>History of {file()?.name}</DialogTitle>
        <Show when={!versions.error} fallback={<p class="error">{problem(versions.error)}</p>}>
          <Show when={versions()}>{(list) => (
            <Show when={list().length} fallback={<EmptyState title="No earlier versions yet">Add a new version of this file to keep the one it replaces here.</EmptyState>}>
              <div class="file-history-panes">
                <ul class="note-history-list" aria-label="Versions">
                  <For each={list()}>{(v: AttachmentVersion) => (
                    <li>
                      <button type="button" aria-current={chosen() === v.id ? "true" : undefined} onClick={() => setPicked(v.id)}>{labels().get(v.id)}</button>
                    </li>
                  )}</For>
                </ul>
                <Compare file={file()!} current={current()} earlier={earlier()} error={earlier.error ?? current.error} />
              </div>
              <div class="form-actions">
                <Button disabled={!earlier()} onClick={restore}>Restore this version</Button>
                <Button variant="outline" onClick={() => props.close()}>Close</Button>
              </div>
            </Show>
          )}</Show>
        </Show>
      </DialogContent>
    </Dialog>
  );
}

function Compare(props: { file: Attachment; current: Side | undefined; earlier: Side | undefined; error: unknown }) {
  const [page, setPage] = createSignal(1);
  const [pages, setPages] = createSignal(1);
  const pdf = () => isPdf(props.file);
  return (
    <div class="file-history-preview">
      <Show when={!props.error} fallback={<p class="error">This version couldn't be opened on this device.</p>}>
        <Show when={pdf()}>
          <div class="file-history-pager">
            <IconButton label="Previous page" size="touch" disabled={page() <= 1} onClick={() => setPage(page() - 1)}><ChevronLeft /></IconButton>
            <span>Page {page()} of {pages()}</span>
            <IconButton label="Next page" size="touch" disabled={page() >= pages()} onClick={() => setPage(page() + 1)}><ChevronRight /></IconButton>
          </div>
        </Show>
        <div class="file-history-compare">
          <For each={[props.earlier, props.current]}>{(side) => (
            <section class="file-history-side">
              <Show when={side} fallback={<p class="file-history-meta" role="status">Loading</p>}>{(s) => (
                <>
                  <h3>{s().label}</h3>
                  <Show when={pdf()} fallback={<Show when={isImage(props.file)} fallback={<p class="file-history-meta">{s().type}</p>}><SideImage side={s()} /></Show>}>
                    <SidePdf side={s()} page={page()} onPages={(n) => setPages((p) => Math.max(p, n))} />
                  </Show>
                  <p class="file-history-meta">{fileSize(s().size)}</p>
                </>
              )}</Show>
            </section>
          )}</For>
        </div>
      </Show>
    </div>
  );
}

function SideImage(props: { side: Side }) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(props.side.bytes)], { type: props.side.type }));
  onCleanup(() => URL.revokeObjectURL(url));
  return <img src={url} alt={props.side.label} />;
}

// One page of a PDF version, drawn at the column's width.
function SidePdf(props: { side: Side; page: number; onPages: (count: number) => void }) {
  let canvas!: HTMLCanvasElement;
  let close: (() => void) | null = null;
  const [doc] = createResource(() => props.side.bytes, async (bytes) => {
    const opened = await (await import("../pdf/load")).openPdf(bytes);
    close?.();
    close = opened.close;
    return opened.doc;
  });
  onCleanup(() => close?.());
  createEffect(on([doc, () => props.page], async ([d, n]) => {
    if (!d) return;
    props.onPages(d.numPages);
    if (n > d.numPages) { canvas.width = 0; return; }
    const page = await d.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const width = Math.max(200, canvas.parentElement?.clientWidth ?? 400) * Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: width / base.width });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise.catch(() => {});
  }));
  return (
    <Show when={!doc.error} fallback={<p class="error">This version isn't a PDF this app can read.</p>}>
      <canvas ref={canvas} role="img" aria-label={`${props.side.label}, page ${props.page}`} />
    </Show>
  );
}
