# Mobile and UX audit, 2026-12-05

Audit of `clients/app/src` on main at `c0c71e3d`, read-only, in a detached worktree. Three agents covered three lenses: mobile and the user's view at 390x844 with touch, friendliness (copy, errors, feedback, undo), and UI consistency. Each agent opened every line it cites. The coordinator rechecked about 25 of them (M1-M4, M7, M10, M11, M15, M19, M20, F1, F2, F4, F6, F11, F13, C2 and the touch media queries) and found them as described; the rest were not rechecked a second time.

Method: static reading. There was no logged-in local server, and free memory was too low to build one, so every finding about a logged-in screen comes from the code. Two public pages (`/` and `/session/new` on prod) were rendered at 390px; those rows say **(rendered)**. No unmerged branch touches the client, so no finding is already fixed elsewhere.

Rows from `2026-12-04-full-audit.md` that are now fixed on main: UX1 (row menu on touch), UX2 (16px inputs), UX11 and UX12. Still open from that audit: the Alt-click search chip (`screens/search.tsx:134`).

Mockups: https://claude.ai/artifact/JXyXADAQ443qXuCuBas1mw. Owner picks on 2026-12-05: 1B, 2A, 3B, 4A, 5A, 6A, and the recommendations for C14 and C15. Plan: `docs/audit/2026-12-05-mobile-ux-plan.md`.

IDs: **M** mobile, **F** friendliness, **C** consistency. Paths are under `clients/app/src/` unless stated.

## Must fix

| ID | Finding | Where | Fix |
|---|---|---|---|
| M1 | The kit has no touch sizing: IconButton is 28px (sm 22px), the dialog close button 24px, menu items about 32px and buttons 34px. Each screen adds its own 44px override, so most of the app stays under 44px. | `styles/application.css:76`, `:332-337`; `ui/dialog.tsx:90`; `ui/menu-styles.ts:7`; per-screen overrides `styles/app.css:295`, `:394-401`, `:680-683`, `:1224`, `:1316-1320`, `:1914` | One `@media (pointer: coarse)` block in the kit: icon buttons, `--btn-h`, menu items and the dialog close button at 44px. Delete the per-screen overrides. |
| M2 | On a phone the only on-screen way into Settings is a 13px gear (the palette lists it too, but a phone has no Mod+K) in the 24px status bar, and its buttons are 20px tall. The sync error's reason lives in a `title` tooltip that touch can't open. | `styles/app.css:113-131`; `screens/shell.tsx:588`, `:611`, `:514` | Mockup section 1. |
| F1 | A failed request shows raw text: the server's message, "Request failed (500)", "Unexpected reply from https://… (502)" or "Could not reach https://…", with no next step. | `api.ts:123`, `:128`, `:145`; `notify.ts:83`; `search.tsx:66` | Map statuses to copy in `attempt()`: 0 → "Can't reach the server. Check your connection and try again."; 5xx → "The server had a problem. Try again in a minute." Keep the raw text for Copy diagnostics. |

## Should fix

### Phone shell and navigation

| ID | Finding | Where | Fix |
|---|---|---|---|
| M3 | 116px of chrome is always on screen: mobile bar 48px, tab strip 44px, status bar 24px. Above them sit the Today tray and the AI bar. | `styles/app.css:360`, `:395`, `:119`, `:357-366` | Mockup section 1. |
| M4 | Tabs and sidebar nav rows have `touch-action: none`, and the tab list hides its scrollbar. A swipe can't scroll the tabs, and a swipe over 5px starts a layout drag. | `styles/app.css:200`, `:203`; `dnd.ts:69-79` | Under `(pointer: coarse)` use `touch-action: pan-x` on tabs and `pan-y` on nav rows; drag starts on long-press. Folded into section 1. |
| M5 | A phone in landscape (844x390) gets the desktop shell, with a sidebar column and split panes, and the 16px input rule turns off, so iOS zooms on focus again. | `screens/workspace.tsx:49`; `styles/application.css:237`; `styles/app.css:357` | Add `(pointer: coarse) and (max-height: 500px)` to `NARROW` and to the 16px rule. |
| M6 | Showing hidden sidebar items (Routines, Unscheduled, Focus, Search), reordering and hiding exist only in a context menu, with no visible control on touch. | `screens/sidebar.tsx:150-176`; `screens/shell.tsx:422` | Mockup section 4. |
| M7 | Six rules use `env(safe-area-inset-*)`, but the viewport meta has no `viewport-fit=cover`, so every inset is 0. | `clients/app/index.html:5` | Add `viewport-fit=cover` and a top inset on `.mobile-bar`. |
| C1 | Touch sizing uses both `(hover: none)` and `(pointer: coarse)`, at 24, 40 and 44px, so some targets grow on a device where others don't. | `styles/app.css:575`, `:1224`, `:1914` | `(pointer: coarse)` with 44px for size; `(hover: none)` only to reveal hover-only controls. Part of M1. |

### Dialogs, keyboard and toasts

| ID | Finding | Where | Fix |
|---|---|---|---|
| M8 | Kit dialogs are centred with `max-h-screen` (100vh). In iOS Safari the bottom of a tall dialog, for example Save and Delete in the event editor, sits under the toolbar or keyboard. | `ui/dialog.tsx:80`; `screens/calendar.tsx:686` | Mockup section 5. |
| M9 | Nothing handles the on-screen keyboard (`visualViewport`, `interactive-widget`). The tray's write box, the end of the launcher list and fields at the bottom of dialogs stay under it. Not checked on a device. | `clients/app/index.html:5`; `ui/dialog.tsx:52`; `styles/app.css:2399` | A `visualViewport` listener that sets `--kb-inset`, used by the tray, dialogs and the launcher (also covers iOS). |
| M10 | The toast is fixed at `bottom: 24px` and 80vw wide, so it covers the tray's write box and part of the FAB; Undo toasts stay 8 s. | `styles/app.css:1929-1941`; `notify.ts:27` | Below 768px, place it above the tray and FAB using the tray's height. |

### Today, Lists and Calendar

| ID | Finding | Where | Fix |
|---|---|---|---|
| M11 | Undo for a saved tray entry sits in a tip opened by `:hover`/`:focus-within` on a button with no click handler. iOS doesn't focus buttons on tap, so Undo can't be reached on an iPhone. | `screens/today_tray.tsx:218-225`; `styles/app.css:789` | Toggle the tip on click with `aria-expanded`, or show Undo inline under `(hover: none)`. |
| M12 | The Done circle is 20px (14px on compact board cards) next to a title that opens the editor, so a near-miss opens the editor. | `styles/application.css:383-384`, `:460` | Under coarse, a 44px hit area via an inset `::before`; the circle keeps its look. |
| M13 | AI Accept and Reject on records are 22px on touch. | `styles/app.css:1639`, `:1649` | 44px under coarse (part of M1). |
| M14 | "Add to timeline" in the unscheduled list is 28px on touch. | `styles/app.css:715-717` | 44px under coarse (part of M1). |
| M15 | Tray entry times are a hard-coded `HH:MM` slice, so 12-hour users see 24-hour times. | `screens/today_tray.tsx:204` | Format with `clock(…, timeFormat)`. |
| M16 | A reload error on Calendar (stepping a week while offline) appears under the 24-hour grid, about 1150px down, with no retry. The user sees an empty week. | `screens/calendar.tsx:649` | A `LoadState`-style alert with Try again above the grid. |
| C2 | The Kanban board sizes columns from the window (`78vw`, `44vw`), not the tile. | `styles/application.css:502-505` | `:is([data-tile="compact"], [data-tile="medium"])` with `cqw` widths. |

### Notes and editor

| ID | Finding | Where | Fix |
|---|---|---|---|
| M17 | The format toolbar sits 44px above the selection, where iOS and Android draw their Cut/Copy/Paste menu, and its buttons are 28px. | `screens/page_editors.tsx:159`; `styles/app.css:1077` | Mockup section 3. |
| M18 | Tree rows have 4px vertical padding, so they are well under 44px, next to 44px nav rows in the drawer. The 44px menu button has `margin-block: -8px`, so it overlaps the neighbouring rows. | `styles/app.css:532-545`, `:575` | Under coarse, `.tree-row` gets `min-height: 44px` and the negative margin goes. |
| M19 | The Focus screen uses `min-height: calc(100vh - 48px)` inside a shorter pane, so it always scrolls on a phone and its actions can fall below the fold. | `styles/app.css:887` | `min-height: 100cqh`. |
| C3 | Writing mode, favourite, restore and delete in the note toolbar are hand-made 26px buttons, and the star has no `aria-label`. | `screens/pages.tsx:510`, `:514`, `:517-518` | `IconButton` with an aria-label. |
| F2 | A folder deleted from the tree is gone with no confirm and no undo ("Deleted X. Its contents moved up a level."). | `screens/page_tree.tsx:156-163` | `undoNote`: restore the folder and re-parent its children. |
| F3 | A stale link shows a bare "This page was deleted." with no way out; it may only be archived. | `screens/pages.tsx:129` | "This note was archived or deleted." plus Back to notes (and Open Archived). |
| F4 | Unpublishing with no published linkers runs with no confirm, no toast and no undo; publishing does get a toast. | `screens/publish.tsx:163-169`; `screens/pages.tsx:385-388` | `undoNote("Unpublished", republish)`. |
| F5 | "This page is end-to-end encrypted and this device has no key for it." names no fix. | `store.ts:2007`, `:2060`; `sealing.ts:173` | Append "Approve this device in Settings → Encryption." |

### Errors, sync and status

| ID | Finding | Where | Fix |
|---|---|---|---|
| F6 | Sync failure reads only "Sync failed"; the reason, such as "Unlock your keychain to sync.", is in a tooltip. | `screens/shell.tsx:514`, `:588` | Show the short reason inline, or "Sync failed · Retry". Section 1 moves it into view on phones. |
| F7 | Lowercase internal errors reach toasts: "no workspace is open", "this device has nowhere to keep its key", "…(the workspace's keys are not loaded)". | `sealing.ts:28`; `store.ts:2928`; `collection_keys.ts:81`, `:123`; `device_key.ts:147` | Full sentences with a fix; fallback "Couldn't encrypt this. Reload the app, then try again." |
| F8 | A failed workspace-folder write shows only as a hint in Settings → Workspace, so Obsidian edits can stop syncing silently. Its status says "Mirrored 3 min ago". | `vault.ts:376`; `screens/settings.tsx:124`, `:175` | A toast with Try again on the first failure ("Couldn't write to the workspace folder: <reason>"); status "Saved to folder 3 min ago". |
| F9 | "Add N" on a suggestion card skips rows that failed with no message. Undo on an "Added automatically" line hides the line even when the delete failed. | `screens/note_suggestions.tsx:1061-1074`, `:1302` | "Added 3 of 5. 2 couldn't be added."; on a failed undo, "Couldn't undo: <title> is still in Lists." with Retry. |
| F10 | Removing a capture entry that was edited says "That entry was edited in the daily note, so it was left there." with no next step. | `capture.ts:317` | "Couldn't remove it because it was edited in today's note." plus Open note. |

### Lists, projects and Settings

| ID | Finding | Where | Fix |
|---|---|---|---|
| F11 | Archiving a project closes the dialog with no toast and no undo. | `screens/projects.tsx:189-191` | `undoNote("Archived <name>", restore)`. |
| F12 | A duplicate project keyword shows "Keyword has already been taken". | `screens/projects.tsx:163` | "Another project already uses #<word>. Pick a different keyword." |
| F13 | AI settings are split across "Assistant", "Models and tools" (with a separate "Search page answers" key) and "Decision model" under Developer, while the rest of the app says "AI". | `screens/settings.tsx:256-258`, `:106-117`, `:288` | Rename "Assistant" to "AI"; label Search answers "(separate key)". |
| F14 | Settings → AI → Instructions saves on blur with no confirmation. | `screens/settings/ai.tsx:63-65`, `:80-81` | `note("Instructions saved")`. |
| F15 | Settings → About labels a mismatch "The server has a different version", shows commit hashes, and on desktop "The server is newer than this app" has no action. | `screens/settings/about.tsx:90`, `:95` | "Update available" with Reload; on desktop, a link to the latest app. |
| F16 | "Revoke and re-key" lists raw collection ids such as `com.x.people/people`. | `screens/settings/devices.tsx:61-64` | "Sign out <device> and replace its keys?", naming collections as "<Extension>'s <collection>". |
| M20 | Settings shows 14 tabs in one sideways strip with a hidden scrollbar and 31px targets; nothing shows there are more past the edge. | `styles/app.css:1363-1367`; `screens/settings.tsx:32-37` | Mockup section 2. |
| F17 | Onboarding's profile step is headed "Name your workspace" above a "Your name" field. | `screens/gate.tsx:410`, `:413` | Heading "Set up your workspace". |
| F18 | A failed save of working hours in onboarding sends the person back to step 1 with the raw server message. | `screens/onboarding.tsx:152` | Run it through the F1 mapping. |
| F19 | Today's empty state repeats its button ("Write a plan in today's note, or add a task for today."); other empty days point to Lists instead of offering a button. | `screens/today_timeline.tsx:297-299`, `:508` | "Write a plan in today's note."; other days use `EmptyState` with "Add a task" for that day. |

### Consistency

| ID | Finding | Where | Fix |
|---|---|---|---|
| C4 | Tags, Counts and Today summary tiles hover with an accent border, the AI knob fills accent on hover, and pending AI rows tint accent, against the neutral-hover decision (1A). | `styles/app.css:293`, `:331`, `:837`, `:1571`, `:1645` | `--state-hover` on hover; accent only for pressed and selected. |
| C5 | The keyboard-highlighted option uses three colours across pickers, palette, icon grid and kit menus. | `styles/app.css:1104`, `:1464`, `:1797`, `:2301`, `:579`, `:2148`; `styles/application.css:674` | One token (`--state-hover`) for highlighted options. |
| C6 | Three looks for a segmented control: kit `.segment`, the project bar's raw `.chip` buttons, and Recipes' `.ext-toggle`. | `styles/app.css:999`, `:1415`, `:2002`; `screens/projects.tsx:98-117`; `community/recipes/main.js:259` | Project bar uses `<Chip pressed>`; `.ext-toggle` takes `.segment` styles. |
| C7 | Today is marked four ways: accent circle, ink circle, accent text, and a 4% accent column. | `styles/app.css:300`, `:314`; `styles/application.css:496`, `:510`, `:514` | Mockup section 6. |
| C8 | Raw icon buttons remain: tab and widget close, copy link, "Ask about this", card drag handle, a "×" character, a "+" character, and a 12px expand button. | `screens/workspace.tsx:378`, `:545`; `screens/publish.tsx:195`; `screens/page_editors.tsx:387`; `screens/today.tsx:193`; `screens/settings/theme.tsx:207`; `views/task_views.tsx:328`; `screens/ai_layouts.tsx:473` | `IconButton` with lucide `X` and `Plus`. |
| C9 | Legacy `.btn` remains on Today's "Add card" and the filter "Clear"; raw `chip warn/ok` classes bypass `<Chip tone>`; the Tags widget ignores the user's tag colours. | `screens/today.tsx:128`; `views/task_filters.tsx:94`; `screens/settings/members.tsx:60`; `screens/settings/ai.tsx:310`; `screens/widgets.tsx:213` | Kit `Button`, `Chip tone`, `tagChipClass`. Note: `widgets.tsx` has uncommitted edits in the main checkout. |
| C10 | The tag menu hand-rolls outside-click, Escape and positioning, and closes when the phone keyboard resizes the viewport. | `screens/tag_menu.tsx:40-63` | Kit `Popover` anchored at the click point. |
| C11 | Glyphs as icons: "◷" for routines in three places (lucide `Repeat` in the palette), "○/●" for tasks, "▾/▸" for disclosure. Lucide comes in eight sizes. | `screens/routines.tsx:70`, `:83`, `:333`; `screens/today.tsx:337`; `screens/pages.tsx:818`; `screens/shell.tsx:497-498`, `:534`, `:563-566`; `screens/calendar.tsx:521` | Lucide `Repeat`, `Circle`/`CircleCheck`, `Chevron*`; three sizes set by IconButton. |
| C12 | Dialogs dim with an 80% `--bg` wash (white in light mode), the drawer with 40% black; `dialog::backdrop` is a third, unused value. Drawer and scrim order depends on hand-matched `calc` offsets. | `ui/dialog.tsx:33`; `styles/app.css:365`, `:369`, `:1584-1632`; `styles/application.css:669` | One `--scrim` token; `--z-drawer` and `--z-ai` tokens. |
| C13 | Two empty-state patterns (`EmptyState` with an action vs a grey `.empty` line), and `.empty` is also used for errors, so an error looks like an empty list. | `screens/routines.tsx:57`; `screens/page_tree.tsx:364`; `screens/calendar.tsx:649`; `screens/search.tsx:176`; `ui/empty-state.tsx:5` | `EmptyState` on full screens with their main action; errors use `LoadState`. |
| C14 | Deleting an event gives Undo, but a task, subtask, project or routine always asks in a modal; Today's "Drop" deletes a task from a quiet ghost button. | `screens/calendar.tsx:810-818`; `screens/task_editor.tsx:249`, `:290`; `screens/today_timeline.tsx:186` | Decided: undo for every record delete, confirm only where undo is impossible; "Drop" → "Delete". |
| C15 | Settings → Density changes `--space` and `--row`, but only 9 rules use them, so the sidebar, tree, cards and menus don't change. | `styles/application.css:187`, `:258-340`; `styles/app.css:625`, `:640` | Decided: wire the tokens through and keep the setting. |
| C16 | The board column fold button's focus ring is `--accent`, low contrast in dark mode. | `styles/application.css:473` | `var(--focus)`. |

### Public pages

| ID | Finding | Where | Fix |
|---|---|---|---|
| M21 | **(rendered)** At 390px the landing header wraps to two rows, with a 28px Sign in next to two small selects. Sign-in buttons are about 34px. | `crates/aquamarine-server/src/routes/home.rs:104`; `crates/aquamarine-server/assets/application.css:323` | 44px header controls under coarse; the two selects move into a menu below 600px. |

## Opinionated

- Calendar empty slots open New event on a short tap, and columns have no `touch-action`, so taps while scrolling can open the dialog (`screens/calendar.tsx:311-333`). Create on tap only after 300 ms without scrolling.
- Alt-click on search chips has no touch equivalent (`screens/search.tsx:134`), carried over from 2026-12-04.
- "Hover a colour's name for its variable" in Appearance has no touch equivalent (`screens/settings.tsx:252`, `settings/theme.tsx:188`). Show the variable under the name.
- "Empty note. Click to write." on phones (`screens/pages.tsx:775`). "Empty note".
- The emoji grid is fixed at 10 columns, about 29px a cell on a phone (`styles/app.css:577`). `repeat(auto-fill, minmax(40px, 1fr))`.
- Onboarding step "Look" reads as a verb (`screens/onboarding.tsx:205`); "Appearance". The workspace-folder step doesn't say what the folder is for (`:54`, `:57`).
- The publish panel's "Set. Type to change" lives in the placeholder (`screens/publish.tsx:264`, `:271`).
- Lists with filters that match nothing show an empty "No date" group, not "Nothing matches these filters" (`views/task_views.tsx:144`).
- Member removal doesn't say what the member loses (`screens/settings/members.tsx:34`); workspace delete could require typing the name (`screens/settings.tsx:136-138`).
- "Autoplan needs the server" / "Asking needs the server" → "Needs a connection" (`screens/today.tsx:107`, `:120`; `screens/calendar.tsx:489`; `screens/search.tsx:125`).
- "It gets a token with only these scopes." → "It can do only these things." (`screens/settings/extensions.tsx:36`). A turned-off extension's command says "That command is gone" (`extensions/host.ts:862`, `:896`, `:906`).
- Kit primary hover uses 90% opacity (`ui/button.tsx:16`); dead CSS for the old settings nav and `.vswitch` (`styles/application.css:439-442`, `:655-662`; `theme_styles.ts:39-40`); the Counts widget is a five-box stat row (`screens/widgets.tsx:513-520`); filter count shown two ways (`screens/views.tsx:141-155`).
