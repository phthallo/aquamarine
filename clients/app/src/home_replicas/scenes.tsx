import { createSignal, For, Show, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import needsCss from "../styles/needs_you.css?inline";
import setCss from "../styles/change-set.css?inline";
import rowCss from "../styles/result-row.css?inline";
import activityCss from "../styles/activity.css?inline";
import receiptCss from "../styles/receipt-row.css?inline";
import marksCss from "../styles/marks.css?inline";
import dotCss from "../styles/mark-dot.css?inline";
import settingsCss from "../styles/later/settings_screen.css?inline";
import { sourceLine, verbLine, writerHue, type Receipt, type WriterKind } from "../activity";
import { groupLabel, kindSummary, PAST } from "../ai_session";
import { render } from "../markdown_render";
import { setTitle } from "../needs_titles";
import { waitingWords } from "../screens/entry_rows";
import { AccessFields, accessWords, edited } from "../screens/settings/agent_access";
import { Row, SwitchRow } from "../screens/settings/row";
import type { Store } from "../store";
import { diffText } from "../text_diff";
import type { AccessEdit, AgentAccess, AiAction } from "../types";
import { Button } from "../ui/button";
import { ChangeSet } from "../ui/change-set";
import { Chip } from "../ui/chip";
import { EmptyState } from "../ui/empty-state";
import { MarkDot } from "../ui/mark-dot";
import { ReceiptRow } from "../ui/receipt-row";
import { ResultRow } from "../ui/result-row";
import { SearchField } from "../ui/search-field";
import { Stepper } from "../ui/stepper";
import { HOME_CSS, type Mount } from "./frame";

// The home page's copies of what agents leave for the member: Needs you, a
// change waiting in a note, Activity and the access of connected agents.
// Unlike the other copies a visitor can use these: accept, dismiss, the ticks
// and the levels work on the sample data. A slot hears "home-reset" to start
// again, and sends "home-decided" once nothing is left to decide, with the
// ids of what was accepted.
// script/home-sync-check.mjs compares their markup with the app's.

// What the words of a change read from the store: none of these need a record.
const STORE = { pages: new Map(), tasks: new Map(), projects: new Map([["home", { name: "Home" }], ["work", { name: "Work" }]]), ai: { actions: new Map() }, timezone: "UTC", today: { date: "2026-12-02" }, serverId: (id: string) => id, knownTask: () => undefined, eventNow: () => undefined, cachedEvents: () => [], pref: () => undefined } as unknown as Store;

const change = (id: string, tool: string, summary: string, args: Record<string, unknown> = {}, client: string | null = null): AiAction => ({
  id, tool, summary, arguments: args, status: "proposed", error: null, remote: false, server: null, undoable: true, client, created_at: "2026-12-02T07:00:00Z"
});

interface Card { from: string; actions: AiAction[] }

const MAKES = "Claude Code";
const CARDS: Record<string, Card[]> = {
  sorted: [{ from: "Inbox sorter", actions: [
    change("lamp", "tasks_update", "Change task “Order new desk lamp”: project", { project_id: "home" }),
    change("plan", "tasks_update", "Change task “Draft the Q1 plan”: project", { project_id: "work" })
  ] }],
  after: [{ from: "Meeting prep", actions: [
    change("decision", "notes_upsert", "Add entries to “Call with Priya”: “Decisions”", { id: "call", section: "Decisions" }),
    change("draft", "tasks_create", "Create task “Send Priya the draft” due Fri 4 Dec", { title: "Send Priya the draft", due_on: "2026-12-04" })
  ] }],
  // Each change of a connected agent is a card of its own.
  tasks: [
    change("pricing", "tasks_create", "Create task “Move pricing to the last slide” due Thu 3 Dec", { title: "Move pricing to the last slide", due_on: "2026-12-03" }, MAKES),
    change("draft", "tasks_create", "Create task “Send Priya the draft” due Fri 4 Dec", { title: "Send Priya the draft", due_on: "2026-12-04" }, MAKES),
    change("clip", "tasks_create", "Create task “Ask Alex for the demo clip”", { title: "Ask Alex for the demo clip" }, MAKES)
  ].map((a) => ({ from: MAKES, actions: [a] }))
};

const within = (el: HTMLElement) => (el.getRootNode() as ShadowRoot).activeElement != null;

// Tells the page that everything is decided. `focused`: a pressed button had
// the focus, which its place on the page takes over.
function decided(el: HTMLElement, accepted: string[], focused: boolean) {
  const host = (el.getRootNode() as ShadowRoot).host;
  host.dispatchEvent(new CustomEvent("home-decided", { bubbles: true, detail: { accepted, focused } }));
}

const past = (title: string) => {
  const [verb = "", ...rest] = title.split(" ");
  return PAST[verb] ? `${PAST[verb].charAt(0).toUpperCase()}${PAST[verb].slice(1)} ${rest.join(" ")}` : `Accepted: ${title}`;
};

// The Needs you page (screens/needs_you.tsx): the rows beside the open card,
// or in a narrow frame the card alone.
function Needs(props: { cards: Card[] }) {
  let el!: HTMLDivElement;
  const [cards, setCards] = createSignal(props.cards);
  const [open, setOpen] = createSignal(props.cards[0]);
  const [line, setLine] = createSignal<{ text: string; undo: () => void } | null>(null);
  let accepted: string[] = [];
  const at = () => cards().indexOf(open()!);
  const words = (c: Card) => waitingWords(STORE, c.actions[0]!);
  const title = (c: Card) => (c.actions.length > 1 ? setTitle(STORE, c.actions) : words(c).name);
  const focus = (selector: string) => queueMicrotask(() => el.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }));
  const decide = (card: Card, list: AiAction[], verb: string) => {
    const before = { cards: cards(), open: open(), accepted };
    const focused = within(el);
    const said = setTitle(STORE, list);
    const rest = { ...card, actions: card.actions.filter((a) => !list.includes(a)) };
    const next = cards().flatMap((c) => (c !== card ? [c] : rest.actions.length ? [rest] : []));
    if (verb === "apply") accepted = [...accepted, ...list.map((a) => a.id)];
    const i = at();
    setOpen(rest.actions.length ? rest : next[Math.min(i, next.length - 1)]);
    setCards(next);
    setLine({
      text: verb === "apply" ? (list.length > 1 ? kindSummary(list, true, ", ") : past(said)) : `Dismissed: ${list.length > 1 ? said : waitingWords(STORE, list[0]!).name}`,
      undo: () => { accepted = before.accepted; setOpen(before.open); setCards(before.cards); setLine(null); focus(".accept"); }
    });
    if (focused) focus(next.length ? ".accept" : ".needs-done button");
    if (!next.length) decided(el, accepted, focused);
  };
  return (<>
    <h3 class="needs-title">Needs you</h3>
    <div class="needs" data-none={cards().length ? undefined : ""} ref={el}>
      <div class="needs-list">
        <Show when={cards().length}>
          <div class="needs-bar"><p>{cards().length} waiting</p></div>
          <ul class="needs-rows">
            <For each={cards()}>{(c) => (
              <li>
                <button type="button" class="needs-row" aria-current={open() === c ? "true" : undefined} onClick={() => setOpen(c)}>
                  <Dynamic component={words(c).icon} size={16} aria-hidden="true" />
                  <span class="needs-row-title">{words(c).name}</span>
                  <span class="needs-row-why">{c.from}{c.actions.length > 1 ? `, ${c.actions.length} to review` : ""}</span>
                </button>
              </li>
            )}</For>
          </ul>
        </Show>
      </div>
      <div class="needs-open">
        <Show when={cards().length > 1}>
          <div class="needs-head">
            <Stepper unit="card" atStart={at() === 0} atEnd={at() === cards().length - 1} onStep={(d) => setOpen(cards()[at() + d])}><span role="status">{at() + 1} of {cards().length}</span></Stepper>
          </div>
        </Show>
        <div aria-live="polite">
          <Show when={line()}>{(l) => (
            <p class="needs-done"><span>{l().text}</span><Button variant="link" size="sm" tone="quiet" onClick={() => l().undo()}>Undo</Button></p>
          )}</Show>
        </div>
        <Show when={cards().length ? open() : undefined} keyed fallback={<EmptyState title="Nothing needs you" />}>{(card) => (
          <div class="needs-box">
            <section class="needs-card needs-set" data-need data-named={card.actions.length > 1 ? undefined : ""}>
              <ChangeSet label={title(card)} actions={card.actions} decide={(list, verb) => decide(card, list, verb)} layout="foot" ticks="quiet" primary results list={card.actions.length > 1}
                under={<><Show when={card.actions.length === 1 && words(card).note}>{(note) => <p class="uc-result-state needs-value">{note()}</p>}</Show><p class="needs-from">From {card.from}</p></>}
                item={(a, tick) => { const row = waitingWords(STORE, a, { mixed: true }); return <ResultRow icon={row.icon} name={row.name} state={row.state} was={row.was} note={row.note} tone="ask" tick={tick} class="needs-change" />; }} />
            </section>
          </div>
        )}</Show>
      </div>
    </div>
  </>);
}

const DECK = ["Notes from the call with Priya. The draft is due on Friday.\n\n- Pricing goes after the problem slide\n- Alex has the demo slide\n",
  "Notes from the call with Priya. The draft is due on Friday.\n\n- Pricing goes at the end\n- Alex has the demo slide\n"] as const;
const EDIT = change("deck", "notes_update", "Edit “Launch deck”: + 1 line, − 1 line", { id: "deck", body: DECK[1] }, MAKES);

// An edit waiting in the open note (screens/ai_inline.tsx NoteProposal).
function Edit() {
  let el!: HTMLDivElement;
  const parts = diffText(...DECK);
  return (
    <div ref={el}>
      <div class="ai-proposal-bar" role="group" aria-label="Proposed changes">
        <span class="label">{groupLabel([EDIT])}</span>
        <span class="ai-decide">
          <Button size="sm" class="accept" onClick={() => decided(el, [EDIT.id], within(el))}>Apply</Button>
          <Button variant="ghost" size="sm" onClick={() => decided(el, [], within(el))}>Dismiss</Button>
        </span>
      </div>
      <div class="ai-diff" aria-label="Proposed text">
        <For each={parts}>{(p) => (p.op === "eq" ? p.text : p.op === "del" ? <del>{p.text}</del> : <ins>{p.text}</ins>)}</For>
      </div>
    </div>
  );
}

const PREP = "\n\n## Prep\n- Product lead at Northwind, last talked 24 Nov\n- Open: the draft is due Friday\n- Launch deck: the demo is slide 3";

// A suggestion waiting beside the note of the next call
// (screens/note_marks.tsx), with its popover open under the line.
function Prep() {
  let el!: HTMLDivElement;
  const [state, setState] = createSignal<"waiting" | "Added" | "Dismissed">("waiting");
  const decide = (to: "Added" | "Dismissed") => {
    const focused = within(el);
    setState(to);
    if (focused) el.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true });
  };
  return (
    <div class="doc prep-copy" ref={el}>
      <h3 class="title-heading" tabindex="-1"><div class="title-input">Call with Priya</div></h3>
      <div class="prose" innerHTML={render(`Agenda: the launch deck${state() === "Added" ? PREP : ""}`, { exists: () => true, dates: true })} />
      <Show when={state() === "waiting"}>
        <div class="prep-dot" inert><MarkDot x={0} y={0} hue={writerHue("agent")} kind="suggestion" label="Suggestion" open /></div>
        <div class="mark-pop" role="group" aria-label="Change by Meeting prep" style={{ "--mark-hue": writerHue("agent") }}>
          <div class="mark-pop-head">
            <span class="mark-pop-dot" data-kind="suggestion" aria-hidden="true" />
            <strong>Meeting prep</strong>
            <span class="mark-pop-time">11:45</span>
          </div>
          <p class="mark-pop-what">Add to “Call with Priya”</p>
          <div class="mark-pop-foot">
            <Button size="sm" onClick={() => decide("Added")}>Add</Button>
            <Button size="sm" variant="ghost" onClick={() => decide("Dismissed")}>Dismiss</Button>
          </div>
        </div>
      </Show>
      <p class="sr-only" role="status">{state() === "waiting" ? "" : state()}</p>
    </div>
  );
}

const receipt = (id: string, kind: WriterKind, name: string, title: string, time: string): Receipt & { time: string } => ({
  id, at: "2026-12-02T08:00:00Z", writer: { kind, name, extension_id: null }, count: 1, actions: [], time,
  items: [{ record_type: "Page", record_id: id, action: "updated", fields: ["body"], title, present: true }]
});
const NIGHT = [receipt("deck", "mcp", MAKES, "Launch deck", "08:12"), receipt("clip", "agent", "Clip summariser", "How to price a launch", "07:31")];

// Activity with "While you were away" pressed (screens/activity.tsx).
function Brief() {
  return (
    <div class="activity-screen" aria-hidden="true" inert>
      <header class="activity-head"><h1 class="repeats-bar">Activity</h1></header>
      <div class="activity-filters">
        <SearchField label="Search activity" placeholder="Search" value="" onValue={() => {}} />
        <div class="activity-chips" role="group" aria-label="Changes by">
          <For each={["Everyone", "You", "AI", "Workflows", "Agents", "Clients", "Extensions"]}>{(name, i) => <Chip pressed={i() === 0}>{name}</Chip>}</For>
        </div>
        <Chip pressed>While you were away</Chip>
      </div>
      <p class="activity-brief">Call with Priya at 12:00. 2 inbox changes wait in Needs you.</p>
      <section class="activity-day">
        <h2>Today</h2>
        <ul class="uc-receipt-list">
          <For each={NIGHT}>{(r) => <ReceiptRow time={r.time} hue={writerHue(r.writer.kind)} writer={r.writer.name!} verb={verbLine(r).text} record={{ name: r.items[0]!.title!, open: () => {} }} source={sourceLine(r)} onSelect={() => {}} />}</For>
        </ul>
      </section>
    </div>
  );
}

const AGENTS: { name: string; used: string; access: AgentAccess }[] = [
  { name: "Claude Code", used: "used just now", access: { level: "suggest", areas: { calendar: "read" } } },
  { name: "Claude", used: "used 1 h ago", access: { level: "change", areas: {} } },
  { name: "Cursor", used: "used 3 days ago", access: { level: "read", areas: {} } }
];

// Apps and tokens in Settings (screens/settings/devices.tsx). The levels work;
// what signs an agent out is drawn only.
function Agent(props: { agent: (typeof AGENTS)[number]; open: boolean }) {
  const [access, setAccess] = createSignal(props.agent.access);
  return (
    <details class="agent" open={props.open}>
      <summary>
        <span class="agent-name"><span class="agent-label">{props.agent.name}</span><span class="hint">{props.agent.used}</span></span>
        <span class="hint">{accessWords(access())}</span>
      </summary>
      <AccessFields access={access()} extension={(id) => id} onChange={(edit: AccessEdit) => setAccess(edited(access(), edit))} />
      <div inert aria-hidden="true">
        <SwitchRow label="Share context" checked={false} onChange={() => {}} />
        <Row label="Token" hint={`added Thu 1 Oct, ${props.agent.used}`}><div class="row"><Button size="sm" variant="outline">Sign out</Button></div></Row>
      </div>
    </details>
  );
}

const Agents = () => (
  <div class="settings"><div class="group"><h3>Apps and tokens</h3><For each={AGENTS}>{(a, i) => <Agent agent={a} open={i() === 0} />}</For></div></div>
);

const SCENES: Record<string, () => JSX.Element> = {
  sorted: () => <Needs cards={CARDS.sorted!} />,
  after: () => <Needs cards={CARDS.after!} />,
  tasks: () => <Needs cards={CARDS.tasks!} />,
  edit: () => <Edit />,
  prep: () => <Prep />,
  brief: () => <Brief />,
  access: () => <Agents />
};

const SCENE_CSS = `
.scene-copy { height: 100%; overflow: auto; scrollbar-width: thin; }
.scene-copy .page { padding: 14px 20px; }
/* The edit stands in a note, as high as its text. */
.scene-copy.is-edit { height: auto; }
.scene-copy.is-edit .page { padding: 0; }
.needs-title { margin: 0; font-size: var(--text-base); font-weight: 600; }
.scene-copy .needs { --needs-list: clamp(248px, 30cqi, 320px); }
.scene-copy .needs-open { position: static; }
.scene-copy .needs-open .empty-state { margin-top: 8px; }
.scene-copy .doc { padding: 0; }
.scene-copy .settings .group { margin-top: 2px; }
@container (max-width: 520px) { .scene-copy .doc { padding: 14px 16px; } }
/* Its menu opens on the page, outside the styles of this copy. */
.scene-copy .row.add { display: none; }
.prep-copy { position: relative; }
.prep-copy .title-heading { outline: none; }
.prep-dot { position: absolute; right: 16px; top: 62px; }
.prep-copy .mark-pop { position: relative; z-index: 0; margin: 4px 0 0 auto; }
@container (max-width: 719.98px) { .needs-rows { display: none; } }
@container (max-width: 360px) {
  .scene-copy .page { padding: 12px 14px; }
  .scene-copy .segment button { padding-inline: 8px; }
}
@media (pointer: coarse) { .scene-copy :is(button, summary) { min-height: 44px; } .scene-copy .mark-dot { min-height: 0; } }
`;

export function mountScene(slot: HTMLElement, name: string, mount: Mount) {
  const scene = SCENES[name];
  if (!scene) return;
  const [run, setRun] = createSignal(1);
  const page = () => <div class="page"><Show when={run()} keyed>{(_run) => scene()}</Show></div>;
  slot.addEventListener("home-reset", () => setRun(run() + 1));
  mount(slot, () => (
    <div class={`app-preview is-bare scene-copy is-${name}`}>
      {name === "edit" ? page() : <div class="workspace"><div class="leaf main-leaf"><div class="leaf-body"><div class="main">{page()}</div></div></div></div>}
    </div>
  ), [setCss, rowCss, needsCss, activityCss, receiptCss, marksCss, dotCss, settingsCss, HOME_CSS, SCENE_CSS].join("\n"));
}
