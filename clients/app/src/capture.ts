import type { Store } from "./store";
import type { AiBlock, AiRun } from "./types";
import { aiNote, entryAnchor, journalEntry, withAddition, withJournalEntry, withoutJournalEntry } from "./journal";
import { note } from "./notify";

// A task line typed without the AI: "- [ ] call mum", "[ ] call mum".
const TASK_LINE = /^\s*(?:-\s*)?\[\s?\]\s+(.+)$/;

type JournalBlock = Extract<AiBlock, { type: "journal" }>;

export interface CaptureMessage {
  id: string;
  text: string;
  chip: boolean;
  // The daily note and the text written into it for this message, until
  // undone. Null when the note could not be written.
  pageId: string | null;
  written: string | null;
  run: AiRun | null;
  // Tasks added without the AI.
  tasks: number;
  error: string | null;
}

let count = 0;

// The capture chat: the user writes about their day. Each message goes into
// today's daily note word for word, on this device, so it works with
// encrypted notes and offline. With the AI on, it then reads the message
// and saves events, tasks and people as it goes, each with Undo.
export class CaptureChat {
  // Copies for showing; `live` holds the ones the work changes.
  messages: CaptureMessage[] = [];
  private live = new Map<string, CaptureMessage>();
  private conversation: string | undefined;

  constructor(private store: Store) {}

  get busy() { return this.messages.some((m) => m.run?.status === "running"); }

  clear() {
    this.messages = [];
    this.live.clear();
    this.conversation = undefined;
  }

  // Messages are handled one at a time, in order: each run continues the
  // conversation the one before started, and each journal write reads the
  // note the one before wrote. `chip`: an answer picked from the AI's
  // buttons, which are its words, so it stays out of the journal.
  send(text: string, { chip = false } = {}) {
    text = text.trim();
    if (!text) return this.queue;
    const generation = this.store.generation;
    const message: CaptureMessage = { id: `c${++count}`, text, chip, pageId: null, written: null, run: null, tasks: 0, error: null };
    this.live.set(message.id, message);
    this.messages = [...this.messages, { ...message }];
    this.store.changed();
    const next = () => this.handle(message, generation);
    this.queue = this.queue.then(next, next);
    return this.queue;
  }
  private queue: Promise<void> = Promise.resolve();

  // Without the AI: the message as a task in place of the journal entry.
  async toTask(id: string) {
    const message = this.live.get(id);
    if (!message || message.tasks) return;
    await this.store.capture(message.text);
    message.tasks = 1;
    await this.unjournal(id);
    this.update(message);
  }

  private async handle(message: CaptureMessage, generation: number) {
    const store = this.store;
    if (store.stale(generation)) return;
    if (!message.chip) await this.journal(message);
    if (store.stale(generation)) return;
    const from = message.pageId && message.written ? { pageId: message.pageId, anchor: entryAnchor(message.written) } : undefined;
    if (!store.aiEnabled || store.offline) {
      for (const line of message.text.split("\n")) {
        const task = line.match(TASK_LINE)?.[1];
        if (task) { await store.capture(task.trim(), from); message.tasks++; }
      }
      return this.update(message);
    }
    const text = message.text;
    const journal = from ? { journal_page_id: from.pageId, ...(from.anchor && { journal_anchor: from.anchor }) } : {};
    try {
      let run = await store.api.aiRun(text, { capture: true, screen: "capture", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...journal }, this.conversation);
      this.conversation = run.conversation_id;
      for (let delay = 300; ; delay = 1000) {
        if (store.stale(generation)) return;
        this.put(message, run);
        if (run.status !== "running") break;
        await new Promise((r) => setTimeout(r, delay));
        run = await store.api.aiRunStatus(run.id);
      }
    } catch (e) {
      if (store.stale(generation)) return;
      message.error = (e as Error).message || "The AI didn't answer.";
      return this.update(message);
    }
    await this.settle(message, generation);
  }

  // Takes the message's text back out of the daily note.
  async unjournal(id: string) {
    const message = this.live.get(id);
    if (!message?.pageId || !message.written) return;
    const body = await this.body(message.pageId);
    const next = body == null ? null : withoutJournalEntry(body, message.written);
    if (next == null) {
      note("That entry was edited in the daily note, so it was left there.", "error");
      return;
    }
    await this.store.updatePage(message.pageId, { body: next });
    // Tasks the run made would otherwise link to an entry that is gone.
    for (const made of message.run?.actions ?? []) {
      const action = this.store.ai.latest(made);
      const id = action.result?.id;
      if (action.tool === "tasks_create" && action.status === "applied" && id && action.arguments.page_id === message.pageId) {
        await this.store.updateTask(id, { page_id: null, source_anchor: null });
      }
    }
    message.written = null;
    this.update(message);
  }

  private async journal(message: CaptureMessage) {
    try {
      const page = await this.store.dailyPage();
      const body = await this.body(page.id);
      if (body == null) throw new Error("Today's note couldn't be opened.");
      const entry = journalEntry(new Date(), message.text);
      await this.store.updatePage(page.id, { body: withJournalEntry(body, entry) });
      message.pageId = page.id;
      message.written = entry;
    } catch (e) {
      message.error = `Not in today's note: ${(e as Error).message}`;
    }
    this.update(message);
  }

  // After the run, done or failed: saves the events the server left to
  // this device (an encrypted calendar) and fetches what the run changed.
  // A finished run then adds its note under the entry, and a message that
  // was only a task leaves the journal.
  private async settle(message: CaptureMessage, generation: number) {
    const store = this.store;
    const run = message.run;
    if (!run || run.status === "running") return;
    const waiting = run.actions.filter((a) => a.tool === "events_create" && store.ai.latest(a).status === "proposed");
    for (const action of waiting) {
      await store.ai.decide(store.ai.latest(action), "apply");
      if (store.stale(generation)) return;
    }
    const saved = run.actions.filter((a) => a.status === "applied" && !waiting.includes(a));
    if (saved.length) await store.ai.reload(saved);
    if (store.stale(generation) || run.status !== "done") return this.update(message);

    const addition = run.blocks?.find((b): b is JournalBlock => b.type === "journal");
    const onlyTasks = run.actions.length > 0 && run.actions.every((a) => a.tool === "tasks_create");
    if (onlyTasks && !addition) {
      await this.unjournal(message.id);
    } else if (addition && message.pageId && message.written) {
      const body = await this.body(message.pageId);
      const added = aiNote(addition.text);
      const next = body == null ? null : withAddition(body, message.written, added);
      if (next != null) {
        await store.updatePage(message.pageId, { body: next });
        message.written = `${message.written}\n\n${added}`;
      }
    }
    this.update(message);
  }

  private put(message: CaptureMessage, run: AiRun) {
    message.run = run;
    this.store.ai.track(run);
    this.update(message);
  }

  private async body(id: string): Promise<string | null> {
    const known = this.store.pages.get(id);
    if (known?.body != null) return known.body;
    try {
      return (await this.store.loadPage(id)).body ?? null;
    } catch {
      return null;
    }
  }

  private update(message: CaptureMessage) {
    this.messages = this.messages.map((m) => (m.id === message.id ? { ...message } : m));
    this.store.changed();
  }
}
