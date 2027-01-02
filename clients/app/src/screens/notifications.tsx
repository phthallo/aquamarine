import { type Accessor, type Component, createMemo, createResource, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Bell, Check, ChevronRight, History, Undo2 } from "lucide-solid";
import { ownMenu } from "../menu_target";
import type { Action } from "../actions/action";
import { useStore } from "../solid";
import { eventEnded, eventStarted, isRoutineNotification, type Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, Device, NoticeAction, Notification, Workflow } from "../types";
import { confirmFullAccess, scopeKinds, syncedScopes } from "../workflow_access";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { NoticeRow, type NoticeSource } from "~/ui/notice-row";
import { bulkWithUndo } from "~/ui/proposal-item";
import { Tabs } from "~/ui/tabs";
import { WorkList } from "~/ui/work-row";
import { attempt, errorText, notice } from "../notify";
import { setLevel } from "../workflow_levels";
import { fetchActivity, named, type Receipt, statusWords, undoPlan, verbLine, type WriterKind, writerLabel } from "../activity";
import { TOOL_OFFER, type BulkVerb } from "../ai_session";
import { fmtRelative } from "../format";
import { type ChangeLine, changeLines, type ExtensionUpdate, extensionUpdates, joined, newestFirst, type NoticeGroup, noticeGroups, offerWords, reviewDetail, reviewWords, withReceipt, type Words, wordsOf } from "../notification_rows";
import { cardSets, openSet } from "../needs";
import { cardTitle } from "../needs_rows";
import { dayOf } from "../zone";
import { confirmLeave } from "./confirm";
import { LoadState } from "./load_state";
import { itemTitle, undoReceipt, writerName } from "./receipts";

type Go = Pick<Nav, "go" | "task">;

// Opens what a notification's Rails path points at, when the client has a
// screen for it. The path is "/<account id>/<rest>".
function target(path: string | null | undefined): ((nav: Go) => void) | null {
  const rest = (path || "").replace(/^\/[^/]+\//, "");
  let m: RegExpMatchArray | null;
  if ((m = rest.match(/^routines\/([^/]+)/))) { const id = m[1]; return (nav) => nav.go(`routines/${id}`); }
  if ((m = rest.match(/^pages\/([^/]+)$/))) { const id = m[1]; return (nav) => nav.go(`page/${id}`); }
  if ((m = rest.match(/^tasks\/([^/]+)$/))) { const id = m[1]; return (nav) => nav.task(id); }
  // The server's "settings/ai?workflow=" is Workflows and agents here. A
  // failure's names its run too.
  if ((m = rest.match(/^settings\/ai\?(workflow=[^&]+(?:&run=[^&]+)?)$/))) { const query = m[1]; return (nav) => nav.go(`workflows?${query}`); }
  if (rest === "settings/encryption" || rest === "settings/workspace" || rest === "settings/extensions") return (nav) => nav.go(rest);
  if (rest === "settings/connections") return (nav) => nav.go("settings/integrations");
  if (rest.startsWith("settings")) return (nav) => nav.go("settings");
  if (["today", "tasks", "inbox", "workflows?tab=agents", "activity", "server-stats"].includes(rest)) return (nav) => nav.go(rest);
  return null;
}

export function follow(nav: Go, path: string | null | undefined): boolean {
  const open = target(path);
  open?.(nav);
  return !!open;
}

// Opens the path of a system notification that was clicked. It can come from
// the page's address, which anyone can write, so it opens only a workspace
// the person is in. A task may not have reached this device yet.
export async function followClicked(store: Store, nav: Go, path: string) {
  const account = /^\/([^/]+)\//.exec(path)?.[1];
  if (!account || !target(path)) return;
  if (account !== store.accountId) {
    if (!store.accounts.some((a) => a.id === account) || !(await confirmLeave(store, "Switch"))) return;
    await store.switchWorkspace(account);
  }
  const task = /^\/[^/]+\/tasks\/([^/]+)$/.exec(path)?.[1];
  if (task && !store.tasks.has(task)) {
    await store.idle();
    if (!store.tasks.has(task)) await store.sync();
    if (store.accountId !== account) return;
    if (!store.tasks.has(task) && (store.offline || store.error)) return nav.go("tasks");
  }
  // Only a review's path names a workflow and no run.
  const workflow = /\/settings\/ai\?workflow=([^&]+)$/.exec(path)?.[1];
  const sets = () => cardSets(store, (a) => !!workflow && a.workflow_id === workflow);
  if (workflow) return openSet(store, sets, () => nav.go("today"), () => void follow(nav, path));
  follow(nav, path);
}

// The starter is a client of the member's (`client` holds its id) or a
// connected account (`provider`).
// `ran` is false when the workflow's step was not run for the starter.
type Limited = { workflow_id: string; workflow?: string | undefined; ran: boolean; name: string; client?: string; provider?: string; unreached: string[] };

// A `workflow_limited` notification's data, when it has all of it.
function limited(n: Notification): Limited | null {
  const d = n.data;
  if (n.kind !== "workflow_limited" || !d?.workflow_id) return null;
  const base = { workflow_id: d.workflow_id, workflow: d.workflow_name, ran: d.ran !== false, unreached: d.unreached ?? [] };
  if (d.client) return { ...base, name: d.client.name, client: d.client.id };
  if (d.integration) return { ...base, name: d.integration.name, provider: d.integration.provider };
  return null;
}

// Older notifications have no `workflow_name`; their title reads
// "<client> started <workflow> with limited reach".
function workflowName(n: Notification, l: Limited) {
  if (l.workflow) return l.workflow;
  const prefix = `${l.name} started `;
  const suffix = " with limited reach";
  return n.title.startsWith(prefix) && n.title.endsWith(suffix) ? n.title.slice(prefix.length, -suffix.length) : null;
}

function limitedBody(n: Notification, l: Limited, devices: Device[]) {
  if (!l.ran) return n.body ?? "";
  const scopes = l.provider ? syncedScopes(l.provider) : devices.find((d) => d.id === l.client)?.scopes;
  const started = scopes ? `Started by ${l.name}, which can only reach ${scopeKinds(scopes) || "nothing"}.` : `Started by ${l.name}, with its own access.`;
  return l.unreached.length ? started : `${started} It ran without web pages, remote servers or your Behaviour instructions.`;
}

// Before a press takes a row's buttons away: the row keeps the focus.
function settle(row: HTMLElement) {
  if (!row.contains(document.activeElement)) return;
  const line = row.querySelector<HTMLElement>("[data-row]") ?? row;
  if (line === row) row.tabIndex = -1;
  line.focus({ preventScroll: true });
}

// The sidebar's notification popover, and the phone's sheet, which passes
// its dialog title as `Title`.
export function Notifications(props: { store: Store; nav: Go; Title?: Component<{ children: JSX.Element }> }) {
  const store = useStore(props.store);
  const [tab, setTab] = createSignal<"waiting" | "changes">("waiting");
  let head!: HTMLDivElement;
  // An event that starts or ends while the panel is open leaves its row in
  // place until the next opening, so that no row moves under the pointer or
  // loses focus.
  const atOpen = (test: (n: Notification) => boolean) => {
    const seen = new Map<string, boolean>();
    return (n: Notification) => {
      if (!seen.has(n.id)) seen.set(n.id, test(n));
      return seen.get(n.id)!;
    };
  };
  const started = atOpen(eventStarted), ended = atOpen(eventEnded);
  const groups = createMemo(() => noticeGroups(store().notificationList, started, ended));
  const news = () => groups().filter((g) => !g.waits && g.unread);
  // A limited run's notification names the client's reach, which the
  // device list has; read once, only when one is shown.
  const [devices] = createResource(() => store().notificationList.some((n) => limited(n)?.client), () => props.store.api.devices().catch(() => [] as Device[]));
  // The workflows on Auto, whose notices have "Back to Ask"; read only when
  // one is shown, and again after each sync.
  const [autos, { mutate: setAutos }] = createResource<string[] | undefined, string>(
    () => store().notificationList.some((n) => n.kind === "workflow_auto") && `at ${store().cursor}`,
    async (_, { value }) => {
      const all = await props.store.api.workflows().catch(() => null);
      return all ? all.filter((w) => w.level === "auto").map((w) => w.id) : value;
    }
  );
  const levelSet = (w: Workflow) => setAutos((ids) => [...(ids ?? []).filter((id) => id !== w.id), ...(w.level === "auto" ? [w.id] : [])]);
  const row = (group: Accessor<NoticeGroup>) => <NotificationRow store={props.store} nav={props.nav} group={group()} devices={devices() ?? []} autos={autos.latest} onLevel={levelSet} />;
  const readNews = () => {
    // The button goes, so the focus moves to the chosen tab.
    head.parentElement?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
    for (const n of news().flatMap((g) => g.all)) if (!n.read_at) attempt(() => props.store.markNotification(n.id));
  };
  return (
    <>
      <div class="notif-head" ref={head}>
        <Dynamic component={props.Title ?? "span"}>Notifications</Dynamic>
        <Show when={tab() === "waiting" && news().length}><Button variant="link" tone="quiet" onClick={readNews}>Mark all read</Button></Show>
      </div>
      <Tabs id="notif" label="Notifications" value={tab()} onChange={setTab} items={[
        { id: "waiting", label: "Waiting", icon: Bell },
        { id: "changes", label: "Changes", icon: History }
      ]} />
      <div role="tabpanel" id="notif-panel" aria-labelledby={`notif-${tab()}`}>
        <Show when={tab() === "waiting"} fallback={<Changes store={props.store} nav={props.nav} read={groups().filter((g) => !g.waits && !g.unread)} row={row} />}>
          <Waiting store={props.store} waiting={groups().filter((g) => g.waits)} news={news()} row={row} />
        </Show>
      </div>
      <div class="notif-foot">
        <Button variant="link" tone="quiet" onClick={() => props.nav.go("activity")}>All activity</Button>
      </div>
    </>
  );
}

type GroupRow = (group: Accessor<NoticeGroup>) => JSX.Element;
type WaitingItem = { id: string; at: string; notice?: NoticeGroup; offer?: AiAction };

// What waits for a decision or an answer, read or not, then the unread news,
// reminders of events that have started last.
function Waiting(props: { store: Store; waiting: NoticeGroup[]; news: NoticeGroup[]; row: GroupRow }) {
  const store = useStore(props.store);
  let panel!: HTMLDivElement;
  const items = createMemo((): WaitingItem[] => {
    const item = (notice: NoticeGroup) => ({ id: notice.id, at: notice.n.created_at, notice });
    const offers = store().openOffers.map((offer) => ({ id: `offer ${offer.id}`, at: offer.created_at, offer }));
    return [
      ...[...props.waiting.map(item), ...offers].sort((a, b) => newestFirst(a.at, b.at)),
      ...props.news.filter((g) => !g.over).map(item), ...props.news.filter((g) => g.over).map(item)
    ];
  });
  return (
    <div ref={panel}>
      <WorkList items={items()} class="uc-notice-list" after={() => panel}>{(item) => (
        <li>
          <Show when={item().offer} fallback={props.row(() => item().notice!)}>
            {(offer) => <OfferRow store={props.store} offer={offer()} />}
          </Show>
        </li>
      )}</WorkList>
      <Show when={!items().length}><EmptyState size="line" title="Nothing waiting" /></Show>
    </div>
  );
}

// A question whether a workflow may save, or a tool may be used, without asking.
function OfferRow(props: { store: Store; offer: AiAction }) {
  const store = useStore(props.store);
  const words = createMemo(() => offerWords(props.offer));
  const tool = () => props.offer.tool === TOOL_OFFER;
  const yes = () => (tool() ? "Always allow" : "Turn on Auto");
  const no = () => (tool() ? "Keep asking" : "Dismiss");
  const key = (offer: AiAction) => `notif:${offer.id}`;
  const busy = () => !!store().ai.bulks.get(key(props.offer))?.running;
  // Whether it was done, for a notice in its own workspace. A press while an
  // answer is on its way does nothing.
  const decide = async (offer: AiAction, verb: BulkVerb) => {
    const { ai } = props.store;
    if (ai.bulks.get(key(offer))?.running) return false;
    const here = ai.fromHere();
    await bulkWithUndo(props.store, key(offer), [offer], verb);
    if (!here()) return false;
    const failed = ai.bulks.get(key(offer))?.failed ?? [];
    if (failed.length) notice({ kind: "failed", text: failed[0].error });
    return failed.length === 0;
  };
  // The row leaves with the answer, so its words are read first.
  const turnOn = async () => {
    const { offer } = props;
    const { name, title } = words();
    const text = tool() ? `Accepted “${title}”` : `${name} saves without asking`;
    if (await decide(offer, "apply")) notice({ text, action: { label: "Undo", run: () => void decide(offer, "undo") } });
  };
  const dismiss = async () => {
    const { offer } = props;
    const text = tool() ? `Dismissed “${words().title}”` : "You can turn on Auto in Workflows";
    if (await decide(offer, "reject")) notice({ text, undo: { run: () => decide(offer, "reopen") } });
  };
  return (
    <NoticeRow source="workflow" name={words().title} strong detail={words().detail} when={fmtRelative(props.offer.created_at)}
      ref={(el) => ownMenu(el, (): Action[] => (busy() ? [] : [{ label: yes(), run: turnOn }, { label: no(), run: dismiss }]))}
      answers={<>
        <Button size="sm" variant="outline" aria-disabled={busy() || undefined} onClick={turnOn}>{yes()}</Button>
        <Button size="sm" variant="ghost" aria-disabled={busy() || undefined} onClick={dismiss}>{no()}</Button>
      </>} />
  );
}

type Answer = { label: string; quiet?: boolean; run: () => unknown };

function NotificationRow(props: { store: Store; nav: Go; group: NoticeGroup; devices: Device[]; autos: string[] | undefined; onLevel: (w: Workflow) => void }) {
  const store = useStore(props.store);
  let row!: HTMLElement;
  const n = () => props.group.n;
  const unread = () => props.group.unread;
  const read = () => {
    for (const x of props.group.all) if (!x.read_at) attempt(() => props.store.markNotification(x.id));
  };
  // The cards in Needs you that have the changes of a review.
  const setsIn = (store: Store) => { const ids = n().kind === "workflow_review" && n().change_ids; return ids ? cardSets(store, (a) => ids.includes(a.id)) : []; };
  const sets = createMemo(() => setsIn(store()));
  const open = () => {
    const { path } = n();
    read();
    if (!sets().length) return void follow(props.nav, path);
    void openSet(props.store, () => setsIn(props.store), () => props.nav.go("today"), (run) => void follow(props.nav, run ? `${path}&run=${run}` : path));
  };
  const markRead = () => {
    settle(row);
    read();
  };
  function act(a: NoticeAction) {
    if ("go" in a) { read(); return props.nav.go(a.go); }
    attempt(async () => {
      await a.run();
      markRead();
      props.store.dismissNotice(n().id);
    });
  }
  // Either answer ends the question and marks it read, as does a workflow or
  // client that is gone.
  async function answer(l: Limited, access: "full" | "limited") {
    if (access === "full" && !(await confirmFullAccess(l.name, !!l.provider, l.unreached))) return;
    const api = props.store.api;
    const workflow = workflowName(n(), l) ?? "this workflow";
    let gone = false;
    try {
      await (l.provider ? api.setWorkflowIntegration(l.workflow_id, l.provider, access) : api.setWorkflowClient(l.workflow_id, l.client!, access));
    } catch (e) {
      if (!(e instanceof ApiError && (e.status === 404 || e.status === 422))) return void notice({ kind: "failed", text: errorText(e) });
      gone = true;
    }
    const known = props.store.notifications.get(n().id);
    if (known) props.store.notifications.set(known.id, { ...known, waits: false });
    markRead();
    props.store.changed();
    if (gone) notice({ text: "That workflow or client no longer exists." });
    else if (access === "full") notice({ text: `${l.name} has full access to ${workflow}` });
  }
  // The row's buttons, the first one outlined.
  const answers = (): Answer[] => {
    const own = n().actions;
    if (own) return own.map((a) => ({ label: a.label, run: () => act(a) }));
    const l = n().waits ? limited(n()) : null;
    if (l) return [{ label: "Give full access", run: () => void answer(l, "full") }, { label: "Keep limited", run: () => void answer(l, "limited") }];
    const d = n().data;
    // A workflow's first run on Auto. Until the levels are read, an unread
    // notice counts as one on Auto: the server marks it read when that ends.
    if (n().kind === "workflow_auto" && d?.workflow_id && (props.autos?.includes(d.workflow_id) ?? unread())) {
      const workflow = { id: d.workflow_id, name: d.workflow_name ?? "Workflow", level: "auto" as const };
      const saved = (w: Workflow) => { settle(row); props.onLevel(w); };
      const back = { label: "Back to Ask", run: () => setLevel(props.store.api, workflow, "ask", saved) };
      return [{ label: back.label, run: () => act(back) }];
    }
    if (!unread()) return [];
    return target(n().path) ? [] : [{ label: "Mark read", quiet: true, run: markRead }];
  };
  // By label, so that a button keeps its element and the focus over a sync.
  const labels = createMemo(() => answers().map((a) => a.label), [], { equals: (a, b) => a.join("\n") === b.join("\n") });
  const run = (label: string) => answers().find((a) => a.label === label)?.run();
  const words = createMemo((): Words => {
    const l = limited(n());
    const name = l && workflowName(n(), l);
    return name ? { source: "workflow", name, result: l.ran ? "Limited access" : "Didn't run" } : n().kind === "workflow_review" ? reviewWords(n(), sets().length > 0) : wordsOf(n());
  });
  const detail = () => {
    const l = limited(n());
    if (l) return limitedBody(n(), l, props.devices);
    if (sets().length) return sets().map((set) => cardTitle(store(), set)).join(", ");
    if (n().kind === "workflow_review") return reviewDetail(n(), store().ai.proposals);
    if (n().kind === "digest" || n().kind.startsWith("workflow_")) return joined(n().body);
    return store().noticeBody(n()) ?? "";
  };
  const opens = () => !!target(n().path) && !n().actions;
  const menu = (): Action[] => {
    const out: Action[] = opens() ? [{ label: "Open", glyph: ChevronRight, run: open }] : [];
    for (const a of answers()) out.push(a.quiet ? { label: a.label, glyph: Check, run: a.run } : { label: a.label, run: a.run });
    if (unread() && !answers().some((a) => a.quiet)) out.push({ label: "Mark read", glyph: Check, run: markRead });
    return out;
  };
  return (
    <NoticeRow source={words().source} name={words().name} result={words().result} tone={words().tone} detail={detail()} when={fmtRelative(n().created_at)}
      unread={unread()} strong={props.group.waits} onOpen={opens() ? open : undefined}
      ref={(el) => { row = el; ownMenu(el, menu); }}
      answers={<Show when={labels().length}>
        <For each={labels()}>{(label, i) => (
          <Show when={label !== "Mark read"} fallback={<Button variant="link" tone="quiet" onClick={() => run(label)}>{label}</Button>}>
            <Button size="sm" variant={i() === 0 ? "outline" : "ghost"} onClick={() => run(label)}>{label}</Button>
          </Show>
        )}</For>
      </Show>} />
  );
}

const SOURCES: Record<WriterKind, NoticeSource> = {
  you: "member", member: "member", ai: "ai", workflow: "workflow", agent: "agent", mcp: "client", client: "client", extension: "extension", sync: "notice", server: "notice"
};
const CHANGES_SHOWN = 10;
type ChangeItem = { id: string; at: string; line?: ChangeLine; updates?: ExtensionUpdate[]; notice?: NoticeGroup };

// What others changed (members, the AI, workflows, clients and extensions)
// and the news that has been read.
function Changes(props: { store: Store; nav: Go; read: NoticeGroup[]; row: GroupRow }) {
  const store = useStore(props.store);
  // Read again after each sync that brought something. One that fails then
  // leaves the lines as they are.
  const [lines, { mutate, refetch }] = createResource(() => `at ${store().cursor}`, async (_, { value }: { value: ChangeLine[] | undefined }) => {
    try {
      const { receipts } = await fetchActivity(props.store.api, { limit: 50, others: true });
      return changeLines(receipts, (at) => dayOf(new Date(at), props.store.timezone)).slice(0, CHANGES_SHOWN);
    } catch (e) {
      if (value) return value;
      throw e;
    }
  });
  // Reading a failed resource throws, and `latest` keeps the lines on screen
  // while they are read again.
  const loaded = () => (lines.error ? undefined : lines.latest);
  const items = createMemo((): ChangeItem[] => {
    const updates = extensionUpdates(store().notificationList);
    const all: ChangeItem[] = (loaded() ?? []).map((line) => ({ id: line.id, at: line.receipt.at, line }));
    if (updates.length) all.push({ id: "updates", at: updates[0].at, updates });
    for (const notice of props.read) all.push({ id: `news ${notice.id}`, at: notice.n.created_at, notice });
    return all.sort((a, b) => newestFirst(a.at, b.at));
  });
  const change = (id: string, receipt: Receipt) => mutate((all) => all && withReceipt(all, id, receipt));
  return (
    <>
      <WorkList items={items()} class="uc-notice-list">{(item) => (
        <li>
          <Switch>
            <Match when={item().line?.calls}>{(calls) => <CallsRow store={props.store} nav={props.nav} receipt={item().line!.receipt} calls={calls()} onChange={change} />}</Match>
            <Match when={item().line}>{(line) => <ChangeRow store={props.store} nav={props.nav} line={line()} onChange={change} />}</Match>
            <Match when={item().updates}>{(updates) => <UpdatesRow store={props.store} nav={props.nav} updates={updates()} />}</Match>
            <Match when={item().notice}>{(notice) => props.row(notice)}</Match>
          </Switch>
        </li>
      )}</WorkList>
      <Show when={!loaded()}><LoadState error={lines.error ? errorText(lines.error) : null} retry={() => void refetch()} /></Show>
      <Show when={loaded() && !items().length}><EmptyState size="line" title="No changes by others" /></Show>
    </>
  );
}

type SaveReceipt = (id: string, receipt: Receipt) => void;

const recordName = (store: Store, r: Receipt) => named(r, (i) => itemTitle(store, i));
// "added task Buy milk", "changed 4 notes".
function didWords(store: Store, r: Receipt) {
  const verb = verbLine(r);
  const text = verb.text.charAt(0).toLowerCase() + verb.text.slice(1);
  return verb.named ? `${text} ${recordName(store, r) ?? ""}`.trimEnd() : text;
}
const statusLine = (r: Receipt) => statusWords(r).replace(/^./, (c) => c.toUpperCase());
// The writer's kind, unless its name says it.
const kindLabel = (store: Store, r: Receipt) => (writerLabel(r.writer.kind) === writerName(store, r) ? "" : writerLabel(r.writer.kind));

// Calls of one client and kind that followed each other, on one line that
// opens to them.
function CallsRow(props: { store: Store; nav: Go; receipt: Receipt; calls: ChangeLine[]; onChange: SaveReceipt }) {
  const store = useStore(props.store);
  const [expanded, setExpanded] = createSignal(false);
  const names = () => props.calls.map((c) => recordName(store(), c.receipt)).filter(Boolean).join(", ");
  return (
    <>
      <NoticeRow source={SOURCES[props.receipt.writer.kind]} sourceLabel={kindLabel(store(), props.receipt)} name={writerName(store(), props.receipt)} result={didWords(store(), props.receipt)}
        detail={expanded() ? undefined : statusLine(props.receipt) || names()} when={fmtRelative(props.receipt.at)} expanded={expanded()} onOpen={() => setExpanded(!expanded())} />
      <Show when={expanded()}>
        <WorkList items={props.calls} class="uc-notice-list">{(call) => (
          <li><ChangeRow store={props.store} nav={props.nav} line={call()} onChange={props.onChange} listed /></li>
        )}</WorkList>
      </Show>
    </>
  );
}

// `listed`: under its writer's line, so it names only the record.
function ChangeRow(props: { store: Store; nav: Go; line: ChangeLine; onChange: SaveReceipt; listed?: boolean }) {
  const store = useStore(props.store);
  const [busy, setBusy] = createSignal(false);
  let row!: HTMLElement;
  const r = () => props.line.receipt;
  const did = () => didWords(store(), r());
  const name = () => (props.listed ? recordName(store(), r()) ?? did() : writerName(store(), r()));
  // Several saves or calls have no page of their own in Activity.
  const open = () => props.nav.go(props.line.ids.length === 1 ? `activity/receipt/${encodeURIComponent(r().id)}` : "activity");
  const undo = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      const next = await undoReceipt(props.store, r());
      if (!next) return;
      // The button goes with the last change it can undo.
      if (!undoPlan(next)) settle(row);
      props.onChange(props.line.id, next);
    } finally {
      setBusy(false);
    }
  };
  const menu = (): Action[] => {
    const out: Action[] = [{ label: "Open", glyph: ChevronRight, run: open }];
    if (undoPlan(r()) && !busy()) out.push({ label: "Undo", glyph: Undo2, run: () => void undo() });
    return out;
  };
  return (
    <NoticeRow source={SOURCES[r().writer.kind]} sourceLabel={props.listed ? "" : kindLabel(store(), r())} name={name()} result={props.listed ? undefined : did()} detail={statusLine(r())} when={fmtRelative(r().at)}
      onOpen={open} ref={(el) => { row = el; ownMenu(el, menu); }}
      aside={<Show when={undoPlan(r())}><Button variant="ghost" size="sm" aria-label={props.listed ? `Undo ${did()}` : `Undo ${name()}, ${did()}`} aria-disabled={busy() || undefined} onClick={undo}>Undo</Button></Show>} />
  );
}

// Every extension's latest update on one line, which opens to the list and
// marks them read. One alone opens Settings > Extensions.
function UpdatesRow(props: { store: Store; nav: Go; updates: ExtensionUpdate[] }) {
  const store = useStore(props.store);
  const [expanded, setExpanded] = createSignal(false);
  const unread = () => store().notificationList.filter((n) => isRoutineNotification(n) && !n.read_at);
  const only = () => (props.updates.length === 1 ? props.updates[0] : null);
  const press = () => {
    const update = only();
    for (const n of unread()) attempt(() => props.store.markNotification(n.id));
    if (update) follow(props.nav, update.path);
    else setExpanded(!expanded());
  };
  return (
    <>
      <NoticeRow source="extension" sourceLabel={only() ? undefined : ""} name={only()?.name ?? `${props.updates.length} extensions`} result={only() ? `updated to ${only()!.version}` : "updated"}
        detail={only() || expanded() ? undefined : props.updates.map((u) => u.name).join(", ")} when={fmtRelative(props.updates[0].at)}
        unread={unread().length > 0} expanded={only() ? undefined : expanded()} onOpen={press} />
      <Show when={expanded() && !only()}>
        <WorkList items={props.updates} class="uc-notice-list">{(u) => (
          <li><NoticeRow source="extension" sourceLabel="" name={u().name} result={`updated to ${u().version}`} when={fmtRelative(u().at)} onOpen={() => follow(props.nav, u().path)} /></li>
        )}</WorkList>
      </Show>
    </>
  );
}
