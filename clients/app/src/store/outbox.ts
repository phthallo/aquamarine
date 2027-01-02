import { Api, ApiError, staysQueued, Superseded } from "../api";
import type { CalendarEvent, Page, Task } from "../types";
import { wasmLoaded, wasmReady } from "../wasm";
import { mergeLines } from "../text_merge";
import { holdsEdit, mergeKeepingBoth, mergeWords } from "../word_merge";
import { withEntriesOf } from "../journal";
import { CONFLICT_COPY, relink, type Sealable, KEY_WAIT, KEY_LOST, DROPPED, DROPPED_KEPT, type Entry, type ExtensionRecordWrite, type NotesEdit, ExtensionNotReady, isLocal, isCreate, madeIds, names, sameRecord, editsRecord, DELETES, RETRY_FIRST, RETRY_MOST, DRAFTS, withAddedLines, capturedIds, splitEntry, ORIGINAL_GONE, withSkip } from "./shared";
import { StoreSync } from "./sync";
import type { Store } from "../store";
import { timeEdits } from "../task_times";
import { isClosed } from "../task_status";

type QueuedNotes = Extract<Entry, { kind: "task.update" | "ext_record" }> & { base_notes: string };
const editsNotes = (e: Entry): e is QueuedNotes => (e.kind === "task.update" || e.kind === "ext_record") && e.base_notes != null;
const taskOf = (e: QueuedNotes) => (e.kind === "task.update" ? e.id : e.record);
const ownNotes = (e: QueuedNotes) => e.own_notes ?? ((e.kind === "task.update" ? e.attrs.notes : e.body?.notes) as string | null | undefined) ?? "";

type TaskCreate = Extract<Entry, { kind: "task.create" }>;

const RECORDS_SETTLE = 200;

export abstract class StoreOutbox extends StoreSync {
  protected forgetSnooze(_key: string) {}
  holdRecords() { this.recordsHeld++; }
  // Writes made outside a command or action, close together, render once. The
  // feed doesn't report them in the demo or while the device is offline.
  recordsWritten() {
    if (this.recordsHeld) { this.recordsWaiting = true; return; }
    this.recordsTimer ??= setTimeout(() => {
      this.recordsTimer = null;
      if (this.recordsHeld) { this.recordsWaiting = true; return; }
      this.moveRecords();
      this.changed();
    }, RECORDS_SETTLE);
  }
  queueExtensionWrite(write: ExtensionRecordWrite) { this.enqueue({ kind: "ext_record", ...write }); }
  // An extension's writes still queued, oldest first.
  extensionWrites(ext: string, collection?: string): ExtensionRecordWrite[] {
    return this.outbox.filter((e): e is Extract<Entry, { kind: "ext_record" }> => e.kind === "ext_record" && e.ext === ext && (collection == null || e.collection === collection));
  }
  // True when it moved extensionRecordsVersion on.
  releaseRecords() {
    this.recordsHeld = Math.max(0, this.recordsHeld - 1);
    if (this.recordsHeld || !this.recordsWaiting) return false;
    this.recordsWaiting = false;
    this.moveRecords();
    return true;
  }
  // Writes not yet taken by the server, drafts included, so signing out
  // still warns about them.
  get pending() { return this.outbox.length; }

  // Drafts --------------------------------------------------------------
  // The local ids of records whose create the server refused.
  protected draftIds() {
    return new Set(this.outbox.flatMap((e) => (isCreate(e) && e.refused != null ? madeIds(e) : [])));
  }
  // A refused create, a write held for this device's key, or a write naming
  // a record either is about.
  protected waitsOnDraft(e: Entry, drafts = this.draftIds()) {
    return e.refused != null || this._unopenable.has(e) || names(e).some((id) => typeof id === "string" && drafts.has(id));
  }
  // The ids of records with an edit held for this device's key.
  protected keyWaitIds() {
    return new Set(this.outbox.flatMap((e) => ((e.refused === KEY_WAIT || this._unopenable.has(e)) && "id" in e && typeof e.id === "string" ? [e.id] : [])));
  }
  // Why the latest edit to `id` is not saved yet, while it is held for this device's key.
  keyWait(id: string): string | null {
    if (this.keyLostEntries(id).length) return KEY_LOST;
    return this.keyWaitIds().has(id) ? KEY_WAIT : null;
  }
  // Why an event made or changed on this device is not saved on the server
  // yet, while the server can't be reached or the write waits for this
  // device's key.
  eventNotSent(id: string): string | null {
    if (!this.outbox.some((e) => (e.kind === "event.create" || e.kind === "event.update") && e.id === id)) return null;
    return this.keyWait(id) ?? (this.offline ? "waiting for the connection" : null);
  }
  protected keyLostEntries(id: string) {
    return this.outbox.filter((e) => this._unopenable.has(e) && "id" in e && e.id === id);
  }
  // Whether `id` has an edit kept for a device key this device no longer
  // has, which only discarding it can clear.
  keyLost(id: string) {
    return this.keyLostEntries(id).length > 0;
  }
  // Drops the edits to `id` kept for a lost device key, so later writes to
  // it are sent; the note goes back to the server's version, and a note
  // the server never had goes.
  discardKeyLost(id: string) {
    const lost = this.keyLostEntries(id);
    if (!lost.length) return;
    this.outbox = this.outbox.filter((e) => !lost.includes(e));
    const create = lost.find(isCreate);
    if (create) this.dropCreate(create);
    // Offline, the next refresh brings the server's version.
    void this.revert(create ?? lost[0], this._generation).catch(() => {}).then(() => this.flush());
  }
  protected draftOf(id: string) {
    return this.outbox.find((e): e is Extract<Entry, { uid: string }> => isCreate(e) && e.refused != null && madeIds(e).includes(id));
  }
  // The records whose create the server refused and that are still on this
  // device, by the id each is shown under. A capture made several tasks,
  // and its first may since have been deleted here.
  get notSaved(): { id: string; kind: "task" | "page" }[] {
    return this.outbox.flatMap((e): { id: string; kind: "task" | "page" }[] => {
      if (!isCreate(e) || e.refused == null) return [];
      if (e.kind === "page.create") return this.pages.has(e.id) ? [{ id: e.id, kind: "page" as const }] : [];
      const id = madeIds(e).find((i) => this.tasks.has(i) || [...this.subtasks.values()].some((list) => list.some((t) => t.id === i)));
      return id ? [{ id, kind: "task" as const }] : [];
    });
  }

  // Why the server refused to make this record, while it is a draft.
  draftError(id: string): string | null {
    return this.draftOf(id)?.refused ?? null;
  }

  // Sends a draft's create again with the record as it is now: edits made
  // since the refusal are queued behind the create, which would be refused
  // again with its old text.
  async retryDraft(id: string): Promise<void> {
    const create = this.draftOf(id);
    if (!create) return;
    // Restored sealed, the draft's text is blank until this device opens it.
    if (create.sealed || (this.pages.has(create.id) && this._unopened.has(this.pages.get(create.id)!))) await this.openSaved();
    if (create.sealed || (this.pages.has(create.id) && this._unopened.has(this.pages.get(create.id)!))) return;
    if (create.kind === "task.create") {
      const task = this.tasks.get(create.id) ?? [...this.subtasks.values()].flat().find((t) => t.id === create.id);
      if (task) create.attrs = { ...create.attrs, ...Object.fromEntries(Object.keys(create.attrs).map((k) => [k, task[k as keyof Task]])), title: task.title };
    } else if (create.kind === "page.create") {
      const page = this.pages.get(create.id);
      if (page) Object.assign(create, { title: page.title, body: page.body ?? create.body, parent_id: page.parent_id ?? null });
    } else if (create.kind === "capture") {
      // Lines deleted since go; the rest are sent as their titles now read.
      const ids = madeIds(create).filter((i) => this.tasks.has(i));
      const gone = madeIds(create).filter((i) => !ids.includes(i));
      this.outbox = this.outbox.filter((e) => !("id" in e && e !== create && gone.includes(e.id)));
      if (!ids.length) return this.discardDraft(id);
      create.id = ids[0];
      create.text = ids.map((i) => this.tasks.get(i)!.title).join("\n");
      if (ids.length > 1) create.more = ids.slice(1);
      else delete create.more;
    }
    delete create.refused;
    this.snapshot();
    this.changed();
    // A flush still finishing passed the create over while it was refused.
    await this._flushing;
    await this.flush();
  }

  // Sends the create that made `id`, when the server can be reached, and
  // answers why the server refused it, or null.
  async refusalOf(id: string): Promise<string | null> {
    await this.flush();
    const reason = this._refusals.get(id) ?? null;
    this._refusals.delete(id);
    return reason;
  }

  // Notes made on this device and dropped on purpose (discarded, or refused
  // by the server), by local id, so the workspace folder does not read
  // their files back as notes. The newest DROPPED_KEPT are kept.
  droppedNote(id: string) {
    try {
      return (JSON.parse(this.read(DROPPED) || "[]") as string[]).includes(id);
    } catch {
      return false;
    }
  }

  protected dropNote(id: string) {
    if (!isLocal(id) || this.droppedNote(id)) return;
    let ids: string[] = [];
    try { ids = JSON.parse(this.read(DROPPED) || "[]"); } catch { /* starts over */ }
    try {
      this.write(DROPPED, JSON.stringify([...ids, id].slice(-DROPPED_KEPT)));
    } catch (e) {
      console.warn("The dropped notes could not be saved", e);
    }
  }

  // Drops a draft and the writes that wait for it.
  discardDraft(id: string) {
    const create = this.draftOf(id);
    if (!create) return;
    this.dropCreate(create);
    void this.revert(create, this._generation);
  }

  // Writes -----------------------------------------------------------------

  // What a screen still open does when the server refuses its write.
  protected _whenRefused = new WeakMap<Entry, (refusal?: ApiError) => void>();

  // Queues an entry and starts a flush. The local change is already made.
  protected enqueue(entry: Entry, whenRefused?: (refusal?: ApiError) => void) {
    if (whenRefused) this._whenRefused.set(entry, whenRefused);
    entry.at ??= Date.now();
    // A screen may still hold the local id of a record whose create was answered.
    for (const [local, id] of this.adopted) relink([entry], local, id);
    if ("id" in entry) this._refusals.delete(entry.id);
    this.outbox.push(entry);
    this.snapshot();
    this.changedFor(entry);
    this.flush();
  }

  // Sends queued writes in order. Stops at the first the server cannot be
  // reached for and leaves it queued; drops one the server refused.
  flush(): Promise<void> {
    this._flushing ??= this.loadOutbox().then(() => this.runFlush()).finally(() => { this._flushing = null; });
    return this._flushing;
  }

  protected async runFlush() {
    const generation = this._generation;
    // Writes kept from before go first; until they are read, nothing is sent.
    if (this._outboxKey == null || this.keychainLocked) return;
    // Not awaited when nothing waits: the first write goes out before anything else can run.
    // Writes kept for the device key open first, so their notes show them while they wait.
    if (this.outbox.some((e) => e.sealed?.device && !this._unopenable.has(e))) {
      await this._opening;
      await this.openSaved();
      if (this.stale(generation)) return;
      for (const e of this.outbox) if (e.sealed?.device) this._unopenable.add(e);
    }
    if (this.outbox.some((e) => e.refused === KEY_WAIT)) await this.releaseKeyWaits();
    if (this.listRefused()) this.changed();
    const asked = new Set<Entry>();
    const firstSent = new Map<Entry, number>();
    const held = new Set<Entry>();
    let answers = true;
    while (!this.stale(generation) && !this._flushHalted) {
      // A task the server gave no answer about is asked for again at the next
      // sync, so the other writes don't wait for one lookup after another.
      const stray: TaskCreate | false | undefined = answers && this.strays().find((e) => !asked.has(e) && !this.unanswered.has(this.parentThere.get(e.attrs.parent_id!) === false ? e.uid : e.attrs.parent_id!));
      if (stray) {
        asked.add(stray);
        answers = !(await this.settleStray(stray, generation) instanceof ApiError);
        continue;
      }
      const drafts = new Set([...this.draftIds(), ...this.keyWaitIds(), ...this.heldStrays()]);
      // A record's writes wait out a retry it was told to wait for.
      const now = Date.now();
      const waiting = this.outbox.filter((e) => e.retryAt != null && e.retryAt > now);
      // An extension's writes wait until it runs on this device.
      const entry = this.outbox.find((e) => !this.waitsOnDraft(e, drafts) && (e.kind !== "ext_record" || !!this.extensionSender?.ready(e.ext)) && !waiting.some((w) => w === e || sameRecord(w, e)));
      if (!entry) {
        if (waiting.length) this.retryAt(Math.min(...waiting.map((w) => w.retryAt!)));
        break;
      }
      // Restored sealed: it waits until this device can open it. An opening
      // started before the outbox was read does not cover it.
      if (entry.sealed) {
        await this._opening;
        await this.openSaved();
      }
      if (this.stale(generation)) return;
      // Kept for a device key this device no longer has: it waits, with the
      // writes to its record, and the others go on.
      if (entry.sealed?.device) {
        this._unopenable.add(entry);
        continue;
      }
      if (entry.sealed) return;
      const again = !!entry.tried;
      if ((isCreate(entry) || entry.kind === "page.favorite") && !again) {
        entry.tried = true;
        this.snapshot();
      }
      // Its tasks can come from the server before its answer does, so what reads them waits for this.
      if (entry.kind === "capture") {
        const capturing = this.capturing = capturedIds(entry.uid, madeIds(entry).length).then((ids) => { this.captured.set(entry.uid, ids); }, () => {})
          .then(() => { if (this.capturing === capturing) this.capturing = null; });
      }
      try {
        this._sending = entry;
        if (!firstSent.has(entry)) firstSent.set(entry, Date.now());
        await this.send(entry, generation, again);
        this._sending = null;
        if (this.stale(generation)) return;
        this.offline = false;
      } catch (e) {
        this._sending = null;
        if (this.stale(generation)) return;
        if (e instanceof ExtensionNotReady) continue;
        if (!(e instanceof ApiError)) throw e;
        // A deploy replaces the server: sent again, with no error yet.
        if (this.api.inGap(e, firstSent.get(entry)!)) {
          await this.api.pause();
          continue;
        }
        if (e.status === 0 && !held.has(entry) && Api.gap) {
          held.add(entry);
          if (await this.api.answers()) continue;
          if (this.stale(generation)) return;
        }
        // Another device turned on end-to-end encryption since this one
        // last looked: read the keys again and seal the write this time.
        if (e.status === 403 && e.data?.locked && !this._resealed.has(entry)) {
          this._resealed.add(entry);
          await this.api.sealing?.reload().catch(() => {});
          continue;
        }
        if ((e.status === 404 || e.status === 410) && entry.kind === "task.create" && entry.attrs.parent_id) {
          const settled = await this.settleStray(entry, generation, true);
          if (this.stale(generation)) return;
          if (settled instanceof ApiError) {
            this.fail(settled);
            this.changed();
            return;
          }
          if (settled) continue;
        }
        // Another device deleted the record this create made, after an
        // attempt whose answer was lost.
        if (e.status === 410 && isCreate(entry)) {
          const deleted = this.outbox.some((o) => o.kind === "task.delete" && o.id === entry.id);
          if (!deleted && entry.kind === "task.create" && entry.attrs.parent_id) this.sayLost(this.outbox.filter((o) => editsRecord(o) && sameRecord(o, entry)));
          this.dropCreate(entry, deleted ? undefined : []);
          this.dropNoteOf(entry);
          await this.revert(entry, generation);
          continue;
        }
        // Published from another device after this one queued the archive, or
        // deleted before Undo stops skipping its day.
        const refusal = e.status === 409 && entry.kind === "page.archive"
          ? new ApiError(409, "Not archived: this note was published from another device.")
          : e.status === 404 && entry.kind === "event.update" && entry.skip && !entry.skip.on ? new ApiError(404, ORIGINAL_GONE) : e;
        // Its record was merged into another one meanwhile.
        if (e.data?.merged_into) {
          try {
            await (await import("../late_changes")).passOn(this as unknown as Store, entry, e.data.merged_into);
          } catch (failed) {
            if (this.stale(generation)) return;
            console.warn("A change to a merged record could not be passed on yet", failed);
            this.retryLater(entry);
            continue;
          }
          if (this.stale(generation)) return;
          this.dequeue(entry);
          this.snapshot();
          this.changedFor(entry);
          continue;
        }
        // A skipped day whose event kept changing goes with the next flush, and
        // the writes behind it wait: one may be the event made in its place.
        if (staysQueued(e) || (e.status === 409 && e.data?.event)) {
          this.fail(refusal);
          this.changed();
          return;
        }
        // An encrypted record or a task's notes that kept changing while the
        // edit was merged and resent: the write stays queued, as a note edit
        // does, and its record's writes wait a while before the next try.
        if (e.status === 409 && (e.data?.task || (entry.kind === "ext_record" && (e.data?.fields_changed || (entry.op === "update" && entry.changes))))) {
          this.retryLater(entry);
          continue;
        }
        // Another member deleted the record: every change queued for it
        // goes, said once, and the record is not brought back. A delete of
        // it has nothing left to do.
        if (e.status === 404 && (editsRecord(entry) || DELETES.has(entry.kind))) {
          // The whole workspace may be gone. Leaving it waits for this
          // flush, so it starts once the flush has ended.
          if (await this.goneFrom(e)) {
            void this._flushing?.catch(() => {}).then(() => this.leaveIfGone(e)).catch(() => {});
            return;
          }
          if (this.stale(generation)) return;
          if (DELETES.has(entry.kind)) {
            if (entry.kind === "event.delete") this.settleEvent([entry.id], null);
            this.dequeue(entry);
            this.snapshot();
            this.changedFor(entry);
            continue;
          }
          const lost = this.outbox.filter((other) => other === entry || sameRecord(other, entry));
          this.outbox = this.outbox.filter((other) => !lost.includes(other));
          this.sayLost(lost, entry.kind === "ext_record" ? e.message : undefined);
          await this.revert(entry, generation);
          continue;
        }
        // Note or event text this device has no key to seal stays queued,
        // held until the key arrives (releaseKeyWaits), never reverted.
        if (refusal.data?.locked && splitEntry(entry) && (!isCreate(entry) || entry.kind === "event.create" || this.keepsDraft(entry))) {
          entry.refused = KEY_WAIT;
          this.dispatchEvent(new CustomEvent("refused-locked", { detail: `Not saved: ${KEY_WAIT}.` }));
          this.snapshot();
          this.changed();
          continue;
        }
        // A draft says "Not saved" where it is shown and in the sync status,
        // so only a refusal that wants the encryption settings is also told,
        // and the sync is not failed: its Retry would only refresh.
        const draft = isCreate(entry) && this.keepsDraft(entry);
        if (!draft) this.fail(refusal);
        if (refusal.data?.locked) this.dispatchEvent(new CustomEvent("refused-locked", { detail: refusal.message }));
        else if (!draft) this.dispatchEvent(new CustomEvent("refused", { detail: refusal.message }));
        if (draft) {
          entry.refused = refusal.message;
          this.listRefused();
          this.snapshot();
          this.changed();
          continue;
        }
        this.passNotesOn(entry);
        if ("id" in entry) this._refusals.set(entry.id, refusal.message);
        if (isCreate(entry)) this.dropCreate(entry);
        else this.dequeue(entry);
        this.dropNoteOf(entry);
        this._whenRefused.get(entry)?.(refusal);
        // The day still shows, so the event made in its place would be a second one.
        const skipped = entry.kind === "event.update" && entry.skip?.on ? entry.skip.day : null;
        const inPlace = skipped && this.outbox.find((o): o is Extract<Entry, { kind: "event.create" }> => o.kind === "event.create" && "id" in entry && o.attrs.series_id === entry.id && o.attrs.original_date === skipped);
        if (inPlace) {
          this.dropCreate(inPlace);
          this.dropNoteOf(inPlace);
          await this.revert(inPlace, generation);
          if (this.stale(generation)) return;
        }
        for (const other of this.outbox.filter((e) => "id" in entry && (e.kind === "task.delete" || (e.kind === "project.delete" && entry.kind === "task.delete") || (e.kind === "page.restore" && (entry.kind === "task.delete" || entry.kind === "page.restore"))) && e.unless?.includes(entry.id))) {
          // The write that `unless` is about is the last one before the delete.
          if ("id" in entry && this.outbox.slice(0, this.outbox.indexOf(other)).some((e) => "id" in e && e.id === entry.id)) continue;
          this.dequeue(other);
          this._whenRefused.get(other)?.(refusal);
          await this.revert(other, generation);
          if (this.stale(generation)) return;
        }
        // The typed text outlives the revert as a new note. A copy refused in
        // turn (one too large for the server, say) stays as a draft.
        if (entry.kind === "page.update" && entry.attrs.body != null && !refusal.data?.locked) {
          const title = entry.attrs.title ?? this.pages.get(entry.id)?.title ?? "";
          this.createPage(`${title}${CONFLICT_COPY}`, entry.attrs.body, null, this.pages.get(entry.id)?.kind === "canvas" ? "canvas" : "page");
        }
        await this.revert(entry, generation);
        continue;
      }
      if ("id" in entry) this._refusals.delete(entry.id);
      this.dequeue(entry);
      this.snapshot();
      this.changedFor(entry);
    }
  }

  // Says once that changes to a record deleted elsewhere go.
  private sayLost(lost: Entry[], detail = "This task was deleted, so your change wasn't saved.") {
    if (!lost.length) return;
    for (const entry of lost) this._whenRefused.get(entry)?.();
    this.dispatchEvent(new CustomEvent("refused", { detail }));
  }

  private retryLater(entry: Entry) {
    entry.retries = (entry.retries ?? 0) + 1;
    entry.retryAt = Date.now() + Math.min(RETRY_FIRST * 2 ** (entry.retries - 1), RETRY_MOST);
    this.snapshot();
    this.changed();
  }

  // Writes held for this device's key go again once it can seal their
  // collection, or the collection is no longer encrypted.
  protected async releaseKeyWaits() {
    const held = this.outbox.filter((e) => e.refused === KEY_WAIT);
    if (!held.length || !this.api.sealing) return;
    // The key may have been granted since the keys last loaded.
    await this.api.sealing.reload().catch(() => {});
    const open = new Map<Sealable, boolean>();
    for (const entry of held) {
      const collection = splitEntry(entry)?.collection ?? (entry.kind.startsWith("page.") ? "pages" : "calendar_events");
      if (!open.has(collection)) open.set(collection, (await this.api.sealing.blocked(collection).catch(() => "")) == null);
      if (open.get(collection)) delete entry.refused;
    }
    if (held.some((e) => e.refused == null)) {
      this.snapshot();
      this.changed();
    }
  }
  // Flushes again at `at`, unless a flush is already due by then; that
  // flush sets the next one for the writes still waiting.
  protected retryAt(at: number) {
    if (this._retryTimer && this._retryTimer.at <= at) return;
    if (this._retryTimer) clearTimeout(this._retryTimer.id);
    const id = setTimeout(() => {
      this._retryTimer = null;
      void this.flush().catch(() => {});
    }, Math.max(0, at - Date.now()));
    this._retryTimer = { id, at };
  }

  // Removes the entry that was sent. Deleting a record while its write is in
  // flight already took it out of the queue, so the first entry may be another.
  protected dequeue(entry: Entry) {
    const at = this.outbox.indexOf(entry);
    if (at >= 0) this.outbox.splice(at, 1);
  }

  // Subtasks not saved yet whose parent the server no longer has, or may not
  // have: only an unrefused one finds out by being sent.
  protected strays() {
    return this.outbox.filter((e): e is TaskCreate => {
      if (e.kind !== "task.create" || !e.attrs.parent_id) return false;
      const there = this.parentThere.get(e.attrs.parent_id);
      return (there === false || (there == null && e.refused != null)) && !this.deleteHeld(e);
    });
  }

  // A delete of the subtask or its parent waits out its Undo window.
  private deleteHeld(create: TaskCreate) {
    return [create.id, create.uid, create.attrs.parent_id!].some((id) => this.heldBack(id));
  }

  // Subtasks of a task that is gone wait for the end of the Undo window of a
  // delete made here.
  private heldStrays() {
    return this.outbox.flatMap((e) => (e.kind === "task.create" && e.attrs.parent_id && this.parentThere.get(e.attrs.parent_id) === false && this.deleteHeld(e) ? [e.id] : []));
  }

  // The one place that decides about a subtask not saved yet whose parent may
  // be gone. If it is, and so is any copy the server had, a delete made here
  // drops the subtask, and else it stays as a draft of a task of its own.
  // `refused`: the server just refused the create, so it has no copy. Answers
  // false when the parent is there, and the error when that can't be told now.
  private async settleStray(create: TaskCreate, generation: number, refused = false): Promise<boolean | ApiError> {
    const parent = create.attrs.parent_id!;
    const has = async (id: string) => {
      const error = this.unanswered.get(id);
      if (error && !staysQueued(error)) throw error;
      return this.api.task(id).then(() => true, (e) => {
        if (e instanceof ApiError && e.status === 404) return false;
        if (e instanceof ApiError && !this.stale(generation)) this.unanswered.set(id, e);
        throw e;
      });
    };
    let copy = false;
    try {
      if (this.parentThere.get(parent) !== false) {
        const there = await has(parent);
        if (this.stale(generation)) return true;
        if (this.parentThere.get(parent) !== false) this.parentThere.set(parent, there);
      }
      if (this.parentThere.get(parent)) return false;
      if (!refused) copy = await has(create.uid);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (this.stale(generation)) return true;
      return staysQueued(e) && e;
    }
    // Deleted or discarded here meanwhile.
    if (this.stale(generation) || !this.outbox.includes(create) || this.deleteHeld(create)) return true;
    // Sent again, it is answered with the copy.
    if (copy) delete create.refused;
    else {
      // The server never takes a deleted id again. The feed may have shown
      // the copy here, so writes can name it.
      relink(this.outbox, create.uid, create.id);
      create.uid = crypto.randomUUID();
      if (this.outbox.some((e) => e.kind === "task.delete" && (e.id === create.id || e.id === parent))) this.dropCreate(create);
      else this.outliveParent(create);
      this.dropGoneTask(parent);
    }
    this.snapshot();
    this.changed();
    return true;
  }

  private outliveParent(create: TaskCreate) {
    const { parent_id: _, ...attrs } = create.attrs;
    const task = this.queuedTask(create);
    create.attrs = attrs;
    create.refused ??= "The task it was under was deleted";
    this.dropSubtask(create.id);
    this.tasks.set(create.id, { ...task, parent_id: null });
  }

  // Lists each refused subtask that no list here has under its task, as the
  // draft it is. Answers whether there was one.
  private listRefused() {
    let listed = false;
    for (const e of this.outbox) {
      if (e.kind !== "task.create" || e.refused == null || !e.attrs.parent_id || this.deleteHeld(e)) continue;
      const parent = e.attrs.parent_id;
      if ([...this.subtasks.values()].some((list) => list.some((t) => t.id === e.id))) continue;
      if (this.outbox.some((o) => o.kind === "task.delete" && (o.id === e.id || o.id === parent))) continue;
      const list = this.subtasks.get(parent);
      if (!list) this.partLists.add(parent);
      // The first copy, when the server had made one.
      this.subtasks.set(parent, [...(list ?? []).filter((t) => t.id !== e.uid), this.queuedTask(e)]);
      listed = true;
    }
    return listed;
  }

  // A subtask not saved yet as the writes queued for it leave it. With no list
  // of its parent's here, only the queue has its state, and a list kept from
  // before a crash can lack some of them.
  private queuedTask(create: TaskCreate): Task {
    const known = [...this.subtasks.values()].flat().find((t) => t.id === create.id);
    const task = { status: "inbox", position: 1e9, tags: [], ...create.attrs, ...known, id: create.id } as unknown as Task;
    for (const e of this.outbox) {
      if (!("id" in e) || e.id !== create.id) continue;
      if (e.kind === "task.update") Object.assign(task, e.attrs);
      else if (e.kind === "task.unschedule") task.scheduled_at = null;
      else if (e.kind === "task.complete") task.status = "done";
      else if (e.kind === "task.wont_do") task.status = "wont_do";
      // A time plans an open task only, as on the server.
      if (e.kind === "task.reopen" || (!isClosed(task) && (e.kind === "task.unschedule" || (e.kind === "task.update" && e.attrs.scheduled_at !== undefined && !e.attrs.status)))) task.status = task.scheduled_at ? "planned" : "inbox";
    }
    return task;
  }

  // Forgets a task that the server no longer has. Its unsent subtasks stay in
  // its list until settleStray decides about them.
  protected dropGoneTask(id: string) {
    this.parentThere.set(id, false);
    const unsent = this.unsentUnder([id]);
    const left = this.subtasks.get(id)?.filter((t) => unsent.includes(t.id));
    this.tasks.delete(id);
    this.dropSubtask(id);
    if (left?.length) this.subtasks.set(id, left);
  }

  // The subtasks of `ids` that the server doesn't have yet.
  protected unsentUnder(ids: string[]) {
    return this.outbox.flatMap((e) => (e.kind === "task.create" && ids.includes(e.attrs.parent_id ?? "") ? [e.id] : []));
  }

  // A create the server will not take: the writes queued for the record
  // would name a local id it never had, so they go with it.
  protected dropCreate(create: Extract<Entry, { uid: string }>, subtasks = this.unsentUnder(madeIds(create))) {
    const ids = [...madeIds(create), ...subtasks];
    this.outbox = this.outbox.filter((e) => e !== create && !("id" in e && ids.includes(e.id)));
    for (const entry of this.outbox) if ("ids" in entry) entry.ids = entry.ids.filter((i) => !ids.includes(i));
  }

  // The note made for the event whose write `refused` is, with no other write
  // of the event left, isn't made either, unless the member wrote in it.
  private dropNoteOf(refused: Entry) {
    if (!("id" in refused) || this.outbox.some((e) => e.kind !== "page.create" && "id" in e && e.id === refused.id)) return;
    // The text of a sealed write can't be told from its other changes.
    const written = (id: string) => this.outbox.some((e) => e.kind === "page.update" && e.id === id && (!!e.sealed || e.attrs.title != null || e.attrs.body != null));
    for (const e of this.outbox) if (e.kind === "page.create" && e.unless?.includes(refused.id) && !written(e.id)) {
      this.dropCreate(e);
      this.pages.delete(e.id);
    }
  }

  // Whether a refused create keeps its record as a draft: one of a kind the
  // app shows drafts for, whose record is still here and not being deleted.
  protected keepsDraft(create: Extract<Entry, { uid: string }>) {
    if (!DRAFTS.has(create.kind)) return false;
    if (create.kind === "page.create") return this.pages.has(create.id) && !this.pages.get(create.id)!.archived_at;
    // A deleted line of a capture is gone from `tasks`; the others stay.
    if (create.kind === "capture") return madeIds(create).some((id) => this.tasks.has(id));
    const id = create.id;
    if (this.outbox.some((e) => e.kind === "task.delete" && e.id === id)) return false;
    return this.tasks.has(id) || (create.kind === "task.create" && !!create.attrs.parent_id);
  }

  // The server refused the write: the local record goes back to the
  // server's version, and a record it never had is dropped.
  protected async revert(entry: Entry, generation: number) {
    const api = this.liveApi(generation);
    try {
      if ("id" in entry && isLocal(entry.id)) {
        if (this.pages.has(entry.id)) this.dropNote(entry.id);
        this.placeOnToday(entry.id, null);
        this.dropGoneTask(entry.id);
        this.pages.delete(entry.id);
        this.projects.delete(entry.id);
        this.routines.delete(entry.id);
        this.focusSessions.delete(entry.id);
        if (entry.kind === "capture") {
          for (const more of entry.more ?? []) {
            this.placeOnToday(more, null);
            this.tasks.delete(more);
          }
        }
      } else if ("id" in entry && this.heldBack(entry.id)) {
        // Its delete is held back, so the server's version stays out.
      } else if (entry.kind === "task.reorder") {
        this.replaceRecords(this.tasks, await api.tasks());
      } else if (entry.kind.startsWith("task.") && "id" in entry) {
        const task = await api.task(entry.id);
        if (task.parent_id == null) this.tasks.set(task.id, task);
      } else if (entry.kind.startsWith("page.") && "id" in entry) {
        this.pages.set(entry.id, await api.page(entry.id));
      } else if (entry.kind === "project.reorder") {
        this.replaceRecords(this.projects, await api.projects());
      } else if (entry.kind.startsWith("project.") && "id" in entry) {
        this.projects.set(entry.id, await api.project(entry.id));
        // Its delete took it off its tasks on this device.
        if (entry.kind === "project.delete") {
          for (const { id, project_id } of await api.tasks()) {
            const task = this.tasks.get(id);
            if (task && task.project_id == null && project_id === entry.id) this.tasks.set(id, { ...task, project_id });
          }
        }
      } else if (entry.kind.startsWith("routine.") && "id" in entry) {
        this.routines.set(entry.id, await api.routine(entry.id));
      } else if (entry.kind.startsWith("focus.") && "id" in entry) {
        this.focusSessions.set(entry.id, await api.focusSession(entry.id));
      } else if (entry.kind.startsWith("notification.")) {
        this.replaceRecords(this.notifications, await api.notifications());
      } else if (entry.kind === "prefs" || entry.kind === "ext_approvals" || entry.kind === "views") {
        this.takeMe(await this.askMe(api));
      } else if (entry.kind === "need.snooze") {
        this.forgetSnooze(entry.key);
      } else if (entry.kind === "ext_record") {
        this.extensionSender?.refused(entry);
      } else if (entry.kind.startsWith("event.")) {
        this.today = await api.today();
      }
    } catch (e) {
      if (this.stale(generation)) return;
      // A deleted record answers 404; the next refresh settles it.
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 404 && "id" in entry) {
        this.dropGoneTask(entry.id);
        this.projects.delete(entry.id);
        this.routines.delete(entry.id);
      }
    } finally {
      if (!this.stale(generation)) {
        this.snapshot();
        this.changed();
      }
    }
  }

  // The Api, with each answer thrown away once the workspace or session
  // changed while it was awaited, so it never reaches the new one's records.
  protected liveApi(generation: number): Api {
    const api = this.api;
    return new Proxy(api, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          const result = await value.apply(target, args);
          if (this.stale(generation)) throw new Superseded();
          return result;
        };
      }
    });
  }

  // The id a record has on the server, for one made on this device, and the
  // id of the task made again from a deleted one.
  serverId(id: string) {
    let current = id;
    for (let next: string | undefined = id; next; next = this.remade.get(current) ?? this.adopted.get(current)) current = next;
    return current;
  }

  // What each record made on this device is made from.
  private madeFrom = new Map<string, string[]>();

  // Names in the create of `id` the tasks and events it is made from, and
  // what those are made from, as the server may never have had them.
  protected sources(id: string, from: string[]) {
    if (!from.length) return {};
    const made_from = [...new Set(from.flatMap((f) => [f, ...(this.madeFrom.get(f) ?? [])]))];
    this.madeFrom.set(id, made_from);
    return { made_from };
  }

  // The server's answer to the write being sent, unless a later write to
  // the same record is still waiting: its local version stays until that
  // write's own answer, so an older answer never undoes a newer edit.
  // A record whose delete is held back stays out.
  protected accept<T extends { id: string }>(map: Map<string, T>, record: T) {
    this.answered?.add(record.id);
    if (this.heldBack(record.id) || this.outbox.some((e) => e !== this._sending && "id" in e && e.id === record.id)) return;
    map.set(record.id, record);
  }

  protected acceptTask(task: Task) {
    if (task.parent_id == null) this.accept(this.tasks, task);
    else if (!this.outbox.some((e) => e !== this._sending && "id" in e && e.id === task.id)) this.keepSubtask(task);
  }

  // Puts a subtask in its parent's list when that list is on this device. One
  // moved out of a list here stays in it, up to date, until the list is read
  // again: its new parent's may not be here, and Undo has to see an edit.
  protected keepSubtask(task: Task) {
    if (this.heldBack(task.id)) return;
    const own = this.unansweredId(task.id);
    for (const [parent, list] of this.subtasks) {
      if (list.some((t) => t.id === task.id)) this.subtasks.set(parent, list.map((t) => (t.id === task.id ? task : t)));
      else if (parent === task.parent_id && !list.some((t) => t.id === own)) this.subtasks.set(parent, [...list, task]);
    }
  }

  // The id here of the record that the server has as `id`, while the answer to
  // its create is still out.
  protected unansweredId(id: string) {
    for (const e of this.outbox) {
      if (!isCreate(e)) continue;
      const at = e.kind === "capture" ? this.captured.get(e.uid)?.indexOf(id) ?? -1 : e.uid === id && e.id !== id ? 0 : -1;
      if (at >= 0) return madeIds(e)[at];
    }
  }
  // The ids that the server gives the tasks of each capture sent, by its uid.
  private captured = new Map<string, string[]>();

  // Forgets a deleted task as a subtask, and as a parent.
  protected dropSubtask(id: string) {
    this.subtasks.delete(id);
    for (const [parent, list] of this.subtasks) if (list.some((t) => t.id === id)) this.subtasks.set(parent, list.filter((t) => t.id !== id));
  }

  // A task's subtasks from the server, or the ones last seen on this device
  // while the server is unreachable; null when this device never had them.
  async loadSubtasks(parentId: string): Promise<Task[] | null> {
    if (!isLocal(parentId)) {
      try {
        const { subtasks } = await this.api.task(parentId);
        // One with a write still waiting keeps the local version.
        const waiting = (this.subtasks.get(parentId) ?? []).filter((t) => this.outbox.some((e) => "id" in e && e.id === t.id));
        const held = new Set<string | undefined>(waiting.map((t) => t.id));
        this.partLists.delete(parentId);
        this.subtasks.set(parentId, [...subtasks.filter((t) => !held.has(t.id) && !held.has(this.unansweredId(t.id)) && !this.heldBack(t.id)), ...waiting]);
        this.snapshot();
      } catch (e) {
        if (!(e instanceof ApiError && e.unreachable)) throw e;
        if (this.partLists.has(parentId)) return null;
      }
    }
    return this.subtasks.get(parentId) ?? (isLocal(parentId) ? [] : null);
  }

  // `again`: it was sent before, so the server may have made the change.
  protected async send(entry: Entry, generation: number, again = false) {
    const api = this.liveApi(generation);
    // The server's answer to an event write is placed by its rule.
    if (entry.kind.startsWith("event.") && !wasmLoaded()) await wasmReady;
    switch (entry.kind) {
      case "task.create": {
        const task = await api.createTask(entry.attrs, entry.uid, entry.made_from);
        this.adopt(entry.id, task.id);
        this.acceptTask(task);
        break;
      }
      case "task.update": {
        if (entry.base_notes != null) {
          // Merging changes the attrs, which the caller may still hold.
          entry.attrs = { ...entry.attrs };
          this.acceptTask(await this.sendNotes(api, entry.id, entry, entry.attrs, await api.task(entry.id)));
        } else this.acceptTask(await api.updateTask(entry.id, entry.attrs));
        break;
      }
      case "task.complete":
      case "task.wont_do":
      case "task.reopen": {
        // The app asked about blockers before it queued the complete.
        const task = await (entry.kind === "task.complete" ? api.completeTask(entry.id, true) : entry.kind === "task.wont_do" ? api.wontDoTask(entry.id) : api.reopenTask(entry.id));
        this.acceptTask(task);
        break;
      }
      case "task.pause":
      case "task.resume": {
        const task = await (entry.kind === "task.pause" ? api.pauseTask(entry.id) : api.resumeTask(entry.id));
        this.acceptTask(task);
        break;
      }
      case "task.unschedule":
        this.acceptTask(await api.unscheduleTask(entry.id, entry.time && this.serverId(entry.time)));
        break;
      case "task.time":
        this.acceptTask(await (await timeEdits()).sendTime(api, entry.id, this.serverId(entry.time), entry.set, entry.add));
        break;
      case "task.delete":
        await api.deleteTask(entry.id, entry.only);
        break;
      case "task.reorder":
        await api.reorderTasks(entry.ids);
        entry.ids.forEach((id, index) => { this.patchTask(id, { position: index }); });
        break;
      case "capture": {
        const result = await api.capture(entry.text, entry.from, entry.uid);
        // The local tasks stand in for the server's in order; one the server
        // did not make goes.
        madeIds(entry).forEach((local, index) => {
          const task = result.tasks[index];
          if (task) this.adopt(local, task.id);
          else this.tasks.delete(local);
        });
        for (const task of result.tasks) this.accept(this.tasks, task);
        break;
      }
      case "page.create": {
        const page = await api.createPage(entry.title, entry.body, entry.parent_id, entry.page_kind, entry.uid, entry.draft);
        this.adopt(entry.id, page.id);
        // A create sent again is answered with the page as it is now.
        this.rebase(page.id, page.updated_at, page.body);
        this.accept(this.pages, page);
        break;
      }
      case "page.update": {
        const body = entry.attrs.body != null && entry.base_body != null;
        // An edit whose base the server's clock never stamped reads it first.
        if (body && entry.base_updated_at == null) await this.settleConflict(api, entry, await api.page(entry.id), generation);
        let page: Page | null = null;
        for (let attempt = 0; !page; attempt++) {
          try {
            page = await api.updatePage(entry.id, entry.attrs, this.pages.get(entry.id)?.tags ?? [], body ? entry.base_updated_at : undefined, entry.keep_version);
          } catch (e) {
            // The page changed since base_updated_at; the answer has it as it is now.
            if (!(e instanceof ApiError && e.status === 409 && e.data?.page) || attempt >= 2) throw e;
            // A write with no body is sent again on the page as it is now.
            if (body) await this.settleConflict(api, entry, (await api.sealing?.open(e.data.page)) ?? e.data.page, generation);
          }
        }
        this.rebase(page.id, page.updated_at, entry.attrs.body ?? page.body);
        this.accept(this.pages, page);
        break;
      }
      case "page.archive":
      case "page.restore":
      case "page.favorite": {
        const page = await (entry.kind === "page.archive" ? api.archivePage(entry.id, entry.confirm_takedown) : entry.kind === "page.restore" ? api.restorePage(entry.id, entry.publish) : this.starPage(api, entry, again));
        this.rebase(page.id, page.updated_at, page.body);
        this.accept(this.pages, page);
        // A draft that is discarded or brought back changes its run's row.
        if (page.draft) this.workWatch?.changed();
        break;
      }
      case "project.create": {
        const project = await api.createProject(entry.attrs, entry.uid);
        this.adopt(entry.id, project.id);
        this.accept(this.projects, project);
        break;
      }
      case "project.update":
        this.accept(this.projects, await api.updateProject(entry.id, entry.attrs));
        break;
      case "project.archive":
      case "project.restore": {
        const project = await (entry.kind === "project.archive" ? api.archiveProject(entry.id) : api.restoreProject(entry.id));
        this.accept(this.projects, project);
        break;
      }
      case "project.delete":
        await api.deleteProject(entry.id);
        break;
      case "project.reorder":
        await api.reorderProjects(entry.ids);
        // A create that flushed before this answered with the server's
        // position; the order sent is the one that holds now.
        entry.ids.forEach((id, index) => { this.patchProject(id, { position: index }); });
        break;
      case "routine.create": {
        const routine = await api.createRoutine(entry.attrs, entry.uid);
        this.adopt(entry.id, routine.id);
        this.accept(this.routines, routine);
        break;
      }
      case "routine.update":
        this.accept(this.routines, await api.updateRoutine(entry.id, entry.attrs));
        break;
      case "routine.archive":
      case "routine.restore": {
        const routine = await (entry.kind === "routine.archive" ? api.archiveRoutine(entry.id) : api.restoreRoutine(entry.id));
        this.accept(this.routines, routine);
        break;
      }
      case "routine.delete":
        await api.deleteRoutine(entry.id);
        break;
      case "focus.start": {
        const session = await api.startFocus({ task_id: entry.task_id, planned_minutes: entry.planned_minutes, started_at: entry.started_at });
        this.adopt(entry.id, session.id);
        this.accept(this.focusSessions, session);
        break;
      }
      case "focus.stretch": {
        const session = await api.stretchFocus(entry.id, entry.delta, entry.if_planned, entry.stretch_id);
        this.accept(this.focusSessions, session);
        break;
      }
      case "focus.auto_extend": {
        const session = await api.autoExtendFocus(entry.id, entry.on);
        this.accept(this.focusSessions, session);
        break;
      }
      case "focus.finish": {
        const session = await api.finishFocus(entry.id, entry.outcome, entry.then, entry.ended_at);
        this.accept(this.focusSessions, session);
        // The server may keep another end, and pauses the task at that time.
        const task = entry.then === "pause" && session.task_id ? this.tasks.get(session.task_id) : null;
        if (task && task.paused_at === entry.ended_at) this.patchTask(task.id, { paused_at: session.ended_at });
        break;
      }
      case "notification.read": {
        const notification = await api.updateNotification(entry.id, entry.read);
        this.accept(this.notifications, notification);
        break;
      }
      case "notification.read_all":
        this.replaceRecords(this.notifications, await api.readAllNotifications());
        break;
      case "event.create": {
        const event = await api.createEvent(entry.attrs, entry.uid, entry.made_from);
        const local = entry.id;
        this.adopt(local, event.id);
        const deleted = this.outbox.some((e) => e !== this._sending && e.kind === "event.delete" && e.id === event.id);
        this.settleEvent([local, event.id], deleted ? null : event);
        break;
      }
      case "event.update": {
        this.settleEvent([entry.id], await (entry.skip ? this.sendSkip(api, entry.id, entry.skip) : api.updateEvent(entry.id, entry.attrs, entry.external)));
        break;
      }
      case "event.delete":
        await api.deleteEvent(entry.id);
        this.settleEvent([entry.id], null);
        break;
      case "prefs":
        await this.sendPrefs(api, entry.prefs);
        break;
      case "views":
        this.takeMe(await api.updateViews(entry.changes, this.preferences.saved_views));
        this.prefsAnswered++;
        break;
      case "ext_approvals":
        this.takeMe(await api.updateExtensionApprovals(entry.approvals));
        this.prefsAnswered++;
        break;
      case "sheet":
        // With its conversation deleted, nothing is left to do.
        try { this.sheets.set(entry.run, await api.pressSheet(entry.run, entry.press, Date.now() - entry.at!)); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; }
        break;
      case "need.snooze":
        await api.snoozeNeed(entry.key, entry.back_on);
        // The lists read meanwhile are without a card taken back, or may
        // still have one put off, which the live stream also tells.
        if (!entry.back_on || !this.liveUp) this.needsChanged();
        break;
      case "ext_record": {
        const sender = this.extensionSender;
        if (!sender?.ready(entry.ext)) throw new ExtensionNotReady();
        await sender.send(entry);
        if (this.stale(generation)) throw new Superseded();
        break;
      }
    }
  }

  // The server flips the star, so a second request would take it back.
  private async starPage(api: Api, entry: Extract<Entry, { kind: "page.favorite" }>, again: boolean) {
    const page = again && entry.on != null ? await api.page(entry.id) : null;
    return page && !!page.favorite === entry.on ? page : api.favoritePage(entry.id);
  }

  // Changes one skipped day in the list the server has, and once more when
  // the event was saved between the read and the write.
  private async sendSkip(api: Api, id: string, skip: { day: string; on: boolean }) {
    const save = (event: CalendarEvent) => api.updateEvent(id, { excluded_dates: withSkip(event.excluded_dates, skip) }, false, event.updated_at);
    return save(await api.event(id)).catch((e) => {
      if (e instanceof ApiError && e.status === 409 && e.data?.event) return save(e.data.event);
      throw e;
    });
  }

  // The server refuses a preference write whole when it refuses one key in
  // it, and the queue folds unrelated changes into one write. After such a
  // refusal each key is sent alone, so only the refused ones are lost.
  protected async sendPrefs(api: Api, prefs: Record<string, unknown>) {
    const refused = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 422);
    try {
      this.takeMe(await api.updatePreferences(prefs));
      this.prefsAnswered++;
      return;
    } catch (e) {
      if (!refused(e) || Object.keys(prefs).length < 2) throw e;
    }
    let refusal: unknown = null;
    for (const [key, value] of Object.entries(prefs)) {
      try {
        this.takeMe(await api.updatePreferences({ [key]: value }));
        this.prefsAnswered++;
      } catch (e) {
        if (!refused(e)) throw e;
        refusal = e;
      }
    }
    if (refusal) throw refusal;
  }

  // Sends a change of a task's notes. When the task changed after the copy
  // the change was made on, the server answers 409 with the task as it is
  // now, and the change is merged with that and sent again. `current`: the
  // task as just read, for a change that waited. Reading it first keeps a try
  // without a connection from counting as one the server may have saved.
  async sendNotes(api: Api, id: string, edit: NotesEdit, attrs: Partial<Task>, current?: Task): Promise<Task> {
    if (current) this.mergeNotes(edit, attrs, current);
    for (let attempt = 0; ; attempt++) {
      const before = edit.tried ?? false;
      edit.tried = true;
      this.snapshot();
      try {
        return await api.updateTask(id, attrs, edit.base_updated_at);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409 && e.data?.task)) throw e;
        // The server didn't save this attempt.
        edit.tried = before;
        if (attempt >= 2) throw e;
        this.mergeNotes(edit, attrs, e.data.task);
      }
    }
  }

  // `current`: the task as the server has it now. The edit is then based on
  // its notes, so a retry after a failed send adds nothing twice. An earlier
  // attempt whose answer was lost may have been saved, and `current` written
  // on top of it.
  protected mergeNotes(edit: NotesEdit, attrs: Partial<Task>, current: Task) {
    const base = edit.base_notes ?? "", mine = attrs.notes ?? "", theirs = current.notes ?? "";
    edit.base_updated_at = current.updated_at;
    if (theirs !== base) {
      if (theirs !== mine) attrs.notes = edit.tried && holdsEdit(base, mine, theirs) ? theirs : mergeKeepingBoth(base, mine, theirs);
      edit.first_notes ??= base;
      edit.own_notes ??= mine;
      edit.base_notes = theirs;
    }
    // `current` shows whether the earlier attempts were saved.
    edit.tried = false;
  }

  // Later edits, the app's or an extension's, made on the text of the refused
  // one, which the server never got. From the refused edit's own start, that
  // text counts as added by them, and lines added elsewhere don't count as
  // removed. An extension's edit can be made on an older text, and keeps its
  // start. Called while `refused` is queued.
  protected passNotesOn(refused: Entry) {
    if (!editsNotes(refused)) return;
    const text = ownNotes(refused);
    for (const later of this.outbox.slice(this.outbox.indexOf(refused) + 1)) {
      if (!editsNotes(later) || taskOf(later) !== taskOf(refused)) continue;
      if (later.base_notes === text) later.base_notes = refused.first_notes ?? refused.base_notes;
      // The edits after this one were made on its text, not the refused one's.
      if (ownNotes(later) === text) return;
    }
  }

  // `body`: the page's body on the server after a write of it, when known.
  // An edit queued behind that write and made on that body takes the
  // server's updated_at for it as its base. One made on other text (the
  // write was merged with lines added elsewhere, or the body is unknown)
  // loses its stamp, so its send reads the server's body and settles first.
  protected rebase(id: string, updatedAt: string | undefined, body?: string | null) {
    for (const entry of this.outbox) {
      if (entry === this._sending || entry.kind !== "page.update" || entry.id !== id || entry.base_body == null) continue;
      if (body != null && entry.base_body === body) entry.base_updated_at = updatedAt;
      else delete entry.base_updated_at;
    }
  }

  // `current`: the page as the server has it now. Lines added to the end
  // of it elsewhere since the edit began (a workflow's append) are added to
  // the end of this device's version, and lines or words changed elsewhere
  // that this device left alone are merged in. When both sides changed the
  // same words, the server's body is kept as a copy, and this device's
  // version goes on the page. The edit is then based on the server's copy,
  // so a retry after a failed send adds the lines once and makes no second copy.
  protected async settleConflict(api: Api, entry: Extract<Entry, { kind: "page.update" }>, current: Page, generation: number) {
    if (current.body != null && current.body !== entry.base_body && current.body !== entry.attrs.body) {
      // A canvas merges card by card; a copy of one would be no use to anyone.
      const canvas = (current.kind ?? this.pages.get(entry.id)?.kind) === "canvas";
      // Loaded here, not at startup: canvases are the rare case.
      const mergeCanvas = canvas && !entry.copy_uid ? (await import("../canvas/merge")).mergeCanvas : null;
      const base = entry.base_body ?? "", mine = entry.attrs.body ?? "", theirs = current.body;
      // A daily note's entries go in by their time; other notes' stamps have no date.
      const daily = /^\d{4}-\d{2}-\d{2}$/.test(current.title ?? "");
      let merged = entry.copy_uid ? null
        : mergeCanvas ? mergeCanvas(base, mine, theirs)
          : (daily ? withEntriesOf(base, mine, theirs, current.title!) : null) ?? withAddedLines(base, theirs, mine) ?? mergeLines(base, mine, theirs)
            ?? mergeWords(base, mine, theirs);
      // Boxes ticked on neighbouring lines, which the merges above refuse.
      if (merged == null && !canvas && !entry.copy_uid) {
        const marks = await import("../box_marks").catch(() => null);
        merged = marks && (marks.mergeMarks(base, mine, theirs) ?? marks.mergeMarks(base, theirs, mine));
      }
      if (this.stale(generation)) throw new Superseded();
      if (merged != null) entry.attrs = { ...entry.attrs, body: merged };
      else {
        entry.copy_uid ??= crypto.randomUUID();
        this.snapshot();
        // 410: the copy was made by an attempt whose answer was lost, then deleted.
        const copy = await api.createPage(`${current.title}${CONFLICT_COPY}`, current.body, undefined, canvas ? "canvas" : "page", entry.copy_uid)
          .catch((e) => { if (e instanceof ApiError && e.status === 410) return null; throw e; });
        if (copy) this.pages.set(copy.id, copy);
        delete entry.copy_uid;
      }
    }
    if (current.body != null) entry.base_body = current.body;
    entry.base_updated_at = current.updated_at;
    this.snapshot();
    this.changed();
  }

  // A local record got its server id: the maps and the waiting entries
  // move over to it. One made with its final id keeps it, since serverId
  // would follow an id that leads to itself forever.
  protected adopt(local: string, id: string) {
    if (local === id) return;
    this.adopted.set(local, id);
    for (const map of [this.tasks, this.pages, this.projects, this.routines, this.focusSessions] as Map<string, any>[]) {
      const record = map.get(local);
      if (record) {
        map.delete(local);
        map.set(id, { ...record, id });
      }
    }
    const children = this.subtasks.get(local);
    if (children) {
      this.subtasks.delete(local);
      this.subtasks.set(id, children.map((t) => ({ ...t, parent_id: id })));
    }
    for (const [parent, list] of this.subtasks) if (list.some((t) => t.id === local)) this.subtasks.set(parent, list.map((t) => (t.id === local ? { ...t, id } : t)));
    for (const page of this.pages.values()) if (page.parent_id === local) page.parent_id = id;
    for (const record of [...this.tasks.values(), ...this.projects.values()]) if (record.page_id === local) record.page_id = id;
    for (const task of this.tasks.values()) if (task.project_id === local) task.project_id = id;
    for (const routine of this.routines.values()) for (const step of routine.steps || []) if (step.page_id === local) step.page_id = id;
    relink(this.outbox, local, id);
  }
}
