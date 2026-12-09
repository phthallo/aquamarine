// Questions asked about words in a note, answered by the model and kept on
// the server beside the note until the person dismisses them. One list per
// note, read once per session.
import { createSignal, type Accessor, type Setter } from "solid-js";
import { isLocal, type Store } from "./store";
import type { AiRun, NoteComment, NoteCommentData } from "./types";

// The server keeps at most this many per person and note.
export const COMMENT_LIMIT = 100;
const POLL_MS = 1000;

interface Entry { list: Accessor<NoteComment[]>; set: Setter<NoteComment[]> }
const notes = new Map<string, Entry>();
// Runs this session is already waiting on, by comment id.
const waiting = new Set<string>();

function entry(store: Store, pageId: string): Entry {
  const key = `${store.accountId ?? ""}/${pageId}`;
  let e = notes.get(key);
  if (e) return e;
  const [list, set] = createSignal<NoteComment[]>([]);
  e = { list, set };
  notes.set(key, e);
  void store.api.aiComments(pageId).then((rows) => {
    const known = new Set(rows.map((r) => r.id));
    set((now) => [...rows, ...now.filter((c) => !known.has(c.id))]);
    // An answer still on its way when the note was last open.
    for (const c of rows) if (c.data && c.data.answer == null && !c.data.failed && c.data.run_id) void follow(store, pageId, c.id, c.data.run_id);
  }, () => { /* offline: none shown */ });
  return e;
}

// The note's answers, oldest first. Empty for a note not yet saved.
export function noteComments(store: Store, pageId: string | null): NoteComment[] {
  if (!pageId || isLocal(store.serverId(pageId))) return [];
  return entry(store, store.serverId(pageId)).list();
}

function patch(store: Store, pageId: string, id: string, data: NoteCommentData) {
  entry(store, pageId).set((now) => now.map((c) => (c.id === id ? { ...c, data } : c)));
}

function answerOf(run: AiRun): Pick<NoteCommentData, "answer" | "failed"> {
  if (run.status === "failed") return { answer: run.error || "No answer came back.", failed: true };
  return { answer: run.reply?.trim() || run.question?.text || "No answer came back.", failed: false };
}

async function follow(store: Store, pageId: string, id: string, runId: string) {
  if (waiting.has(id)) return;
  waiting.add(id);
  try {
    let run = await store.api.aiRunStatus(runId);
    while (run.status === "running") {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (!entry(store, pageId).list().some((c) => c.id === id)) return;
      run = await store.api.aiRunStatus(runId);
    }
    store.ai.track(run);
    const now = entry(store, pageId).list().find((c) => c.id === id);
    if (!now?.data) return;
    if (run.status !== "failed" && !run.reply?.trim() && !run.question?.text) {
      // Another session may have saved the answer and had the reply cleared.
      const saved = (await store.api.aiComments(pageId)).find((c) => c.id === id)?.data;
      if (saved?.answer != null) { patch(store, pageId, id, saved); return; }
    }
    const data = { ...now.data, ...answerOf(run) };
    patch(store, pageId, id, data);
    const { sealed } = await store.api.saveAiComment(pageId, id, data, true);
    // Not earlier: until the sealed answer is saved, a reopened note reads it from the run.
    if (sealed) void store.api.forgetAiReply(runId).catch(() => { /* the reply stays */ });
  } catch {
    // Shown as asked; the next time the note opens it is checked again.
  } finally {
    waiting.delete(id);
  }
}

// Asks the model about `quote` and keeps the question on the note at once,
// its answer once it arrives. False when the note has no server id yet or
// keeps as many answers as it may.
export async function askAbout(store: Store, pageId: string, quote: string, question: string): Promise<boolean> {
  const page = store.serverId(pageId);
  if (isLocal(page)) return false;
  const e = entry(store, page);
  if (e.list().length >= COMMENT_LIMIT) return false;
  const id = crypto.randomUUID();
  let data: NoteCommentData = { quote, question, answer: null, run_id: null };
  e.set((now) => [...now, { id, page_id: page, data, created_at: new Date().toISOString() }]);
  try {
    await store.api.saveAiComment(page, id, data, false);
    const run = await store.aiRun(question, { selection: quote, page_id: page, light: true });
    data = { ...data, run_id: run.id };
    patch(store, page, id, data);
    await store.api.saveAiComment(page, id, data, true);
    void follow(store, page, id, run.id);
  } catch (err) {
    data = { ...data, answer: (err as Error).message || "That didn't work. Try again.", failed: true };
    patch(store, page, id, data);
    void store.api.saveAiComment(page, id, data, true).catch(() => { /* shown for this session */ });
  }
  return true;
}

export function dismissComment(store: Store, pageId: string, id: string) {
  const page = store.serverId(pageId);
  waiting.delete(id);
  entry(store, page).set((now) => now.filter((c) => c.id !== id));
  void store.api.deleteAiComment(page, id).catch(() => { /* gone for this session */ });
}
