// An attachment opened from a note or a canvas: a PDF in the reader with
// its highlights, an image as it is, a video or a sound in its player. All
// offer a new version and the file's history; an image can be annotated on a
// canvas. The bytes are
// read, and a sealed file decrypted, on this device; nothing about the
// file goes back to the server but what a new version or a highlight
// stores, sealed as the file is.
import { createEffect, createMemo, createResource, createSignal, onCleanup, onMount, Show } from "solid-js";
import { observeTile } from "~/ui/responsive";
import { Bookmark, Download, History, Highlighter, PenLine, Upload, ZoomIn, ZoomOut } from "lucide-solid";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { OverflowMenu, type Action } from "~/ui/overflow-menu";
import { EmptyState } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import type { Store } from "../store";
import type { Attachment } from "../attachments";
import { kindOf } from "../capture_kinds";
import { namesImage } from "../markdown";
import { savesFiles } from "../extensions/hosts";
import { attempt, notice, undoNote } from "../notify";
import { MediaPlayer } from "../ui/media_player";
import "../styles/files.css";

export const isPdf = (a: Pick<Attachment, "name" | "content_type">) => a.content_type === "application/pdf" || /\.pdf$/i.test(a.name);
export const isImage = (a: Pick<Attachment, "name" | "content_type">) => a.content_type.startsWith("image/") && namesImage(a.name);

// "video", "sound", or null for any other file.
const mediaOf = (a: Attachment) => { const kind = kindOf(a.content_type, a.name); return kind === "video" || kind === "sound" ? kind : null; };

export interface FileViewNav { page: (id: string) => void }

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];

// Opens the file `name` names: in the viewer when it is a PDF, an image, a
// video or a sound, else as a download. `highlight`: the id of the one a PDF
// opens at.
export function openFile(store: Store, name: string, nav: FileViewNav, highlight?: string) {
  const a = store.attachments.find(name);
  if (!a) return;
  if (!isPdf(a) && !isImage(a) && !mediaOf(a)) return void store.attachments.download(name);
  return openDialog<void>((close) => <FileView store={store} id={a.id} nav={nav} close={close} highlight={highlight} />);
}

function FileView(props: { store: Store; id: string; nav: FileViewNav; close: () => void; highlight?: string | undefined }) {
  const attachments = props.store.attachments;
  const [file, setFile] = createSignal<Attachment | null>(attachments.get(props.id));
  onCleanup(attachments.watch(() => setFile(attachments.get(props.id))));
  // Deleted elsewhere while open.
  createEffect(() => { if (!file()) props.close(); });

  const [bytes] = createResource(() => file() && { a: file()!, sha: file()!.sha256 ?? file()!.size }, ({ a }) => attachments.bytes(a));
  const [listOpen, setListOpen] = createSignal(matchMedia("(min-width: 900px)").matches);
  const [zoom, setZoom] = createSignal(1);
  let picker!: HTMLInputElement;
  // pdf.js and the reader load only once a PDF opens.
  const [Reader] = createResource(() => file() && isPdf(file()!), async () => (await import("../pdf/file_reader")).PdfFileReader);

  const media = () => (file() ? mediaOf(file()!) : null);
  const url = createMemo<string | null>((old) => {
    if (old) URL.revokeObjectURL(old);
    const b = bytes();
    const a = file();
    return b && a && (isImage(a) || mediaOf(a)) ? URL.createObjectURL(new Blob([new Uint8Array(b)], { type: a.content_type })) : null;
  });
  onCleanup(() => { const last = url(); if (last) URL.revokeObjectURL(last); });

  async function newVersion(chosen: File) {
    const a = file();
    if (!a) return;
    let kept = "";
    if (!(await attempt(async () => { kept = (await attachments.replace(a, chosen)).kept; }))) return;
    undoNote(`Added a new version of ${a.name}`, () => attachments.restore(attachments.get(a.id) ?? a, kept));
  }

  async function annotate() {
    const a = file();
    if (!a) return;
    const { annotateImage } = await import("../canvas/annotate");
    const page = await annotateImage(props.store, a);
    if (!page) return notice({ kind: "failed", text: `Couldn't read ${a.name}. Try again.` });
    props.close();
    props.nav.page(page);
  }

  const actions = (): Action[] => {
    const a = file();
    if (!a) return [];
    const pdf = isPdf(a);
    return [
      ...(media() ? [] : [pdf
        ? { label: "Highlights", icon: Highlighter, collapse: "never" as const, pressed: listOpen(), run: () => setListOpen(!listOpen()) }
        : { label: "Annotate", icon: PenLine, collapse: "never" as const, run: () => void annotate() }]),
      { label: "History", icon: History, run: () => void import("./attachment_history").then((m) => m.openAttachmentHistory(props.store, a.id)) },
      { label: "New version", icon: Upload, collapse: "full" as const, run: () => picker.click() },
      { label: "Download", icon: Download, collapse: "full" as const, run: () => void attachments.download(a.name) },
      ...(savesFiles(props.store) ? [{ label: "Add to Saved", icon: Bookmark, collapse: "full" as const, run: () => void attempt(async () => (await import("../saved_files")).saveFile(props.store, a.name)) }] : [])
    ];
  };
  const step = (by: number) => setZoom(ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(zoom()) + by))]!);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.close(); }}>
      <DialogContent class="file-view" closeButton>
        {/* A tile, so the actions move into the menu as the dialog narrows. */}
        <header class="file-view-head" ref={(el) => onMount(() => onCleanup(observeTile(el)))}>
          <DialogTitle class="file-view-title">{file()?.name}</DialogTitle>
          <Show when={file() && isPdf(file()!)}>
            <div class="file-view-zoom" role="group" aria-label="Zoom">
              <IconButton label="Zoom out" disabled={zoom() <= ZOOMS[0]!} onClick={() => step(-1)}><ZoomOut size={16} aria-hidden="true" /></IconButton>
              <output class="file-view-zoom-level" aria-live="polite">{Math.round(zoom() * 100)}%</output>
              <IconButton label="Zoom in" disabled={zoom() >= ZOOMS.at(-1)!} onClick={() => step(1)}><ZoomIn size={16} aria-hidden="true" /></IconButton>
            </div>
          </Show>
          <OverflowMenu actions={actions()} label="More file actions" />
          <input ref={picker} type="file" hidden aria-label="New version" accept={media() ? `${media() === "video" ? "video" : "audio"}/*` : file() && isPdf(file()!) ? "application/pdf" : "image/*"}
            onChange={(e) => { const chosen = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (chosen) void newVersion(chosen); }} />
        </header>
        <div class="file-view-body">
          <Show when={!bytes.error} fallback={<EmptyState title="This file couldn't be opened">Check your connection, or that this device has the workspace's encryption key.</EmptyState>}>
            <Show when={bytes()} fallback={<p class="file-view-loading" role="status">Opening {file()?.name}</p>}>{(b) => (
              <Show when={file() && isPdf(file()!)} fallback={<Show when={url()} keyed>{(url) => (
                <Show when={media()} fallback={<img class="file-view-image" src={url} alt="" />}>{(kind) => <MediaPlayer url={url} kind={kind()} name={file()?.name ?? ""} onDownload={() => void attachments.download(file()!.name)} />}</Show>
              )}</Show>}>
                <Show when={Reader()} fallback={<p class="file-view-loading" role="status">Opening {file()?.name}</p>}>{(R) => {
                  const Component = R();
                  return <Component store={props.store} bytes={b()} file={file()!} listOpen={listOpen()} zoom={zoom()} openAt={props.highlight} />;
                }}</Show>
              </Show>
            )}</Show>
          </Show>
        </div>
      </DialogContent>
    </Dialog>
  );
}
