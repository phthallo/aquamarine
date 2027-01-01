import { For, Index, Match, Show, Switch, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import { ArrowDown, ArrowUp } from "lucide-solid";
import type { ViewOption } from "~/ui/view-picker";
import { Button } from "~/ui/button";
import { Stepper } from "~/ui/stepper";
import { EmptyState, NothingMatches } from "~/ui/empty-state";
import { atMost, useBox, type TileSize } from "~/ui/responsive";
import { draggable, dropTarget, type Payload } from "../../dnd";
import { addDays } from "../../calendar";
import { dayLabel, fmtDayLabel, fmtSpan, isoDate, localDay } from "../../format";
import { MoreRows } from "../task_views";
import { LoadState } from "../../screens/load_state";
import { OWN_FIELDS } from "./fields";
import { dayField, layoutOf } from "./layout";
import { VIEW_NONE, groupItems, valueText } from "./model.js";
import { chartRows, dated, dayOfValue, itemsByDay, sortItems, stampOf } from "./view_items";
import { KIND_ICONS } from "./kinds";
import { EVENT_DAYS, type Source } from "./sources";
import { Bar } from "./parts/bar";
import { FieldValue } from "./parts/field_value";
import { Groups } from "./parts/groups";
import { BoardCard, ItemCard, type CardLook } from "./parts/item_card";
import type { LoadPicture } from "./parts/picture";
import { valueOf, type Layout, type SavedView, type ViewField, type ViewItem, type ViewKind } from "./types";
import "../../styles/later/views_screen.css";

// One saved view drawn as its kind over its source's items. The board and
// calendar use the task views' classes (`.vboard`, `.vcol`, `.vcard`,
// `.vcal`), so a board of records looks like Lists' board of tasks.

export const KIND_OPTIONS: ViewOption<ViewKind>[] = [
  { id: "table", name: "Table", icon: KIND_ICONS.table }, { id: "board", name: "Board", icon: KIND_ICONS.board },
  { id: "gallery", name: "Gallery", icon: KIND_ICONS.gallery }, { id: "timeline", name: "Timeline", icon: KIND_ICONS.timeline },
  { id: "calendar", name: "Calendar", icon: KIND_ICONS.calendar }, { id: "chart", name: "Chart", icon: KIND_ICONS.chart },
  { id: "custom", name: "Custom", icon: KIND_ICONS.custom }
];

const PAGE = 50;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
// How many items a calendar day lists before "+N".
const DAY_ITEMS = 3;

export interface RecordViewProps {
  view: SavedView;
  source: Source;
  size: TileSize;
  // The view's filter leaves items out.
  filtered?: boolean | undefined;
  // The words a search field over the view narrows it to.
  words?: string | undefined;
  // Drawn in a widget, where Today is a quiet button.
  widget?: boolean | undefined;
  // The first day the calendar's month or the timeline's weeks start from.
  anchor: string;
  today: string;
  weekStart: "monday" | "sunday";
  tagColors: Record<string, string>;
  onAnchor(day: string): void;
  onSort?(field: string): void;
  // An image field's picture, for a card.
  image?: LoadPicture;
}

export function fieldOf(source: Source, id: string | undefined): ViewField | undefined {
  return id ? source.fields.find((f) => f.id === id) : undefined;
}

// Whether a view moves through the calendar 31 days at a time.
export const daysOfEvents = (view: SavedView) => view.kind === "custom" && view.source.kind === "events" && layoutOf(view, OWN_FIELDS.events).arrange === "days";

export function RecordView(props: RecordViewProps) {
  const found = createMemo(() => {
    const words = props.words?.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words?.length) return props.source.items();
    return props.source.items().filter((item) => {
      const text = [item.title, ...props.source.fields.map((f) => valueText(f, valueOf(item, f.id)))].join("\n").toLowerCase();
      return words.every((word) => text.includes(word));
    });
  });
  const items = createMemo(() => {
    const sort = props.view.sort;
    const field = fieldOf(props.source, sort?.field);
    return field ? sortItems(found(), field, valueOf, !!sort?.desc) : found();
  });
  const body = (): JSX.Element => {
    switch (props.view.kind) {
      case "board": return <Board {...props} items={items()} />;
      case "gallery": return <Gallery {...props} items={items()} />;
      case "timeline": return <Timeline {...props} items={items()} />;
      case "calendar": return <MonthGrid {...props} items={items()} />;
      case "custom": return <Custom {...props} items={items()} />;
      case "chart": return <Chart {...props} items={items()} />;
      default: return <Table {...props} items={items()} />;
    }
  };
  return (
    <Show when={!props.source.missing()} fallback={<EmptyState size="line" title={props.source.missing()!} />}>
      <Show when={props.source.failed?.error()}>{(error) => <LoadState error={error()} retry={props.source.failed!.retry} />}</Show>
      <Show when={items().length || props.source.loading() || props.source.failed?.error() || ["calendar", "timeline"].includes(props.view.kind) || daysOfEvents(props.view)} fallback={
        <Show when={!props.words?.trim() && !props.filtered} fallback={<NothingMatches words={props.words} filters={props.filtered} />}>
          <EmptyState size="line" title={props.source.empty ?? `No ${props.source.name.toLowerCase()}`} />
        </Show>
      }>
        <div class="view gview" data-kind={props.view.kind} data-size={props.size} data-own={props.source.titleLabel ? "" : undefined}>{body()}</div>
      </Show>
    </Show>
  );
}

type Drawn = RecordViewProps & { items: ViewItem[] };

function Paged<T>(props: { items: T[]; children: (item: T) => JSX.Element }) {
  const [shown, setShown] = createSignal(PAGE);
  return (
    <>
      <For each={props.items.slice(0, shown())}>{(item) => props.children(item)}</For>
      <Show when={props.items.length > shown()}>
        <MoreRows count={Math.min(PAGE, props.items.length - shown())} shown={shown()} onMore={() => setShown((n) => n + PAGE)} />
      </Show>
    </>
  );
}

// Table -----------------------------------------------------------------

function Table(props: Drawn) {
  const columns = createMemo(() => {
    const ids = props.view.columns?.length ? props.view.columns : props.source.fields.slice(0, 4).map((f) => f.id);
    // A compact tile keeps the title and one more column.
    const fields = ids.filter((id) => id !== "title").map((id) => fieldOf(props.source, id)).filter((f): f is ViewField => !!f && f.type !== "image");
    return atMost(props.size, "compact") ? fields.slice(0, 1) : fields;
  });
  const sorted = (id: string) => (props.view.sort?.field === id ? (props.view.sort.desc ? "descending" : "ascending") : "none");
  const head = (id: string, label: string) => (
    <th scope="col" aria-sort={sorted(id)}>
      <Show when={props.onSort} fallback={label}>
        <button type="button" onClick={() => props.onSort!(id)}>
          {label}
          <Show when={sorted(id) !== "none"}>{sorted(id) === "descending" ? <ArrowDown size={12} aria-hidden="true" /> : <ArrowUp size={12} aria-hidden="true" />}</Show>
        </button>
      </Show>
    </th>
  );
  const cell = (item: ViewItem, f: ViewField) => <FieldValue cell field={f} value={valueOf(item, f.id)} tagColors={props.tagColors} today={props.today} />;
  return (
    <div class="gview-scroll">
      <table class="gview-table">
        <thead><tr>{head("title", props.source.titleLabel ?? "Title")}<For each={columns()}>{(f) => head(f.id, f.label)}</For></tr></thead>
        <tbody>
          <Paged items={props.items}>{(item) => (
            <tr class={item.done ? "done" : ""} onClick={() => props.source.open(item)}>
              <th scope="row"><button type="button" class="gview-open" onClick={(e) => { e.stopPropagation(); props.source.open(item); }}>{item.title}</button></th>
              <For each={columns()}>{(f) => (
                <td class={f.type === "number" ? "num" : ""}>
                  <Show when={props.source.titleLabel} fallback={cell(item, f)}><div class="gview-cell">{cell(item, f)}</div></Show>
                </td>
              )}</For>
            </tr>
          )}</Paged>
        </tbody>
      </table>
    </div>
  );
}

// Board -----------------------------------------------------------------

function payloadOf(props: Drawn, item: ViewItem): Payload {
  return props.view.source.kind === "tasks" ? { type: "task", task_id: item.id } : { type: "item", view: props.view.id, id: item.id };
}

function idOf(p: Payload) {
  return p.type === "task" ? p.task_id : p.type === "item" ? p.id : null;
}

function Board(props: Drawn) {
  const field = () => fieldOf(props.source, props.view.group) ?? props.source.fields.find((f) => f.type === "choice");
  const groups = createMemo(() => (field() ? groupItems(props.items, field()!, valueOf) : []));
  const movable = () => !!field() && props.source.movable.has(field()!.id);
  const subtitle = () => fieldOf(props.source, props.view.subtitle);
  return (
    <Show when={field()} fallback={<EmptyState size="line" title="Pick a field to group by" />}>
      <div class="vboard" style={{ "--cols": String(groups().length) }}>
        <Groups groups={groups()} class="vcol" attach={(el, g) => {
          if (!movable() || g.other) return;
          onCleanup(dropTarget(el, {
            accepts: (p) => { const id = idOf(p); return !!id && props.items.some((i) => i.id === id); },
            over: () => el.classList.add("drop-into"),
            leave: () => el.classList.remove("drop-into"),
            drop: (p) => {
              el.classList.remove("drop-into");
              const item = props.items.find((i) => i.id === idOf(p));
              if (item && !groupItems([item], field()!, valueOf).some((x) => x.key === g.key)) props.source.move(item, field()!, g.key);
            }
          }));
        }}>{(g) => (
          <div class="vcards">
            <Paged items={g.items}>{(item) => (
              <BoardCard item={item} subtitle={subtitle()} tagColors={props.tagColors} today={props.today} onOpen={() => props.source.open(item)}
                drag={movable() ? { "data-lift": "", ...draggable(payloadOf(props, item), item.title) } as JSX.HTMLAttributes<HTMLDivElement> : {}} />
            )}</Paged>
            <Show when={!g.items.length}><div class="vnone" /></Show>
          </div>
        )}</Groups>
      </div>
    </Show>
  );
}

// Gallery ---------------------------------------------------------------

// What the cards of a gallery or a Custom view are drawn with.
function lookOf(props: Drawn): CardLook {
  const largest = createMemo(() => new Map(props.source.fields.filter((f) => f.type === "number")
    .map((f) => [f.id, props.items.reduce((max, item) => Math.max(max, Number(valueOf(item, f.id)) || 0), 0) || 1])));
  return {
    get fields() { return props.source.fields; },
    get tagColors() { return props.tagColors; },
    get today() { return props.today; },
    get image() { return props.image; },
    max: (field) => largest().get(field) ?? 1
  };
}

function Gallery(props: Drawn) {
  const look = lookOf(props);
  const layout = createMemo(() => layoutOf(props.view, props.source.fields));
  return (
    <div class="gview-gallery" data-item={layout().size}>
      <Paged items={props.items}>{(item) => <ItemCard item={item} parts={layout().parts} look={look} onOpen={() => props.source.open(item)} />}</Paged>
    </div>
  );
}

// Custom ----------------------------------------------------------------

function Custom(props: Drawn) {
  const look = lookOf(props);
  const layout = createMemo(() => layoutOf(props.view, props.source.fields));
  const arrange = createMemo(() => layout().arrange);
  const card = (item: ViewItem, day?: string) => <ItemCard item={item} parts={layout().parts} look={look} side={arrange() !== "shelf"} day={day} onOpen={() => props.source.open(item)} />;
  const group = () => fieldOf(props.source, props.view.group);
  const shelves = createMemo(() => (group() ? groupItems(props.items, group()!, valueOf, { keepEmpty: false }) : []));
  const shelf = (items: ViewItem[]) => <div class="gview-gallery gview-shelf" data-item={layout().size}><Paged items={items}>{(item) => card(item)}</Paged></div>;
  return (
    <Switch fallback={<div class="gview-rows" data-item={layout().size}><Paged items={props.items}>{(item) => card(item)}</Paged></div>}>
      <Match when={arrange() === "shelf"}>
        {/* Items that all have no value need no heading. */}
        <Show when={shelves().some((g) => g.key !== VIEW_NONE)} fallback={shelf(props.items)}>
          <div class="vlist"><Groups groups={shelves()} class="vgroup">{(g) => shelf(g.items)}</Groups></div>
        </Show>
      </Match>
      <Match when={arrange() === "days"}><Days {...props} card={card} size={layout().size} /></Match>
    </Switch>
  );
}

const noDate = (source: Drawn["source"]) =>
  dated(source.fields).length ? "Pick a date field" : source.loading() ? "Loading" : "No date field";

// A heading per day with its items in time order, and last those with no date.
function Days(props: Omit<Drawn, "size"> & { size: Layout["size"]; card: (item: ViewItem, day?: string) => JSX.Element }) {
  const field = () => dayField(props.view, props.source.fields);
  // A task's day has its time in another field.
  const clock = () => (props.view.source.kind === "tasks" ? fieldOf(props.source, "scheduled_at") : field());
  const days = createMemo(() => {
    const f = field();
    if (!f) return [];
    const at = (item: ViewItem) => { const v = clock() && valueOf(item, clock()!.id); const ms = typeof v === "string" && v.includes("T") ? Date.parse(v) : NaN; return Number.isNaN(ms) ? Infinity : ms; };
    const allDay = (item: ViewItem) => (item.values.all_day ? 0 : 1);
    const inOrder = (items: ViewItem[]) => (props.view.sort ? items : [...items].sort((a, b) => allDay(a) - allDay(b) || (at(a) === at(b) ? 0 : at(a) - at(b))));
    const dated = [...itemsByDay(props.items, f, valueOf)].map(([day, items]) => ({ day: day as string | undefined, label: dayLabel(day, props.today), items: inOrder(items) }));
    const none = props.items.filter((item) => !dayOfValue(valueOf(item, f.id)));
    return none.length ? [...dated, { day: undefined, label: "No date", items: none }] : dated;
  });
  const last = () => addDays(props.anchor, EVENT_DAYS - 1);
  return (
    <>
      <Show when={props.view.source.kind === "events"}>
        <Nav unit={`${EVENT_DAYS} days`} label={fmtSpan(localDay(props.anchor), localDay(last()), props.today)} back={addDays(props.anchor, -EVENT_DAYS)} forward={addDays(props.anchor, EVENT_DAYS)} today={props.today} widget={props.widget} onAnchor={props.onAnchor} />
      </Show>
      <Show when={field()} fallback={<EmptyState size="line" title={noDate(props.source)} />}>
        <Show when={days().length || props.source.loading()} fallback={<EmptyState size="line" title="Nothing in these days" />}>
          <div class="vlist">
            <Paged items={days()}>{(d) => (
              <Groups groups={[d]} class="vgroup">{() => <div class="gview-rows" data-item={props.size}><Paged items={d.items}>{(item) => props.card(item, d.day)}</Paged></div>}</Groups>
            )}</Paged>
          </div>
        </Show>
      </Show>
    </>
  );
}

// Timeline --------------------------------------------------------------

function weekStartOf(day: string, weekStart: "monday" | "sunday") {
  const d = localDay(day);
  const back = (d.getDay() - (weekStart === "sunday" ? 0 : 1) + 7) % 7;
  d.setDate(d.getDate() - back);
  return isoDate(d);
}

function Nav(props: { unit: string; label: string; back: string; forward: string; today: string; widget: boolean | undefined; onAnchor: (day: string) => void }) {
  return (
    <div class="vnav">
      <Show when={props.widget}><span class="range">{props.label}</span></Show>
      <Stepper unit={props.unit} onStep={(d) => props.onAnchor(d < 0 ? props.back : props.forward)}>
        <Button size="sm" variant={props.widget ? "ghost" : "outline"} onClick={() => props.onAnchor(props.today)}>Today</Button>
      </Stepper>
      <Show when={!props.widget}><span class="range">{props.label}</span></Show>
    </div>
  );
}

// The width of `text` in the font of `el`.
let textContext: CanvasRenderingContext2D | null = null;
function textWidth(text: string, el: Element) {
  textContext ??= document.createElement("canvas").getContext("2d");
  if (!textContext) return 0;
  const style = getComputedStyle(el);
  textContext.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return Math.ceil(textContext.measureText(text).width);
}

// The left and right padding of a title and border of a bar (saved_views.css).
const TITLE_PADDING = 16;
const BAR_BORDER = 2;
type TitlePlace = "bar" | "after" | "before";

function Timeline(props: Drawn) {
  const [head, setHead] = createSignal<HTMLElement>();
  const box = useBox(head);
  // Where a title fits on one line, else the widest place, where it wraps.
  const placeOf = (row: { item: ViewItem; from: number; to: number }): TitlePlace => {
    const day = box().width / days().length;
    if (!day) return "bar";
    const room = { bar: (row.to - row.from + 1) * day - BAR_BORDER, after: (days().length - 1 - row.to) * day, before: row.from * day };
    const places: TitlePlace[] = ["bar", "after", "before"];
    const need = textWidth(row.item.title, head()!.parentElement!) + TITLE_PADDING;
    return places.find((p) => room[p] >= need) ?? places.reduce((a, b) => (room[b] > room[a] ? b : a));
  };
  const weeks = () => (atMost(props.size, "compact") ? 1 : atMost(props.size, "medium") ? 2 : 4);
  const first = () => weekStartOf(props.anchor, props.weekStart);
  const days = createMemo(() => Array.from({ length: weeks() * 7 }, (_, i) => addDays(first(), i)));
  const start = () => fieldOf(props.source, props.view.date);
  const end = () => fieldOf(props.source, props.view.end);
  const rows = createMemo(() => {
    const s = start();
    if (!s) return [];
    const last = days()[days().length - 1];
    return props.items.flatMap((item) => {
      const a = dayOfValue(valueOf(item, s.id));
      if (!a) return [];
      const endRaw = end() ? valueOf(item, end()!.id) : null;
      // An event's end is the moment after its last minute.
      let b = dayOfValue(endRaw) ?? a;
      if (typeof endRaw === "string" && endRaw.includes("T") && b > a && stampOf(endRaw).endsWith("T00:00")) b = addDays(b, -1);
      if (b < a) b = a;
      if (b < first() || a > last) return [];
      const from = Math.max(0, days().indexOf(a < first() ? first() : a));
      const to = b > last ? days().length - 1 : days().indexOf(b);
      const dates = a === b ? fmtDayLabel(localDay(a), props.today) : fmtSpan(localDay(a), localDay(b), props.today);
      return [{ item, from, to: Math.max(from, to), dates, cutStart: a < first(), cutEnd: b > last }];
    }).sort((x, y) => x.from - y.from || y.to - x.to);
  });
  const label = () => fmtSpan(localDay(days()[0]), localDay(days()[days().length - 1]), props.today);
  return (
    <>
      <Nav unit={weeks() === 1 ? "week" : `${weeks()} weeks`} label={label()} back={addDays(first(), -7 * weeks())} forward={addDays(first(), 7 * weeks())} today={props.today} widget={props.widget} onAnchor={props.onAnchor} />
      <Show when={start()} fallback={<EmptyState size="line" title={noDate(props.source)} />}>
        <div class="gview-scroll">
          <div class="gview-lanes" style={{ "--days": String(days().length) }} role="list">
            <div class="gview-lane-head" aria-hidden="true" ref={setHead}>
              <Index each={days()}>{(d) => <span class={d() === props.today ? "today" : ""}>{DAYS[localDay(d()).getDay()].slice(0, 1)}<b>{localDay(d()).getDate()}</b></span>}</Index>
            </div>
            <Paged items={rows()}>{(row) => {
              const place = createMemo(() => placeOf(row));
              const before = () => (place() === "before" ? row.from : 0);
              const after = () => (place() === "after" ? days().length - 1 - row.to : 0);
              const beside = () => place() !== "bar";
              const title = () => <span class="gview-bar-title" classList={{ beside: beside() }}>{row.item.title}</span>;
              return (
                <div class="gview-lane" role="listitem">
                  <button type="button" class="gview-span" classList={{ done: row.item.done }} onClick={() => props.source.open(row.item)}
                    aria-label={[row.item.title, row.dates, row.item.done && "done"].filter(Boolean).join(", ")}
                    style={{
                      "grid-column": `${row.from + 1 - before()} / ${row.to + 2 + after()}`,
                      "grid-template-columns": [before(), row.to - row.from + 1, after()].filter(Boolean).map((n) => `minmax(0, ${n}fr)`).join(" ")
                    }}>
                    <Show when={before()}>{title()}</Show>
                    <span class="gview-bar" classList={{ beside: beside(), "cut-start": row.cutStart, "cut-end": row.cutEnd }}><Show when={!beside()}>{title()}</Show></span>
                    <Show when={after()}>{title()}</Show>
                  </button>
                </div>
              );
            }}</Paged>
            <Show when={!rows().length}><EmptyState size="line" title="Nothing in these weeks" /></Show>
          </div>
        </div>
      </Show>
    </>
  );
}

// Calendar --------------------------------------------------------------

function MonthGrid(props: Drawn) {
  const first = () => `${props.anchor.slice(0, 7)}-01`;
  const month = () => localDay(first());
  const startDow = () => (props.weekStart === "sunday" ? 0 : 1);
  const cells = createMemo(() => {
    const lead = (month().getDay() - startDow() + 7) % 7;
    const start = addDays(first(), -lead);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  });
  const field = () => fieldOf(props.source, props.view.date);
  const byDay = createMemo(() => (field() ? itemsByDay(props.items, field()!, valueOf) : new Map<string, ViewItem[]>()));
  const shift = (n: number) => isoDate(new Date(month().getFullYear(), month().getMonth() + n, 1));
  const label = () => `${MONTHS[month().getMonth()]} ${month().getFullYear()}`;
  const compact = () => atMost(props.size, "compact");
  // A compact tile lists the month's days that have something.
  const agenda = createMemo(() => [...byDay().entries()].filter(([d]) => d.slice(0, 7) === first().slice(0, 7)));
  return (
    <>
      <Nav unit="month" label={label()} back={shift(-1)} forward={shift(1)} today={props.today} widget={props.widget} onAnchor={props.onAnchor} />
      <Show when={field()} fallback={<EmptyState size="line" title={noDate(props.source)} />}>
        <Show when={!compact()} fallback={
          <Show when={agenda().length} fallback={<EmptyState size="line" title="Nothing this month" />}>
            <div class="vlist">
              <For each={agenda()}>{([day, list]) => (
                <section class="vgroup"><h2>{dayLabel(day, props.today)}<span class="count">{list.length}</span></h2>
                  <For each={list}>{(item) => <button type="button" class={item.done ? "vcard done" : "vcard"} onClick={() => props.source.open(item)}><span class="vtitle">{item.title}</span></button>}</For>
                </section>
              )}</For>
            </div>
          </Show>
        }>
          <div class="vcal">
            <For each={Array.from({ length: 7 }, (_, i) => DAYS[(startDow() + i) % 7])}>{(d) => <div class="vcal-head">{d}</div>}</For>
            <For each={cells()}>{(day) => {
              const list = () => byDay().get(day) ?? [];
              const [open, setOpen] = createSignal(false);
              return (
                <div class={["vcal-day", day.slice(0, 7) !== first().slice(0, 7) ? "outside" : "", day === props.today ? "today" : ""].join(" ").trim()}>
                  <div class="n">{localDay(day).getDate()}</div>
                  <For each={open() ? list() : list().slice(0, DAY_ITEMS)}>{(item) => (
                    <button type="button" class={item.done ? "vcard compact done" : "vcard compact"} onClick={() => props.source.open(item)}><span class="vtitle">{item.title}</span></button>
                  )}</For>
                  <Show when={!open() && list().length > DAY_ITEMS}>
                    <Button variant="link" size="sm" class="vmore h-auto p-0" onClick={() => setOpen(true)}>+{list().length - DAY_ITEMS}</Button>
                  </Show>
                </div>
              );
            }}</For>
          </div>
        </Show>
      </Show>
    </>
  );
}

// Chart -----------------------------------------------------------------

function Chart(props: Drawn) {
  const field = () => fieldOf(props.source, props.view.group);
  const measure = () => {
    const m = fieldOf(props.source, props.view.measure);
    return m?.type === "number" ? m : undefined;
  };
  const rows = createMemo(() => (field() ? chartRows(groupItems(props.items, field()!, valueOf, { keepEmpty: false }), measure(), valueOf) : []));
  const max = () => Math.max(1, ...rows().map((r) => r.value));
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  return (
    <Show when={field()} fallback={<EmptyState size="line" title="Pick a field to count by" />}>
      <figure class="gview-chart">
        <figcaption>{measure() ? `${measure()!.label} by ${field()!.label.toLowerCase()}` : `${props.source.name} by ${field()!.label.toLowerCase()}`}</figcaption>
        <ul>
          <For each={rows()}>{(r) => (
            <li>
              <span class="gview-chart-label" title={r.label}>{r.label}</span>
              <Bar value={r.value} max={max()} />
              <span class="gview-chart-value">{fmt(r.value)}</span>
            </li>
          )}</For>
        </ul>
      </figure>
    </Show>
  );
}
