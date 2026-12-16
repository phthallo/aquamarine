import { For, Show, type JSX } from "solid-js";
import { CalendarDays, ChevronRight, Circle, FileText, Folder, FolderOpen, Star, User } from "lucide-solid";
import { render } from "../markdown";
import { LABEL_SIZE, layoutLocal, type GraphNode, type LocalGraph } from "../link_graph_layout";
import { TodayPreview, type PreviewDay } from "../ui/today_preview";
import { BottomNav } from "../screens/bottom_nav";
import { Button } from "../ui/button";
import { RecordRow } from "../ui/record-row";
import { Segmented } from "../ui/segmented";
import { SuggestCard, SuggestChip } from "../ui/suggest-card";
import { HOME_CSS, type Mount } from "./frame";

// The home page's copies of app screens that need no store: notes drawn by
// the app's Markdown renderer and styles, the Today timeline, search, the
// sidebar's note tree and the Links widget's graph, each with sample data.

// The app's window around a screen, as the Today preview draws it.
function Screen(props: { children: JSX.Element; class?: string }) {
  return (
    <div class={`app-preview is-bare ${props.class ?? ""}`} aria-hidden="true" inert>
      <div class="workspace"><div class="leaf main-leaf"><div class="leaf-body"><div class="main"><div class="page">
        {props.children}
      </div></div></div></div></div>
    </div>
  );
}

const NOTES = new Set(["Priya", "Alex", "Payments runbook", "Thermodynamics", "Lecture 6: The second law", "Carnot cycle", "Lisbon trip", "Lisbon", "Restaurants to try", "Packing list", "Launch deck", "Alfama"]);

// A note in the reading view (screens/pages.tsx Reader): its status line,
// title, body and the notes that link to it. `marks` wraps words of the body
// in the editor's suggestion underline.
function Note(props: { title: string; edited: string; body: string; backlinks?: string[]; marks?: string[]; children?: JSX.Element }) {
  const html = () => {
    let out = render(props.body, { exists: (t) => NOTES.has(t), dates: true });
    for (const m of props.marks ?? []) out = out.replace(m, `<span class="suggest">${m}</span>`);
    return out;
  };
  return (
    <div class="doc">
      <div class="note-head"><div class="toolbar"><span class="toolbar-start"><span class="note-status">{props.edited}</span></span></div></div>
      <h1 class="title-heading"><div class="title-input">{props.title}</div></h1>
      <div class="prose" innerHTML={html()} />
      <Show when={props.backlinks?.length}>
        <section class="backlinks">
          <h2>Linked from</h2>
          <For each={props.backlinks}>{(t) => <a href="#">{t}</a>}</For>
        </section>
      </Show>
      {props.children}
    </div>
  );
}

const DEVELOPERS = `With [[Priya]] and [[Alex]]. Failed charges retry from the queue worker, with backoff.

\`\`\`ts
await queue.push("charge", { id, attempt: attempt + 1 }, {
  delay: backoff(attempt),
});
\`\`\`

- [x] Share the error budget
- [ ] Add the retry limit to the [[Payments runbook]]
- [ ] Load test the worker before Friday`;

const STUDENTS = `Course: [[Thermodynamics]]. Follows [[Lecture 6: The second law]].

## Key ideas
- Entropy counts the microstates that fit a macrostate.
- In an isolated system it never decreases. See [[Carnot cycle]].

## To do
- [ ] Problem set 7, due 18 Dec
- [ ] Read chapter 4.2 before Monday
- [ ] Bring question 3 to the tutorial`;

const SUGGEST = `Alex has the demo slide. Pricing moves to the end of the [[Launch deck]].

- [ ] Send Priya the draft before Friday
- [ ] Lunch with Priya on Thursday at 1`;

const ALFAMA = "Old quarter of [[Lisbon]], up the hill from the river. Fado at [[Restaurants to try]].";

// An errands day for "everyone": the task the People tab adds for a
// birthday ("Add a task" beside it), and the cooking for a saved recipe.
const EVERYONE: PreviewDay = {
  workspace: "Home",
  notes: ["Home", "Recipes", "Gift ideas"],
  tasks: [
    { title: "Shop for the shakshuka", minutes: 30, at: 90 },
    { title: "Mum's birthday", minutes: 15 },
    { title: "Pick up the dry cleaning", minutes: 15 },
    { title: "Renew library books", minutes: 10 }
  ],
  events: [{ title: "Dentist", at: "10:00", minutes: 30 }, { title: "Cook shakshuka", at: "18:30", minutes: 45 }],
  done: ["Pay the water bill"],
  work_start: "09:00",
  work_end: "17:00"
};

const PLAN: PreviewDay = {
  workspace: "Work",
  notes: ["Launch deck", "Call with Priya", "Weekly review"],
  tasks: [
    { title: "Write the report", minutes: 45, at: 60 },
    { title: "Send Priya the draft", minutes: 30, at: 210 },
    { title: "Renew library books", minutes: 20 },
    { title: "Call the dentist", minutes: 10 }
  ],
  events: [{ title: "Standup", at: "09:15", minutes: 15 }, { title: "Lunch with Priya", at: "13:00", minutes: 60 }],
  done: ["Reply to Sam"],
  work_start: "09:00",
  work_end: "17:30"
};

// The Links widget's graph (screens/link_graph_widget.tsx LinkGraph), laid
// out by the app's own layout from a fixed neighbourhood.
const GRAPH: LocalGraph = (() => {
  const centre: GraphNode = { id: "alfama", kind: "note", label: "Alfama", side: "centre", step: 0, parent: null };
  const node = (id: string, label: string, side: "out" | "in", step: 1 | 2 = 1, parent: string | null = null, kind: GraphNode["kind"] = "note"): GraphNode => ({ id, kind, label, side, step, parent });
  const nodes = [
    centre,
    node("lisbon", "Lisbon", "out"),
    node("restaurants", "Restaurants to try", "out"),
    node("trip", "Lisbon trip", "in"),
    node("packing", "Packing list", "in"),
    node("walk", "Day plan", "in"),
    node("porto", "Porto", "out", 2, "lisbon"),
    node("sintra", "Sintra day trip", "out", 2, "lisbon"),
    node("flights", "Flights", "in", 2, "trip")
  ];
  const edges = nodes.slice(1).map((n) => (n.side === "out" ? { from: n.parent ?? "alfama", to: n.id } : { from: n.id, to: n.parent ?? "alfama" }));
  return { nodes, edges, out: 2, in: 3 };
})();

function Graph(props: { width: number; height: number }) {
  // The bar above the graph takes 32px, as in the widget.
  const l = layoutLocal(GRAPH, Math.max(props.width, 200), Math.max(props.height - 32, 120));
  const line = (from: { x: number; y: number; r: number }, to: { x: number; y: number; r: number }) => {
    const d = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const ux = (to.x - from.x) / d, uy = (to.y - from.y) / d;
    return { x1: from.x + ux * (from.r + 1), y1: from.y + uy * (from.r + 1), x2: to.x - ux * (to.r + 2), y2: to.y - uy * (to.r + 2) };
  };
  return (
    // ui/widget.tsx's WidgetBody markup. Importing it would split the
    // module out of the app's startup chunks.
    <div class="widget-body link-graph">
      <div class="link-graph-bar">
        <span class="link-graph-count">Links out 2 · Linked from 3</span>
        <Segmented label="Steps out" value="2" onChange={() => {}} options={[["1", "1 step"], ["2", "2 steps"]]} />
      </div>
      <div class="link-graph-canvas" style={{ width: `${l.width}px`, height: `${l.height}px` }}>
        <svg width={l.width} height={l.height} aria-hidden="true">
          <defs><marker id="home-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 1L9 5L0 9z" /></marker></defs>
          <For each={l.edges}>{(e) => <line {...line(e.from, e.to)} marker-end="url(#home-arrow)" />}</For>
        </svg>
        <For each={l.nodes}>{(p) => (
          <a href="#" class={`gnode ${p.node.kind} ${p.node.side}`} style={{ left: `${p.x - p.r}px`, top: `${p.y - p.r}px`, width: `${2 * p.r}px`, height: `${2 * p.r}px` }}>
            <Show when={p.label}>{(label) => (
              <span class="glabel" style={{
                left: `${label().anchor === "start" ? label().x - p.x + p.r : label().anchor === "end" ? label().x - label().width - p.x + p.r : label().x - label().width / 2 - p.x + p.r}px`,
                top: `${label().y - p.y + p.r - 7 * label().lines}px`, width: `${label().width}px`, "text-align": label().anchor === "middle" ? "center" : label().anchor === "end" ? "right" : "left", "font-size": `${LABEL_SIZE}px`
              }}>{label().text}</span>
            )}</Show>
          </a>
        )}</For>
      </div>
    </div>
  );
}

// The sidebar's note tree (screens/page_tree.tsx).
function Tree() {
  const row = (title: string, depth: number, current = false) => (
    <a class="tree-row note" style={{ "--depth": depth }} href="#" aria-current={current ? "page" : undefined}><span class="glyph"><FileText size={14} /></span><span class="title">{title}</span></a>
  );
  const folder = (title: string, depth: number, open: boolean, count = 0) => (
    <div class="tree-row folder" style={{ "--depth": depth }} aria-expanded={open}>
      <ChevronRight size={12} class="chevron" /><span class="glyph">{open ? <FolderOpen size={14} /> : <Folder size={14} />}</span><span class="title">{title}</span>
      <Show when={!open && count}><span class="count">{count}</span></Show>
    </div>
  );
  return (
    <div class="side-tree-copy">
      <div class="page-tree">
        <div class="favorites"><a class="tree-row note starred" href="#"><span class="glyph"><Star size={13} fill="currentColor" /></span><span class="title">Weekly review</span></a></div>
        <section class="tree-section">
          <div class="tree-section-head" aria-expanded="true"><ChevronRight size={12} class="chevron" /><span class="title">Travel</span></div>
          <div class="tree-folder">
            {folder("Lisbon trip", 0, true)}
            {row("Alfama", 1, true)}
            {row("Packing list", 1)}
            {row("Restaurants to try", 1)}
          </div>
          <div class="tree-folder">{folder("Porto", 0, false, 4)}</div>
        </section>
        <section class="tree-section">
          <div class="tree-section-head" aria-expanded="true"><ChevronRight size={12} class="chevron" /><span class="title">Study</span></div>
          <div class="tree-folder">{folder("Thermodynamics", 0, false, 12)}</div>
          {row("Reading list", 0)}
        </section>
      </div>
    </div>
  );
}

// The Search screen (screens/search.tsx): the query, then notes and tasks.
function Search(props: { answer?: boolean }) {
  return (
    <div class="search-copy">
      <header><h1>Search</h1></header>
      <form class="ask-form">
        <input type="search" class="search-box" aria-label="Search" value={props.answer ? "What did Priya say about the deck?" : "lisbon"} />
        <Button type="button" variant="outline">Ask</Button>
      </form>
      <Show when={props.answer} fallback={<>
        <section class="section">
          <h2>Notes <span class="count">3</span></h2>
          <RecordRow href="#" icon={FileText} title="Lisbon trip" when="2d" />
          <RecordRow href="#" icon={FileText} title="Alfama" when="5d" />
          <RecordRow href="#" icon={FileText} title="Restaurants to try" when="3w" />
        </section>
        <section class="section">
          <h2>Tasks <span class="count">1</span></h2>
          <RecordRow onClick={() => {}} icon={Circle} title="Book the Lisbon tram tour" />
        </section>
      </>}>
        <article class="prose ask-answer" innerHTML={render("She wants the pricing slide moved to the end, and the draft by Friday.", { dates: true })} />
        <section class="section">
          <h2>Sources</h2>
          <RecordRow href="#" icon={FileText} title="Call with Priya" />
          <RecordRow href="#" icon={FileText} title="Launch deck" />
        </section>
      </Show>
    </div>
  );
}

// The same note on a computer and on a phone.
function Devices() {
  const note = () => <Note title="Lisbon trip" edited="2m" body={"Fly on 12 Dec. Stay near [[Alfama]], two nights.\n\n- [x] Book the tram tour\n- [ ] Travel adapter\n- [ ] Print the train tickets"} />;
  return (
    <div class="devices-copy">
      <div class="devices-desktop app-preview is-bare">
        <div class="devices-side"><Tree /></div>
        <div class="devices-main page">{note()}</div>
      </div>
      <div class="devices-phone app-preview is-bare">
        <div class="devices-phone-body page">{note()}</div>
        <BottomNav route="pages" trayOpen={false} onCapture={() => {}} />
      </div>
    </div>
  );
}

// The slot's size, for the copies that lay out to it.
let box = { width: 0, height: 0 };

const VIEWS: Record<string, () => JSX.Element> = {
  developers: () => <Screen><Note title="Payments API sync" edited="5m" body={DEVELOPERS} /></Screen>,
  students: () => <Screen><Note title="Lecture 7: Entropy" edited="1h" body={STUDENTS} /></Screen>,
  everyone: () => <TodayPreview day={EVERYONE} />,
  today: () => <TodayPreview day={PLAN} />,
  suggest: () => (
    <Screen>
      <Note title="Planning call" edited="now" body={SUGGEST} marks={["Send Priya the draft", "Friday", "Priya on Thursday at 1"]}>
        <div class="suggest-copy">
          <SuggestCard label="Suggestion" icon={CalendarDays} head={<b class="sg-text">Lunch with Priya</b>}
            primary={{ label: "Add event", run: () => {} }} dismiss={{ label: "Dismiss", run: () => {} }} more={[{ label: "Make it a task", run: () => {} }]}>
            <SuggestChip icon={CalendarDays}>Thu 17 Dec</SuggestChip>
            <SuggestChip>13:00 to 14:00</SuggestChip>
            <SuggestChip icon={User}>Priya Shah</SuggestChip>
          </SuggestCard>
        </div>
      </Note>
    </Screen>
  ),
  ask: () => <Screen><Search answer /></Screen>,
  search: () => <Screen class="is-compact"><Search /></Screen>,
  backlinks: () => <Screen class="is-compact"><Note title="Alfama" edited="5d" body={ALFAMA} backlinks={["Lisbon trip", "Packing list", "Restaurants to try"]} /></Screen>,
  graph: () => <Screen class="is-widget"><Graph width={box.width - 24} height={box.height - 24} /></Screen>,
  folders: () => <Screen class="is-side"><Tree /></Screen>,
  devices: () => <div aria-hidden="true" inert><Devices /></div>
};

export function mountScreen(slot: HTMLElement, name: string, mount: Mount) {
  const view = VIEWS[name];
  if (!view) return;
  box = { width: slot.clientWidth, height: slot.clientHeight };
  mount(slot, view, HOME_CSS);
}
