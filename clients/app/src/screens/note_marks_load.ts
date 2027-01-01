import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { isLocal, type Store } from "../store";
import type { MarksPage } from "../editor/marks";
import { PANE_SHOWN } from "../ui/responsive";
import type { NoteEdit } from "../editor/note_edit";

// The note's change marks (note_marks.tsx draws them), and the report that
// the note is on screen, which makes agents wait (ai/etiquette.rs).

// After a save of the member's own, the marks are not fetched again.
const OWN_SAVE_MS = 4000;
const RELOAD_MS = 1500;

export function noteMarks(store: Store, noteId: () => string | null, updated: () => string | undefined, typedAt: () => number) {
  // Memos, so a new copy of the same page is not a new note.
  const id = createMemo(noteId);
  const updatedAt = createMemo(updated);
  const [page, setPage] = createSignal<MarksPage | null>(null);
  // The member's last edit of the note with an agent (note_agent.tsx).
  const [edit, setEdit] = createSignal<NoteEdit | null>(null);
  // The page's changes have their texts. Each can hold the whole note twice,
  // so they are fetched only once the member asks to see the changes.
  const [texts, setTexts] = createSignal(false);
  let wantTexts = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fetchMarks = async () => {
    const at = id(), full = wantTexts;
    if (!at || isLocal(at)) { batch(() => { setPage(null); setEdit(null); }); return; }
    const got = await store.api.get<MarksPage>(`/records/page/${at}/marks?seen=1${full ? "" : "&texts=0"}`);
    if (id() !== at || full !== wantTexts) return;
    batch(() => { setPage(got.marks.length ? got : null); setEdit(got.edit ?? null); setTexts(full); });
  };
  // Offline: the marks show on the next load.
  const load = () => fetchMarks().catch(() => {});
  const loadTexts = async () => {
    wantTexts = true;
    try {
      await fetchMarks();
    } catch (e) {
      wantTexts = texts();
      throw e;
    }
  };
  createEffect(on(id, () => { wantTexts = false; batch(() => { setPage(null); setEdit(null); setTexts(false); }); void load(); }));
  // The note changed elsewhere, such as an agent's save.
  createEffect(on(updatedAt, () => {
    clearTimeout(timer);
    if (Date.now() - typedAt() < OWN_SAVE_MS) return;
    timer = setTimeout(() => void load(), RELOAD_MS);
  }, { defer: true }));
  onCleanup(() => clearTimeout(timer));
  return { page, edit, texts, load, loadTexts, seen: () => setPage((p) => p && { ...p, unseen: 0 }) };
}

// While the member uses the note it is reported on screen every RENEW_MS;
// the server's lease (VIEW_LEASE, 90 s) runs out soon after they stop, leave
// or hide the window.
const RENEW_MS = 45_000;
const USED_WITHIN_MS = 5 * 60_000;

export function reportViewing(store: Store, noteId: () => string | null, focused: () => boolean, hidden: () => boolean) {
  const id = createMemo(noteId);
  let usedAt = Date.now();
  let reported: string | null = null;
  // After a workspace switch or sign-out nothing more is sent and the lease
  // runs out, so the note's id never reaches the next workspace.
  const as = () => `${store.api.token}\n${store.api.account}`;
  const openedAs = as();
  const used = () => { usedAt = Date.now(); };
  const path = (at: string) => `/records/page/${at}/viewing`;
  const leave = () => {
    if (!reported) return;
    if (as() === openedAs) void store.api.delete(path(reported)).catch(() => {});
    reported = null;
  };
  const report = () => {
    const at = id();
    if (as() !== openedAs) { reported = null; return; }
    if (reported && reported !== at) leave();
    if (!at || isLocal(at) || document.visibilityState === "hidden" || hidden() || Date.now() - usedAt > USED_WITHIN_MS) { leave(); return; }
    reported = at;
    void store.api.put(path(at), { focused: focused() }).catch(() => {});
  };
  const visible = () => { if (document.visibilityState === "hidden") leave(); else { used(); report(); } };
  for (const type of ["pointerdown", "keydown", "wheel"]) window.addEventListener(type, used, { capture: true, passive: true });
  document.addEventListener("visibilitychange", visible);
  // Shown or hidden as a tab of a pane.
  const shown = () => { if (hidden() === !!reported) report(); };
  document.addEventListener(PANE_SHOWN, shown);
  const every = setInterval(report, RENEW_MS);
  createEffect(on(id, report));
  onCleanup(() => {
    clearInterval(every);
    for (const type of ["pointerdown", "keydown", "wheel"]) window.removeEventListener(type, used, { capture: true });
    document.removeEventListener("visibilitychange", visible);
    document.removeEventListener(PANE_SHOWN, shown);
    leave();
  });
}
