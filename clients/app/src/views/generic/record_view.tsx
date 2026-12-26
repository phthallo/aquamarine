import { For, Index, Show, createMemo, createResource, createSignal, onCleanup, type JSX } from "solid-js";
import { ArrowDown, ArrowUp } from "lucide-solid";
import type { ViewOption } from "~/ui/view-picker";
import { Button } from "~/ui/button";
import { Stepper } from "~/ui/stepper";
import { EmptyState } from "~/ui/empty-state";
import { atMost, useBox, type TileSize } from "~/ui/responsive";
import { draggable, dropTarget, type Payload } from "../../dnd";
import { addDays } from "../../calendar";
import { dayLabel, fmtDayLabel, fmtSpan, isoDate, localDay } from "../../format";
import { tagChipClass } from "../task_day";
import { MoreRows } from "../task_views";
import { LoadState } from "../../screens/load_state";
import { groupItems, valueText } from "./model.js";
import { chartRows, dayOfValue, itemsByDay, sortItems } from "./view_items";
import { KIND_ICONS } from "./kinds";
import type { Source } from "./sources";
import type { SavedView, ViewField, ViewItem, ViewKind } from "./types";

// One saved view drawn as its kind over its source's items. The board and
// calendar use the task views' classes (`.vboard`, `.vcol`, `.vcard`,
// `.vcal`), so a board of records looks like Lists' board of tasks.

export const KIND_OPTIONS: ViewOption<ViewKind>[] = [
  { id: "table", name: "Table", icon: KIND_ICONS.table }, { id: "board", name: "Board", icon: KIND_ICONS.board },
  { id: "gallery", name: "Gallery", icon: KIND_ICONS.gallery }, { id: "timeline", name: "Timeline", icon: KIND_ICONS.timeline },
  { id: "calendar", name: "Calendar", icon: KIND_ICONS.calendar }, { id: "chart", name: "Chart", icon: KIND_ICONS.chart }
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
  // Drawn in a widget, where Today is a quiet button.
  widget?: boolean | undefined;
  // The first day the calendar's month or the timeline's weeks start from.
  anchor: string;
  today: string;
  weekStart: "monday" | "sunday";
  tagColors: Record<string, string>;
  onAnchor(day: string): void;
  onSort?(field: string): void;
  // An image field's picture, for the gallery.
  image?(item: ViewItem, field: string): Promise<string | null>;
}

const get = (item: ViewItem, id: string) => (id === "title" ? item.title : item.values[id]);

export function fieldOf(source: Source, id: string | undefined): ViewField | undefined {
  return id ? source.fields.find((f) => f.id === id) : undefined;
}

export function RecordView(props: RecordViewProps) {
  const items = createMemo(() => {
    const sort = props.view.sort;
    const field = fieldOf(props.source, sort?.field);
    return field ? sortItems(props.source.items(), field, get, !!sort?.desc) : props.source.items();
  });
  const body = (): JSX.Element => {
    switch (props.view.kind) {
      case "board": return <Board {...props} items={items()} />;
      case "gallery": return <Gallery {...props} items={items()} />;
      case "timeline": return <Timeline {...props} items={items()} />;
      case "calendar": return <MonthGrid {...props} items={items()} />;
      case "chart": return <Chart {...props} items={items()} />;
      default: return <Table {...props} items={items()} />;
    }
  };
  return (
    <Show when={!props.source.missing()} fallback={<EmptyState size="line" title={`Turn on the extension that keeps ${props.source.missing()} to see this view.`} />}>
      <Show when={props.source.failed?.error()}>{(error) => <LoadState error={error()} retry={props.source.failed!.retry} />}</Show>
      <Show when={items().length || props.source.loading() || props.source.failed?.error() || ["calendar", "timeline"].includes(props.view.kind)} fallback={<EmptyState size="line" title={props.filtered ? "Nothing matches these filters" : `No ${props.source.name.toLowerCase()}`} />}>
        <div class="view gview" data-kind={props.view.kind} data-size={props.size}>{body()}</div>
      </Show>
    </Show>
  );
}

type Drawn = RecordViewProps & { items: ViewItem[] };

// Field values under a card's title: the view's subtitle field, else
// nothing.
function Meta(props: { field: ViewField | undefined; item: ViewItem; tagColors: Record<string, string> }) {
  const value = () => (props.field ? get(props.item, props.field.id) : null);
  return (
    <Show when={props.field && valueText(props.field, value())}>
      <div class="vmeta">
        <Show when={props.field!.type === "tags" || props.field!.type === "list" || props.field!.type === "choices"} fallback={<span>{display(props.field!, value())}</span>}>
          <For each={(value() as string[]) || []}>{(t) => <span class={props.field!.type === "tags" ? tagChipClass(props.tagColors[t]) : "chip"}>{valueText(props.field!, [t])}</span>}</For>
        </Show>
      </div>
    </Show>
  );
}

// A value as a cell shows it: days as "Mon 21 Dec", others as text.
function display(field: ViewField, value: unknown, today = isoDate(new Date())) {
  if ((field.type === "date" || field.type === "datetime") && typeof value === "string") {
    const day = dayOfValue(value);
    if (!day) return "";
    if (field.type === "date") return dayLabel(day, today);
    const at = new Date(value);
    return `${dayLabel(day, today)} ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  }
  return valueText(field, value);
}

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
  return (
    <div class="gview-scroll">
      <table class="gview-table">
        <thead><tr>{head("title", "Title")}<For each={columns()}>{(f) => head(f.id, f.label)}</For></tr></thead>
        <tbody>
          <Paged items={props.items}>{(item) => (
            <tr class={item.done ? "done" : ""} onClick={() => props.source.open(item)}>
              <th scope="row"><button type="button" class="gview-open" onClick={(e) => { e.stopPropagation(); props.source.open(item); }}>{item.title}</button></th>
              <For each={columns()}>{(f) => (
                <td class={f.type === "number" ? "num" : ""}>
                  <Show when={f.type === "tags"} fallback={display(f, get(item, f.id), props.today)}>
                    <For each={(get(item, f.id) as string[]) || []}>{(t) => <span class={tagChipClass(props.tagColors[t])}>{t}</span>}</For>
                  </Show>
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
  const groups = createMemo(() => (field() ? groupItems(props.items, field()!, get) : []));
  const movable = () => !!field() && props.source.movable.has(field()!.id);
  const subtitle = () => fieldOf(props.source, props.view.subtitle);
  return (
    <Show when={field()} fallback={<EmptyState title="Pick a field to group by" />}>
      <div class="vboard" style={{ "--cols": String(groups().length) }}>
        <For each={groups()}>{(g) => (
          <section class="vcol" aria-label={`${g.label}, ${g.items.length}`} ref={(el) => {
            if (!movable() || g.other) return;
            onCleanup(dropTarget(el, {
              accepts: (p) => { const id = idOf(p); return !!id && props.items.some((i) => i.id === id); },
              over: () => el.classList.add("drop-into"),
              leave: () => el.classList.remove("drop-into"),
              drop: (p) => {
                el.classList.remove("drop-into");
                const item = props.items.find((i) => i.id === idOf(p));
                if (item && !groupItems([item], field()!, get).some((x) => x.key === g.key)) props.source.move(item, field()!, g.key);
              }
            }));
          }}>
            <h2><span>{g.label}</span><span class="count">{g.items.length}</span></h2>
            <div class="vcards">
              <Paged items={g.items}>{(item) => (
                <div class={item.done ? "vcard done" : "vcard"} tabIndex={0} data-id={item.id} onClick={() => props.source.open(item)}
                  onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) props.source.open(item); }}
                  {...(movable() ? { "data-lift": "", ...draggable(payloadOf(props, item), item.title) } : {})}>
                  <div class="vbody">
                    <div class="vtitle"><span class="vtext">{item.title}</span></div>
                    <Meta field={subtitle()} item={item} tagColors={props.tagColors} />
                  </div>
                </div>
              )}</Paged>
              <Show when={!g.items.length}><div class="vnone" /></Show>
            </div>
          </section>
        )}</For>
      </div>
    </Show>
  );
}

// Gallery ---------------------------------------------------------------

function Gallery(props: Drawn) {
  const subtitle = () => fieldOf(props.source, props.view.subtitle);
  return (
    <div class="gview-gallery">
      <Paged items={props.items}>{(item) => (
        <button type="button" class={item.done ? "gview-card done" : "gview-card"} onClick={() => props.source.open(item)}>
          <Show when={props.view.image && props.image}><Picture item={item} field={props.view.image!} load={props.image!} /></Show>
          <span class="gview-card-title">{item.title}</span>
          <Meta field={subtitle()} item={item} tagColors={props.tagColors} />
        </button>
      )}</Paged>
    </div>
  );
}

function Picture(props: { item: ViewItem; field: string; load: (item: ViewItem, field: string) => Promise<string | null> }) {
  const [src] = createResource(() => props.item.values[props.field], () => props.load(props.item, props.field).catch(() => null));
  return <Show when={src()} fallback={<span class="gview-picture" aria-hidden="true" />}><img class="gview-picture" src={src()!} alt="" loading="lazy" /></Show>;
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
      const a = dayOfValue(get(item, s.id));
      if (!a) return [];
      const endRaw = end() ? get(item, end()!.id) : null;
      // An event's end is the moment after its last minute.
      let b = dayOfValue(endRaw) ?? a;
      if (typeof endRaw === "string" && endRaw.includes("T") && b > a && endRaw.slice(11, 16) === "00:00") b = addDays(b, -1);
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
      <Show when={start()} fallback={<EmptyState title="Pick a date field" />}>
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
            <Show when={!rows().length}><p class="gview-none">Nothing in these weeks</p></Show>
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
  const byDay = createMemo(() => (field() ? itemsByDay(props.items, field()!, get) : new Map<string, ViewItem[]>()));
  const shift = (n: number) => isoDate(new Date(month().getFullYear(), month().getMonth() + n, 1));
  const label = () => `${MONTHS[month().getMonth()]} ${month().getFullYear()}`;
  const compact = () => atMost(props.size, "compact");
  // A compact tile lists the month's days that have something.
  const agenda = createMemo(() => [...byDay().entries()].filter(([d]) => d.slice(0, 7) === first().slice(0, 7)));
  return (
    <>
      <Nav unit="month" label={label()} back={shift(-1)} forward={shift(1)} today={props.today} widget={props.widget} onAnchor={props.onAnchor} />
      <Show when={field()} fallback={<EmptyState title="Pick a date field" />}>
        <Show when={!compact()} fallback={
          <Show when={agenda().length} fallback={<p class="gview-none">Nothing this month</p>}>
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
  const rows = createMemo(() => (field() ? chartRows(groupItems(props.items, field()!, get, { keepEmpty: false }), measure(), get) : []));
  const max = () => Math.max(1, ...rows().map((r) => r.value));
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  return (
    <Show when={field()} fallback={<EmptyState title="Pick a field to count by" />}>
      <figure class="gview-chart">
        <figcaption>{measure() ? `${measure()!.label} by ${field()!.label.toLowerCase()}` : `${props.source.name} by ${field()!.label.toLowerCase()}`}</figcaption>
        <ul>
          <For each={rows()}>{(r) => (
            <li>
              <span class="gview-chart-label" title={r.label}>{r.label}</span>
              <span class="gview-chart-track" aria-hidden="true"><span class="gview-chart-bar" style={{ width: `${(Math.max(0, r.value) / max()) * 100}%` }} /></span>
              <span class="gview-chart-value">{fmt(r.value)}</span>
            </li>
          )}</For>
        </ul>
      </figure>
    </Show>
  );
}
