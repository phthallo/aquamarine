// The reader for one PDF attachment: the document opened from bytes
// decrypted on this device, and the file's highlights, each added and
// removed with Undo.
import { createResource, createSignal, onCleanup, Show } from "solid-js";
import { EmptyState } from "~/ui/empty-state";
import type { Store } from "../store";
import type { Attachment } from "../attachments";
import { nextTask } from "../next_task";
import { attempt, undoNote } from "../notify";
import { openPdf, type PdfDocument } from "./load";
import { PdfReader } from "./reader";
import { addHighlight, listHighlights, removeHighlight, type Highlight, type HighlightData } from "./highlights";

export function PdfFileReader(props: { store: Store; bytes: Uint8Array; file: Attachment; listOpen: boolean; zoom: number; openAt?: string | undefined }) {
  let close: (() => void) | null = null;
  const [doc] = createResource(() => props.bytes, async (bytes): Promise<PdfDocument> => {
    const next = await openPdf(bytes);
    // The old document goes once the reader has moved to the new one.
    const old = close;
    if (old) nextTask(old);
    close = next.close;
    return next.doc;
  });
  onCleanup(() => close?.());

  const [loaded] = createResource(() => props.file.id, (id) => listHighlights(props.store, id).catch(() => [] as Highlight[]));
  const [added, setAdded] = createSignal<Highlight[]>([]);
  const [gone, setGone] = createSignal<Set<string>>(new Set());
  const highlights = () => [...(loaded() ?? []), ...added()].filter((h) => !gone().has(h.id));

  async function add(data: HighlightData) {
    let made: Highlight | null = null;
    if (!(await attempt(async () => { made = await addHighlight(props.store, data); }))) return;
    let current = made! as Highlight;
    setAdded((list) => [...list, current]);
    undoNote("Highlighted", async () => {
      await removeHighlight(props.store, current.id);
      setGone((s) => new Set(s).add(current.id));
    }, async () => {
      current = await addHighlight(props.store, data);
      setAdded((list) => [...list, current]);
    });
  }

  async function remove(h: Highlight) {
    if (!(await attempt(() => removeHighlight(props.store, h.id)))) return;
    setGone((s) => new Set(s).add(h.id));
    let back = h;
    undoNote("Removed a highlight", async () => {
      back = await addHighlight(props.store, h);
      setAdded((list) => [...list, back]);
    }, async () => {
      await removeHighlight(props.store, back.id);
      setGone((s) => new Set(s).add(back.id));
    });
  }

  return (
    <Show when={!doc.error} fallback={<EmptyState title="This PDF couldn't be read">It may be damaged. Download it to open it in another app.</EmptyState>}>
      {/* Keyed: a new version is a new document, drawn from scratch. */}
      <Show when={doc()} keyed fallback={<p class="file-view-loading" role="status">Opening {props.file.name}</p>}>{(d) => (
        <PdfReader doc={d} file={props.file.id} highlights={highlights()} onAdd={add} onRemove={remove} listOpen={props.listOpen} zoom={props.zoom} openAt={props.openAt} />
      )}</Show>
    </Show>
  );
}
