// Welcome back (G4): what happened while the member was away, as one
// collapsible, dismissable section above Today's timeline. Others' changes come from
// `/activity?away=1`, one line per writer; held notifications and changes
// waiting for a device from `/presence/away`; then Needs you. Loaded with
// Today's timeline tab; shows nothing until the member has been away.
import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { ChevronDown, ChevronUp, X } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { fetchActivity, named, undoPlan, verbLine, writerHue, type Receipt } from "../activity";
import { needsCount, setTodayTab } from "../needs";
import { fmtDay } from "../format";
import { dayOf } from "../zone";
import { itemTitle, opener, undoReceipt, writerName } from "./receipts";
import { resetMyDay } from "./autoplan";
import { slippedTasks } from "../views/slipped";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import "../styles/welcome_back.css";

export interface AwaySummary {
  away_since: string | null;
  held: { reason: string; count: number }[];
  waiting_for_device: number;
  // The Daily brief agent's line for this time away; null with AI off.
  brief?: string | null;
}

// Writer lines shown before "N more" (plan Volume rules).
const LINES = 5;
// Receipts read for the card: Activity's largest page.
const RECEIPTS = 200;
// Below this window width the card starts collapsed, so the Now card stays
// on the first screen.
const PHONE = "(max-width: 599.98px)";

const HELD: Record<string, (n: string) => string> = {
  quiet: (n) => `Quiet hours held ${n}`,
  digest: (n) => `Digest held ${n}`,
  focus: (n) => `Focus held ${n}`,
  meeting: (n) => `Meetings held ${n}`,
  budget: (n) => `Past the interruption limit: ${n}`
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function heldLine(reason: string, count: number) {
  return (HELD[reason] ?? HELD.quiet)(plural(count, "notification"));
}

// One writer's receipts as a single receipt, so verbLine words them
// together: "updated 11 notes".
export function merged(receipts: Receipt[]): Receipt {
  const first = receipts[0];
  if (receipts.length === 1) return first;
  const actions = receipts.flatMap((r) => r.actions);
  const items = receipts.flatMap((r) => r.items);
  return { ...first, actions, items, count: receipts.reduce((n, r) => n + (r.actions.length ? r.actions.length : r.count), 0) };
}

// Receipts grouped by writer, in the order each writer first appears
// (newest first).
export function byWriter(receipts: Receipt[]): Receipt[][] {
  const groups = new Map<string, Receipt[]>();
  for (const r of receipts) {
    const key = `${r.writer.kind}\u0000${r.writer.name ?? ""}\u0000${r.writer.extension_id ?? ""}`;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  return [...groups.values()];
}

type State = { since: string; collapsed: boolean; dismissed?: boolean };

export function WelcomeBack(props: { store: Store; nav: Nav }) {
  const store = useStore(props.store);
  const key = `welcome_back:${props.store.accountId}`;
  const saved = (): State | null => { try { return JSON.parse(props.store.read(key) || "null"); } catch { return null; } };
  const [state, setState] = createSignal(saved());
  const [data, { mutate }] = createResource(async () => {
    const away = await props.store.api.get<AwaySummary>("/presence/away");
    const last = saved();
    if (!away.away_since || (last?.dismissed && last.since === away.away_since)) return null;
    const page = await fetchActivity(props.store.api, { away: true, limit: RECEIPTS });
    return { away, receipts: page.receipts, more: !!page.next };
  });
  // A read that fails leaves the card out: Activity still has it all.
  const loaded = () => (data.error ? null : data());
  const since = () => loaded()?.away.away_since ?? null;
  const phone = !!window.matchMedia?.(PHONE).matches;
  const collapsed = () => { const s = state(); return s && s.since === since() ? s.collapsed : phone; };
  const toggle = () => {
    const next = { since: since()!, collapsed: !collapsed() };
    setState(next);
    props.store.write(key, JSON.stringify(next));
  };
  const dismiss = () => {
    props.store.write(key, JSON.stringify({ since: since()!, collapsed: true, dismissed: true }));
    mutate(null);
  };
  const groups = createMemo(() => byWriter(loaded()?.receipts ?? []));
  const needs = () => (store(), needsCount(props.store));
  const held = () => loaded()?.away.held ?? [];
  const waiting = () => loaded()?.away.waiting_for_device ?? 0;
  const brief = () => loaded()?.away.brief ?? null;
  const slipped = () => (store(), slippedTasks(props.store).length);
  // Needs you alone doesn't keep the card: its tab already shows that something waits.
  const empty = () => !brief() && !groups().length && !held().length && !waiting() && !slipped();
  const replace = (before: Receipt, after: Receipt) => {
    const d = loaded();
    if (d) mutate({ ...d, receipts: d.receipts.map((r) => (r === before ? after : r)) });
  };
  const sinceLabel = () => {
    const at = since()!;
    const tz = props.store.timezone;
    const day = fmtDay(dayOf(new Date(at), tz), dayOf(new Date(), tz));
    return `Since ${day === "today" ? "" : `${day} `}${props.store.clock(at)}`;
  };
  // What the collapsed card still says: "· 6 changes · 3 held".
  const tally = () => {
    const changes = groups().reduce((n, g) => n + merged(g).count, 0) + waiting();
    const heldCount = held().reduce((n, h) => n + h.count, 0);
    return `${changes ? ` · ${plural(changes, "change")}` : ""}${heldCount ? ` · ${heldCount} held` : ""}`;
  };
  // More writers than lines, or more receipts than one read.
  const extra = () => groups().length > LINES || !!loaded()?.more;

  return (
    <Show when={since() && !empty()}>
      <section class="welcome-back" aria-label="While you were away">
        <header class="wb-head">
          <h2 class="wb-since">{sinceLabel()}<Show when={collapsed()}><span class="wb-tally">{tally()}</span></Show></h2>
          <IconButton size="sm" label={collapsed() ? "Show what happened" : "Hide what happened"} aria-expanded={!collapsed()} onClick={toggle}>
            <Show when={collapsed()} fallback={<ChevronUp size={16} aria-hidden="true" />}><ChevronDown size={16} aria-hidden="true" /></Show>
          </IconButton>
          <IconButton size="sm" class="wb-dismiss" label="Dismiss" onClick={dismiss}><X size={16} aria-hidden="true" /></IconButton>
        </header>
        <Show when={!collapsed()}>
          <Show when={brief()}>{(line) => <p class="wb-brief">{line()}</p>}</Show>
          <ul class="wb-lines">
            <For each={groups().slice(0, LINES)}>{(group) => <WriterLine store={props.store} nav={props.nav} receipts={group} onChange={replace} />}</For>
            <Show when={extra()}>
              <li class="wb-line wb-quiet"><span class="uc-dot" aria-hidden="true" /><span class="wb-text">More changes</span><Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.nav.go("activity/away")}>Activity</Button></li>
            </Show>
            <For each={held()}>{(h) => <li class="wb-line wb-quiet"><span class="uc-dot" aria-hidden="true" /><span class="wb-text">{heldLine(h.reason, h.count)}</span></li>}</For>
            <Show when={waiting()}>
              <li class="wb-line wb-quiet"><span class="uc-dot" aria-hidden="true" /><span class="wb-text">Waiting for a device: {plural(waiting(), "change")} to encrypted notes</span></li>
            </Show>
            <Show when={slipped()}>
              <li class="wb-line"><span class="uc-dot" aria-hidden="true" /><span class="wb-text">{plural(slipped(), "task")} slipped</span>
                <Button variant="link" size="sm" class="h-auto p-0" disabled={store().offline} onClick={() => void resetMyDay(props.store)}>Replan</Button></li>
            </Show>
          </ul>
          <Show when={needs()}>
            <p class="wb-needs"><b>Needs you {needs()}</b><Button variant="link" size="sm" class="h-auto p-0" onClick={() => setTodayTab("needs")}>Open</Button></p>
          </Show>
        </Show>
      </section>
    </Show>
  );
}

// One writer's line: its dot, what it did, and one action: Undo where that
// works for all of it, else Open for a single record, else Activity.
function WriterLine(props: { store: Store; nav: Nav; receipts: Receipt[]; onChange: (before: Receipt, after: Receipt) => void }) {
  const [busy, setBusy] = createSignal(false);
  const one = () => merged(props.receipts);
  const single = () => (props.receipts.length === 1 ? props.receipts[0] : null);
  const verb = () => verbLine(one());
  const record = () => (verb().named ? named(one(), (i) => itemTitle(props.store, i)) : null);
  const text = () => `${writerName(props.store, one())} ${verb().text.charAt(0).toLowerCase()}${verb().text.slice(1)}${record() ? ` ${record()}` : ""}`;
  const open = () => {
    const r = one();
    return r.items.length === 1 && r.count === 1 ? opener(props.store, props.nav, r.items[0]) : null;
  };
  const undo = async () => {
    const r = single()!;
    setBusy(true);
    try {
      const next = await undoReceipt(props.store, r);
      if (next) props.onChange(r, next);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li class="wb-line">
      <span class="uc-dot" style={{ background: writerHue(one().writer.kind) }} aria-hidden="true" />
      <span class="wb-text">{text()}</span>
      <Show when={single() && undoPlan(single()!)} fallback={
        <Show when={open()} fallback={<Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.nav.go("activity/away")}>Activity</Button>}>
          {(go) => <Button variant="link" size="sm" class="h-auto p-0" onClick={() => go()()}>Open</Button>}
        </Show>
      }>
        <Button variant="link" size="sm" class="h-auto p-0" disabled={busy()} onClick={undo}>Undo</Button>
      </Show>
    </li>
  );
}

export default WelcomeBack;
