import { For, Show, type JSX } from "solid-js";
import { Bell, CalendarDays, ChevronRight, Ellipsis, FileText, Folder, FolderOpen, LocateFixed, Menu, Search, Square, Star, User } from "lucide-solid";
import { render } from "../markdown_render";
import { createSim, fitView, LABEL_CHAR, placeLabels, seedOf, settle, type GraphNode, type LocalGraph } from "../link_graph_layout";
import { TodayPreview, type PreviewDay } from "../ui/today_preview";
import { BottomNav } from "../screens/bottom_nav";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { RecordRow } from "../ui/record-row";
import { SearchField } from "../ui/search-field";
import { SuggestCard, SuggestChip } from "../ui/suggest-card";
import { MarkDot } from "../ui/mark-dot";
import { markHue } from "../editor/marks";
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

const NOTES = new Set(["Priya", "Alex", "Payments runbook", "Thermodynamics", "Lecture 6: The second law", "Carnot cycle", "Lisbon trip", "Lisbon", "Restaurants to try", "Packing list", "Launch deck", "Alfama", "Harbour picture book", "Palette"]);

// A note in the reading view (screens/pages.tsx Reader): its status line,
// title, body and its Links section with the notes that link to it
// (screens/note_links.tsx). `tinted`: words of the body whose suggestion is
// open, tinted as in the editor.
function Note(props: { title: string; edited: string; body: string; backlinks?: string[]; tinted?: string; children?: JSX.Element }) {
  const html = () => {
    const out = render(props.body, { exists: (t) => NOTES.has(t), dates: true });
    return props.tinted ? out.replace(props.tinted, `<span class="suggest-copy-words">${props.tinted}</span>`) : out;
  };
  return (
    <div class="doc">
      <div class="note-head"><div class="toolbar"><span class="toolbar-start"><span class="note-status">{props.edited}</span></span></div></div>
      <h1 class="title-heading"><div class="title-input">{props.title}</div></h1>
      <div class="prose" innerHTML={html()} />
      <Show when={props.backlinks?.length}>
        <section class="note-links">
          <header>
            <h2>Links</h2>
            <a href="#" class="note-links-open">Open graph</a>
          </header>
          <div class="note-links-lists">
            <div>
              <h3>Links here</h3>
              <ul><For each={props.backlinks}>{(t) => <li><a href="#">{t}</a><span class="kind">note</span></li>}</For></ul>
            </div>
          </div>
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

// A study day: coursework with due dates, fitted into free time.
const STUDY: PreviewDay = {
  workspace: "Study",
  notes: ["Thermodynamics", "Lecture 7: Entropy", "Reading list"],
  tasks: [
    { title: "Problem set 7", minutes: 60, at: 60 },
    { title: "Read chapter 4.2", minutes: 40 },
    { title: "Email the tutor about question 3", minutes: 10 }
  ],
  events: [{ title: "Lecture 8", at: "09:00", minutes: 50 }, { title: "Tutorial", at: "14:00", minutes: 50 }],
  done: ["Lab report"],
  work_start: "09:00",
  work_end: "17:00"
};

// A note's neighbourhood for the Links widget's graph
// (screens/link_graph_widget.tsx LinkGraph), laid out by the app's layout.
function neighbourhood(centreLabel: string, near: [string, string, "out" | "in", (1 | 2)?, string?][]): LocalGraph {
  const centre: GraphNode = { id: "centre", kind: "note", label: centreLabel, side: "centre", step: 0, parent: null };
  const nodes = [centre, ...near.map(([id, label, side, step = 1, parent]): GraphNode => ({ id, kind: "note", label, side, step, parent: parent ?? null }))];
  const edges = nodes.slice(1).map((n) => (n.side === "out" ? { from: n.parent ?? "centre", to: n.id } : { from: n.id, to: n.parent ?? "centre" }));
  return { nodes, edges, out: near.filter((n) => n[2] === "out" && (n[3] ?? 1) === 1).length, in: near.filter((n) => n[2] === "in" && (n[3] ?? 1) === 1).length };
}

const PAYMENTS = neighbourhood("Payments API sync", [
  ["priya", "Priya", "out"], ["alex", "Alex", "out"], ["runbook", "Payments runbook", "out"], ["queue", "Queue worker", "out"],
  ["review", "Weekly review", "in"], ["incident", "Incident 12", "in"], ["oncall", "On-call rota", "in"]
]);

// The graph settled at once, as the widget draws it before any drag.
function Graph(props: { graph: LocalGraph; width: number; height: number }) {
  // The bar above the graph takes 32px, as in the widget.
  const width = Math.max(props.width, 200), height = Math.max(props.height - 32, 120);
  const sim = settle(createSim(props.graph, seedOf(props.graph.nodes[0].id)));
  const v = fitView(sim.nodes, width, height);
  const at = new Map(sim.nodes.map((n) => [n.id, { x: n.x * v.k + v.tx, y: n.y * v.k + v.ty, r: Math.max(n.r * Math.sqrt(v.k), 2) }]));
  const labels = placeLabels(sim.nodes.map((n, i) => ({ ...at.get(n.id)!, id: n.id, text: props.graph.nodes[i].label, rank: n.degree, forced: i === 0 })),
    { zoom: v.k, width, height, measure: (text) => [...text].length * LABEL_CHAR });
  return (
    // ui/widget.tsx's WidgetBody markup. Importing it would split the
    // module out of the app's startup chunks.
    <div class="widget-body links-widget">
      <div class="lg-view">
        <div class="lg-bar">
          {/* Graph / List and the graph's settings are in the pane's View settings menu. */}
          <IconButton size="sm" label="Fit graph"><LocateFixed size={16} aria-hidden="true" /></IconButton>
        </div>
        <div class="lg-room">
          <div class="lg" style={{ width: `${width}px`, height: `${height}px` }}>
            <svg class="lg-edges" width={width} height={height} aria-hidden="true">
              <For each={props.graph.edges}>{(e) => <line x1={at.get(e.from)!.x} y1={at.get(e.from)!.y} x2={at.get(e.to)!.x} y2={at.get(e.to)!.y} />}</For>
            </svg>
            <For each={props.graph.nodes}>{(n, i) => (
              <a href="#" class={`lg-node ${n.kind}`} classList={{ centre: i() === 0 }} aria-label={n.label}
                style={{ transform: `translate(${at.get(n.id)!.x - at.get(n.id)!.r}px, ${at.get(n.id)!.y - at.get(n.id)!.r}px)`, width: `${2 * at.get(n.id)!.r}px`, height: `${2 * at.get(n.id)!.r}px` }} />
            )}</For>
            <div class="lg-labels" aria-hidden="true">
              <For each={labels}>{(l) => (
                <span class="lg-label" classList={{ centre: l.id === props.graph.nodes[0].id }} style={{ transform: `translate(${l.left}px, ${l.top}px)`, width: `${l.right - l.left}px` }}>{l.text}</span>
              )}</For>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// The sidebar's note tree (screens/page_tree.tsx).
function Tree() {
  const row = (title: string, depth: number, current = false) => (
    <a class="tree-row note" style={{ "--depth": depth }} href="#" aria-current={current ? "page" : undefined}><span class="glyph"><FileText size={16} /></span><span class="title">{title}</span></a>
  );
  const folder = (title: string, depth: number, open: boolean) => (
    <div class="tree-row folder" style={{ "--depth": depth }} aria-expanded={open}>
      <ChevronRight size={12} class="chevron" /><span class="glyph">{open ? <FolderOpen size={16} /> : <Folder size={16} />}</span><span class="title">{title}</span>
    </div>
  );
  return (
    <div class="side-tree-copy">
      <div class="page-tree">
        <div class="favorites"><a class="tree-row note starred" href="#"><span class="glyph"><Star size={16} fill="currentColor" /></span><span class="title">Weekly review</span></a></div>
        <section class="tree-section">
          <div class="tree-section-head" aria-expanded="true"><ChevronRight size={12} class="chevron" /><span class="title">Travel</span></div>
          <div class="tree-folder">
            {folder("Lisbon trip", 0, true)}
            {row("Alfama", 1, true)}
            {row("Packing list", 1)}
            {row("Restaurants to try", 1)}
          </div>
          <div class="tree-folder">{folder("Porto", 0, false)}</div>
        </section>
        <section class="tree-section">
          <div class="tree-section-head" aria-expanded="true"><ChevronRight size={12} class="chevron" /><span class="title">Study</span></div>
          <div class="tree-folder">{folder("Thermodynamics", 0, false)}</div>
          {row("Reading list", 0)}
        </section>
      </div>
    </div>
  );
}

// The Search screen (screens/search.tsx) with an answer and its sources.
function Ask() {
  return (
    <div class="search-copy">
      <header><h1>Search</h1></header>
      <form class="ask-form">
        <SearchField label="Search" value="What did Priya say about the deck?" onValue={() => {}} />
        <Button type="button" variant="outline">Ask</Button>
      </form>
      <article class="prose ask-answer" innerHTML={render("She wants the pricing slide moved to the end, and the draft by Friday.", { dates: true })} />
      <section class="section">
        <h2>Sources</h2>
        <RecordRow href="#" icon={FileText} title="Call with Priya" />
        <RecordRow href="#" icon={FileText} title="Launch deck" />
      </section>
    </div>
  );
}

// An MCP client working on the workspace through the server's MCP tools.
// The client is not Aquamarine, so this is plain markup in the app's tokens.
function McpClient() {
  const tool = (name: string) => <p class="mcp-tool"><span>aquamarine</span>{name}</p>;
  return (
    <div class="mcp-copy">
      <header><b>Claude Code</b><span class="chip">aquamarine MCP</span></header>
      <p class="mcp-me">add the retry limit to the payments runbook, and a task to load test on Friday</p>
      {tool("notes_get")}
      {tool("notes_replace_section")}
      {tool("tasks_create")}
      <p>Added <b>Retries stop after 5 attempts</b> to Payments runbook. Added <b>Load test the worker</b> for Friday.</p>
    </div>
  );
}

const REFS = `Mood for [[Harbour picture book]]. Fog, wet stone, one lit window.

- North Head lighthouse, keeper's cottage
- Whistler's nocturnes for the blues
- [[Palette]] notes from the first roughs`;

const SPREAD = "Spread 3: the keeper on the stairs, the window on the left. Roughs to Mira by Friday.";

// The same note on a computer and on a phone.
function Devices() {
  const note = () => <Note title="Lisbon trip" edited="2m" body={"Fly on 12 Dec. Stay near [[Alfama]], two nights.\n\n- [x] Book the tram tour\n- [ ] Travel adapter\n- [ ] Print the train tickets"} />;
  return (
    <div class="devices-copy">
      <div class="devices-desktop app-preview is-bare">
        <div class="devices-side"><Tree /></div>
        <div class="devices-main page">{note()}</div>
      </div>
      {/* The phone layout of screens/shell.tsx: the menu, the screen's name
          and the bar's buttons, the note edge to edge and the bottom bar. */}
      <div class="devices-phone app-preview is-bare"><div class="devices-phone-screen">
        <header class="mobile-bar">
          <IconButton size="touch" label="Open sidebar"><Menu size={16} /></IconButton>
          <div class="pane-title"><span>Notes</span></div>
          <IconButton size="touch" label="Notifications"><Bell size={16} /></IconButton>
          <IconButton size="touch" label="Search and commands"><Search size={16} /></IconButton>
          <IconButton size="touch" label="More"><Ellipsis size={16} /></IconButton>
        </header>
        <div class="devices-phone-body page">{note()}</div>
        <BottomNav route="pages" trayOpen={false} onCapture={() => {}} />
      </div>
      </div>
    </div>
  );
}

// A note being edited with `[[Rest` typed, and the list of matching titles
// the editor opens under it (screens/reference_picker.tsx).
function LinkTyping() {
  return (
    <div class="doc">
      <h1 class="title-heading"><div class="title-input">Lisbon trip</div></h1>
      <div class="prose">
        <p>Two nights in <a href="#" class="wikilink">Alfama</a>.</p>
        <p class="link-typing">Dinner: [[Rest<span class="caret-copy" />
          <span class="ref-picker">
            <For each={["Restaurants to try", "Rest days"]}>{(title, i) => (
              <span class="ref-option" aria-selected={i() === 0}><span class="ref-title"><span class="ref-icon"><FileText size={16} /></span>{title}</span></span>
            )}</For>
          </span>
        </p>
      </div>
    </div>
  );
}

// The slot's size, for the copies that lay out to it.
let box = { width: 0, height: 0 };

const VIEWS: Record<string, () => JSX.Element> = {
  developers: () => <Screen><Note title="Payments API sync" edited="5m" body={DEVELOPERS} /></Screen>,
  students: () => <Screen class="is-compact"><Note title="Lecture 7: Entropy" edited="1h" body={STUDENTS} /></Screen>,
  everyone: () => <TodayPreview day={EVERYONE} />,
  ask: () => <Screen class="is-compact"><Ask /></Screen>,
  "developers-graph": () => <Screen class="is-widget"><Graph graph={PAYMENTS} width={box.width - 24} height={box.height - 24} /></Screen>,
  "developers-mcp": () => <div class="app-preview is-bare" aria-hidden="true" inert><McpClient /></div>,
  "students-today": () => <TodayPreview day={STUDY} class="is-short" />,
  "artists-refs": () => <Screen class="is-compact"><Note title="Lighthouse references" edited="1d" body={REFS} backlinks={["Harbour picture book", "Spread 3"]} /></Screen>,
  "artists-suggest": () => (
    <Screen class="is-compact">
      <Note title="Spread 3" edited="now" body={SPREAD} tinted="Roughs to Mira by Friday">
        <div class="suggest-copy">
          <div class="suggest-copy-dot"><MarkDot x={0} y={0} hue={markHue("agent")} kind="proposal" label="Suggestion" open /></div>
          <SuggestCard label="New task" icon={Square} head={<b class="sg-text">Send the roughs to Mira</b>}
            primary={{ label: "Add task", run: () => {} }} dismiss={{ label: "Dismiss", run: () => {} }}>
            <SuggestChip icon={CalendarDays}>Fri 18 Dec</SuggestChip>
            <SuggestChip icon={User}>Mira</SuggestChip>
          </SuggestCard>
        </div>
      </Note>
    </Screen>
  ),
  links: () => <Screen class="is-compact"><LinkTyping /></Screen>,
  devices: () => <div aria-hidden="true" inert><Devices /></div>
};

export function mountScreen(slot: HTMLElement, name: string, mount: Mount) {
  const view = VIEWS[name];
  if (!view) return;
  box = { width: slot.clientWidth, height: slot.clientHeight };
  mount(slot, view, HOME_CSS);
}
