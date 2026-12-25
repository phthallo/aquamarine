# Graph view

Status: phases 1 to 4 built 2026-12-04 on `feat/graph-view`. Rebuilt 2026-12-21 on `feat/graph-widget` as a force-directed local graph (see "Rebuild 2026-12-21" below), which replaces the fixed arc layout of phases 2 and 3. Phase 5 not built.

## Rebuild 2026-12-21

The owner found the drawn graph broken in the note footer ("should operate more similarly to obsidian graph view"): every line fanned out from one point and the labels piled up in the top left, because the footer graph's nodes were never positioned (the node rule in `widgets.css` was scoped to `.widget-body` and the sheet). They also asked for the footer list to paginate, and for links and graph to be a widget.

What changed:

- **Layout.** `layoutLocal` (fixed arcs) is gone. `clients/app/src/link_graph_layout.ts` now holds a small force simulation (springs on links, repulsion between all pairs, collision, a light pull right for links out and left for links in, the centre held at 0, 0), seeded from the note id so the same note always looks the same. It is settled before the first draw; it runs again only after a node is dragged, stops when settled or off screen, and doesn't run with reduced motion. No dependency was added.
- **Labels.** `placeLabels` puts each label under its node, or over it, and drops any that would overlap another label or cover a node, highest link count first. The open note and the hovered or focused node are always labelled. Below 70% zoom only those two are.
- **Drawing.** Edges are SVG lines with no arrowheads unless "Arrows" is on. Nodes are HTML links over them (circles sized by link count), so Tab, Enter, focus rings and HiDPI come from the browser. Labels are HTML text measured with a canvas in the app's font. Pan, wheel and pinch zoom, and a "Fit graph" button.
- **Data.** `graphAround(store, id, { depth, daily, unresolved, tags })` in `link_graph.ts`; `linksAround` gives the uncapped first step for the lists. Tags as nodes are now in scope, off by default, behind the "Tags" filter. Daily notes fold into one "N daily notes" node past 5 (`foldDaily`), not per parent. The cap is 120 nodes.
- **Widget.** The Links widget (`kind: "links"`, so saved layouts keep working) has Graph and List modes and saves the mode and options beside `kind` in its settings. The note footer (`screens/note_links.tsx`) keeps a list only: daily notes by date, newest first, folded past 3; 8 rows then "Show N more" (`link_list.ts`); and "Open graph", which opens or brings forward the widget through `nav.widget` (`Workspace.openWidget`), or the sheet on a phone (`link_open.ts showGraph`).
- **Bundle.** The graph code and `styles/link_graph.css` load with the widget; the footer imports only `link_open.ts` and `link_list.ts`.
- **Dropped.** Arrow-key moves between nodes and dragging a node out as a page (a drag now moves the node); the visually hidden node list (List mode is the text alternative); the "Links out N · Linked from M" count line.

## Goal

A note's neighbourhood drawn as a small graph in a pane widget, replacing the "Links" widget. The note sits in the middle, the notes it links to sit on the right, the notes that link to it sit on the left, and a link to a note that does not exist yet is dashed. A switch shows one step or two steps out. Clicking a note opens it; the keyboard moves between notes. On a phone the graph opens as a sheet from the note.

Mockup: https://claude.ai/artifact/4quZUU4eUb6SwEyXj5uRrM. The owner picked option **B** (local graph widget) on 2026-12-04. Option A (a Graph screen for the whole workspace) is phase 5 and is not being built. Option C (columns, no drawing) is not planned.

## Decisions

- 2026-12-04: the owner put graph view in scope. STATUS.md listed it as out of scope with Dataview and Templater ("no plugin runtime, notes stay plain Markdown"). That reason does not apply, because a graph only reads links. Update STATUS.md's "Out of scope" list when phase 1 merges.
- The graph is computed and drawn on the device. Nothing new goes to the server, so encrypted workspaces work the same as plain ones.
- No graph library. The local graph has at most 120 nodes, so plain SVG and a small force simulation in the repo are enough (since 2026-12-21; it was a fixed left, centre, right layout before).

## Consolidation first

- `LinksWidget` in `clients/app/src/screens/widgets.tsx:194-212` lists "Links out" and "Linked from". The graph widget replaces it under the same `kind: "links"`, so saved layouts keep working. The list stays as the graph's narrow-tile form (see Tile sizes), so nothing is lost.
- `Store.backlinksOf` (`clients/app/src/store.ts:1975`) scans every page on each call. Two steps out would call it once per neighbour. Add one memoised adjacency index to the store and make `backlinksOf` read from it, so the Links list, the note's "Linked from" section (`screens/pages.tsx:719`) and the graph share one source.

## Data

One function, `graphAround(store, pageId, depth): { nodes, edges }`, in a new `clients/app/src/link_graph.ts`.

- Note to note: wikilinks, from `store.linksOf` and `store.linkResolver()`. A name with no matching note becomes a "missing" node. Clicking it creates the note, as the Links widget does now (`nav.newPage`).
- Note to task, event or record: core references (`clients/app/src/links.ts`, `parseCoreRef`) and extension record references (`clients/app/src/references.ts`). They are drawn as leaf nodes with their kind's icon. They are not followed further out.
- Encrypted events and records: their outgoing links come from `clients/app/src/link_index.ts`, which already opens only changed rows on the device. The index is in memory only, so the first look at a note's links in a session builds it. The graph reads the index; it never opens rows itself.
- Left out: archived notes, conflict copies, templates. Daily notes are included at one step and folded into one "N daily notes" node at two steps.
- Tags are nodes only with the "Tags" filter on (since 2026-12-21; off by default).
- Cap: at most 40 nodes. Past that, the outer ring is folded into a "+N more" node that opens a list.

## Phases

### Phase 1: adjacency index and `graphAround` (no UI)

- Files: `clients/app/src/link_graph.ts` (new), `clients/app/src/store.ts` (index, `backlinksOf` reads from it).
- Steps: build `Map<pageId, { out: Set, in: Set }>` lazily. Invalidate it on page create, update, archive and rename, in the places that already invalidate `linkNames`. Write `graphAround` with the rules in Data.
- Done when `pnpm test` passes, and an index built from a workspace of 5,000 generated notes answers `graphAround(depth 2)` in under 5 ms (time it in a test with `performance.now()`, not a benchmark file).
- Can run alongside phase 2.

### Phase 2: layout

- Files: `clients/app/src/link_graph.ts`.
- Steps: a pure `layoutLocal(graph, width, height)`. The centre node goes in the middle, links out go on an arc to the right, links in on an arc to the left, and second-step nodes go on an outer arc beside their first-step parent. A note that both links and is linked goes on the right, with a double arrow. Labels sit outside the arc and are cut with an ellipsis to fit the tile.
- Done when the layout tests pass: no two nodes overlap for 1 to 40 nodes at 280×300 and at 600×500.
- Can run alongside phase 1 against a fixed graph.

### Phase 3: widget

- Files: `clients/app/src/screens/widgets.tsx` (replace `LinksWidget`), `clients/app/src/screens/link_graph_widget.tsx` (new), `clients/app/src/styles/app.css`.
- Steps: draw SVG from `layoutLocal`. Add the "1 step / 2 steps" switch (saved per pane in the widget's settings, like other widget options) and the "6 out · 4 in" count. Click opens a note; Ctrl or Cmd+click opens it in a new tab; drag starts the same `draggable({ type: "page" })` as the list. Colours come only from theme tokens (`--accent`, `--ink-2`, `--line-strong`), so all themes work.
- Done when it is checked by eye: run the web app, open a note with links, add the widget to a pane, and screenshot it at a wide and a narrow tile (`firefox --headless --screenshot`) in the light and Midnight themes.
- Depends on phases 1 and 2.

### Phase 4: phone sheet and palette

- Files: `clients/app/src/screens/pages.tsx` (note menu entry "Graph"), the palette command list.
- Steps: below 600px the note menu's "Graph" opens the widget in a bottom sheet, with the links-out arc on top and the links-in arc below. Add a palette command "Show graph for this note".
- Done when a screenshot at 390px matches mockup frame "B at 390px".

### Phase 5: Graph screen for the whole workspace (only if the owner picks A as well)

- Files: new screen and route, a sidebar link hidden by default (like Inbox, Focus and Search).
- Layout: a force layout run in a Web Worker so the UI does not freeze. Write a plain one (repulsion plus springs, Barnes-Hut once past 500 nodes) or add `d3-force` (about 30 KB, no other dependencies). Choose `d3-force` only if the plain one cannot settle 2,000 nodes in under 2 s.
- Filters as in mockup frame A: daily notes, tags as nodes, notes with no links, colour by tag.
- Not estimated in detail until picked.

## Tile sizes

Widgets adapt to their tile (`useTileSize` in `clients/app/src/ui/responsive.ts`).

- Narrow (under about 260px wide): the list from today's Links widget, with the counts.
- Medium: the graph at one step, with the depth switch hidden.
- Wide or tall: the graph with the depth switch.

## Keyboard and screen readers

- The graph is a group named "Link graph of <note>: <counts>"; the SVG of edges is hidden from screen readers, since the nodes are focusable links with names. A visually hidden list of the drawn nodes, grouped "This note", "Links to this note" and "Linked from this note" with the second step under its own heading, comes after them and shows while a link in it has focus.
- Each node is focusable (`tabindex` on one node at a time, roving). Arrow keys move to the nearest node in that direction, Enter opens it, and Escape returns focus to the note.
- The focused node gets the theme's focus ring.

## Tests

Run `/test-audit` before writing any test.

- Add: `test/link_graph.test.ts`, covering `graphAround` (missing notes, aliases, archived notes left out, the 40-node cap, daily-note folding, an encrypted record's links taken from the index) and `layoutLocal` (no overlaps at the two sizes).
- Change: the Links widget test in `test/pages.test.tsx` or `test/workspace.test.js`, wherever "Links out" is asserted. It moves to the narrow-tile form.
- Delete: any test that asserts the Links widget's exact markup and stops making sense once the list is only the narrow form.

## Edge cases

- **No links:** "No links yet. Type [[ in the note to link one."
- **Very long titles:** cut with an ellipsis; the full title is in the node's `title` and the hidden list.
- **Self-links and links repeated in one note:** drawn once.
- **A note with 200 backlinks** (a daily-notes index): the cap folds them into "+N more".
- **Offline:** works, since it reads only local data.
- **Encrypted workspace, key not on this device:** the note cannot be opened, so the widget shows the existing "No note open" state.
- **Undo:** not needed, because the widget never writes. Creating a missing note uses the existing create path and its undo.
- **Changes from another device:** the index is invalidated by the same change-feed updates that refresh `linkNames`, so the graph redraws.

## Orchestration

- Agent 1: phase 1. Owns `store.ts` (index section only) and `link_graph.ts` (`graphAround`).
- Agent 2: phase 2. Owns the `layoutLocal` section of `link_graph.ts`; starts from a fixed graph and merges after agent 1.
- Agent 3: phases 3 and 4, after 1 and 2 merge. Owns `widgets.tsx`, `link_graph_widget.tsx`, `pages.tsx` (menu entry) and `app.css`.
- Merge order: 1, 2, 3+4. Pre-merge checks as in `docs/rewrite` (pnpm tests for the client; no Rust changes).

## Estimate

| Phase | Hours |
|---|---|
| 1. Index and `graphAround` | 3 |
| 2. Layout | 3 |
| 3. Widget | 4 |
| 4. Phone sheet and palette | 2 |
| 5. Workspace graph (only if picked) | 10–14 |

Phases 1 to 4: about 12 hours.

## Out of scope

- Option C's "also linked alongside it" list (notes that link to the same notes). Worth a separate small feature if the owner wants it.
- Tags as nodes in the local graph.
- Canvas, Excalidraw, Dataview and Templater stay out of scope for the reasons in STATUS.md.
