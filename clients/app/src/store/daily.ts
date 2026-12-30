import { ApiError, Superseded } from "../api";
import type { AiAction, Page } from "../types";
import { dateOrder } from "../date_phrases";
import { weekTitle } from "../calendar";
import { dayOf } from "../zone";
import { CORE, keysFor } from "../collection_keys";
import { NO_PAGE_KEY } from "../sealing";
import type { SealedNote } from "../api";
import { SEALED_NOTE_WRITES } from "../ai_session";
import { noteAppend, noteUpsert, type LogContext } from "../note_log";
import { withSection } from "../note_section";
import { isNote } from "../page_kind";
import { UNSENT_NOTE, DAILY_FOLDER, DAILY_TEMPLATE, WEEKLY_FOLDER, WEEKLY_TEMPLATE, SYSTEM_FOLDER, MEMORY_TITLE, isLocal, renderTemplate, NOTE_READ_STALE, sameInstant } from "./shared";
import { StorePages } from "./pages";

// Written by the rules of sealed_edits.ts.
const LINE_EDITS = new Set(["notes_add_results", "notes_replace_line", "notes_insert_after"]);

export abstract class StoreDaily extends StorePages {
  // Today's daily note: the one already on this device, else the server's.
  // It is made here, under the same folder and from the same template the
  // server would use, when the server cannot read titles (encrypted pages)
  // or cannot be reached.
  // `generation`: the workspace the caller started in; after a switch
  // nothing is found or made and Superseded is thrown.
  async dailyPage(generation = this._generation) {
    const date = this.today?.date;
    if (date && (await this.encryptsPages())) {
      // Today's note may be among the notes still loading.
      await this.allNotes();
      this.current(generation);
      if (!keysFor(this).holds(CORE, "pages")) throw new ApiError(403, "Notes are end-to-end encrypted and this device has no key for them.");
      await this.titlesOpen(date, generation);
      const known = this.pageByTitle(date);
      return known && !known.template ? known : this.makeDailyPage(date);
    }
    this.current(generation);
    const known = date ? this.pageByTitle(date) : null;
    if (known && !known.template) return known;
    try {
      const page = await this.api.dailyPage();
      this.current(generation);
      this.pages.set(page.id, page);
      this.snapshot();
      this.changed();
      return page;
    } catch (e) {
      // With notes still unloaded, a note made here could be a second one.
      if (!(e instanceof ApiError && e.unreachable && date) || this._notesMissing) throw e;
      this.current(generation);
      this.fail(e);
      return this.makeDailyPage(date);
    }
  }

  // Whether every note that this device has the key for is open here, once
  // the notes still loading are. A note read before the key was here is
  // locked, so those are read again.
  async everyNoteOpen(): Promise<boolean> {
    const generation = this._generation;
    await this.allNotes();
    await this._encryptedLoad;
    const unopened = () => [...this.pages.values()].some((p) => !p.locked && (p.title == null || this._unopened.has(p)));
    if (!this.stale(generation) && (unopened() || [...this.pages.values()].some((p) => p.locked))) await this.loadEncryptedBodies(generation);
    return !this.stale(generation) && this.holdsNotesKey && !unopened();
  }

  protected current(generation: number) {
    if (this.stale(generation)) throw new Superseded();
  }

  // Encrypted notes: titles are only known once the notes are open here.
  // Notes restored sealed are opened, and notes whose title is still
  // unread loaded again. While one stays unopened it may be the note for
  // `date`, so a daily note is neither found nor made.
  protected async titlesOpen(date: string, generation: number) {
    await this.openSaved();
    this.current(generation);
    await this._encryptedLoad;
    this.current(generation);
    const unopened = () => [...this.pages.values()].filter((p) => isNote(p) && (p.locked || p.title == null || this._unopened.has(p)));
    if (unopened().some((p) => !p.locked)) await this.loadEncryptedBodies(generation).catch(() => {});
    this.current(generation);
    if (this.dailyNoteOf(date)) return;
    const left = unopened();
    if (left.some((p) => p.locked)) throw new ApiError(403, "Unlock your notes to try again.", { locked: true });
    if (left.length) throw new Error(`The note for ${date} isn't on this device yet.`);
  }

  // The daily note for any date. The server only finds today's, so another
  // day's is made here when there is none on this device. With `sure` it is
  // made only when this device has every note, with a title it can read, as
  // a message kept from an earlier day must not make a second note.
  // An archived one is not used.
  async dailyPageFor(date: string, { sure = false, generation = this._generation } = {}): Promise<Page> {
    if (date === this.today?.date) return this.dailyPage(generation);
    await this.allNotes();
    this.current(generation);
    if (await this.encryptsPages()) {
      this.current(generation);
      if (!keysFor(this).holds(CORE, "pages")) throw new ApiError(403, "Notes are end-to-end encrypted and this device has no key for them.");
      await this.titlesOpen(date, generation);
    }
    this.current(generation);
    const known = this.dailyNoteOf(date);
    if (known === "archived") throw new ApiError(409, `The note for ${date} is archived.`);
    if (known) return known;
    // A locked note's title can't be read, so it may be this one.
    if (sure && [...this.pages.values()].some((p) => p.locked)) throw new ApiError(403, "Unlock your notes to try again.", { locked: true });
    if (sure && !this.syncedAt) throw new Error(`The note for ${date} isn't on this device yet.`);
    return this.makeDailyPage(date);
  }

  // The note titled `date` on this device, or "archived" when the only ones
  // with that title are archived.
  dailyNoteOf(date: string): Page | "archived" | null {
    const wanted = date.toLowerCase();
    const named = [...this.pages.values()].filter((p) => isNote(p) && !p.template && p.title?.toLowerCase() === wanted);
    return named.find((p) => !p.archived_at) ?? (named.length ? "archived" : null);
  }

  // The weekly note of the week starting `start`, titled as `weekTitle`
  // gives, made in "Weekly notes" from the "Weekly note" template when this
  // device has none. As `dailyPageFor`, an encrypted workspace makes one
  // only once every note's title is readable here.
  async weeklyPageFor(start: string, generation = this._generation): Promise<Page> {
    const title = weekTitle(start);
    if (await this.encryptsPages()) {
      this.current(generation);
      if (!keysFor(this).holds(CORE, "pages")) throw new ApiError(403, "Notes are end-to-end encrypted and this device has no key for them.");
      await this.titlesOpen(title, generation);
    }
    this.current(generation);
    const known = this.dailyNoteOf(title);
    if (known === "archived") throw new Error(`The note for ${title} is archived.`);
    if (known) return known;
    // Offline, a template whose body never reached this device starts the note blank.
    const template = this.pageList.find((p) => p.template && p.title === WEEKLY_TEMPLATE);
    if (template && template.body == null && !template.locked) await this.loadPage(template.id).catch(() => {});
    this.current(generation);
    const again = this.dailyNoteOf(title);
    if (again && again !== "archived") return again;
    const folder = this.topFolder(WEEKLY_FOLDER) || this.createPage(WEEKLY_FOLDER, "", null, "folder");
    return this.createPage(title, this.templateBody(WEEKLY_TEMPLATE, title, start), folder.id);
  }

  // A template whose body was never fetched to this device starts the note blank.
  protected makeDailyPage(date: string) {
    const folder = this.topFolder(DAILY_FOLDER) || this.createPage(DAILY_FOLDER, "", null, "folder");
    return this.createPage(date, this.templateBody(DAILY_TEMPLATE, date, date), folder.id);
  }

  topFolder(title: string) {
    return [...this.pages.values()].find((p) => !p.archived_at && !p.parent_id && !p.template && p.kind === "folder" && p.title === title);
  }

  // The "System" folder; with `create`, made when missing.
  systemFolder(create: true): Page;
  systemFolder(create?: false): Page | undefined;
  systemFolder(create = false) {
    return this.topFolder(SYSTEM_FOLDER) || (create ? this.createPage(SYSTEM_FOLDER, "", null, "folder") : undefined);
  }

  // The "System" folder as the server has it, made there first when
  // missing, so a sealed note sent into it finds it.
  protected async sentSystemFolder() {
    let folder = this.systemFolder();
    if (folder && this.unsent(folder.id)) throw new ApiError(0, UNSENT_NOTE);
    if (!folder) {
      folder = await this.api.createPage(SYSTEM_FOLDER, "", null, "folder");
      this.pages.set(folder.id, folder);
      this.changed();
    }
    return folder;
  }

  // The memory note, made in the "System" folder when missing. One still at the
  // top level, from before the folder, moves into it; one the person put in
  // another folder stays there.
  async memoryNote() {
    const page = this.pageByTitle(MEMORY_TITLE);
    if (!page) return this.createPage(MEMORY_TITLE, "", this.systemFolder(true).id);
    // Not moved is still the memory note, so a failed move only waits for the next open.
    if (!page.parent_id && !page.locked) await this.updatePage(page.id, { parent_id: this.systemFolder(true).id }).catch(() => {});
    return page;
  }

  protected templateBody(name: string, title: string, date: string) {
    const template = this.pageList.find((p) => p.template && p.title === name);
    return template?.body ? renderTemplate(template.body, title, date) : "";
  }

  // An agent's write in SEALED_NOTE_WRITES in a workspace whose notes are
  // end-to-end encrypted, built and encrypted here to send with the accept;
  // null for any other change. An append, section edit or update is made to
  // the note as the server has it, once this device's own waiting edits of
  // it were sent. A note
  // with an edit that could not be sent, or with unsaved text in an open
  // editor, is refused as unreachable, so the append never replaces text
  // typed here. `waiting`: nobody asked for the change just now, so an open
  // editor's draft is left on its timer and the change waits for it.
  // A by-id append to a note the server no longer has is refused with
  // `final`. A day's note that is gone is made again.
  async sealedNote(action: AiAction, waiting = false): Promise<SealedNote | null> {
    if (!(await this.sealsNoteOf(action))) return null;
    const generation = this._generation;
    // The note a title or a day names may be among the notes still loading.
    await this.allNotes();
    this.current(generation);
    const sealing = this.api.sealing!;
    const arg = (key: string) => { const value = action.arguments[key]; return typeof value === "string" ? value : ""; };
    // What it says is sealed, and this device has no key for it.
    if (action.locked) throw new ApiError(403, NO_PAGE_KEY, { locked: true });
    if (action.tool === "notes_add_results" && !arg("id")) return { ...(await sealing.note(crypto.randomUUID(), arg("title"), await (await import("../sealed_edits")).edited(action, ""), [])), created: true };
    if (action.tool === "notes_create") {
      // Only a workflow's change has a workflow_name, and every workflow
      // run is unattended. The server cannot read these titles to refuse it.
      const title = arg("title").trim();
      if (action.workflow_name && title) {
        await this._encryptedLoad;
        if (this.pageList.some((p) => p.body == null && !p.locked)) await this.loadEncryptedBodies(generation);
        this.current(generation);
        if (this.pageByTitle(title)) throw new ApiError(422, `A note called "${title}" already exists. Add to it instead.`, { final: true });
      }
      const tags = action.arguments.tags;
      const names = Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
      const note: SealedNote = { ...(await sealing.note(crypto.randomUUID(), arg("title"), arg("body"), names)), created: true };
      // A workflow's new note with no folder named goes in "System", which the server can't find by title.
      const kind = arg("kind");
      if (action.workflow_name && !arg("parent_id") && kind !== "folder" && kind !== "section") note.parent_id = (await this.sentSystemFolder()).id;
      return note;
    }
    if (!waiting) this.dispatchEvent(new Event("save-drafts"));
    // An open editor queues its draft after this same check, so waiting for
    // it here puts the draft in the outbox before the flush.
    await this.writeBlocked("pages");
    await this.flush();
    this.current(generation);
    const byId = arg("id");
    let id = byId;
    let date = "";
    if (!id) {
      date = this.dailyDate(action);
      // Titles are only known once the encrypted pages are open here. A
      // note still unopened could be the day's note, so the load is tried
      // again and its failure leaves the change waiting.
      await this._encryptedLoad;
      if (this.pageList.some((p) => p.body == null && !p.locked)) await this.loadEncryptedBodies(generation);
      const known = this.pageByTitle(date);
      if (!known || known.template) return this.sealedDailyNote(date, action);
      id = known.id;
    }
    id = this.serverId(id);
    if (this.unsent(id)) throw new ApiError(0, UNSENT_NOTE);
    this.refuseWhileEditing(id);
    const page = await this.api.page(id).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    });
    // This device still lists a day's note that the server deleted or
    // moved to the trash.
    if (!byId && (!page || page.archived_at)) return this.sealedDailyNote(date, action);
    if (!page) throw new ApiError(404, "Not added: this note was deleted.", { final: true });
    if (page.locked || page.body == null) throw new ApiError(403, NO_PAGE_KEY, { locked: true });
    // A device run's change was made from the note as the device sent it.
    if (byId && action.read_updated_at && !sameInstant(action.read_updated_at, page.updated_at)) throw new ApiError(409, NOTE_READ_STALE, { read_stale: true });
    let title = page.title;
    let body: string;
    let tags = page.tags ?? [];
    if (action.tool === "notes_update") {
      if (typeof action.arguments.title === "string") title = action.arguments.title;
      body = typeof action.arguments.body === "string" ? action.arguments.body : page.body;
      if (Array.isArray(action.arguments.tags)) tags = action.arguments.tags.filter((t): t is string => typeof t === "string");
    } else if (action.tool === "notes_replace_section") {
      const edited = withSection(page.body, arg("heading"), arg("text"));
      if (edited == null) throw new ApiError(422, "Not changed: the note no longer has that heading.", { final: true });
      body = edited;
    } else if (LINE_EDITS.has(action.tool)) {
      body = await (await import("../sealed_edits")).edited(action, page.body);
    } else {
      body = await this.added(action, page.body, title);
    }
    return { ...(await sealing.note(id, title, body, tags)), ...(page.updated_at !== undefined && { base_updated_at: page.updated_at }) };
  }

  // How note_write::log reads the note titled `title`: dates without a year
  // belong to the year around `at`, in the member's time zone.
  logContext(title: string, at = new Date()): LogContext {
    return { today: dayOf(at, this.pref("timezone") || undefined), order: dateOrder(this.pref("date_format")), title };
  }

  // What a notes_append or notes_upsert leaves `body`, the text of the note
  // titled `title`, as: the server's note_write::log built as WebAssembly.
  // Dates without a year are read from the day the change was proposed.
  protected async added(action: AiAction, body: string, title: string) {
    const cx = this.logContext(title, new Date(action.created_at));
    const arg = (key: string) => (typeof action.arguments[key] === "string" ? (action.arguments[key] as string) : "");
    if (action.tool === "notes_upsert") {
      const entries = Array.isArray(action.arguments.entries) ? action.arguments.entries.filter((e): e is string => typeof e === "string") : [];
      return (await noteUpsert(body, arg("section"), entries, cx)).body;
    }
    return (await noteAppend(body, arg("text"), cx)).body;
  }

  // Whether accepting the change sends a note this device encrypts. Only a
  // workflow run on a device proposes the section edits and updates.
  async sealsNoteOf(action: AiAction) {
    return !action.remote && SEALED_NOTE_WRITES.has(action.tool) && (await this.encryptsPages());
  }

  protected unsent(id: string) {
    return isLocal(id) || this.outbox.some((e) => "id" in e && e.id === id);
  }

  // Refuses a change to a note as unreachable while an open editor holds
  // text of it that is not saved yet. Editors answer the "editing-note"
  // event by setting `editing`.
  refuseWhileEditing(id: string) {
    const probe = Object.assign(new Event("editing-note"), { id, editing: false });
    this.dispatchEvent(probe);
    if (probe.editing) throw new ApiError(0, UNSENT_NOTE);
  }

  // The day a notes_append names with `date`. "today" is the day the
  // change was proposed, not the day a device applies it.
  protected dailyDate(action: AiAction) {
    const date = String(action.arguments.date ?? "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    if (date.toLowerCase() !== "today") throw new ApiError(422, "This change names no note.");
    return dayOf(new Date(action.created_at), this.pref("timezone") || undefined);
  }

  // A day's daily note that does not exist yet, whole: the template, then
  // what `action` adds. The server makes it with the accept, so the folder
  // it goes in must be on the server first.
  protected async sealedDailyNote(date: string, action: AiAction): Promise<SealedNote> {
    let folder = this.topFolder(DAILY_FOLDER);
    if (folder && this.unsent(folder.id)) throw new ApiError(0, UNSENT_NOTE);
    if (!folder) {
      folder = await this.api.createPage(DAILY_FOLDER, "", null, "folder");
      this.pages.set(folder.id, folder);
      this.changed();
    }
    const body = await this.added(action, this.templateBody(DAILY_TEMPLATE, date, date), date);
    const note = await this.api.sealing!.note(crypto.randomUUID(), date, body, []);
    return { ...note, created: true, parent_id: folder.id };
  }
}
