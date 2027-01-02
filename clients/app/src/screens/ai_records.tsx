import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { CalendarDays, FileText, MessageSquare, User } from "lucide-solid";
import { draggable } from "../dnd";
import type { Store } from "../store";
import type { AiBlock, AiRecordItem } from "../types";
import type { Nav } from "./shell";
import { useStore } from "../solid";
import { render } from "../markdown_render";
import { proseDates } from "../note_dates";
import { fmtDay, fmtTime, noteTitle, parseTime } from "../format";
import { Button } from "~/ui/button";
import { todayOf } from "../needs";
import { openRecord } from "./open_reference";
import { EXTENSION_ICONS } from "../extensions/icons";
import { coreIcon } from "../links";
import { dayOf } from "../zone";
import { referencePill } from "../links";
import { hostFor } from "../extensions/hosts";

type Navigate = Pick<Nav, "go" | "task" | "page">;

// A sentence and three points. `TIGHT` leaves room for "More" above the
// buttons that stay in view in a small card.
const ROOMY = { lines: 4, chars: 360 }, TIGHT = { lines: 2, chars: 160 };
// Less than this is an introduction, not an answer.
const INTRO_CHARS = 80;
// Beside changes that list themselves, a reply is one plain line.
const BRIEF_CHARS = 90;

// Bold, italic and code marks taken out, for a reply shown on one line.
const plain = (text: string) => text.replace(/(\*\*|\*|`)(\S(?:[^]*?\S)?)\1/g, "$2");
// Replies break lines with single newlines, which Markdown would join.
const lineBreaks = (text: string) => text.replace(/([^\n])\n(?=[^\n])/g, "$1  \n");

// The first whole sentences of a line, and only without one a cut with "…".
function firstSentences(line: string, limit: number) {
  const start = line.slice(0, limit);
  const end = [...start.matchAll(/[.!?]["')\]*]*(?=\s)|[。！？]/g)].at(-1);
  if (end) return start.slice(0, end.index + end[0].length);
  return `${start.replace(/\s+\S*$/, "")}…`;
}

// The start of a long reply: its first whole lines. When they are only an
// introduction to a line that doesn't fit, the start of that line too.
function foldReply(text: string, tight = false) {
  const max = tight ? TIGHT : ROOMY;
  const lines = text.trim().split("\n");
  let kept = 0, count = 0, length = 0;
  for (const line of lines) {
    if (line.trim()) count++;
    if (count > max.lines || length + line.length > max.chars) break;
    length += line.length + 1;
    kept++;
  }
  const whole = lines.slice(0, kept).join("\n").trim();
  if (kept === lines.length || count > max.lines || whole.length >= INTRO_CHARS) return whole;
  return lines.slice(0, kept).map((line) => `${line}\n`).join("") + firstSentences(lines[kept], max.chars - length);
}

// The reply rendered as Markdown, folded until asked for more. `whole` shows
// it all at once, where opening the answer already asked for more. `tight`
// folds it sooner.
export function Reply(props: { text: string; brief?: boolean; whole?: boolean; tight?: boolean }) {
  const [all, setAll] = createSignal(false);
  const text = () => props.text.trim();
  const folded = () => foldReply(text(), props.tight);
  const long = () => !props.whole && (props.brief ? text().length > BRIEF_CHARS : folded() !== text());
  const shown = () => (all() || !long() || props.brief ? text() : folded());
  return (
    <div class="ai-reply" classList={{ brief: props.brief && long() && !all(), prose: !props.brief }}>
      <Show when={props.brief} fallback={<div innerHTML={render(lineBreaks(shown()), { remoteImages: "drop", dates: true })} />}><span class="text">{plain(proseDates(shown()))}</span></Show>
      <Show when={long()}><button type="button" class="link ai-link" data-tone="quiet" onClick={() => setAll(!all())}>{all() ? "Less" : "More"}</button></Show>
    </div>
  );
}

// When a note or task was last saved: a time today, else the day.
export function savedWhen(store: Store, kind: string, id: unknown) {
  if (typeof id !== "string") return "";
  const at = (kind === "note" ? store.pages.get(id) : kind === "task" ? store.tasks.get(id) : undefined)?.updated_at;
  const d = parseTime(at);
  if (!d) return "";
  const today = todayOf(store);
  const day = dayOf(d, store.timezone);
  return day === today ? store.clock(at) : fmtDay(day, today);
}

// The names that occur more than once.
export function repeatedNames(names: string[]) {
  const seen = new Set<string>(), twice = new Set<string>();
  for (const name of names) (seen.has(name) ? twice : seen).add(name);
  return twice;
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

const RECORD_ICONS = { event: CalendarDays, note: FileText, person: User, conversation: MessageSquare };
const SHOWN = 5;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// A day, or a day and a time: "tomorrow 09:00".
function whenText(when: string | null, allDay: boolean, today: string, timeFormat?: string, tz?: string) {
  if (!when) return "";
  if (DAY.test(when)) return fmtDay(when, today);
  const at = parseTime(when);
  if (!at) return "";
  const day = fmtDay(dayOf(at, tz), today);
  return allDay ? day : `${day} ${fmtTime(when, timeFormat, tz)}`;
}

// Opens a note, at the line of the words that the answer quotes. The line is
// looked for once the note is there, and one that has changed isn't marked.
export function openNote(nav: Pick<Nav, "page">, { id, quote }: { id: string; quote?: string }) {
  nav.page(id);
  if (quote) void import("../journal_link").then((m) => m.openNoteLine(() => {}, id, quote.split("\n")[0]));
}

// Records the assistant looked up, under a heading such as "Next week": the
// first five, most urgent first, then the rest on request. Tasks, events and
// people are rows; a list of only notes is chips in the order given, unless
// one has a quote. Each
// opens its record. A row follows the record as it is now when this device
// has it.
export function Records(props: { store: Store; nav: Navigate; block: Extract<AiBlock, { type: "records" }> }) {
  const store = useStore(props.store);
  const [all, setAll] = createSignal(false);
  const notes = () => props.block.items.length > 0 && props.block.items.every((i) => i.kind === "note" && !i.quote);
  // The titles of events that this device doesn't hold, by id.
  const [found, setFound] = createSignal<ReadonlyMap<string, string>>(new Map());
  // The names of people that came without one, read as a link to them is.
  const [names, setNames] = createSignal(new Map<string, string | undefined>());
  const people = createMemo(() => hostFor((store(), props.store))?.running.has("people") && `people ${store().extensionRecordsVersion}`);
  createEffect(() => {
    if (!people()) return;
    for (const { kind, id, title } of props.block.items) {
      if (kind === "person" && !title) void referencePill(props.store, "people", id, "").then((pill) => setNames((now) => new Map(now).set(id, pill?.text)));
    }
  });
  const titleOf = (item: AiRecordItem) =>
    item.kind === "note" ? noteTitle({ title: store().pages.get(item.id)?.title || item.title })
      : (item.kind === "task" ? store().tasks.get(item.id)?.title : item.kind === "event" ? store().eventNow(item.id)?.title : null) || item.title || found().get(item.id) || names().get(item.id) || "Untitled";
  const twice = createMemo(() => repeatedNames(props.block.items.map(titleOf)));
  const stateOf = (item: AiRecordItem) => {
    const task = item.kind === "task" ? store().tasks.get(item.id) : undefined;
    const done = item.kind === "task" && ["done", "wont_do"].includes(task?.status ?? item.status ?? "");
    const due = item.kind !== "task" ? null : task ? task.due_on : DAY.test(item.when ?? "") ? item.when : null;
    const late = !done && !!due && due < todayOf(store());
    return { done, late, when: late ? due : task ? task.scheduled_at || task.due_on || null : item.when };
  };
  const rows = createMemo(() => {
    const items = props.block.items;
    if (notes()) return items;
    const rank = (item: AiRecordItem) => {
      const { done, late, when } = stateOf(item);
      const at = done || !when ? 0 : DAY.test(when) ? Date.parse(`${when}T00:00`) : parseTime(when)?.getTime() ?? 0;
      return { group: done ? 3 : late ? 0 : when ? 1 : 2, at };
    };
    const ranks = new Map(items.map((item) => [item, rank(item)]));
    return [...items].sort((a, b) => ranks.get(a)!.group - ranks.get(b)!.group || ranks.get(a)!.at - ranks.get(b)!.at);
  });
  const shown = () => (all() ? rows() : rows().slice(0, SHOWN));
  // The server lets go of an event's title once the calendar is encrypted, so
  // each that shows is asked for once, and opened with this device's key.
  const asked = new Set<string>();
  createEffect(() => {
    const { api, generation, offline } = store();
    for (const { kind, id, title } of shown()) {
      if (kind !== "event" || title || offline || asked.has(id) || store().eventNow(id) || props.store.heldBack(id)) continue;
      asked.add(id);
      void api.event(id).then((event) => { if (event.title && !props.store.stale(generation)) setFound((known) => new Map(known).set(id, event.title)); }, () => {});
    }
  });
  const open = (item: AiRecordItem) => {
    if (item.kind === "task") props.nav.task(item.id);
    else if (item.kind === "note") openNote(props.nav, item);
    else if (item.kind === "person") openRecord(props.store, props.nav, "people", item.id);
    else if (item.kind === "conversation") props.nav.go(`settings/history?run=${item.id}`);
    else props.nav.go("calendar");
  };
  const title = () => proseDates(props.block.title || "");
  return (
    <div class="ai-records" classList={{ chips: notes() }} role="group" aria-label={title() || undefined}>
      <Show when={title()}><div class="ai-records-title group-label">{title()}</div></Show>
      <Show when={props.block.items.length} fallback={<p class="ai-records-empty">{proseDates(props.block.empty || "Nothing found")}</p>}>
        <ul>
          <For each={shown()}>{(item) => {
            const { kind, id } = item;
            const icon = () => (kind === "task" ? EXTENSION_ICONS[coreIcon(store(), kind, id)] : RECORD_ICONS[kind]) || FileText;
            const drag = kind === "person" ? { "data-ref": `record:people/people/${id}` }
              : kind === "conversation" ? {} : draggable(() => ({ type: "record", kind, id, title: titleOf(item) }), () => titleOf(item));
            const state = createMemo(() => stateOf(item));
            const when = () => whenText(state().when, item.all_day, todayOf(store()), store().timeFormat, store().timezone) || (twice().has(titleOf(item)) && savedWhen(store(), kind, id));
            return (
              <li>
                <button type="button" class="ai-ref" classList={{ done: state().done }} {...drag} onClick={() => open(item)}>
                  <Dynamic component={icon()} size={16} class="ref-icon" aria-hidden="true" />
                  <span class="t">{titleOf(item)}</span>
                  <span class="about">
                    <Show when={when()}>{(text) => <span class="when"><Show when={state().late}><span class="late">Overdue</span>{" "}</Show>{text()}</span>}</Show>
                    <Show when={item.reason}>{(reason) => <span class="why">{proseDates(reason())}</span>}</Show>
                    <Show when={item.quote && squash(item.quote) !== squash(titleOf(item))}><q class="why" dir="auto">{item.quote}</q></Show>
                  </span>
                </button>
              </li>
            );
          }}</For>
        </ul>
        <Show when={rows().length > SHOWN}>
          <Button variant="link" size="sm" tone="quiet" class="ai-records-more" aria-expanded={all()} onClick={() => setAll(!all())}>{all() ? "Show fewer" : `Show all ${rows().length}`}</Button>
        </Show>
      </Show>
    </div>
  );
}
