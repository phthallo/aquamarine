# Rust and Slint rewrite

> **2026-11-15: Slint client stopped.** The Rust server
> (`crates/aquamarine-server`) stays. The Tauri/SolidJS client in
> `clients/app` stays as the client: one Vite build serves the desktop app
> and the web app at `/:account_id/app`, now served by the Rust server and
> its image. The Slint crates and `clients/web` stay in the tree but are not
> built or served. The parity list in `docs/rewrite/parity-gaps.md` is
> obsolete. The client sections below are kept as a record.

Decided 2026-11-11. The SolidJS and Tauri client is replaced by a Slint
client, and the Rails backend by a Rust backend (axum + sqlx). Both share a
Rust crate, `aquamarine-core`. The client goes first, then the backend. The
`/api/v1` contract and the Postgres schema do not change during the rewrite,
so the old and new halves work together at every step.

Goals: lower memory use and a faster UI. The Tauri app measured about 780 MB
RSS including the WebKit processes, but that was a debug build in dev mode;
Phase 0 replaces it with a release-build baseline. Must-haves: iOS and
Android builds, a web build, and accessibility on desktop and mobile. iOS
is deferred until a Mac is available (see Phase 1), so desktop and Android
go first. Android's screen reader support waits for Slint (see Web app). The project is open source
and licensed GPL-3.0-or-later, which also covers Slint's GPLv3 terms.

Prerequisite: `feat/content-collections` lands on main first, including its
remaining title work (scope B) and the uncommitted migration
`db/migrate/20261111210000_queue_rekey_for_plain_page_titles.rb`.

Each step leaves the app working and is one commit on `feat/rust-slint`,
which is started after the prerequisite is on main. Tick a step when it is
merged.

## Web app

The web app at `/:account/app` stays, built from the same Slint code and kit
compiled to wasm. Slint's wasm build draws into a canvas, and Slint's web
platform guide states that screen readers do not work there. The web app
ships without screen reader support and picks it up when the upstream
support lands: AccessKit, which Slint uses for accessibility, lists a web
adapter as planned. Because every kit component already carries an
accessible role and label, nothing in the app changes when it does. The
desktop builds are the accessible ones until then.

Android is in the same position. Slint's Android backend has no
accessibility support (checked on 1.18.1 and master, November 2026), so
TalkBack sees one blank view. The owner decided Android ships without
screen reader support and picks it up when Slint adds it, for example
through AccessKit's Android adapter. See
`docs/rewrite/spikes/accessibility.md`.

Other differences in the browser, each handled in core or the kit rather
than in screens:

- Keys live in IndexedDB as non-extractable WebCrypto keys instead of the
  keyring, and the core crypto runs in wasm.
- No workspace folder, since browsers other than Chromium cannot write to
  a local folder.
- Each screen has a URL, and the back button works.
- Text in the canvas is not found by the browser's find-in-page, so the
  app's own search covers it.
- The wasm download size has its own target in the performance baseline.

## The component kit

The whole rewrite depends on this crate. `aquamarine-kit` holds every UI
element the app or an extension can show: buttons, text fields, selects,
checkboxes, switches, modals, menus, popovers, tooltips, tabs, lists, cards,
tiles, pickers, charts and toasts.

Rules:

- No screen-local components. A screen that needs something new adds it to
  the kit first. A CI check fails any screen that uses raw Slint primitives
  (TouchArea, TextInput, a Rectangle used as a button).
- Wrap Slint's std-widgets where they fit and build only what is missing.
- Styling comes from the theme schema described under Themes below. Screens
  set no styles of their own. The existing presets, schemes and accent, font
  and density preferences (`theme.ts`, `theme_styles.ts`) are ported into
  that schema. Switching theme at runtime restyles everything, extensions
  included.
- Each component handles platform differences itself: touch target size,
  hover, keyboard focus, right-click versus long-press, and safe areas.
  Screens never branch on platform.
- Accessibility is required by the component API. A component cannot be
  built without an accessible role and label. Focus order and keyboard
  handling are built in.
- Every tileable component adapts to its tile size, using responsive helpers
  that live in the kit.
- A keyboard shortcut registry lives in the kit. Key handling is spread
  across about 21 files today, and extensions register shortcuts too.
  Screens and extensions register through the kit, so conflicts are detected
  in one place.

Extensions use the same kit. The extension UI vocabulary maps one to one
onto kit components: an extension's JSON tree such as
`{ "button": { "label": "Save", "variant": "primary" } }` renders the kit's
Button. Extensions get theming, accessibility and mobile support from that.
Extensions choose variants and tokens only, never raw styles, which keeps
them consistent and keeps the sandbox safe. Extensions can add to defined
slots: menu items, palette commands, toolbar actions, dialog bodies,
settings panels, widgets and tiles. The kit's public component list is
versioned with semver and documented in the SDK docs. Changing a component
is an SDK change.

Kit gallery: a binary that renders every component in every variant, state
(default, hover, focus, pressed, disabled, loading, error), theme and size
(phone, tablet, desktop, small tile, large tile). A headless render harness
writes the results to PNGs. They are reviewed by hand and also used as
visual regression tests in CI. The UI/UX checks run on the kit first, so
screens are built from components that already passed.

Slint version: master commit 85791422 (crate version 1.20.0), pinned with
`[patch.crates-io]` git entries in the workspace `Cargo.toml`, and parley
0.12 in the editor. No Slint edition is set yet (no `slint-project.json`
and no edition in the build settings), so language changes tied to an
edition are off and the compiler reports an info about it. The reference PNGs are
rendered with this pin; moving the pin means regenerating them.

The kit's contents come from the Phase 0 duplication inventory. Known so
far:

- 122 raw `<button>` elements in `clients/app/src`, even though `ui/button`
  exists.
- Pickers, menus and charts reimplemented in `extensions/frame.js`.
- The `ext-*` vocabulary in `extensions/ui.js`.
- The existing `src/ui/*` components.

### Themes

Slint has no CSS engine. Styling is set through properties in compiled
`.slint` code. Values held in global singletons can change at runtime, but
there are no selectors, cascade or arbitrary rules. Today's custom CSS
therefore cannot run in Slint.

Today a theme is three layers:

- Colour tokens: `--bg`, `--surface`, `--ink`, `--accent`, `--radius` and
  `--font`.
- Preset CSS in `theme_styles.ts`, which restyles parts that tokens cannot
  reach.
- The user's free-form custom CSS (preferences `custom_css` and
  `custom_css_in_extensions`), which `vault.ts` also writes to the workspace
  folder as `theme.css`.

What the preset CSS in `theme_styles.ts` does:

- Recolours regions by redefining tokens inside them. For example, the
  Spotify preset turns the sidebar black.
- Sets per-component shape and weight, such as pill-shaped buttons and bold
  nav items.
- Adds hover and pressed effects (scale, background change).
- Draws a gradient behind the main area.
- Draws a selected-item indicator bar with a pseudo-element.
- Sets uppercase section headings.
- Adds shadows on cards.

The replacement is a structured theme schema with three levels of tokens:

- Global tokens: colour, type, spacing, radius, motion and density.
- Region tokens: the sidebar, status bar, tabs and main area each take their
  own token overrides.
- Component tokens: each kit component exposes named, typed settings, such
  as button radius and weight, hover effect (from a fixed set), card border
  and shadow, nav indicator style (from a fixed set), heading size and case,
  and main-area background (solid or gradient).

Every preset is ported as a theme file in this schema and checked against a
screenshot of the current preset.

Custom CSS is replaced by a theme editor and an importable theme file in the
same schema. On upgrade, an importer converts the custom CSS token overrides
it can map and shows the person the rules it could not carry over, keeping
their original CSS text so nothing is lost. The workspace folder gets the
theme file instead of `theme.css`. Extensions always follow the theme, so
`custom_css_in_extensions` goes away.

## How the work is run

One main agent coordinates the rewrite and hands steps to subagents. The
main agent does not write most of the code itself: it splits a step into
tasks, briefs a subagent for each, reviews what comes back, and ticks the
step in this file when it is merged.

The main agent runs continuously rather than waiting to be asked. Each time
a subagent reports, it re-plans and issues the next tasks itself:

- A failed check or a review finding becomes a fix task for a subagent.
- Work a subagent uncovers that is not in this plan is added to the right
  phase as a new step, then issued like any other.
- When a step is merged, the next unblocked steps are issued straight away,
  in parallel where they are independent.
- It keeps going until the plan is finished or it reaches a point that
  needs the owner, listed below. It does not stop to ask for permission on
  routine work.

Points where it stops and waits for the owner:

- A file scope for a sweep across many files.
- The test purge's list of tests to cut.
- A Phase 1 spike that fails, since that changes the plan.
- Anything destructive or hard to undo: deleting data, force pushes,
  schema changes, merging to main, removing the Tauri client or Rails.
- A decision the plan does not cover and the code cannot settle.

- Each subagent gets one bounded task: the files in scope, the step in this
  plan it serves, the checks it must pass, and what is out of scope.
- Each subagent works in its own git worktree on its own branch, so agents
  running at the same time do not overwrite each other. Nobody runs
  `git reset --hard` on a shared branch.
- Each subagent reports back in a fixed form: what changed (files and
  commits), which checks it ran with their output, what failed or was
  skipped, and open questions. A step is not done on a subagent's word; the
  main agent reads the diff and reruns the checks before merging.
- Independent tasks run in parallel, for example separate kit components or
  separate spikes. Builds do not: only one heavy build or test run happens
  at a time on the development machine, so subagents queue for it.
- Before any sweep across many files, the main agent states the exact file
  scope to the owner and waits for a yes.
- Documentation prose is written by a Sonnet subagent and reviewed by the
  main agent.
- The main agent posts a progress summary to the owner after each step:
  what is done, what is in progress, what it issued next, and anything
  waiting on a decision. Work continues while the owner reads it.

## Phase 0: Audit, spec and license

No app code changes.

- [x] Add a LICENSE file: GPL-3.0-or-later for the whole repo.
- [x] Performance baseline: build a release Tauri client and measure idle
      RSS (including the WebKit processes), cold start time, typing latency
      in a long note, and scrolling a long task list, plus the Rails
      server's RSS with its job worker. The earlier figure of
      about 780 MB came from a debug build in dev mode, so it is not the
      baseline. Set a target for each measure from the baseline. The targets
      are checked at the end of every later phase, and the rewrite is not
      finished until they are met.
      Result: `docs/rewrite/performance-baseline.md`: 348 MB idle PSS,
      294 ms to window mapped, typing 11 to 19 ms over the native floor,
      Rails 362 MB idle; targets set for each, plus the web download.
- [x] Theme audit: list what the preset CSS in `theme_styles.ts` does beyond
      colour tokens, for every preset, to define the theme schema. The list
      under Themes was taken from the Spotify and Discord presets only.
      Result: `docs/rewrite/theme-audit.md`, with 12 open questions.
- [x] Duplication inventory: sweep `clients/app/src`, `app/` and
      `clients/extension` for duplicated components, helpers, styles and
      patterns. The file scope is confirmed with the owner before any
      subagents run. The output is the kit spec: every distinct component,
      variant and state, plus the extension vocabulary it must cover. Other
      known duplication:
      - Two markdown parsers: `marked` in `src/markdown.ts` for viewing and
        `markdown-it` (via prosemirror-markdown) in
        `src/editor/markdown_doc.ts` for editing.
      - `preference_fields.js` copied byte for byte into `clients/extension`.
      - Crypto implemented three times: Ruby `collection_crypto.rb`,
        TypeScript `collection_crypto.ts`, and Rust in `src-tauri`.
      - API types kept in step by hand between `serializer.rb` and
        `types.ts`.

      The TypeScript itself is not refactored, since it is being replaced.
      Result: `docs/rewrite/kit-spec.md`, with 33 open questions.
- [x] Test purge, before anything is ported. Scope: the Rails suite (`test/`,
      about 5.6k lines) and the vitest suite (`clients/app/test/`). Cut tests
      that are:
      - outdated: they cover removed features or old behaviour;
      - duplicates: the same behaviour proved twice;
      - coupled to internals: they assert private methods, mock call counts
        or exact markup instead of what the user or API sees;
      - no impact: mutation testing shows no code change makes them fail;
      - reliant on test-only seams in production code (remove the seam too).

      Run the `test-audit` and `mutation-testing` skills to classify each
      test as keep, cut or merge, with a one-line reason. The owner approves
      the list before anything is deleted. Cuts land as one commit while the
      Rails suite still runs. Kept tests feed the behaviour spec and are the
      source for the Phase 2 core tests and the Phase 5 contract suite.
      Vitest tests carry over only as behaviour, since their UI code is
      replaced.

      Result: 5 Rails tests and 2 vitest tests cut, 1 Rails test merged into
      another; the ledger, follow-ups and behaviour map are in
      [rewrite/test-purge.md](rewrite/test-purge.md).
- [x] Behaviour spec: run the `product-description` skill over every feature
      (what the user sees and what happens at each edge, including stopping
      halfway), plus the kept tests. This is the acceptance checklist for the
      rewrite.
      Result: `docs/behaviour/`, 84 documents drafted from code and tests,
      84 suspected bugs in `bug-triage.md` and 44 questions in
      `owner-questions.md`. Each document becomes `verified` when its P1
      and P2 rows have been run by hand.
- [x] Privacy model: a short document stating, per field, what the server
      sees (sealed, plaintext or published), who holds which keys, and what
      each token scope can reach. The server decrypts sealed fields when the
      request's key ring holds the collection key
      (`app/models/concerns/sealed.rb`), and published snapshots are stored
      as plaintext. Every later phase is checked against this document.
      Result: `docs/privacy-model.md`, with 14 open questions.

## Phase 1: Feasibility spikes

Each spike is a small throwaway Slint program. If one fails, a must-have
fails, and the rewrite stops or the plan changes before any production code
is written.

- [x] Accessibility: a kit-style button, text field, list and dialog read
      correctly with Orca on Wayland and TalkBack on Android.
      Result: Linux passes with limits (fixed in Slint 1.19; no dialog
      role). Android fails: Slint has no Android accessibility, so Android
      ships without a screen reader (see Web app). See
      `docs/rewrite/spikes/accessibility.md`.
- [x] Web: the same kit-style button, text field, list and dialog compiled
      to wasm work with mouse, keyboard and a phone's on-screen keyboard.
      Measure the download size.
      Result: passes with limits; 1.0 MiB brotli, first frame 131 ms after
      download, 30 of 31 interaction checks. The phone keyboard still needs
      a real device. See `docs/rewrite/spikes/web.md`.
- [x] IME: CJK input through the Wayland input method into a Slint text
      field.
      Result: passes with limits; the candidate window is misplaced on the
      first composition. See `docs/rewrite/spikes/input.md`.
- [x] Drag and drop: reordering tasks and dropping tasks onto days and
      projects (today in `dnd.ts` and `task_drop.ts`).
      Result: passes, 31 of 31, with drag built in the kit.
- [x] Text: right-to-left text, mixed scripts and emoji render and edit
      correctly.
      Result: passes with limits; the kit fixes emoji Backspace, RTL
      alignment and RTL arrow keys.
- [x] Rich text display: Slint's `StyledText` element. It renders a
      CommonMark subset plus `<u>` and `<font color>` tags, with links via a
      `link-clicked` callback, italics, strikethrough, inline code and
      lists. It is display only, with no editing, cursor or selection (the
      tracking issue slint-ui/slint#9560 explicitly excludes end-user
      editing). Headings, images, tables and block quotes are listed as
      unsupported. The issue was closed for milestone 1.16, and the docs
      mark the element as part of the next, unreleased version. The spike
      confirms which release ships it and whether bold is supported. Plan:
      the note read view lays out blocks (headings, images, tables, quotes,
      code) with kit components and uses `StyledText` only for inline spans.
      Result: passes with limits on Slint 1.18.1, which ships `StyledText`
      with bold. See `docs/rewrite/spikes/rich-text.md`.
- [x] Note editor, the highest-risk piece. Because `StyledText` cannot be
      edited, the spike tries a block editor first, where each block is a
      plain text input showing its Markdown while focused and the rendered
      block otherwise. If that is not good enough, the fallback is
      contributing editable styled text to Slint upstream, which is a large
      piece of work. Requirements: mentions, references and lossless
      Markdown round trips.
      Result: the block editor passes everything except mouse selection
      across blocks. The owner did not accept that, so the fallback applies,
      built in the kit rather than upstream (Phase 3, editable styled text).
      See `docs/rewrite/spikes/note-editor.md`.
- [ ] iOS is deferred: there is no Mac yet, so desktop and Android go first.
      Before the extension sandbox ships on iOS, check Apple's App Review
      guideline 2.5.2 on running downloaded code.

## Phase 2: `aquamarine-core`

The crate uses no desktop-only dependencies, so it builds for Android and
wasm now and for iOS once a Mac is available.

- [x] Crypto ported from `src-tauri` and mirroring `collection_crypto.rb`.
      It must pass the existing cross-language vectors
      (`clients/app/test/make_crypto_vector.ts`,
      `test/models/collection_crypto_test.rb`) byte for byte.
      Result: `crates/aquamarine-core` passes the Ruby, JavaScript and Rust
      vectors and builds for wasm32. Grant helpers stay in `src-tauri` until
      the API types step.
- [x] Sealing as types: a `SealedPage` cannot be constructed unsealed. This
      replaces the callbacks in `sealed.rb`.
      Result: `aquamarine_core::sealed` has `SealedPage` and `SealedEvent`,
      made only by `seal` and read back with `open`. They open records the
      web client sealed (`tests/sealed_records.json`).
- [x] One markdown parser: comrak plus the Obsidian extensions (wikilinks,
      highlights, `%%` comments, frontmatter). It replaces `marked`,
      `markdown-it` and the regexes in `app/models/publication.rb`. Those
      regexes decide what counts as code before rewriting links and dropping
      comments. They must agree with the browser renderer or private text is
      sent raw, and one parser on both sides removes that risk. Fuzzed
      against current output.
      Result: `aquamarine_core::markdown` (comrak 0.59) parses, renames links
      and publishes; its snapshot matches `publication.rb` on the whole
      corpus in `tests/markdown/`, and the differences from the client are
      listed in `tests/markdown.rs`. Publishing keeps only fences after a
      blank line as typed, as `publication.rb` does.
- [x] API types as serde structs, replacing the hand-kept `types.ts` and
      `serializer.rb` pairing. Round-trip real responses from the Rails API.
      Result: `aquamarine_core::api` round-trips 163 fixtures captured from
      the Rails API (`tests/api/`), and `tests/api.rs` gives every `/api/v1`
      route a fixture or a reason it has none.
- [x] Store, sync, workspace folder and link index, ported from `store.ts`,
      `vault.ts` and `link_index.ts`.
      Result: `aquamarine_core::store` keeps records, the outbox and
      change-feed sync with no workspace folder needed; `workspace_folder`
      mirrors notes through a client-implemented `Folder` (a renamed or
      deleted file renames or archives its note, import previews first), and
      `links` resolves links, backlinks and renames on this device
      (`tests/store.rs`, `tests/workspace_folder.rs`, `tests/links.rs`).

## Phase 3: `aquamarine-kit`

- [x] Render harness: Slint's software renderer writes components and
      screens to PNG, so UI is reviewed without launching the app.
      Result: `aquamarine_kit_gallery::render` and the `kit-render` binary render the
      placeholder `KitButton` in all seven states at the five sizes, with
      Inter from `crates/aquamarine-kit/fonts` and a pinned animation clock;
      `compare` checks a render against a reference PNG and writes a diff.
      Result: the gallery, the harness and the tests that need them are in
      `crates/aquamarine-kit-gallery`; the kit crate compiles only
      `ui/shared.slint` (its globals and types, shared through slint-build's
      `experimental-module-builds`), so `cargo check -p aquamarine-kit` peaks
      at 0.3 GB instead of 3.6 GB, and building and running a kit test
      peaks at 0.9 GB instead of 5.5 GB.
- [x] Theme schema and runtime switching: implement the global, region and
      component tokens (see Themes), port every existing preset as a theme
      file, and make runtime switching work.
      Result: `aquamarine_kit::theme` parses JSON theme files (version 2),
      resolves them with the look preferences and `theme::apply` sets the
      `Theme` global of a running component; the 34 web presets are in
      `crates/aquamarine-kit/themes` (`tests/theme.rs` in the kit and
      gallery crates). The software
      renderer used for headless renders draws gradients with square
      corners (the macOS primary button); this is accepted in renders, and
      the client's GPU renderer must keep the corners.
- [x] Editable styled text, built in `aquamarine-kit` on stock Slint (owner
      decision 2026-11-12: no upstream contribution and no Slint fork). One
      text surface with a caret, selection across paragraphs, IME, undo and
      inline items (reference pills, task checkboxes), editing the Markdown
      source through `aquamarine-core`. The kit lays out and shapes the text
      itself (cosmic-text or Parley), draws it into the Slint scene, takes
      IME input through a hidden `TextInput`, and exposes the text to screen
      readers. A spike first measures typing latency against the targets in
      `docs/rewrite/performance-baseline.md`. The note editor in Phase 4
      waits for this.
      Result: spike in `docs/rewrite/spikes/editor-surface.md` recommends parley layout per paragraph drawn as Slint `Text` runs; typing a 2,016-word note costs 0.5 to 1.8 ms p95 in-process, 23 MB peak RSS, IME preedit and commit work through a hidden `TextInput`, and screen readers get no caret or selection yet.
      Part 1 of 2 (model, surface, IME, inline items): done. `aquamarine_kit::editor` and `ui/kit/editor.slint`, with model tests in `crates/aquamarine-kit/src/editor/note/tests.rs` and the gallery stage, behaviour tests and reference in `crates/aquamarine-kit-gallery/tests/editor.rs`.
      Part 2 of 2 (hidden syntax, source mode, screen readers): done.
      Result: normal mode hides all Markdown syntax, including in the
      paragraph being edited, and source mode (`editor.toggle-source`,
      Ctrl+Shift+M / ⇧⌘M) shows it in a monospace font on the same bytes;
      the hidden `TextInput` holds the shown text and selection, so Slint
      reports both to screen readers. Model tests in
      `crates/aquamarine-kit/src/editor/note/tests.rs`, gallery tests and
      both references in `crates/aquamarine-kit-gallery/tests/editor.rs`.
      - Typing at a style edge: new text takes the style of the character
        before the caret, so typing right after bold continues the bold.
        At the start of a line, where nothing comes before, it takes the
        style after the caret. Links never grow: text typed at either end
        of a link stays outside it.
      - A link shows its text only. Ctrl-click (⌘-click on macOS) or
        `editor.open-link` opens it; the URL is edited in source mode.
      - Owner checks: Orca reads the text, caret and selection in a
        windowed session; the input method's candidate window opens at the
        caret.
      - Fixes: italic uses a bundled Inter Italic face, `==highlight==`
        draws a `warn-bg` fill, and the hidden input holds only about 2,000
        bytes around the caret. Keystroke p95 on the 2,089-word note is
        0.9 to 3.0 ms (`examples/editor-latency.rs` in the gallery crate).
      - Follow-up: one 13 KB paragraph with no line breaks costs 10.8 ms
        p95, because parley shapes the whole paragraph on every edit. Lay
        out long paragraphs in separately shaped pieces.
- [x] Keyboard shortcut registry, with conflict detection.
      Result: `aquamarine_kit::shortcuts` and `ui/shortcuts.slint`, with the inventory and 8 conflicts found today in `docs/rewrite/shortcuts.md`.
- [x] Components from the kit spec, wrapping std-widgets where possible.
      Each passes the UI/UX checks in the gallery before any screen uses it.
      Result: every kit-spec component from 1.1 to 1.6 is in `crates/aquamarine-kit/ui/kit/`, with a gallery stage at phone, desktop and tile sizes, behaviour tests in `crates/aquamarine-kit-gallery/tests/behaviour.rs` and references in `crates/aquamarine-kit-gallery/tests/reference/`.
- [x] Extension renderer: JSON tree to kit components, slot registration,
      and validation that rejects unknown nodes and props.
      Result: `aquamarine_kit::extension` (vocabulary 1.0.0, 33 nodes, at most 6 deep and 500 nodes) and `ui/kit/extension.slint`, with slots that bind shortcuts through the shortcut registry and the sample tree at `crates/aquamarine-kit/tests/fixtures/extension-sample.json`.
- [x] Kit reference docs for the SDK.
      Result: `docs/extensions/kit-reference.md` documents tree format and limits, all 33 node kinds with props and events, the 7 slots with shortcut rules, validation errors and theming, written from `crates/aquamarine-kit/src/extension/`.
      - Follow-up before porting `community/people` and `community/recipes`
        in Phase 4: the vocabulary has no image input, choices picker,
        record picker or mentions, which those extensions use. Trees also
        carry no vocabulary version for an extension to require.

## Phase 4: Slint client against the Rails backend

- [x] Rails: `GET /api/v1/pages` accepts an `offset` query parameter, so the
      client pages past the 200-note limit (bug 7). It is an additive change
      to API v1; the core store already sends it.
      Result: `offset` (non-negative integer, invalid is 0, capped at 1,000,000) applies to the note query in all three branches, ties broken by id; folders and sections come only with offset 0. Request test in `test/integration/api_test.rb`.
- [ ] Screens one at a time, built only from kit components, each passing the
      UI/UX checks. The note read view and editor follow the approach chosen
      in the Phase 1 spikes.
      Check that winit key events for Primary+letter reach `KeyEvent::from_slint` as the letter, not a control character, on each desktop platform.
      - [x] App shell and gate (`crates/aquamarine-app`): window, sidebar,
            narrow-window drawer, palette, footer sync line, routes and the
            screen registry, and the gate from the keychain read to choosing
            a workspace. The session token is kept in the system keychain.
            Result: every route shows "Not built yet" until its screen is
            added; renders and behaviour tests in `tests/ui/app.rs` run
            against a fake server.
- [x] Theme editor and importable theme file, plus the upgrade importer for
      custom CSS (see Themes).
      Result: the settings Theme tab, JSON theme files, and `aquamarine_core::custom_css`. On a workspace's first open on a device, its custom CSS fills theme tokens and the font where none are saved. The CSS is kept, and the rules that were not carried over are listed on the Theme tab.
- Dropped (owner, 2026-11-13): carrying local data over from Tauri installs.
  The app has no users yet, so no migration or compatibility work is done
  for existing installs or data.
- [ ] Extensions: an `rquickjs` sandbox with memory and time limits.
      `aquamarine.ui` builders emit JSON for the kit renderer rather than
      HTML. Port the three community extensions (`community/word-count`,
      `community/people`, `community/recipes`) and rewrite the SDK docs.
- Dropped (owner, 2026-11-13): the extension transition, in which the
  extension index serves HTML builds to old Tauri clients and JSON builds
  to new ones. Extensions are published as JSON builds only.
- [ ] Android build, with keys in Keystore and biometric unlock. Ships
      without screen reader support until Slint's Android backend has it
      (see Web app).
      Deferred (owner, 2026-11-14): not part of this rewrite pass; picked up
      after Tauri is removed.
- [ ] Web build served by the backend at `/:account/app`, with the browser
      differences listed under Web app.
- [ ] Packaging and updates: Tauri's bundler builds deb, rpm and AppImage
      today. The Slint client needs its own packaging for the same formats,
      signing, and auto-update. Android ships through an app store; as an
      open source app, F-Droid is an option alongside Google Play.
      Order (owner, 2026-11-13): rpm and AppImage first; deb and auto-update
      after.
- [ ] Check the client performance targets from Phase 0.
- [ ] Remove the Tauri client once the behaviour spec checklist passes and
      the performance targets are met. The Solid build also serves the web
      app, so the Slint web build must be live first.
      `packaging/build.sh` reads the app icons from
      `clients/app/src-tauri/icons`; move them to `packaging/icons` first.
- [ ] iOS build, once a Mac is available, with keys in Keychain and
      biometric unlock. Apple's App Review guideline 2.5.2 is checked before
      the extension sandbox ships there (see Phase 1).

## Phase 5: Rust backend (axum + sqlx)

Runs alongside Phase 4 (owner, 2026-11-13). Builds still queue one at a
time with the Slint builds.

- [x] Contract test suite at the HTTP level, built from the kept Rails tests
      and run against both backends.
      Result: `crates/aquamarine-contract`; Rust passes 216 of 216 cases and
      Rails 211 of 211, with 5 cases Rust only (`docs/server-routes.md`).
- [ ] Single cutover (owner, 2026-11-13; the app has no users): there are no
      shared sessions, no reverse proxy and no route-by-route move. Routes
      are built in Rust against the contract suite, and Rails is swapped out
      in one step once every contract test passes. sqlx migrations start
      from the final Rails schema, and background jobs move to the Rust
      queue at the same time. There is no data migration, since the schema
      does not change.
      Result: the baseline migration exists
      (`crates/aquamarine-server/migrations/20261114110000_create_baseline.sql`),
      and Rails is no longer needed to build a database. On a database Rails
      built, the server records the baseline without running it.
      Deploy (owner, 2026-11-14): Coolify pulls the prebuilt image from
      ghcr.io; the steps are in `docs/rewrite/cutover.md`.
- [x] Replacements: webauthn gem to `webauthn-rs`; mcp gem to `rmcp`;
      solid_queue to a Postgres-backed queue; anthropic gem to plain HTTP
      (there is no official Rust SDK); Google Calendar and Slack to
      community crates.
      Result: `webauthn-rs-core`, `rmcp` for the MCP endpoint (the MCP client
      is hand-written in `routes/ai/mcp.rs`), `queue.rs` on Postgres, and
      plain HTTP through `ureq` for Anthropic; Google Calendar and Slack use
      hand-written HTTP in `integrations/`, not community crates.
- [x] Server-rendered HTML and email, ported to Rust templates: the home and
      docs pages (docs are rendered with Commonmarker today), sign-in,
      account, profile and session pages, the published page shell and its
      password form, and the three mailers (invitation, magic link, report).
      Result: units 21 to 23 and 25 in `docs/server-routes.md`; docs render
      with comrak, the library Commonmarker wraps.
- [x] Also port MCP OAuth (`mcp_oauth.rb`), webhooks (`ChangeBroadcaster`
      dispatching through `WebhookDispatcher`), and GitHub device-flow
      sign-in.
      Result: `routes/ai/oauth.rs`, `webhooks.rs` and `routes/sessions.rs`,
      including the refresh of an OAuth token the MCP server refuses.
- [x] Public published pages: the core markdown parser compiled to wasm
      replaces `published.ts`. `site.ts`, the theme picker on the home and
      docs pages, stays web code and reads its themes from the kit's theme
      files.
      Result: owner decision 2026-11-14: the server renders the page in Rust
      with core's parser, with no wasm bundle (unit 23 in
      `docs/server-routes.md`).
- [x] Check the server performance target from Phase 0.
      Result: release build, 13.7 MB PSS idle with the job runner and
      30.9 MB after a full contract run, against 60 MB and 100 MB
      (`docs/rewrite/performance-baseline.md`).
- [ ] Remove Rails once the last route has moved.

## CI

CI is Rust only. The brakeman, bundler-audit, rubocop and Rails test jobs and
the API fixtures job were removed on 2026-11-14. The contract suite runs
against the Rust server only, on the schema the server creates. Per-change
CI builds only the crates without Slint, plus `aquamarine-ext` (owner
decision, 2026-11-14: the repo is private and the runners have 7 GB). The
image workflow builds the wasm app.

- [x] Build for x86_64 Linux and wasm.
      Result: x86_64 per change for core, server, contract and ext. The wasm
      app is built by the image workflow (`docker/server.Dockerfile`), not per
      change; CI has not run them yet.
- [ ] Build for Android, and for iOS on a macOS runner. Deferred by the owner.
- [x] `clippy`.
      Result: `cargo fmt --all --check` and clippy with `-D warnings`, scoped
      per crate instead of `--workspace`, whose clippy peaked at 9.9 GB; CI
      has not run it yet.
- [x] Tests.
      Result: core, ext, the server library and the contract suite against
      the Rust server, with a stand-in web build. The app's UI tests
      are not in CI (owner, 2026-11-14); CI has not run them yet.
- [x] `cargo deny`.
      Result: the cargo deny job with `deny.toml`, which allows
      GPL-3.0-or-later and the licences in `Cargo.lock`; CI has not run it yet.
- [x] `cargo audit`.
      Result: the cargo audit job; CI has not run it yet.
- [x] `cargo mutants` on changed code.
      Result: a non-blocking job on pull requests for the changed `.rs` files,
      limited to core, server and contract; CI has not run it yet.
- [ ] The kit gallery's visual regression. The runner installs Noto Color Emoji
      from the distribution package (`fonts-noto-color-emoji` on Ubuntu); the
      repo carries only Inter.
      Removed from CI by the owner, 2026-11-14. It runs on the development
      machine only.
- [x] While Rails serves the API: rerun `crates/aquamarine-core/tests/api/capture.rb`
      against a throwaway database and fail if any fixture changes, so the API
      types cannot drift from the server.
      Result: the API fixtures job, under faketime with ids, slugs, ciphertexts and times of day normalized.
      The job was removed on 2026-11-14. The fixtures are frozen at the
      2026-11-12 capture and the core round-trip test
      (`crates/aquamarine-core/tests/api.rs`) still reads them. Rerunning
      `capture.rb` by hand needs Rails.
- [x] Server image: build `docker/server.Dockerfile` and push it to ghcr.io.
      Result: `docker/server.Dockerfile` and `.github/workflows/image.yml` push
      `ghcr.io/phthallo/aquamarine` on every push to main; CI has not run it
      yet.

## Checks on every change

UI/UX, on every kit component in the gallery and then on every screen:

- `ui-skills`
- `friendly-ui` (empty, error and destructive states)
- `break-ui` (worst-case data: long names, right-to-left text, emoji, zero
  and huge counts)
- `no-ai-ui`
- `terse-ui-copy`
- `no-ai-tells`
- `emil-design-eng`
- `apple-design`

These skills assume web tooling, and axe cannot scan Slint. Their rules are
applied by review, and the owner tests by hand with Orca, TalkBack and
VoiceOver.

Privacy and edge cases, per pull request:

- `security-review`.
- `cargo audit` and `cargo deny` in CI, including license compatibility with
  GPL.
- Checked against the privacy model: no plaintext in logs, keys zeroized,
  sandbox limits enforced.
- Fuzz tests for markdown, sealing and publication code detection.
- Edge cases written as tests: offline edits, sync conflicts, key rotation
  during an edit, locked keyring, lost device, very large notes, IME input.

Tests must earn their place:

- Run `test-audit` before writing any test.
- Run `cargo mutants` on each pull request's changed code. A new test must
  catch at least one mutation.
- Kit components are tested through the gallery's visual regression, not
  with a snapshot test per variant.

Process:

- Conventional commits, one per feature or fix.
- A full-diff review after each step.
- Update the affected docs in the same pull request as the change: README,
  `docs/*.md`, the extension SDK docs and the self-hosting notes.
- One heavy build at a time with cargo jobs capped, because the development
  machine has limited RAM.
