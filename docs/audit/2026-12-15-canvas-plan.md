# Canvas plan

Status: plan only, nothing built. Written 2026-12-15 against main `dc2c6480`.
No mockup yet. The open decisions at the end each have a recommended option, and the phases build those options.

## Goal

A note can be a canvas: an unbounded surface where the owner places notes, tasks, events, people and other records as cards, writes text cards, connects cards with arrows, and draws with a pen. It is stored as a JSON Canvas file, so the workspace folder holds `<Title>.canvas` next to the `.md` notes and Obsidian opens it. Ctrl+J on a card asks the AI about it, and an AI answer can be dragged onto the canvas as a card. It works the same in an end-to-end encrypted workspace, and on Android with a finger or a stylus.

## Decisions already made that this plan follows

- Desktop and web client is Tauri 2 + Solid at `clients/app`. No React in the app today (`clients/app/package.json`).
- Startup budget: 650 kB gzip for what `index.html` loads (`clients/app/script/bundle-size.mjs`, 621 kB on 2026-12-14). The canvas must load with `import()` on first open, like `routines` in `clients/app/src/screens/routes.ts` and `RichEditor` in `screens/pages.tsx:89`.
- Workspace folder files are Obsidian-compatible (memory: product rename, workspace-not-vault). Call it the workspace folder in UI copy, never "vault".
- AI results live in existing screens with quiet entry points; no separate AI pages (ai-enhances-existing-ui). Ctrl+J on a record opens the anchored thread card (point-at-anything plan, `clients/app/src/point_context.ts`).
- Graph view is the local Links widget (option B), not a whole-workspace graph screen. The canvas does not replace it.
- Zero users: no migration or compatibility work for old data.
- Visual hierarchy rule: one focal point, one filled button per area, status in the periphery.

## Research summary (with sources)

### File format: JSON Canvas 1.0

- Spec: https://jsoncanvas.org/spec/1.0/ . MIT licence: https://github.com/obsidianmd/jsoncanvas .
- Top level: optional `nodes` and `edges` arrays. Nodes are in z order (first is at the bottom).
- Every node: `id`, `type` (`text`, `file`, `link`, `group`), integer `x`, `y`, `width`, `height`, optional `color` (hex, or preset `"1"`–`"6"`: red, orange, yellow, green, cyan, purple; the app picks the shades).
- `text` node: `text` (Markdown). `file` node: `file` (path), optional `subpath` starting with `#`. `link` node: `url`. `group` node: optional `label`, `background`, `backgroundStyle` (`cover`, `ratio`, `repeat`).
- Edge: `id`, `fromNode`, `toNode`, optional `fromSide`/`toSide` (`top`, `right`, `bottom`, `left`), `fromEnd` (default `none`), `toEnd` (default `arrow`), `color`, `label`.
- The spec says nothing about extra fields. Whether Obsidian keeps unknown fields on save is not verified (phase 0 checks it).

### Rendering library

| Option | Licence | Size (gzip) | Fit |
| --- | --- | --- | --- |
| tldraw 5.7 | tldraw licence, source-available, not open source. In production (HTTPS, non-loopback host, `NODE_ENV=production`) it needs a licence key; without one it "logs errors to the console and, after five seconds, stops rendering the editor". Hobby licences are discretionary and keep the "made with tldraw" watermark; trial and commercial remove it. | 571 kB (bundlephobia) plus React | Rejected: a self-hostable app cannot depend on a vendor key, and the chunk is nearly the whole startup budget. |
| Excalidraw 0.18.1 | MIT | 353 kB plus React and ReactDOM | Its own element model (hand-drawn shapes on a 2D canvas), not cards that hold live notes and records. We would map our records into its scene and back. Too heavy for the fit. |
| xyflow | MIT | n/a | React, Svelte and Vue only; no Solid or plain-JS package (https://github.com/xyflow/xyflow). Node-graph editor, no pen. |
| Konva 10.14 | MIT | 57 kB | 2D canvas scene graph. Text editing, IME, selection, links and our ProseMirror cards cannot live inside a canvas; they would be DOM overlays anyway. |
| PixiJS 8 | MIT | not measured (bundlephobia rate-limited; phase 0 measures it) | WebGL/WebGPU renderer (https://pixijs.com/8.x/guides/getting-started/intro). Fastest at thousands of sprites, same text problem as Konva, plus a GPU context on Android. |
| Plain DOM + CSS transforms + SVG ink | ours | ~0 kB plus perfect-freehand 2 kB | Cards are ordinary Solid components, so note previews, record cards, the rich editor, drag and drop (`dnd.ts`), `data-ref` for Ctrl+J, focus, screen readers and text selection all work as elsewhere. Costs: we write pan/zoom, selection, culling and edge routing ourselves. |

Recommendation: **plain DOM + CSS transforms, SVG for edges and ink**. tldraw draws its shapes as DOM too; the card-heavy use here favours DOM. A 2D canvas layer is added only for far-out zoom (level of detail below).

### Pen

- Pointer Events give `pointerType` (`pen`, `touch`, `mouse`) and `pressure` 0–1. Hardware without pressure reports 0.5 while pressed (MDN, `PointerEvent.pressure`, Baseline since 2020).
- `getCoalescedEvents()` returns the moves the browser merged into one `pointermove`; secure context only, "limited availability" (MDN). Chromium (Android WebView, Windows WebView2) has it; feature-detect for WebKitGTK and WKWebView and fall back to the event itself.
- perfect-freehand 1.2.3 (MIT, 2 kB gzip, https://github.com/steveruizok/perfect-freehand): `getStroke(points, { size, thinning, smoothing, streamline, simulatePressure, last })` returns an outline polygon; `getSvgPathFromStroke` turns it into `<path d>`. Use `simulatePressure: false` for `pen`, true for mouse and touch.
- Palm rejection: once a `pen` pointer is seen on the canvas, touch pointers stop drawing (they pan and pinch instead) until the canvas closes. A setting is not needed for V1.
- Export: SVG is the stroke paths in canvas coordinates; PNG is that SVG drawn to an offscreen canvas.

### Performance

- Viewport culling: render only nodes whose box intersects the viewport plus one screen of margin; an R-tree is not needed under a few thousand nodes (linear scan per frame is under 1 ms at 2,000 boxes).
- Level of detail by zoom: at ≥ 0.5 full cards; 0.2–0.5 title-only cards (no editors, no images); < 0.2 every card is a coloured rectangle drawn in one 2D canvas layer, DOM cards removed.
- DOM threshold: plan for 500 visible full cards at 60 fps on desktop and 150 on a mid-range Android phone; phase 0 measures this with a generated 2,000-node canvas, and level of detail starts earlier on phones if the numbers say so.
- Pan and zoom change one `transform: translate() scale()` on the surface element; cards never re-render on pan. Ink layers re-render only when strokes change.
- Android WebView: `touch-action: none` on the surface; two-pointer pinch and pan handled in our code (the page itself must not zoom). Tauri Android uses the system Chromium WebView.

#### Phase 0 measurements (2026-12-15)

Setup: a throwaway page with 2,000 cards (240×160, title, checkbox and two lines of text) on a 50×40 grid, 1,000 SVG edges, one `transform` on the surface, culling on every 10th frame, 120 frames of panning per row. "Work" is the script time in a frame. "Frame" is the time between `requestAnimationFrame` calls, so 16.7 ms is 60 fps. Scripts and raw numbers are in the subagent scratchpad and were not committed.

- Chromium 149 headless renders in software: the WebGL renderer reads `SwiftShader`. GPU rasterising on a real desktop will be faster than these numbers.
- Firefox 151 headless used the Radeon GPU but ignored `--window-size` (1366×682). Even 117 cards took 46 ms a frame, so its numbers show paint cost under headless and say little about real Firefox.
- No Android device was available, so the Android numbers are unchecked. Chromium with a 4× CPU slowdown stands in for a mid-range phone.

Frame time p50 / p95 in ms, panning, culling margin 0 (cards in the DOM ≈ cards in view):

| Cards in DOM | Zoom | Chromium full | Chromium title-only | Chromium 4× full | Chromium 4× title-only | Firefox full | Firefox title-only |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 120 | 0.48 | 16.9 / 23.2 | – | 16.7 / 26.6 | – | 46 / 81 | – |
| 304 | 0.29 | 26.9 / 46.9 | 21.2 / 65.8 | 16.8 / 40.1 | 16.7 / 35.8 | 81 / 125 | 48 / 62 |
| 418 | 0.24 | 22.9 / 48.5 | 24.1 / 50.5 | 20.1 / 50.4 | 20.6 / 50.0 | 81 / 116 | 56 / 74 |
| 572 | 0.21 | 22.2 / 41.4 | 21.3 / 42.5 | 32.5 / 83.0 | 30.4 / 70.5 | 86 / 162 | 45 / 58 |
| 725 | 0.18 | 23.6 / 42.5 | 22.5 / 38.3 | 44.7 / 109.5 | 47.7 / 113.1 | 89 / 141 | 49 / 108 |
| 2,000 boxes in one 2D canvas | 0.10 | 16.7 / 16.8 | | 16.6 / 19.5 | | 17 / 19 | |

- Script work stays under 1 ms at p50 and under 24 ms at p95 in every row. The cost is style, layout and paint of the cards, not culling: a linear scan over 2,000 boxes is well under 1 ms.
- Culling margin: a margin of one screen put 700 cards in the DOM for 120 in view, and pushed 500 in view to the 2,000 card limit (frame p50 28–34 ms against 20–22 ms with a quarter-screen margin). Use a quarter-screen margin.
- Title-only cards save little in Chromium and about half the frame time in Firefox.
- The single 2D canvas of rectangles holds 60 fps for all 2,000 cards on every browser tested, with 0.5–3 ms of work a frame.

Thresholds for phase 3:

- Full cards at zoom ≥ 0.5, title-only from 0.2 to 0.5, and the 2D canvas of rectangles below 0.2, as planned.
- Zoom alone does not bound the card count, since small or stacked cards put many in view at any zoom. Add a cap on the cards in the DOM: past 300 on desktop or 150 on a phone, the next level down is used. 500 full cards at 60 fps on desktop, as planned above, did not hold here: the 4× slowed run held 60 fps up to about 300 and dropped to 30 fps at 572.
- Cull with a margin of a quarter screen on each side.

Lazy chunk sizes (vite 6 build, gzip -9):

- perfect-freehand 1.2.3: 2.0 kB.
- PixiJS 8.23.0 drawing rectangles with `Application` and `Graphics`: 130 kB for the WebGL path (the main chunk is 76 kB), and 163 kB for every chunk including WebGPU. The 2D canvas above does the far zoom level for 0 kB, so PixiJS is not needed.

Obsidian keeps unknown fields. This was read from the minified `app.js` of Obsidian 1.15.1 (the release asar), not tested in the app:

- The canvas saves `{...this.data, nodes, edges}`, so top-level keys it does not know are kept.
- Each node and edge keeps the fields it does not know in `unknownData` and spreads them back in `getData()`. Every node type's `getData` spreads the base one.
- It writes the file with its own serialiser: tab indents, no space after a colon, and an object or array that holds only plain values on one line. `serializeCanvas` in phase 2 writes the same text.
- `importData` skips a node whose type is not `text`, `file`, `link` or `group` (`else continue`), and drops edges to missing nodes. So Obsidian deletes an unknown node type, and the edges to it, on its next save.

Ink decision: option A stands. Strokes go in the top-level `x_aquamarine_ink` array, which Obsidian keeps. A custom node type would be deleted by Obsidian.

### Sync and concurrent edits

- Note bodies sync through the outbox, and a body edit that meets a newer server version makes a conflict copy on the device (`clients/app/src/store.ts:2640`, `settleConflict`; `docs/behaviour/notes/conflict-copies.md`). A conflict copy of a canvas would be useless, so canvases merge instead: a three-way merge by node and edge id of base (what this device last read), mine and theirs. Because it runs on the device, it works for sealed pages, where the server cannot read the body.
- Merge rules: a node changed on one side takes that side; changed on both sides, each field takes the later write, except `text`, which keeps mine and adds theirs as a new text card beside it when both changed; a node deleted on one side and edited on the other is kept; an edge whose end node is gone is dropped; z order follows theirs, with my new nodes on top.
- Writes: a drag or resize saves once on pointerup; text saves on the editor's usual debounce; ink saves when a stroke ends. Changes from other devices arrive through the existing change feed (30 s), and the open canvas applies them with the same merge.

### AI

- Ctrl+J: cards carry `data-ref` (records) or the note's ref, so `recordAt`/`contextAt` in `point_context.ts` already point at them. A text card or ink group points as "canvas text" with its first 200 characters.
- Drag source: the answer card in `screens/ai_bar.tsx` (`Answer`, line 502) gets a drag handle using `draggable()` from `dnd.ts` with a new payload `{ type: "answer"; run_id; block }`. `records` blocks (`AiBlock` in `types.ts:886`) already list records; each item becomes draggable as its record, so dropping makes record cards, not text.
- Dropping text: a text card holding the answer's Markdown, with the question as its first line in bold. Date display goes through the same `proseDates` pass as the AI bar.
- Ctrl+J on an empty spot of the canvas opens the thread card anchored at that point; "Place on canvas" in the answer's actions drops it there.

### Links

- Notes link to other notes through `[[links]]` and Markdown links, and the server keeps `page_links` for plain pages (`refresh_links`, `crates/aquamarine-server/src/routes/pages.rs:846`); sealed pages resolve links on the device.
- Recommendation: a canvas counts as linking every note and record it shows as a card (file nodes and links inside text cards), so the canvas appears in those notes' backlinks and the Links widget. Edges between cards stay canvas-only; they do not write `[[links]]` into the notes at either end. This matches how Obsidian treats a canvas as a file that embeds others without changing them.

## Data model

A canvas is a page with `kind = "canvas"`. Its `body` is the JSON Canvas text. That reuses everything pages already have: the page tree, sync and the outbox, sealing with the pages key, versions (`PageVersion`), trash and restore, search, publishing (later) and the workspace folder mirror.

Card mapping:

| Card | JSON Canvas node |
| --- | --- |
| Note | `file` node, `file` = the note's workspace-folder path (`pagePath` in `clients/app/src/vault.ts:117`), `subpath` for a heading |
| Image or PDF attachment | `file` node with the attachment's path |
| Task, event, project, routine | `text` node whose text is one reference link, `[Title](aquamarine:aquamarine/task-<id>)` (`coreRef` in `clients/app/src/links.ts:21`). Obsidian shows the title as a link; Aquamarine draws the live card (checkbox, time). |
| Person or other extension record | `text` node with `referenceMarkdown(...)` from `clients/app/src/references.ts:32`, e.g. `[@Anna](aquamarine:people/<id>)` |
| Free text | `text` node |
| Web link | `link` node |
| Group | `group` node |
| Ink | see the ink decision below; recommended: a top-level `x_aquamarine_ink` array, mirrored to a `<Title>.ink.svg` file node for Obsidian |

Renaming a note rewrites `file` paths in canvases on the device (the rename path in `wikilink_rename` already rewrites links in bodies; add canvas bodies).

Privacy: a sealed canvas is sealed like any page body; its links are resolved on the device, and the server sees no node text, positions or ink. Add one row to `docs/privacy-model.md` section 1.1: Page `body` for `kind = "canvas"` is sealed as for any page.

## Consolidation first

- The Links widget's record-card drawing (`screens/link_graph_widget.tsx`, node kinds in `link_graph.ts:11`) and the reference chips in notes draw the same record in two ways. Pull a shared `RecordCard` (icon, title, state, opens with `openRecord`) into `clients/app/src/ui/record_card.tsx` before the canvas uses it a third time.
- Ref parsing: `links.ts` (`coreRef`, `parseCoreRef`) and `references.ts` (`parseReference`) both parse `aquamarine:` hrefs. The canvas parser calls one helper, `parseAnyRef(href)`, added to `links.ts`, and the two callers move to it.

## Phases

Branch: `feat/canvas` off main. Each agent works on its own branch off `feat/canvas` in its own worktree (`git worktree add ../aquamarine-canvas-<phase>`) and merges back into `feat/canvas`. Merging `feat/canvas` to main waits for the owner.

Every client phase runs, one file at a time under the RAM rules: `pnpm build:wasm`, `pnpm check`, `pnpm lint`, the affected `vitest` files, and `pnpm exec vite build && node script/bundle-size.mjs` (startup must stay under 650 kB with the canvas chunk outside it). Every server phase runs `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test -p aquamarine-server --lib`, and the contract groups it touches. These are the CI steps in `.github/workflows/ci.yml`. Each phase's agent runs `test-audit` before writing tests, and updates `docs/behaviour/` for what it changes.

### Phase 0: measurements (1.5 h, alone, no merge)

- Generate a 2,000-node canvas fixture; build a throwaway DOM surface with culling and measure frame time at 100, 500 and 2,000 visible cards in Chrome and Firefox headless, and on the owner's Android device if available (else note it unchecked).
- Measure the gzip size of PixiJS 8 and of perfect-freehand in a lazy chunk with `vite build`.
- Check whether Obsidian keeps an unknown top-level key and an unknown node field in a `.canvas` after moving a node (Obsidian's open-source JSON Canvas readers, or the owner checks once on their machine).
- Output: numbers appended to this plan's "Performance" section; the LOD thresholds and the ink decision confirmed or changed.

### Phase 1: server (3 h, alongside phase 2)

Files: `crates/aquamarine-server/src/routes/pages.rs` (`KINDS` at line 83, `refresh_links` at 846, search text), `crates/aquamarine-server/src/routes/pages/vault.rs`, `crates/aquamarine-server/src/routes/export.rs`, `crates/aquamarine-server/src/routes/ai/` note tools, `crates/aquamarine-contract/tests/cases/`.

1. Add `"canvas"` to `KINDS`. A canvas has no children and cannot be a folder's section.
2. Refuse a plain canvas body that is not valid JSON Canvas (unknown node types, missing ids, duplicate ids, edges to missing nodes) with 422 and the first problem. Limits: 5,000 nodes, 10,000 edges, 2 MB body.
3. `refresh_links` for a plain canvas: links from `file` nodes (path to page) and from Markdown links in `text` nodes; none from edges.
4. Search text: the text of text nodes, group labels and edge labels.
5. Export and server vault export: write `<path>.canvas` instead of `.md`, with `file` paths matching the exported notes.
6. AI tools: `notes_get` on a canvas returns its cards as a list (kind, title or text, position) instead of raw JSON; `notes_update` refuses a canvas body (the model does not move cards in V1).
7. Contract cases: create, update, link refresh, export path, refusal table (variant table of malformed bodies).

### Phase 2: client model (4 h, alongside phase 1)

Files: new `clients/app/src/canvas/model.ts`, `clients/app/src/canvas/merge.ts`, `clients/app/src/store.ts` (`settleConflict`), `clients/app/src/vault.ts`, `clients/app/src/wikilink_rename.ts`, `clients/app/src/links.ts`, tests `test/canvas_model.test.ts`, `test/canvas_merge.test.ts`.

1. Parse and serialize JSON Canvas with the same validation as the server; keep unknown fields as they were.
2. `merge(base, mine, theirs)` with the rules above; `settleConflict` calls it for `kind === "canvas"` and sends the merged body instead of making a copy.
3. Workspace folder: `pagePath` gives `.canvas` for canvases; reading a `.canvas` file from the folder imports or updates the canvas page (today only `.md` is read, `vault.ts:1667`).
4. Rename: a note rename rewrites `file` paths in canvas bodies.
5. `parseAnyRef` consolidation (see above).
6. Device-side links for sealed canvases, as for sealed notes.

### Phase 3: surface (6 h, after phase 2 merges)

Files: new `clients/app/src/canvas/surface.tsx`, `clients/app/src/canvas/viewport.ts`, `clients/app/src/canvas/edges.tsx`, `clients/app/src/screens/pages.tsx` (open a canvas page with `lazy(() => import("../canvas/surface"))`), `clients/app/src/styles/canvas.css`, `docs/behaviour/notes/canvas.md`.

1. Pan (drag on empty space, two fingers, Space+drag, wheel), zoom (Ctrl+wheel, pinch, `+`/`-`, `0` fits all), limits 0.05–4.
2. Culling and the three levels of detail from the research section, thresholds from phase 0.
3. Select (click, Shift+click, marquee), move, resize, delete with Undo toast (deletes always offer Undo), duplicate (Ctrl+D), z order.
4. Edges: drag from a card's side handle to another card; straight or one-bend lines in SVG; label on double-click.
5. Groups: draw around cards; moving a group moves what is inside it.
6. Keyboard: Tab moves between cards in reading order, arrows move the selection by 8 px (Shift 64), Enter opens a card, Escape clears.
7. New canvas: "New canvas" next to "New note" in the Notes tree's add menu.

Check: screenshot at 1440×900 and 390×844 of a fixture canvas with 12 cards, 6 edges and a group, light and dark; frame time at 500 cards within phase 0's number.

### Phase 4: cards (5 h, after phase 3)

Files: `clients/app/src/canvas/cards/*.tsx`, `clients/app/src/ui/record_card.tsx` (consolidation), `clients/app/src/screens/link_graph_widget.tsx`, `clients/app/src/dnd.ts` (canvas drop target).

1. Note card: title and the rendered first screen of the note; double-click opens the note in a pane; resizing shows more.
2. Record cards from `RecordCard`: a task's checkbox works on the card; an event shows its time; a person shows the photo.
3. Text card: rich editor in place (the lazy `RichEditor`), Markdown stored.
4. Drop onto the canvas from the page tree, task lists, calendar, People and note blocks (all existing `dnd.ts` payloads: `page`, `task`, `event`, `project`, `routine`, `block`); paste a URL makes a link card; paste an image uploads an attachment and makes a file card.
5. Every card carries `data-ref` so Ctrl+J points at it.
6. A card whose note or record is gone shows the missing style (dashed, `ink-3`) as missing links do.

### Phase 5: pen (4 h, after phase 3, alongside phase 4)

Files: `clients/app/src/canvas/ink.ts`, `clients/app/src/canvas/ink_layer.tsx`, `package.json` (perfect-freehand).

1. Pen tool (P), eraser (E, removes whole strokes), three sizes, the six preset colours.
2. Pointer capture, coalesced events when present, pressure for `pen`, simulated pressure otherwise.
3. Palm rejection as above.
4. Strokes stored as the ink decision says; points rounded to 0.5 px, at most 2,000 points per stroke (simplify longer ones).
5. Export the selection or the whole canvas as SVG or PNG from the canvas menu.

### Phase 6: AI (3 h, after phase 4)

Files: `clients/app/src/screens/ai_bar.tsx`, `clients/app/src/dnd.ts` (`answer` payload), `clients/app/src/point_context.ts` (canvas text and empty-spot context), `clients/app/src/canvas/surface.tsx`.

1. Drag handle on answers; `records` items draggable as their records.
2. Ctrl+J on an empty spot anchors the thread there; "Place on canvas" action.
3. A canvas's cards are sent as context when Ctrl+J is pressed with several cards selected (titles and text only, same consent rules as point-at-anything for sealed records).

### Phase 7: phone and Android polish (3 h, after phases 4 and 5)

1. Phone layout: toolbar at the bottom, cards add from a sheet, long-press to select, no hover handles. One finger pans and two fingers pinch, as in the surface and most canvas apps; fingers never draw, so one-finger pan conflicts with nothing. A list button shows the cards as a list for reading and editing text.
2. Android stylus test on device by the owner (agents cannot use the device).
3. Screenshots at 390×844 of the fixture canvas, light and dark.

## Orchestration

| Agent | Phases | Owns |
| --- | --- | --- |
| Server agent | 1 | `crates/aquamarine-server/src/routes/pages*`, export, AI note tools, contract cases |
| Client model agent | 0, then 2 | `clients/app/src/canvas/model.ts`, `merge.ts`, `store.ts` (settleConflict only), `vault.ts`, `wikilink_rename.ts`, `links.ts` |
| Client surface agent | 3, then 4 | `clients/app/src/canvas/` except `ink*`, `ui/record_card.tsx`, `screens/pages.tsx` |
| Pen agent | 5 | `clients/app/src/canvas/ink*` |
| AI agent | 6, then 7 | `ai_bar.tsx`, `point_context.ts`, `dnd.ts` |

Merge order into `feat/canvas`: 1 and 2 (any order), 3, 4 and 5 (any order), 6, 7. RAM rule: at most one client build agent and one server build agent at a time, so phases 4 and 5 take turns at checks.

## Tests

- New: `test/canvas_model.test.ts` (parse/serialize round trip, unknown fields kept, a variant table of malformed files), `test/canvas_merge.test.ts` (variant table: move vs move, move vs delete, text vs text, edge to deleted node, both add), `test/canvas_surface.test.tsx` (culling picks, keyboard moves, Undo after delete), `test/canvas_ink.test.ts` (palm rejection, point simplification).
- Rewrite: `test/store.test.js` conflict tests gain a canvas case (merge, no copy); `test/vault*.test.*` gains `.canvas` paths; `wikilink_rename` tests gain canvas bodies.
- Server: unit tests for the canvas validator; contract cases in phase 1.
- Each new test must fail without its change.

## Edge cases

- Empty canvas: a centred line "Drag notes or records here, or double-click to write." with the Add button.
- Very long text in a card: card keeps its size and scrolls inside when focused; at low zoom only the first line shows.
- 5,000 nodes: refused by the server with the limit; the device shows the error and keeps the local copy.
- Offline: edits queue in the outbox as for notes; merge on reconnect.
- Sealed workspace: no server parsing; links resolved on device; AI consent as for notes.
- A note card's note is sealed and the device lacks the key: card shows "Encrypted note" without title.
- Mobile: no hover-only controls; pinch never zooms the page.
- Undo: Ctrl+Z covers moves, resizes, edits, deletes and strokes within the session.
- Obsidian-edited `.canvas` read back from the workspace folder: unknown fields kept, unknown node types drawn as a plain box with their type.

## Out of scope for V1

- Real-time multi-cursor collaboration.
- AI that rearranges or lays out the canvas itself.
- Publishing a canvas as a public page.
- Shape tools (rectangles, arrows not attached to cards), handwriting recognition.
- Tasks or events created by drawing.

## Open decisions for the owner

1. **Rendering**: A) plain DOM + SVG (recommended: Solid-native, cards reuse the app's components, ~2 kB); B) Excalidraw (MIT, 353 kB + React, its own element model); C) tldraw (rejected: needs a vendor licence key in production or stops rendering after 5 s).
2. **Where a canvas lives**: A) a note kind in the Notes tree, stored as a page (recommended: sync, sealing, history, trash for free); B) a separate Canvases section with its own table.
3. **Ink storage**: A) a top-level `x_aquamarine_ink` array in the canvas file, mirrored to an `.ink.svg` file card for Obsidian (recommended: one record syncs and merges per stroke); B) every drawing is an SVG attachment shown as a file card (more portable, but each edit re-uploads a file).
4. **Links**: A) cards count as links, so the canvas shows in backlinks; edges stay canvas-only (recommended); B) edges also write `[[links]]` into the notes they join; C) canvases never count as links.
5. **Concurrent edits**: A) three-way merge by card on the device (recommended); B) conflict copy as for notes.

## Performance pass 2 (fix/canvas-perf-2, measured after A's culling)

Shipped: the zoom settle only (`surface.tsx`, about 18 lines). While a zoom moves, the detail level and `--canvas-zoom` keep their last settled values. Detail is added once the zoom has been still for 150 ms, and is removed at once when zooming out. This follows Excalidraw, which keeps its cached render during a wheel zoom and redraws on a debounce.

### What was tried

- `contain: layout paint style` on cards and `contain: layout style` on `.canvas-world`. The world cannot take paint containment because its box is 0 by 0.
- `will-change: transform` on the world, only while the view moves.
- The zoom settle described above.
- A cached root rect, so that pointer moves and wheel turns read no layout.
- Batching the edge and ink SVG updates was not built. Both layers already write only the attributes that changed, and they sit inside the transformed world.

### Sources read

- tldraw: keeps every shape mounted, hides culled shapes with `display: none` from one reactor, and sets the camera transform directly. A's culling already does this.
- Excalidraw: separate static and interactive canvases, and `shouldCacheIgnoreZoom` during a wheel zoom. This is the source of the settle.
- xyflow: `onlyRenderVisibleElements` unmounts nodes. It is off by default, and A's culling covers it.
- Logseq 0.10.9 (`LogseqPortalShape.tsx`, its tldraw fork): it has no zoom-based detail levels. It sets `textRendering: optimizeSpeed` below 50% zoom and `pointer-events: none` on card contents while panning. The first is already covered by the title and rect levels. The second would break wheel pans that start over a card. Current Logseq master has removed the fork.

### Method

The probe was D's `pan.mjs` on a seeded canvas at 1440 by 900. The canvas has 200 cards, 3 groups, 150 edges and 300 ink strokes. Five builds ran round-robin for 3 rounds (base, full, nosettle, nowc, norect, then again), with at most one other headless browser running, so that machine load hit every variant equally. Base is main at 1ec0b35d. full has all four changes, and each of the other three drops one change from full. Each cell lists the 3 runs in ms, with the median in bold.

An earlier round showed a false 2× pan win. The probe's zoom-in step waited 50 ms, so with the settle the view ended at a different zoom and fewer cards were on screen. The step now waits 250 ms, and every run below ends at the same transform with the same number of visible cards.

### Back-and-forth pan

| Build | Style recalc | Long tasks | Total task time |
|---|---|---|---|
| base | 207, 147, 153 (**153**) | 160, 52, 112 (**112**) | 885, 727, 684 (**727**) |
| full | 143, 164, 161 (**161**) | 54, 70, 67 (**67**) | 717, 858, 809 (**809**) |
| nosettle | 160, 164, 149 (**160**) | 53, 63, 53 (**53**) | 850, 793, 776 (**793**) |
| nowc | 193, 144, 162 (**162**) | 86, 50, 64 (**64**) | 756, 601, 661 (**661**) |
| norect | 152, 304, 152 (**152**) | 53, 500, 103 (**103**) | 723, 1311, 777 (**777**) |

The differences are within noise. Total task time and style recalc show no consistent order, and the gap in long tasks is no larger than base's own spread from run to run.

### Zoom out and in (203 card mounts in every build)

| Build | Style recalc | Long tasks | Total task time |
|---|---|---|---|
| base | 708, 537, 517 (**537**) | 1951, 1454, 1229 (**1454**) | 2399, 1932, 1794 (**1932**) |
| full | 297, 389, 310 (**310**) | 1131, 695, 1235 (**1131**) | 1610, 1512, 1827 (**1610**) |
| nosettle | 705, 753, 513 (**705**) | 1304, 2318, 1546 (**1546**) | 1664, 2772, 1936 (**1936**) |
| nowc | 321, 299, 727 (**321**) | 1164, 987, 2207 (**1164**) | 1656, 1576, 2676 (**1656**) |
| norect | 287, 544, 310 (**310**) | 1110, 1132, 1228 (**1132**) | 1632, 1646, 1727 (**1646**) |

Every build with the settle beats base on all three medians: about 42% less style recalc, 22% fewer long-task ms and 17% less total task time. Removing the settle (nosettle) puts the numbers back at base or worse. Removing `will-change` (nowc) or the rect cache (norect) makes no clear difference, and `contain` was neutral in an earlier pan-only round at equal zoom. A build with the settle alone was not run, so the shipped change is credited with the gap between full and nosettle.

### Why only the settle shipped

A's keep-mounted culling took most of the gain: a back-and-forth pan went from 1491 to 196 ms with no mounts. Of the four changes, only the settle pays across 3 runs. The other three add rules that future card styles would have to respect: paint containment clips anything outside a card's 12 px margin. They were dropped because they don't pay. One part of the settled `--canvas-zoom` is visible: during a zoom, group borders keep the thickness of the last settled zoom until the zoom stops.
