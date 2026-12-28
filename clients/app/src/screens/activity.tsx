// Activity: every change to the workspace as receipts, newest first, by
// day. `activity/<record type>/<id>` is one record's History.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { byDay, changedFields, fetchActivity, noun, RECORD_TYPES, undoPlan, verbLine, writerLabel, type Receipt, type WriterFilter } from "../activity";
import { dayLabel, fmtFullDate, parseTime } from "../format";
import { dayOf } from "../zone";
import { summaryText } from "../ai_session";
import { Button } from "~/ui/button";
import { Chip } from "~/ui/chip";
import { EmptyState, NothingMatches } from "~/ui/empty-state";
import { MoreButton } from "~/ui/more-list";
import { Sheet } from "~/ui/sheet";
import { LoadState } from "./load_state";
import { ReceiptLine, itemTitle, opener, undoReceipt, writerName } from "./receipts";

import "../styles/activity.css";

const FILTERS: [WriterFilter, string][] = [
  ["everyone", "Everyone"], ["you", "You"], ["ai", "AI"], ["workflows", "Workflows"],
  ["agents", "Agents"], ["clients", "Clients"], ["extensions", "Extensions"]
];

const PAGE = 50;

export function Activity(props: { store: Store; nav: Nav; record?: { type: string; id: string } | undefined; receipt?: string | undefined }) {
  const store = useStore(props.store);
  const [writer, setWriter] = createSignal<WriterFilter>("everyone");
  const [away, setAway] = createSignal(false);
  // The Daily brief agent's line for the time away; null with AI off.
  const [brief, setBrief] = createSignal<string | null>(null);
  const [typed, setTyped] = createSignal("");
  const [q, setQ] = createSignal("");
  const [receipts, setReceipts] = createSignal<Receipt[]>([]);
  const [next, setNext] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal<string | null>(props.receipt ?? null);
  let asked = 0;

  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(typed, (text) => { clearTimeout(timer); timer = setTimeout(() => setQ(text), 250); }, { defer: true }));
  onCleanup(() => clearTimeout(timer));

  const load = async (after: string | null) => {
    const ask = ++asked;
    setLoading(true);
    setError(null);
    try {
      // Read with the list, so the line doesn't push it down later.
      const [page, line] = await Promise.all([
        fetchActivity(props.store.api, { writer: writer(), q: q(), record: props.record, after, limit: PAGE, away: away() }),
        after ? brief() : away() ? props.store.api.get<{ brief: string | null }>("/presence/away").then((a) => a.brief, () => null) : null
      ]);
      if (ask !== asked) return;
      setBrief(line);
      setReceipts((had) => (after ? [...had, ...page.receipts] : page.receipts));
      setNext(page.next);
    } catch (e) {
      if (ask === asked) setError((e as Error).message || "Activity didn't load.");
    } finally {
      if (ask === asked) setLoading(false);
    }
  };
  // A workspace switch starts the list again; other store changes don't.
  const workspace = createMemo(() => store().generation);
  createEffect(on([writer, q, away, workspace], (_, before) => { if (before) setSelected(null); void load(null); }));

  const zone = () => store().timezone;
  const days = createMemo(() => byDay(receipts(), (at) => dayOf(parseTime(at) ?? new Date(at), zone())));
  const heading = (day: string) => dayLabel(day, dayOf(new Date(), zone()));
  const replace = (next: Receipt) => setReceipts((all) => all.map((r) => (r.id === next.id ? next : r)));
  const chosen = () => receipts().find((r) => r.id === selected()) ?? null;

  const recordName = createMemo(() => {
    const first = receipts()[0]?.items.find((i) => i.record_id === props.record?.id);
    return first ? itemTitle(props.store, first) : null;
  });
  const filtered = () => writer() !== "everyone" || q().trim() !== "" || away();
  // Stays true, so the field being typed in is not removed while a filter
  // that matched nothing is cleared.
  const filterable = createMemo<boolean>((was) => was || receipts().length > 0, false);

  return (
    <>
      <header class="activity-head">
        <Show when={props.record} fallback={<h1 class="repeats-bar">Activity</h1>}>
          <h1>History<Show when={recordName()}>{(name) => <span class="activity-of">{name()}</span>}</Show></h1>
          <Button variant="link" size="sm" onClick={() => props.nav.go("activity")}>All activity</Button>
        </Show>
      </header>
      <Show when={!props.record && filterable()}>
        <div class="activity-filters">
          <input type="search" class="search-box" placeholder="Search" aria-label="Search activity" autocomplete="off" maxlength="200"
            value={typed()} onInput={(e) => setTyped(e.currentTarget.value)} />
          <div class="activity-chips" role="group" aria-label="Changes by">
            <For each={FILTERS}>{([id, label]) => <Chip pressed={writer() === id} onClick={() => setWriter(id)}>{label}</Chip>}</For>
          </div>
          <Chip pressed={away()} onClick={() => setAway(!away())}>While you were away</Chip>
        </div>
      </Show>
      <Show when={!error()} fallback={<LoadState error={error()} retry={() => load(null)} />}>
        <Show when={brief()}>{(line) => <p class="activity-brief">{line()}</p>}</Show>
        <Show when={receipts().length || loading()} fallback={
          <Show when={filtered()} fallback={<EmptyState title="No changes yet" />}><NothingMatches words={q()} filters={writer() !== "everyone" || away()} /></Show>
        }>
          <For each={days()}>{(group) => (
            <section class="activity-day">
              <h2>{heading(group.day)}</h2>
              <ul class="uc-receipt-list">
                <For each={group.receipts}>{(r) => (
                  <ReceiptLine store={props.store} nav={props.nav} receipt={r} onChange={replace}
                    selected={selected() === r.id} onSelect={() => setSelected(r.id)} />
                )}</For>
              </ul>
            </section>
          )}</For>
          <Show when={next()}>
            <div class="activity-more">
              <MoreButton label="Show more" shown={receipts().length} disabled={loading()} onMore={() => { if (!loading() && next()) void load(next()); }} />
            </div>
          </Show>
          <Show when={loading() && !receipts().length}><LoadState retry={() => load(null)} /></Show>
        </Show>
      </Show>
      <Details store={props.store} nav={props.nav} receipt={chosen()} onClose={() => setSelected(null)} onChange={replace} />
    </>
  );
}

// A receipt in full: who, when, each record it touched and each change.
function Details(props: { store: Store; nav: Nav; receipt: Receipt | null; onClose: () => void; onChange: (r: Receipt) => void }) {
  const [busy, setBusy] = createSignal(false);
  const r = () => props.receipt;
  const undo = async () => {
    const receipt = r();
    if (!receipt) return;
    setBusy(true);
    try {
      const next = await undoReceipt(props.store, receipt);
      if (next) props.onChange(next);
    } finally {
      setBusy(false);
    }
  };
  const single = () => { const x = r(); return x && x.items.length === 1 && x.count === 1 ? x.items[0] : null; };
  const open = () => { const item = single(); return item ? opener(props.store, props.nav, item) : null; };
  return (
    <Sheet open={Boolean(r())} onClose={props.onClose} title={r() ? verbLine(r()!).text.replace(/ (in|to)$/, "") : "Change"}
      actions={
        <Show when={r()}>
          <Show when={open()}>{(go) => <Button variant="ghost" size="sm" onClick={() => go()()}>Open</Button>}</Show>
          <Show when={undoPlan(r()!)}><Button size="sm" disabled={busy()} onClick={undo}>Undo</Button></Show>
        </Show>
      }>
      <Show when={r()}>{(x) => (
        <>
          <dl class="activity-facts">
            <dt>Who</dt><dd>{writerName(props.store, x())}<Show when={x().writer.kind !== "you"}>, {writerLabel(x().writer.kind)}</Show></dd>
            <dt>When</dt><dd>{fmtFullDate(parseTime(x().at) ?? new Date(x().at))}, {props.store.clock(x().at)}</dd>
          </dl>
          <Show when={x().actions.length} fallback={
            <ul class="activity-items">
              <For each={x().items}>{(item) => (
                <li>
                  <span>{itemTitle(props.store, item) ?? `An encrypted ${noun(item)}`}</span>
                  <Show when={[single() || (item.action === "updated" && item.fields.length) ? "" : item.action, changedFields(item)].filter(Boolean).join(", ")}>
                    {(line) => <span class="hint">{line()}</span>}
                  </Show>
                </li>
              )}</For>
              <Show when={x().count > x().items.length}><li class="hint">{x().count - x().items.length} more</li></Show>
            </ul>
          }>
            <ul class="activity-items">
              <For each={x().actions}>{(a) => (
                <li>
                  <span>{summaryText(a)}</span>
                  <Show when={a.status !== "applied"}><span class="hint">{a.status}</span></Show>
                </li>
              )}</For>
            </ul>
          </Show>
        </>
      )}</Show>
    </Sheet>
  );
}

export function activityScreen(store: Store, nav: Nav, path: string[] = []): Screen {
  // `receipt/<id>` opens one receipt, as a notice's View does.
  const receipt = path[0] === "receipt" && path[1] ? decodeURIComponent(path[1]) : undefined;
  const type = path[0] && !receipt ? RECORD_TYPES[path[0]] : undefined;
  const record = type && path[1] ? { type, id: path[1] } : undefined;
  return mountScreen(() => <Activity store={store} nav={nav} record={record} receipt={receipt} />, "page activity-screen");
}
