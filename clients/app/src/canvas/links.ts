// Reads the pages of new link cards through the server (POST /web/read), as
// Saved does: one at a time, only addresses Saved would send, and only after
// the member's yes. A picture is kept as an attachment, so it is encrypted
// where notes are.
import { createSignal } from "solid-js";
import { ApiError, type WebReading } from "../api";
import { neverRunsSaved } from "../extensions/hosts";
import { mayRead, sentOf, siteOf } from "../saved_address";
import { linksAnswer } from "../saved_consent";
import type { Store } from "../store";
import { personKey } from "../suggest_setting";
import { withInfo, type LinkInfo } from "./link_info";
import type { CanvasNode } from "./model";
import type { SurfaceApi } from "./surface";

// The ids of the cards whose page is still to be read, on this device. An id
// says nothing of the address.
const WAITING = "aquamarine.canvas-links";
// Whether the question was answered on a canvas: it is asked once.
const ASKED = "aquamarine.canvas-links-asked";
const WAITING_MAX = 500;
// How long after the server couldn't be reached, or had read enough pages for
// now, the next try is.
const AGAIN_MS = 60_000;
const BUSY_MS = 300;

const [loading, setLoading] = createSignal<ReadonlySet<string>>(new Set());
// Whether the card says that its page is being read.
export const isLoading = (id: string) => loading().has(id);

const load = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const keep = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* storage unavailable */ } };

function waitingIds(store: Store): string[] {
  try {
    const list: unknown = JSON.parse(load(`${WAITING}.${personKey(store)}`) ?? "[]");
    return Array.isArray(list) ? list.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}
const setWaiting = (store: Store, ids: string[]) => keep(`${WAITING}.${personKey(store)}`, JSON.stringify(ids.slice(-WAITING_MAX)));

const readable = (url: string) => { try { return mayRead(url); } catch { return false; } };

// Whether a new card for `url` will be read, now or after the question.
export const willRead = (store: Store, url: string) => readable(url) && !!personKey(store) && !neverRunsSaved(store)
  && (linksAnswer(store) === "allowed" || !load(`${ASKED}.${personKey(store)}`));

let asking: Promise<boolean> | null = null;
// Asks for `store`'s member. A yes is the one Saved keeps, which Settings
// turns off again.
function ask(store: Store): Promise<boolean> {
  asking ??= (async () => {
    const { generation } = store;
    const { confirm } = await import("../screens/confirm");
    const allowed = await confirm("Let the server open links you add?", {
      body: "It sees each address, the page's text and its picture, and keeps none of them. This is for canvases and Saved.", action: "Allow", cancel: "Not now"
    });
    // Another person may have signed in while the question was open.
    if (store.stale(generation)) return false;
    keep(`${ASKED}.${personKey(store)}`, "1");
    if (allowed) (await import("../saved")).answerForLinks(store, true);
    return allowed;
  })().finally(() => { asking = null; });
  return asking;
}

interface Read { info: LinkInfo; picture: string | null }
// The pages read this session, so an address on two cards is read once.
const reads = new WeakMap<Store, { generation: number; pages: Map<string, Promise<Read | null>> }>();
function pagesOf(store: Store) {
  let kept = reads.get(store);
  if (!kept || kept.generation !== store.generation) reads.set(store, kept = { generation: store.generation, pages: new Map() });
  return kept.pages;
}

// Null when the page can't be read. Throws when it may be later.
function readPage(store: Store, url: string): Promise<Read | null> {
  const pages = pagesOf(store);
  const known = pages.get(url);
  if (known) return known;
  const read = (async (): Promise<Read | null> => {
    const { askedToSignIn } = await import("../saved");
    try {
      const page = await store.api.post<WebReading["save"] & { picture?: string | null }>("/web/read", { url: sentOf(url), as: "save", picture: true });
      const title = page.title?.trim();
      if (!title || askedToSignIn(url, page.url)) return null;
      return { info: { url, title, site: page.site_name?.trim() || siteOf(url) }, picture: page.picture ?? null };
    } catch (e) {
      if (!(e instanceof ApiError) || e.unreachable || e.status === 429) throw e;
      return null;
    }
  })();
  pages.set(url, read);
  read.then((r) => { if (!r) pages.delete(url); }, () => pages.delete(url));
  return read;
}

// Keeps the page's picture as a file of the workspace, once for all its cards.
function keepPicture(store: Store, pageId: string | null, read: Read) {
  if (!read.picture) return;
  const bytes = Uint8Array.from(atob(read.picture.slice(read.picture.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  read.picture = null;
  const file = new File([bytes], `${siteOf(read.info.url)}.jpg`, { type: "image/jpeg" });
  read.info.picture = store.attachments.add(file, { insert: () => {}, replace: () => {} }, pageId).name;
}

export interface LinkReader {
  // Reads the page of the card `id`. `again`: the member opened the card to
  // edit it, so it is asked for and read afresh.
  read(id: string, again?: boolean): void;
  // Goes on with cards that came back, such as after a redo.
  look(): void;
  stop(): void;
}

export function linkReader(store: Store, api: SurfaceApi, pageId: string | null, readOnly: () => boolean): LinkReader {
  const { generation } = store;
  let stopped = false, running = false;
  // Pages are being read, after a yes.
  let reading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = waitingIds(store);
  // Cards that wait for a later try don't say Loading again.
  const late = new Set<string>();
  const mine = new Set<string>();
  const over = () => stopped || store.stale(generation);

  const forget = (id: string) => {
    waiting = waiting.filter((w) => w !== id);
    setWaiting(store, waitingIds(store).filter((w) => w !== id));
    show();
  };
  const next = () => waiting.map((id) => api.node(id)).filter((n) => n?.type === "link");
  // Marks the cards being read.
  const show = (on = reading) => {
    const ids = on ? next().map((n) => n!.id).filter((id) => !late.has(id)) : [];
    setLoading(new Set([...loading()].filter((id) => !mine.has(id)).concat(ids)));
    mine.clear();
    for (const id of ids) mine.add(id);
  };
  const put = async (id: string, url: string, info: LinkInfo | null) => {
    while (!over() && !api.amend(id, (n: CanvasNode) => withInfo(n, url, info))) await new Promise((r) => setTimeout(r, BUSY_MS));
  };

  async function run() {
    if (running || over() || readOnly() || !next().length) return;
    running = true;
    clearTimeout(timer);
    timer = undefined;
    try {
      if (linksAnswer(store) !== "allowed") {
        const asked = !!load(`${ASKED}.${personKey(store)}`);
        // The card shows its address while the question is open.
        if (asked || !(await ask(store))) {
          if (over()) return;
          for (const n of next()) {
            forget(n!.id);
            if (n!.type === "link") await put(n!.id, n!.url, null);
          }
          return;
        }
      }
      reading = true;
      for (let n = next()[0]; n?.type === "link" && !over(); n = next()[0]) {
        show();
        const { id, url } = n;
        // Settings may have turned the answer off since the last page.
        const read = readable(url) && linksAnswer(store) === "allowed" ? await readPage(store, url) : null;
        if (over()) return;
        // Deleted for good, or undone, which a redo brings back with its title.
        const now = api.node(id, true);
        if (now?.type === "link" && now.url === url) {
          if (read) keepPicture(store, pageId, read);
          await put(id, url, read?.info ?? null);
          if (over()) return;
        }
        // The address was changed while the old one was read: read the new one.
        if (now?.type !== "link" || now.url === url) forget(id);
      }
    } catch {
      for (const n of next()) late.add(n!.id);
      if (!over()) timer = setTimeout(() => { timer = undefined; void run(); }, AGAIN_MS);
    } finally {
      running = reading = false;
      show();
    }
  }

  return {
    read(id, again = false) {
      const node = api.node(id);
      if (node?.type !== "link" || neverRunsSaved(store) || !personKey(store) || !readable(node.url)) return;
      const add = () => {
        late.delete(id);
        waiting = [...waiting.filter((w) => w !== id), id];
        setWaiting(store, [...waitingIds(store).filter((w) => w !== id), id]);
        void run();
        // A run under way reads this one too.
        show();
      };
      if (!again) return add();
      pagesOf(store).delete(node.url);
      if (linksAnswer(store) === "allowed") return add();
      void ask(store).then((yes) => { if (yes && !over()) add(); });
    },
    look: () => void (waiting.length && !timer && run()),
    stop() {
      stopped = true;
      clearTimeout(timer);
      show(false);
    }
  };
}
