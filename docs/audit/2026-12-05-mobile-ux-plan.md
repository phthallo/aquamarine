# Fix plan for the mobile and UX audit, 2026-12-05

This plan fixes the must-fix and should-fix findings in [the audit](2026-12-05-mobile-ux-audit.md). Each step names its finding ID; read the full row there. Line numbers are as of main `c0c71e3d`. Main moves often, so find code by its symbol, not its line.

Status: More moved to the top bar on 2026-12-13 (capture-filing plan).

## Goal

When this plan is done, on a phone (390px, touch):

- Every control is at least 44px, from one coarse-pointer rule in the kit, not per-screen overrides.
- A bottom navigation bar (Today, Lists, Calendar, Notes, More) replaces the tab strip and status bar below 768px. The top bar shows the menu, the screen title and Search. More holds Settings, Focus, sync state and open tabs, and a sync error shows as a banner with its reason and Retry.
- The keyboard never covers the tray, a dialog's buttons or the launcher list. Dialogs open as full-screen sheets.
- The format toolbar sits above the keyboard, clear of the system Cut/Copy/Paste menu.
- Settings opens as a list of sections; the sidebar can be edited from the drawer.
- A landscape phone keeps the phone layout.
- Errors say what to do next, and every destructive action has undo or a confirm.
- Hover, highlighted options, "today", empty states, segmented controls and icons each look one way.

Mockups: https://claude.ai/artifact/JXyXADAQ443qXuCuBas1mw. The owner picked on 2026-12-05: **1B, 2A, 3B, 4A, 5A, 6A**, and the recommendations for C14 and C15. Steps that follow from a pick are marked **(pick N)**.

## Decisions

Settled before this plan (do not reopen):

- Hover uses neutral `--state-hover` everywhere; `--accent-soft` only for selected or pressed (2026-12-04, pick 1A).
- Ctrl+N and the mobile FAB open Today's bottom tray on any page, with no scrim; no capture modal (2026-12-04, pick 3B). The bottom navigation bar keeps this: the FAB sits above the bar, and the bar hides while the tray is open.
- Settings are grouped into about five categories with at most six sections each (2026-12-03, incipit plan). The section list in pick 2A uses those groups.
- Tiled widgets adapt to their tile size, using the helpers in the UI kit (`ui/responsive.ts`), not the window width.
- The local Markdown mirror is called the "workspace folder" in UI copy, never "vault".
- Headings are literal feature names.
- There are no users yet: no compatibility code for old layouts or saved settings.
- Mod+K opens the palette everywhere; insert link is Mod+Shift+K (triage #84).

Settled on 2026-12-05:

- Mockup picks 1B (bottom navigation bar), 2A (Settings as a list of sections), 3B (format toolbar above the keyboard), 4A (Edit in the drawer head), 5A (dialogs as full-screen sheets on phones), 6A (accent circle for today).
- **C14** delete pattern: every record delete (task, subtask, project, routine) gets an Undo toast like events, and a confirm stays only where undo is impossible (workspace delete, member removal, revoke device). Today's "Drop" becomes "Delete".
- **C15** Density: wire `--space` and `--row` through the tree, sidebar, cards and menu items; keep the setting.

## Consolidation first (Phase 1)

Phase 1 merges what every later phase builds on. Nothing new is added before it lands:

- One `@media (pointer: coarse)` block in `styles/application.css` for every touch size, replacing the per-screen overrides in `styles/app.css` (`:295`, `:394-401`, `:680-683`, `:1224`, `:1316-1320`, `:1914`) and the mixed `(hover: none)` size rules. `(hover: none)` stays only to reveal hover-only controls.
- Every icon-only button goes through `ui/icon-button.tsx`.
- One token each for the scrim, the highlighted option, and the drawer and AI layers.
- One keyboard-inset helper that later phases use.

## Phases

Every phase ends with the CI client checks, run from `clients/app`: `pnpm check` and `pnpm test`. Run `/test-audit` before writing or changing any test. Phase 6's server step also needs `cargo fmt --check`, `cargo clippy -D warnings` (rustup toolchain 1.95.0) and the server unit tests, as CI does. Screenshots need a logged-in app with data. No local server was running on 2026-12-05, and building one is a heavy build (memory `resource-limits`: backend through `rcheck-light.sh`, take the heavy-build slot first). If an agent can't get one, the screenshot checks below become the owner's checks, and the agent says so. With a server, capture with `firefox --headless --no-remote --profile <empty dir> --screenshot <file> --window-size 390,844 <url>`; for touch, put `user_pref("ui.primaryPointerCapabilities", 1);` (1 = coarse) in the scratch profile's `user.js`.

Before starting, check which phases of `2026-12-04-plan.md` have merged. Its Phase 3 (`store.ts`), Phase 5 (`capture.ts`) and Phase 7 (`today_timeline.tsx`, touch pages) share files with Phases 2 and 5 here. Where one of them is still open, merge it first or rebase on it.

### Phase 1: kit touch sizing and tokens (alone, first; about 4 h)

Files: `styles/application.css`, `styles/app.css` (only the override lines listed above, `:1102-1107`, `:1464`, `:1797`, `:2148`, `:2301`, `:293`, `:331`, `:837`, `:1571`, `:1645`, `:365`, `:369`, `:1584-1632`), `ui/icon-button.tsx`, `ui/dialog.tsx`, `ui/menu-styles.ts`, new `ui/keyboard-inset.ts`, `main.tsx` (to start it), and the raw icon buttons in `screens/pages.tsx:510-518`, `screens/workspace.tsx:378`, `:545`, `screens/publish.tsx:195`, `screens/page_editors.tsx:387`, `screens/today.tsx:193`, `screens/settings/theme.tsx:207`, `views/task_views.tsx:328`, `screens/ai_layouts.tsx:473`.

1. M1, C1, M13, M14: add the coarse block: `.icon-btn` 44px min, `--btn-h: 44px`, menu items `min-height: 44px`, AI Accept/Reject 44px, "Add to timeline" 44px. Delete the per-screen overrides.
2. M12: under coarse, `.task .done` gets an inset `::before` hit area of 44px; the drawn circle keeps its size. Same for compact board cards.
3. M18: under coarse, `.tree-row` gets `min-height: 44px`; remove `margin-block: -8px` from `.page-tree .tree-menu`.
4. C3, C8: replace the raw icon buttons with `IconButton` and lucide `X`/`Plus`; give the favourite star `aria-label`.
5. Dialog close button: kit `IconButton` (44px on coarse). `max-h-screen` → `max-h-dvh` (the full-screen sheet is Phase 3).
6. C12: add `--scrim` (one value for dialogs and the drawer) and `--z-drawer`, `--z-ai`; remove the `calc(var(--z-fixed) + N)` offsets and the unused `dialog::backdrop`.
7. C5: one `--option-active` token set to `--state-hover`, used by every picker, the palette, the icon grid and kit menus.
8. C4, C16: widget tiles, the AI knob and pending AI rows hover with `--state-hover`; the board fold button's focus ring uses `--focus`.
9. M9: `ui/keyboard-inset.ts` listens to `visualViewport` resize and scroll and sets `--kb-inset` on the root (0 when no keyboard). No consumer yet except a test.

Done when: CI checks pass; `grep -nE 'min-(width|height): (2[0-9]|3[0-9]|40)px' clients/app/src/styles/app.css` finds no touch override left inside a `(pointer: coarse)` or `(hover: none)` block; `grep -n '(hover: none)' clients/app/src/styles/*.css` shows only opacity or display rules; `grep -rn 'class="icon-btn' clients/app/src/screens` prints nothing.

### Phase 2: phone shell (pick 1B, pick 4A; parallel after Phase 1; about 7 h)

Files: `screens/shell.tsx`, new `screens/bottom_nav.tsx`, `screens/sidebar.tsx`, `screens/workspace.tsx`, `dnd.ts`, `clients/app/index.html`, `styles/app.css` (shell, drawer, tabs, status, FAB and `#note` sections only).

How the phone shell works today: below `NARROW` the sidebar is a drawer, the workspace shows one pane at a time, and `workspace.tsx:405-425` puts a pane switcher (every pane's widgets as one row) in the 48px `.mobile-bar`. The tab strip and the 24px `footer.status` stay visible. The footer holds the sync button, "Update available", the in-place AI, the anchored AI's proposal bar, the AI pill ("Working…" / "N pending"), the running Focus link and the only on-screen Settings link (`shell.tsx:587-611`). The palette also lists Settings, but a phone has no Mod+K. When the tray is closed, a 56px `.capture-fab` floats at `bottom: 40px` (`app.css:2409`).

1. M7: viewport meta gets `viewport-fit=cover`; `.mobile-bar` pads `env(safe-area-inset-top)`; the bottom bar, tray and drawer pad the bottom and side insets.
2. M5: `NARROW` becomes `(max-width: 767.98px), (pointer: coarse) and (max-height: 500px)`; use the same query for the 16px input rule in `application.css`.
3. M3 (pick 1B): below `NARROW`, add `BottomNav` with five 44px+ items: Today, Lists, Calendar, Notes (opens the drawer scrolled to the note tree) and More. Each of the first three navigates the shown pane, as the sidebar nav does. Hide the tab strip and `footer.status`. The top bar keeps the menu button and shows the shown pane's title (with the existing pane switcher as a dropdown when there is more than one pane) plus Search.
4. The bar hides while the on-screen keyboard is up (`--kb-inset` > 0) and while the tray is open. The FAB moves to `bottom: calc(var(--bnav-h) + 16px + env(safe-area-inset-bottom))`.
5. M2, F6, and everything the footer held (pick 1B): More opens a sheet with Settings, Focus (and the running focus task), "Update available", the sync line (state, reason, Sync now) and the list of open tabs. The AI pill becomes a badge on More, and tapping it opens the AI. In-place and anchored AI already fall back to `command` on narrow screens (`ai_layout.ts:38`), so nothing else in the footer needs a home. A sync error also shows a banner under the top bar: "Sync failed: <reason>." with Retry. On desktop, the status bar shows the short reason inline instead of only in `title`.
6. M4: tabs are hidden on phones, so this matters for coarse pointers at tablet width: `.tab`, `.wtab` and `.side nav a` use `touch-action: pan-x` / `pan-y`, and `dnd.ts` starts a layout drag only after a 400 ms press without movement.
7. M6 (pick 4A): the drawer head gets Edit. Edit mode shows each nav row with a drag handle and a show toggle, including the hidden items; Done leaves it. It writes the same preference the context menu writes (`sidebar.tsx:150-176`). The bottom bar's first three items stay fixed; the sidebar order doesn't change them.
8. M10: below `NARROW`, `#note` sits above the bar and the FAB: `bottom: calc(var(--bnav-h) + var(--tray-h, 0px) + var(--kb-inset) + 72px)`; set `--tray-h` and `--bnav-h` with a ResizeObserver.

Done when: CI passes; tests cover the bottom bar navigating the shown pane, the More sheet listing Settings and the sync reason, and the landscape `NARROW` match. Screenshots (owner check, see below) at 390x844 and 844x390 of Today show the top bar, the bottom bar, the FAB above it and no status bar.

### Phase 3: dialogs, keyboard and editor (pick 3, pick 5; parallel after Phase 1; about 4 h)

Files: `ui/dialog.tsx`, `ui/popover.tsx` if needed, `screens/page_editors.tsx`, `screens/tag_menu.tsx`, `screens/today_tray.tsx` (layout only), `screens/palette.tsx` (launcher height only), `styles/app.css` (dialog, editor bubble, tray, focus and launcher sections).

1. M8 (pick 5A): below `NARROW`, kit dialogs render as full-screen sheets at `100dvh` with a 44px header holding Cancel and the dialog's main action, like `.task-editor.sheet`. Add a `sheetAction` prop so each dialog names its main action; dialogs without one show only Close.
2. M9: the tray, sheets and the launcher list pad the bottom by `var(--kb-inset)`.
3. M17 (pick 3B): on coarse pointers, the format bubble is replaced by a toolbar docked above the keyboard (`bottom: var(--kb-inset)`), shown while the editor has focus. Items: Bold, Italic, Strike, Link, then Task, List, Heading, `[[`, Ask. It scrolls sideways when it overflows. Desktop keeps the bubble.
4. C10: `tag_menu.tsx` uses the kit `Popover` anchored at the click point, so a keyboard resize no longer closes it.
5. M19: `.focus` uses `min-height: 100cqh`.

Done when: CI passes; a screenshot at 390x844 of the event editor shows the sheet with Save in the header; a test asserts the toolbar renders on coarse pointers and the bubble does not.

### Phase 4: Settings and onboarding (pick 2; parallel after Phase 1; about 3 h)

Files: `screens/settings.tsx`, `screens/settings/*.tsx`, `screens/gate.tsx`, `screens/onboarding.tsx`, `styles/app.css` (settings section only).

1. M20 (pick 2A): when the Settings tile is compact or the screen is narrow, Settings opens on a grouped list of sections (the existing tab groups become list groups, 44px rows); picking one opens it with a back button. The route keeps the section so Back works.
2. F13: rename the "Assistant" tab to "AI"; label the Search answers block "Search answers (separate key)".
3. F14: `note("Instructions saved")` after the instructions save.
4. F15: About shows "Update available" with Reload, no commit hashes; on desktop, a link to the latest app instead.
5. F16: revoke dialog title "Sign out <device> and replace its keys?"; collections named "<Extension>'s <collection>".
6. F8 (copy part): workspace folder status reads "Saved to folder 3 min ago" / "Not saved to the folder yet" / "Saving to folder".
7. F17: the profile step heading becomes "Set up your workspace". F18: onboarding errors go through the Phase 5 error mapping (merge after Phase 5, or import it once it lands).

Done when: CI passes; screenshot of Settings at 390x844 shows the section list, and a section shows its back button.

### Phase 5: errors, feedback and undo (parallel after Phase 1; about 5 h)

Files: `api.ts`, `notify.ts`, `screens/search.tsx` (error line only), `sealing.ts`, `store.ts` (error strings only), `collection_keys.ts`, `device_key.ts`, `vault.ts`, `screens/page_tree.tsx`, `screens/pages.tsx` (the stale-link screen and unpublish), `screens/publish.tsx`, `screens/note_suggestions.tsx`, `capture.ts`, `screens/projects.tsx`, `screens/task_editor.tsx`, `screens/today_timeline.tsx`, `screens/today_tray.tsx` (Undo and time only), `screens/calendar.tsx`.

1. F1: `attempt()` maps status 0 to "Can't reach the server. Check your connection and try again." and 5xx or an unparseable reply to "The server had a problem. Try again in a minute." A 4xx with a server message keeps it. The raw text goes to Copy diagnostics. Export the mapping for Phase 4's step 7.
2. F5, F7: rewrite the thrown errors as full sentences with a fix; the encryption fallback reads "Couldn't encrypt this. Reload the app, then try again."; the no-key error adds "Approve this device in Settings → Encryption."
3. F8: on the first workspace-folder write failure, `note("Couldn't write to the workspace folder: <reason>", "error")` with Try again; once per failure streak.
4. F2: deleting a folder or section from the tree uses `undoNote`, restoring it and re-parenting its children.
5. F3: the stale-link screen says "This note was archived or deleted." with Back to notes, and Open Archived when the page is archived.
6. F4: unpublish shows `undoNote("Unpublished", republish)`.
7. F9, F10: batch add reports "Added 3 of 5. 2 couldn't be added."; a failed undo says "Couldn't undo: <title> is still in Lists." with Retry; the edited capture entry says "Couldn't remove it because it was edited in today's note." with Open note.
8. F11, F12: project archive gives `undoNote("Archived <name>", restore)`; the duplicate keyword reads "Another project already uses #<word>. Pick a different keyword." (map the 422 in the client; the server text stays).
9. C14: task, subtask, project and routine deletes use `undoNote` instead of the confirm modal; Today's "Drop" becomes "Delete" with `variant="danger-quiet"`.
10. F19: Today's empty line becomes "Write a plan in today's note."; other empty days use `EmptyState` with "Add a task" for that day.
11. M11: the tray's saved check toggles its tip on click with `aria-expanded`; under `(hover: none)` Undo shows inline. M15: tray times use `clock(…, timeFormat)`.
12. M16: Calendar shows a reload error as a `LoadState` alert with Try again above the grid.

Done when: CI passes and the tests listed below are updated.

### Phase 6: consistency (pick 6; after Phase 5 merges, because it shares `projects.tsx` and `calendar.tsx`; about 4 h)

Files: `styles/app.css` (widget, calendar and segment sections), `styles/application.css` (board and calendar sections), `screens/widgets.tsx`, `screens/projects.tsx` (project bar only), `community/recipes/main.js`, `screens/routines.tsx`, `screens/today.tsx`, `screens/shell.tsx` (glyphs only, after Phase 2), `screens/calendar.tsx` (glyph only), `views/task_filters.tsx`, `screens/settings/members.tsx`, `screens/settings/ai.tsx`, `ui/empty-state.tsx`, the `.empty` callers listed in C13, `crates/aquamarine-server/src/routes/home.rs`, `crates/aquamarine-server/assets/application.css`.

1. C7 (pick 6A): today is an accent circle on the date number in every month grid and the Calendar week header; remove the ink circle, the accent-text variant and the 4% column.
2. C2: board columns size from the tile: `:is([data-tile="compact"], [data-tile="medium"]) .vboard` with `cqw` widths, replacing the `vw` rules.
3. C6: the project bar uses `<Chip pressed>`; Recipes' `.ext-toggle` takes the `.segment` styles.
4. C9, C11: kit `Button` for "Add card" and "Clear"; `<Chip tone>` for warn and ok; the Tags widget uses `tagChipClass`; lucide `Repeat`, `Circle`/`CircleCheck`, `ChevronDown`/`ChevronRight` replace glyphs; icons use three sizes set by `IconButton`. `widgets.tsx` had uncommitted edits in the main checkout on 2026-12-05: rebase on whatever landed.
5. C13: full screens use `EmptyState` with their main action; widgets use a `size="line"` variant; errors use `LoadState`, never `.empty`.
6. C15: `--space` and `--row` drive row padding and gaps in the tree, sidebar, `.vcard` and menu items.
7. M21: the landing header's controls are 44px under coarse; the two selects move into a menu below 600px.

Done when: CI and the server checks pass; screenshots of Today (Calendar and This week widgets) and the Calendar week view show one today marker.

## Orchestration

- Branch: `feat/mobile-ux` from main. Each phase runs in its own git worktree on `feat/mobile-ux-p<N>`, branched from `feat/mobile-ux` after its dependencies merge.
- Order: Phase 1 alone and merged first. Then Phases 2, 3, 4 and 5 in parallel, each in its own worktree. Phase 6 after Phase 5 (and after Phase 2 for the `shell.tsx` glyphs).
- File ownership: each phase edits only the files and `app.css` sections listed for it. `styles/app.css` is shared; the merger resolves conflicts by section. `NARROW`'s 16px rule in `application.css` belongs to Phase 2.
- Merge order: 1 → 5 → 2 → 3 → 4 → 6. Run the CI client checks on `feat/mobile-ux` after each merge, then merge `feat/mobile-ux` into main once all phases pass.
- Reserve files on the agent-mail board before editing, and take the heavy-build slot before `pnpm test` runs that overlap.

## Tests

Run `/test-audit` before writing tests in any phase. Known tests that assert copy or markup this plan changes:

- `test/app.test.tsx:88`, `:113`, `:494` expect "Name your workspace" → rewrite to "Set up your workspace" (Phase 4).
- `test/settings.test.tsx:65`, `:67`, `:73`, `:105` expect the "Assistant" tab → "AI" (Phase 4). `test/settings_sections.test.tsx` covers the tab strip; add the narrow list and back-button case.
- `test/task_screens.test.tsx:215-226` expects "Keyword has already been taken" in `.form-error` → expect the mapped text (Phase 5).
- `test/ai_layouts.test.tsx:129`, `:242` query `.status .ai-proposal-bar` and `.status .ai-status-ask`; they run at desktop width, where the status bar stays, so keep them (Phase 2).
- `test/page_tree.test.tsx`, `test/publish.test.tsx`, `test/undo.test.ts`, `test/task_editor.test.tsx`: add undo cases for folder delete, unpublish, project archive and task delete; remove assertions on the task-delete confirm modal if C14 is approved (Phase 5).
- `test/responsive.test.tsx`, `test/shell_routes.test.tsx`, `test/sidebar.test.tsx`: add the landscape `NARROW` case, the hidden status bar and the sidebar edit mode (Phase 2).
- `test/tag_menu.test.tsx`: its outside-click and Escape cases move to the kit Popover; keep one behaviour test, delete the ones that re-test popover internals (Phase 3).
- `test/calendar_screen.test.tsx`: add the reload-error alert (Phase 5).

## Edge cases

- **Empty data:** Today with no events, Settings with no extensions, a sidebar with every item hidden (Edit must still show them all).
- **Long text:** long tab titles in the pane switcher (ellipsis at 160px, as now); a long sync error in the banner wraps to two lines; long project names in toasts.
- **Offline:** the banner reads "Offline · 3 waiting" without Retry; the F1 mapping for status 0; Calendar's reload error.
- **Mobile:** landscape (`NARROW` change), iPad split view at 700px (still narrow), safe-area insets, keyboard up while a toast shows, `--kb-inset` when the keyboard opens over a sheet.
- **Privacy:** error mapping must not put note text or keys in Copy diagnostics; the sync banner shows the reason, never a token.
- **Keyboard use:** the docked toolbar is touch only; Settings' list and the sidebar edit mode work with Tab, Enter and Escape; focus returns to Edit after Done.
- **Undo:** every new `undoNote` restores the same id (no new records); undo after the toast is gone is not needed.
- **AI on phones:** with the status bar hidden, the AI pill's count must still show (the badge on More), and a running Focus must still be one tap away (More).
- **Bottom bar:** hidden while typing and while the tray is open; a split layout with three panes still reaches every pane through the top bar's pane dropdown.

## Out of scope

- The opinionated findings in the audit (calendar tap-to-create, Alt-click chips, Appearance hover hint, "Click to write", emoji grid, onboarding "Look", publish password placeholder, filter empty state, member removal body, typed workspace delete, "Needs a connection", extension scope copy, primary hover, dead CSS, Counts widget, filter count). Discuss before building.
- Server, sync and security findings, which belong to `2026-12-04-plan.md`.
- A device test pass on a real iPhone and Android phone: the owner tests builds.
