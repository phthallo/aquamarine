import { createEffect, createMemo, createSignal, For, Index, type JSX, lazy, on, onCleanup, onMount, Show } from "solid-js";
import { Camera, Check, ChevronDown, ImagePlus, MessageSquare, Paperclip, Plus, X } from "lucide-solid";
import { keyLabel } from "./palette";
import { groupActions } from "../ai_session";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiBlock, AiRun, Page } from "../types";
import { waitsForServer, type CaptureMessage, type FileFound } from "../capture";
import type { Filed } from "../filing";
import { embedMarkdown } from "../attachments";
import { fmtDate, fmtDay, noteTitle } from "../format";
import { movePage, moveDestinations } from "./page_tree";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { attempt } from "../notify";
import { CaptureConsent } from "./capture_consent";
import { Button } from "../ui/button";
import { Chip } from "../ui/chip";
import { Composer } from "../ui/composer";
import { IconButton } from "../ui/icon-button";
import { journalAuthor, journalEntries, journalEntry, entryAnchor, withJournalEntry, linesOutsideJournal } from "../journal";
import { describeParsed, parseLine, taskAtCaret } from "../quick_parse";
import { clock } from "../onboarding_plan";

// Imported when an answer shows: the home page draws this tray, and must not
// load the AI bar with it.
const Answer = lazy(() => import("./ai_bar").then((m) => ({ default: m.Answer })));

const noon = (date: string) => new Date(`${date}T12:00:00`);

// The server's stand-in reply when the model said nothing. A capture run
// that changed something or returned blocks has said all it needs to.
// Superseded once the server stops sending it for capture runs.
const EMPTY_ANSWER = "The model sent an empty answer. Try again.";
function withoutEmptyAnswer(run: AiRun): AiRun {
  if (run.status !== "done" || run.reply?.trim() !== EMPTY_ANSWER) return run;
  const blocks = (run.blocks ?? []).filter((b) => !(b.type === "text" && b.text.trim() === EMPTY_ANSWER));
  if (!run.actions.length && !blocks.length) return run;
  return { ...run, reply: "", blocks };
}
const pad = (n: number) => String(n).padStart(2, "0");

export interface TrayAnswer { question: string; label: string; placeholder: string; send: (text: string) => Promise<boolean>; cancel: () => void }

// The day's note: its journal entries, newest at the bottom, and the write
// box. Today's box goes to the capture chat; on another day a message is
// added to that day's note as written. Docked, it is today's tray opened
// over the bottom of any page, with a close button.
export function DayTray(props: {
  store: Store; nav: Pick<Nav, "go" | "task" | "page" | "ai">; date: string; offset: number;
  route?: () => string; docked?: boolean; onClose?: () => void; children?: JSX.Element;
  // After the box's words are handed to the note, with what settles once
  // they are written and any AI reply to them has ended (the launcher
  // closes then).
  onSent?: (settled: Promise<unknown>) => void;
  // Turns the box to answering a question: its words go to `send`, which
  // resolves false to keep them in the box.
  answer?: TrayAnswer | null | undefined;
}) {
  const store = useStore(props.store);
  const daily = () => store().dailyNoteOf(props.date);
  const page = () => { const p = daily(); return p === "archived" ? null : p; };
  // The list leaves bodies out and keeps an old body when the note changes
  // elsewhere, so the note is fetched when shown and after each change.
  const fetched = new Set<string>();
  createEffect(() => {
    const p = page();
    const key = p && `${p.id} ${p.updated_at}`;
    if (p && key && !fetched.has(key)) { fetched.add(key); void props.store.loadPage(p.id).catch(() => {}); }
  });
  const isToday = () => props.offset === 0;
  // Another day's archived note is not written to (Store.dailyPageFor);
  // today's gets a new note, as the server makes one.
  const archived = () => !isToday() && daily() === "archived";
  const chat = () => (store(), props.store.captureChat);
  const live = () => (isToday() ? chat().messages : []);
  // Only messages written to this note: an earlier day's entry can share a
  // time. A note made on this device has its server id once sent.
  const byAnchor = createMemo(() => new Map(live().filter((m) => m.written && m.pageId && props.store.serverId(m.pageId) === page()?.id)
    .map((m) => [entryAnchor(m.written!), m] as const)));
  // Messages that never reached the note or left it, such as a failed write
  // or a message that was only tasks.
  const unwritten = () => live().filter((m) => !m.written && !m.chip);
  // Note entries and unwritten messages in time order, a message kept from
  // an earlier day first. Stamps are local HH:MM or HH:MM:SS, as
  // journalEntry writes them.
  const entries = createMemo(() => [
    ...journalEntries(page()?.body || "").map((e) => ({ ...e, day: props.date, message: byAnchor().get(e.anchor) })),
    ...unwritten().map((m) => ({ anchor: `${pad(m.sent.getHours())}:${pad(m.sent.getMinutes())}:${pad(m.sent.getSeconds())}`, day: m.day || props.date, text: m.text, message: m as CaptureMessage | undefined }))
  ].sort((a, b) => a.day.localeCompare(b.day) || a.anchor.localeCompare(b.anchor)));
  const last = () => live()[live().length - 1];
  // A message's run answers it; one with nothing to show takes no room.
  const replyOf = (m: CaptureMessage | undefined) => {
    const raw = m?.run;
    if (!raw) return null;
    const run = withoutEmptyAnswer(raw);
    const visible = (b: AiBlock) => b.type !== "not_journal" && b.type !== "filing" && !(b.type === "text" && !b.text.trim());
    const shown = run.status !== "done" || !!run.reply?.trim() || !!run.blocks?.some(visible) || run.actions.length > 0 || !!run.question;
    return shown ? run : null;
  };
  const reply = () => replyOf(last());
  const replyFor = (run: () => AiRun, latest: () => boolean) => (
    <div class="tray-reply">
      <Show when={run().status === "running"}><span aria-label="Working">…</span></Show>
      <Show when={run().status === "failed"}><span class="error">{run().error || "The AI couldn't finish. Your words are in today's note."}</span></Show>
      <Answer store={props.store} nav={props.nav} route={props.route || (() => "today")} run={run()} latest={latest() && run().status !== "running"}
        send={(value) => void props.store.captureChat.send(value, { chip: true })} other={() => input.focus()} brief whole />
    </div>
  );
  // Replies fold under their entries behind one summary line. Only one that
  // waits for an answer or a decision starts open. What the person opens or
  // closes holds for the session.
  // A question waits until the next message answers it.
  const waiting = (m: CaptureMessage, run: AiRun) => (!!run.question && m === last()) || run.actions.some((a) => {
    const now = store().ai.latest(a);
    return now.status === "proposed" && !now.auto_apply;
  });
  const [folded, setFolded] = createSignal(0);
  const isOpen = (m: CaptureMessage, run: AiRun) => (folded(), chat().folds.get(m.id)) ?? waiting(m, run);
  const setOpen = (m: CaptureMessage, open: boolean) => { props.store.captureChat.folds.set(m.id, open); setFolded((n) => n + 1); };
  // Loaded with the first folded reply, so one opened draws at once and can
  // be scrolled into view.
  const fold = (m: () => CaptureMessage, run: () => AiRun): Fold => (void Answer.preload(), {
    open: () => isOpen(m(), run()),
    toggle: () => setOpen(m(), !isOpen(m(), run())),
    summary: () => summaryOf(run()),
    undo: () => {
      const groups = groupActions(run()).map((g) => ({ key: g.key, list: g.actions.map((a) => store().ai.latest(a)).filter((a) => a.status === "applied" && a.undoable) }))
        .filter((g) => g.list.length);
      if (!groups.length) return null;
      const n = groups.reduce((sum, g) => sum + g.list.length, 0);
      return {
        label: n === 1 ? "Undo change" : "Undo changes",
        run: async () => {
          await Promise.all(groups.map((g) => props.store.ai.bulk(g.key, g.list, "undo")));
          // A failure shows with Try again in the opened reply.
          if (groups.some((g) => props.store.ai.bulks.get(g.key)?.failed.length)) setOpen(m(), true);
        }
      };
    }
  });
  // The folded reply as one line: what became of its changes, else what it is.
  const summaryOf = (run: AiRun): { text: string; error?: boolean } => {
    if (run.status === "running") return { text: "Working…" };
    if (run.status === "failed") return { text: "Not finished", error: true };
    const actions = run.actions.map((a) => store().ai.latest(a));
    const count = (status: string) => actions.filter((a) => a.status === status).length;
    const proposed = count("proposed"), applied = count("applied");
    if (proposed) return { text: `${proposed} to review` };
    if (applied) return { text: applied === 1 ? "1 change" : `${applied} changes` };
    if (actions.length && count("undone") === actions.length) return { text: "Undone" };
    if (actions.length && count("rejected") === actions.length) return { text: "Dismissed" };
    if (run.question) return { text: "Question" };
    return { text: "Reply" };
  };
  const heading = () => props.offset === 0 ? "Today's note" : props.offset === -1 ? "Yesterday's note" : props.offset === 1 ? "Tomorrow's note" : `${fmtDate(noon(props.date))} note`;
  const placeholder = () => props.offset === 0 ? "Add to today's note"
    : props.offset < 0 ? `Add to ${props.offset === -1 ? "yesterday's" : "this day's"} note`
    : `Add to ${props.offset === 1 ? "tomorrow's" : "this day's"} note`;
  let input!: HTMLTextAreaElement;
  let log!: HTMLDivElement;
  const answering = () => props.answer ?? null;
  const preview = taskPreview(props.store, () => isToday() && !answering());
  // Focus moves within the Answer press, or a phone keeps its keyboard closed.
  createEffect(on(answering, (a) => { preview.change("", 0); if (a) input?.focus(); }, { defer: true }));
  createEffect(on(() => props.date, () => preview.change("", 0), { defer: true }));
  // The newest entry is at the bottom. One taller than the log shows from
  // its first line.
  const toNewest = () => {
    if (!log) return;
    const entry = [...log.querySelectorAll<HTMLElement>(".tray-entry")].at(-1);
    const top = entry ? log.scrollTop + entry.getBoundingClientRect().top - log.getBoundingClientRect().top : Infinity;
    log.scrollTop = Math.min(log.scrollHeight, top);
  };
  createEffect(on(() => [props.date, entries().length, reply()?.status, reply()?.reply?.length], () => queueMicrotask(toNewest)));
  let tray!: HTMLElement;
  // Docked, the tray hands focus back to what had it before it opened.
  let before: Element | null = null;
  onMount(() => {
    if (props.docked) { before = document.activeElement; input?.focus(); }
    if (isToday()) void props.store.captureChat.sweep();
  });
  // Messages a reload left unwritten, and entries held for filing; read once
  // the workspace's person is known.
  const known = createMemo(() => !!store().me && isToday());
  createEffect(on(known, (ready) => {
    if (!ready) return;
    void props.store.captureChat.restore();
    void props.store.captureChat.restoreToFile();
  }));
  onCleanup(() => {
    const now = document.activeElement;
    if (!(before instanceof HTMLElement) || !before.isConnected || tray.contains(before)) return;
    if (!now || now === document.body || tray.contains(now)) before.focus();
  });

  async function writeTo(text: string) {
    const date = props.date;
    const ok = await attempt(async () => {
      const known = await props.store.dailyPageFor(date);
      const current = known.body == null ? await props.store.loadPage(known.id) : known;
      const body = current.body || "";
      await props.store.updatePage(current.id, { body: withJournalEntry(body, journalEntry(new Date(), text, body, props.store.timezone, journalAuthor(props.store.me))) }, { base: body });
    });
    // The box was cleared on send; a failed write puts the words back.
    if (!ok && input && !input.value) {
      input.value = text;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
  }
  function send(text: string) {
    const settled = isToday() ? props.store.captureChat.send(text) : writeTo(text);
    props.onSent?.(settled);
  }
  function sendFiles(files: File[], text: string) {
    const settled = props.store.captureChat.sendFiles(files, text);
    props.onSent?.(settled);
  }
  // The box's own way to send files with what is typed in it.
  let attach: ((files: File[]) => void) | undefined;
  const openNote = () => attempt(async () => props.nav.page((isToday() ? await props.store.dailyPage() : await props.store.dailyPageFor(props.date)).id));

  return (
    <section class="today-tray" ref={tray} classList={{ docked: props.docked }} aria-label={heading()} data-bottom-chrome={props.docked ? undefined : ""} data-ai-ui={props.docked ? "" : undefined} data-today={isToday() ? "" : undefined}
      onKeyDown={(e) => { if (props.docked && e.key === "Escape" && !e.defaultPrevented) props.onClose?.(); }}>
      <h2 class="tray-head">
        {heading()}
        <span class="tray-head-actions">
          <Show when={page() || isToday()}><Button variant="link" size="sm" class="h-auto p-0" onClick={() => void openNote()}>Open</Button></Show>
          <Show when={props.docked}><IconButton label="Close" size="sm" onClick={() => props.onClose?.()}><X size={16} /></IconButton></Show>
        </span>
      </h2>
      <Show when={isToday()}><Found store={props.store} nav={props.nav} /></Show>
      <div class="tray-log" ref={log} aria-live="polite">
        {/* Index keeps an opened entry open while the note changes around it. */}
        <Index each={entries()}>{(e) => (
          <Show when={e().message && replyOf(e().message)}
            fallback={<Entry store={props.store} nav={props.nav} anchor={e().anchor} text={e().text} message={e().message} />}>
            {(run) => {
              const f = fold(() => e().message!, run);
              return (
                <Entry store={props.store} nav={props.nav} anchor={e().anchor} text={e().text} message={e().message} fold={f}>
                  <Show when={f.open()}>{replyFor(run, () => e().message === last())}</Show>
                </Entry>
              );
            }}
          </Show>
        )}</Index>
        {/* A reply to a button press has no entry of its own. */}
        <Show when={last()?.chip && reply()}>{(run) => replyFor(run, () => true)}</Show>
      </div>
      <Show when={linesOutsideJournal(page()?.body || "")}>{(n) => (
        <Button variant="link" size="sm" class="tray-more h-auto p-0" onClick={() => void openNote()}>{n()} more {n() === 1 ? "line" : "lines"} in the note</Button>
      )}</Show>
      {props.children}
      <Show when={isToday()}><CaptureConsent store={props.store} /></Show>
      <Show when={!archived()} fallback={<p class="tray-archived muted">This note is archived.</p>}>
        <Composer placeholder={answering()?.placeholder ?? placeholder()} label={answering()?.label ?? (isToday() ? "Write to today's note" : `Write to ${heading().toLowerCase()}`)}
          ref={(el) => (input = el)} onSend={(text) => answering()?.send(text) ?? send(text)} onChange={preview.change}
          onEscape={answering()?.cancel} onFiles={isToday() && !answering() ? sendFiles : undefined} attach={(send) => (attach = send)}
          context={answering() && (<>
            <p>{answering()!.question}</p>
            <IconButton label="Stop answering" size="sm" onClick={() => { answering()?.cancel(); input.focus(); }}><X size={16} /></IconButton>
          </>)}
          tools={<>
            <Show when={isToday() && !answering()}><FileTools attach={(files) => attach?.(files)} /></Show>
            {/* The ask entry, in place of the round button that floated over the box. */}
            <Show when={store().aiEnabled && props.nav.ai}>{(ai) => (
              <IconButton label="Ask AI" title={`Ask AI (${keyLabel("Mod+J")})`} class="composer-tool" onClick={() => ai()()}><MessageSquare size={18} aria-hidden="true" /></IconButton>
            )}</Show>
          </>} />
      </Show>
      <p class="tray-preview" aria-live="polite" hidden={!preview.parts()}>{preview.parts()?.join(" · ")}</p>
    </section>
  );
}

// Take photo, Choose photo and Add file, in one menu at the start of the box.
// The file pickers stay outside the menu, which unmounts when it closes.
function FileTools(props: { attach: (files: File[]) => void }) {
  const tools = [
    { label: "Take photo", icon: Camera, accept: "image/*", capture: "environment" as const },
    { label: "Choose photo", icon: ImagePlus, accept: "image/*" },
    { label: "Add file", icon: Paperclip }
  ];
  const pickers = new Map<string, HTMLInputElement>();
  return (<>
    <DropdownMenu>
      <DropdownMenuTrigger as={IconButton} label="Attach" class="composer-tool"><Plus size={18} aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent>
        <For each={tools}>{(t) => (
          <DropdownMenuItem onSelect={() => pickers.get(t.label)?.click()}><t.icon size={14} aria-hidden="true" />{t.label}</DropdownMenuItem>
        )}</For>
      </DropdownMenuContent>
    </DropdownMenu>
    <For each={tools}>{(t) => (
      <input ref={(el) => pickers.set(t.label, el)} type="file" hidden accept={t.accept} capture={t.capture} multiple={!t.capture} aria-label={t.label}
        onChange={(e) => { const files = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; props.attach(files); }} />
    )}</For>
  </>);
}

const PREVIEW_DELAY = 150;

// The rule-based parser's reading of the task line the caret is on, read on
// the device, so a draft is never sent to be read. Only today's messages
// become tasks.
function taskPreview(store: Store, enabled: () => boolean) {
  const [parts, setParts] = createSignal<string[] | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  let last: string | null = null;
  onCleanup(() => clearTimeout(timer));
  function change(text: string, caret: number) {
    const line = enabled() ? taskAtCaret(text, caret) : null;
    if (line === last) return;
    last = line;
    const ask = ++asked;
    clearTimeout(timer);
    if (!line) { setParts(null); return; }
    timer = setTimeout(async () => {
      let shown: string[] | null = null;
      try { shown = describeParsed(store, await parseLine(store, line)); } catch { /* the WebAssembly did not load: no preview */ }
      if (ask === asked) setParts(shown);
    }, PREVIEW_DELAY);
  }
  return { parts, change };
}

// Where an entry held unfiled would go.
function filingPlace(store: Store, item: FileFound) {
  const { kind, destination_id: id } = item.block;
  if (kind === "recipe") return "Recipes";
  if (kind === "project") return (id && store.projects.get(id)?.name) || "a project";
  const page = id ? store.pages.get(id) ?? [...store.pages.values()].find((p) => store.serverId(p.id) === id) : undefined;
  return page ? noteTitle(page) : "the top level";
}

// Tasks the end-of-day sweep found in the journal, each added or dismissed,
// and entries held unfiled while filing is set to Suggest.
function Found(props: { store: Store; nav: Pick<Nav, "page"> }) {
  const store = useStore(props.store);
  const chat = () => (store(), props.store.captureChat);
  const when = () => (chat().foundDay === store().today?.date ? "today's" : "yesterday's");
  return (<>
    <Show when={chat().toFile.length}>
      <section class="tray-found" aria-label="Entries to file">
        <p>Not filed yet, from today's journal</p>
        <For each={chat().toFile}>{(item) => (
          <div class="tray-found-item">
            <Show when={item.filed} fallback={<>
              <Chip size="md" title={item.entry.text} onClick={() => attempt(() => props.store.captureChat.addFiling(item.key))}><Plus size={12} />{item.block.title} in {filingPlace(props.store, item)}</Chip>
              <IconButton label={`Dismiss ${item.block.title}`} size="sm" onClick={() => attempt(() => props.store.captureChat.dismissFiling(item.key))}><X size={14} /></IconButton>
            </>}>
              <span>Filed “{item.block.title}” in {filingPlace(props.store, item)}</span>
              <Button variant="link" size="sm" class="h-auto p-0" onClick={() => attempt(() => props.store.captureChat.dismissFiling(item.key, (id) => props.nav.page(id)))}>Undo</Button>
            </Show>
          </div>
        )}</For>
      </section>
    </Show>
    <Show when={chat().found.length}>
      <section class="tray-found" aria-label="Tasks from the journal">
        <p>Not tasks yet, from {when()} journal</p>
        <For each={chat().found}>{(item) => (
          <div class="tray-found-item">
            <Show when={item.added} fallback={<>
              <Chip size="md" title={item.quote} onClick={() => attempt(() => props.store.captureChat.addFound(item.key))}><Plus size={12} />{item.title}</Chip>
              <IconButton label={`Dismiss ${item.title}`} size="sm" onClick={() => attempt(() => props.store.captureChat.dismissFound(item.key))}><X size={14} /></IconButton>
            </>}>
              <span>Added “{item.title}”</span>
              <Button variant="link" size="sm" class="h-auto p-0" onClick={() => attempt(() => props.store.captureChat.dismissFound(item.key))}>Undo</Button>
            </Show>
          </div>
        )}</For>
      </section>
    </Show>
  </>);
}

function folderTrail(store: Store, page: Page) {
  const names: string[] = [];
  for (let p = page.parent_id ? store.pages.get(page.parent_id) : undefined; p && names.length < 8; p = p.parent_id ? store.pages.get(p.parent_id) : undefined) names.unshift(p.title || "Untitled");
  return names;
}

// Where the AI filed an entry, with Undo, and for a guess, Move to another
// folder.
function FiledLine(props: { store: Store; nav: Pick<Nav, "page">; id: string; filed: Filed }) {
  const store = useStore(props.store);
  const chat = () => props.store.captureChat;
  const lookup = <T,>(map: Map<string, T>, id: string) => map.get(props.store.serverId(id)) ?? map.get(id);
  const page = () => (store(), props.filed.pageId ? lookup(props.store.pages, props.filed.pageId) : undefined);
  const where = () => {
    const f = props.filed;
    if (f.task) {
      const task = (store(), lookup(props.store.tasks, f.task.id));
      const project = task?.project_id ? props.store.projects.get(task.project_id) : undefined;
      return `Task in ${project?.name ?? "a project"}${task?.due_on ? `, due ${fmtDay(task.due_on, store().today?.date)}` : ""}`;
    }
    if (f.recipe) return "Filed to Recipes";
    const p = page();
    if (!p) return "Filed";
    const trail = folderTrail(props.store, p);
    // A new note is named by its folder, a note added to by its own title.
    return `Filed to ${(f.appended != null || !trail.length ? [...trail, noteTitle(p)] : trail).join(" / ")}`;
  };
  const open = (id: string) => props.nav.page(id);
  const movable = () => props.filed.guess && !props.filed.task && !props.filed.recipe;
  const places = () => { const p = page(); return moveDestinations(props.store, p && props.filed.appended == null ? p : null); };
  return (
    <span class="tray-filed">
      <span class="tray-filed-where">{where()}{props.filed.guess ? ", a guess" : ""}</span>
      <Show when={movable()}>
        <DropdownMenu>
          <DropdownMenuTrigger as={Button} variant="link" tone="quiet" size="sm" class="h-auto p-0">Move</DropdownMenuTrigger>
          <DropdownMenuContent>
            <For each={places()}>{(d) => (
              <DropdownMenuItem onSelect={() => attempt(() => chat().moveFiled(props.id, d.id, (id, parent) => movePage(props.store, id, parent), open))}>{d.label}</DropdownMenuItem>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenu>
      </Show>
      <Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => attempt(() => chat().unfileMessage(props.id, open))}>Undo</Button>
    </span>
  );
}

// The note keeps the words as typed; the tray leaves out a leading bullet
// or task box.
const LIST_MARKER = /^[-*+]\s+(?:\[[ xX]\]\s+)?/;

// Whether an entry's reply shows under it, and the line that stands for it
// while folded.
interface Fold {
  open: () => boolean;
  toggle: () => void;
  summary: () => { text: string; error?: boolean };
  undo: () => { label: string; run: () => Promise<void> } | null;
}

// One journal entry, its words in full. A message sent this session also
// shows what became of it, with Undo, and a line under the words that
// opens its reply.
function Entry(props: { store: Store; nav: Pick<Nav, "page">; anchor: string; text: string; message?: CaptureMessage | undefined; fold?: Fold; children?: JSX.Element }) {
  const store = useStore(props.store);
  const [tip, setTip] = createSignal(false);
  const m = () => props.message;
  // A message kept from an earlier day goes to that day's note.
  const earlier = () => { const day = m()?.day; return day && day !== store().today?.date ? day : null; };
  // Files sent with this message that the server didn't take.
  const failedUploads = () => {
    const text = m()?.text;
    return text ? (store(), props.store.attachments.uploads.filter((u) => u.error && text.includes(embedMarkdown(u.name)))) : [];
  };
  return (
    <div class="tray-entry" classList={{ failed: !!m()?.failed, earlier: !!earlier() }}>
      <time>{earlier() ? `${fmtDate(noon(earlier()!))}, ` : ""}{clock(props.anchor, store().timeFormat)}</time>
      <p class="tray-said">{props.text.replace(LIST_MARKER, "")}</p>
      <span class="tray-meta">
        <Show when={m()?.tasks}>{(n) => <span>{n() === 1 ? "Task added" : `${n()} tasks added`}</span>}</Show>
        <Show when={m()?.plain && !m()!.chip && !m()!.tasks && !m()!.failed}>
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.toTask(m()!.id)}>Make it a task</Button>
        </Show>
        <Show when={m()?.failed}>{(failed) => <>
          <span class={waitsForServer(m()!) ? undefined : "error"}>Not in {earlier() ? `the note for ${fmtDate(noon(earlier()!))}` : "today's note"}: {failed()}</span>
          <Show when={m()!.unkept}><span class="error">Not kept on this device: too many newer messages.</span></Show>
          <Button variant="link" size="sm" class="h-auto p-0" disabled={m()!.retrying} onClick={() => props.store.captureChat.retry(m()!.id)}>Try again</Button>
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.discard(m()!.id)}>Discard</Button>
        </>}</Show>
        <Show when={m()?.error}>{(error) => <span class="error">{error()}</span>}</Show>
        <For each={failedUploads()}>{(u) => <>
          <span class="error">{u.name} not uploaded: {u.error}</span>
          <Show when={!u.refused}><Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.store.attachments.retry(u.id)}>Try again</Button></Show>
        </>}</For>
        <Show when={m()?.leftOut}>
          <span>Not in today's note</span>
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.keep(m()!.id)}>Keep it there</Button>
        </Show>
        <Show when={m()?.filed}>{(filed) => <FiledLine store={props.store} nav={props.nav} id={m()!.id} filed={filed()} />}</Show>
        <Show when={m()?.written && !m()?.filed}>
          {/* The tip shows on hover, focus and click; iOS doesn't focus a tapped button. */}
          <span class="tray-saved" classList={{ open: tip() }}>
            <button type="button" class="tray-check" aria-label="In today's note" aria-expanded={tip()} onClick={() => setTip(!tip())}>
              <Check size={16} aria-hidden="true" />
            </button>
            <span class="tray-tip">
              In today's note
              <Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.unjournal(m()!.id, (id) => props.nav.page(id))}>Undo</Button>
            </span>
          </span>
        </Show>
      </span>
      <Show when={props.fold}>{(f) => (
        <p class="tray-ai">
          <button type="button" class="tray-ai-toggle" classList={{ error: !!f().summary().error }} aria-expanded={f().open()} onClick={(e) => {
            f().toggle();
            // The log scrolls in its own box; an opened reply below its edge comes into view.
            const entry = e.currentTarget.closest(".tray-entry");
            if (f().open()) requestAnimationFrame(() => entry?.scrollIntoView?.({ block: "nearest" }));
          }}>
            <Show when={f().open()} fallback={<><span class="sr-only">Reply to {clock(props.anchor, store().timeFormat)}: </span>{f().summary().text}</>}>
              Hide<span class="sr-only"> reply to {clock(props.anchor, store().timeFormat)}</span>
            </Show>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          <Show when={!f().open() && f().undo()}>{(undo) => (
            <Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => void undo().run()}>{undo().label}</Button>
          )}</Show>
        </p>
      )}</Show>
      {props.children}
    </div>
  );
}
