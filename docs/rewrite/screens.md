# Screens work list (Phase 4)

Input to the Phase 4 step "Screens one at a time, built only from kit
components" in `docs/rust-slint-rewrite.md`. Written on branch
`rewrite/pages-offset`. Nothing in this file has been built or run.

## Ground rules used here

- The app crate (`crates/aquamarine-app`) does not exist yet. Another agent
  is building its shell and gate. Out of this list: `screens/shell.tsx` (473
  lines), `screens/gate.tsx` (385) and `screens/sidebar.tsx` (231). If the
  shell agent does not also take the sidebar, add it to batch 1.
- Behaviour paths are under `docs/behaviour/`. Source paths are under
  `clients/app/src/`. Line counts come from `wc -l`.
- Kit component names are those in `docs/rewrite/kit-spec.md` section 1. All
  of 1.1 to 1.6 are built (`crates/aquamarine-kit/ui/kit/*.slint`); the note
  editor is `ui/kit/editor.slint`; the extension renderer is
  `ui/kit/extension.slint`.
- Core today (`crates/aquamarine-core/src`): `api/*.rs` are request and
  response types only (no request functions). `store/` holds the synced
  collections tasks, projects, pages, routines, focus sessions and
  notifications (`store/event.rs` `Collection`), with `Store::write(Write)`
  for local writes. Also present: `links.rs` (link index, rename),
  `workspace_folder/` (mirror, import preview and apply), `crypto.rs`,
  `keys.rs`, `sealed.rs`, `markdown/`. Not in the store: calendar events,
  extension records, tags, search, today, week report, AI, settings,
  members, devices, sessions, publication. Those need typed calls over
  `Transport` (gap C1).
- Size: S under about 150 source lines, M up to about 400, L above that or
  with a new interaction model.

## 1. Inventory

Unit ids are used in sections 2 to 4. "Sources" gives `file (lines)`.

| Id | Screen or view | Behaviour specs | Sources (lines) | Kit components | Gaps | Size |
|---|---|---|---|---|---|---|
| N1 | Notes: page tree, create, rename, move, delete, restore. **Done:** `sidebar::page_tree::Panel` and `ui/sidebar/page_tree.slint` in the sidebar and drawer, with inline rename, a "Move to" menu, drag, icon picker, delete with a Restore note, and open choices saved to disk | `notes/page-tree.md`, `notes/create-a-page.md`, `notes/rename-a-page.md`, `notes/move-a-page.md`, `notes/delete-and-restore-a-page.md`, `notes/page-actions.md`, `shell/sidebar.md` | `screens/page_tree.tsx` (330), `screens/icon_picker.tsx` (53) | Tree, ContextMenu, Dialog, ConfirmDialog, SortableList, NavItem, EmptyState | K1 (cross-container drag), C3 (link rename uses `links::rename_note`, present) | M |
| F1 | Form fields and pickers (Field, date, colour, tag and note pickers, record links, confirm) | `extensions/reference-picker.md`, `notes/references-and-mentions.md`, `notes/page-properties.md`, `foundations/actions-and-input.md` | `screens/shared_fields.tsx` (294), `screens/reference_picker.tsx` (158), `screens/record_links_field.tsx` (149), `screens/open_reference.ts` (28), `screens/confirm.tsx` (35), `screens/preference_control.tsx` (83) | Field, TextField, DateField, ColorSwatches, Picker, ChipInput, LauncherList, Popover, ConfirmDialog, Select | C2 (app-side field state for pickers), K4. **Done:** `ui/fields/` (DateInput, TimeInput, TagsInput, ValueInput, NoteLink, ColorChoice, ReferenceMenu, RecordLinksField, ConfirmHost, PreferenceControl) over `aquamarine_app::fields` (note search, tag and value suggestions, reference picker and Markdown, record links, open-reference, `confirm`, preferences); events and extension records in suggestions wait for C8 and the extension runtime | M |
| N2 | Note screen: read view, editor, properties, links and backlinks, daily note, templates, conflict copies. **Done:** `screens::page` and `ui/screens/page.slint` (routes `page/<id>`, `page/new`, `page/daily`): read, edit and source modes, 800 ms autosave through `UpdatePage`, tag, category and date fields written to the frontmatter, "Linked from", conflict-copy notice, locked message, favorite, duplicate and restore actions; a "Daily note" sidebar entry and palette command | `notes/page-editor.md`, `notes/page-properties.md`, `notes/links-and-backlinks.md`, `notes/references-and-mentions.md`, `notes/daily-note.md`, `notes/templates.md`, `notes/conflict-copies.md`, `encryption/locked-records.md` | `screens/pages.tsx` (518), `screens/page_editors.tsx` (254) | note editor (`editor.slint`), Toolbar, ActionBar, Dialog, BacklinkList, RecordLink, Chip, Field, EmptyState, Notice | K3 (embedded image display), C4 (daily page, template, backlink loading calls) | L |
| N3 | Publish panel and custom domains. **Done:** `publish::open` over `PublishHost` in app.slint, from "Publish page" / "Publish settings" in the note's action menu: state, public link with Copy, the check list, "Show on page", domain, address, password, expiry, Publish / Republish / Publish anyway and Unpublish (asks when the server names linking notes); `publish::domains` fills the `Domains` group (ui/publish/domains.slint), hosted in a `DomainsHost` dialog from the panel until Settings exists | `notes/publishing.md`, `notes/custom-domains.md`, `external/published-pages-for-visitors.md` | `screens/publish.tsx` (269), `screens/settings/domains.tsx` (96) | Field, TextField, Switch, StatusDot, Table, SecretDisplay, Dialog, ConfirmDialog, Notice | C5 (publication and domain calls; types in `api/pages.rs` only) | M |
| T1 | Tasks inbox and quick capture. **Done:** `screens::tasks` (inbox list with a "Done today" section, check button completes and reopens, a row opens the task editor) and `capture::open(cx)` / `CaptureState.open()` over `CaptureHost` in app.slint, from Ctrl+N, the sidebar and top bar "Capture" buttons and the palette, with a `/parse` preview | `tasks/inbox.md`, `tasks/title-parsing.md`, `tasks/complete-pause-and-reopen.md`, `shell/quick-capture.md` | `screens/tasks.tsx` (146) | TaskRow, CheckButton, TextArea, SortableList, EmptyState, Kbd | none (parse is in `api/tasks.rs` `CaptureText`, `Parsed`; the store writes tasks) | S |
| T2 | Task editor (dialog). **Done:** `task_editor::open(cx, TaskTarget::Existing(id) \| TaskTarget::New(Box<TaskInput>))` (or `TaskEditorState.open-task(id)` / `new-task()` from Slint) over `TaskEditorHost` in app.slint; every field, title parse, subtasks, task actions and Delete with confirm; a save sends only the changed fields; "New task" in the palette | `tasks/task-editor.md`, `tasks/subtasks.md`, `tasks/recurrence.md`, `tasks/autoplan.md` | `screens/task_editor.tsx` (376) | Dialog, Form, Field, TextField, TextArea, DateField, Select, Picker, ChipInput, TaskRow, CheckButton, ConfirmDialog | C6 (autoplan call; type `Autoplan` exists) | M |
| T3 | Task views and filters (list, kanban, grid, planner, skyline, stream, workload, matrix, calendar). **Done:** `task_views::Views` and `ui/task_views/views.slint` on the tasks screen: a "View" select (Inbox and the nine views, saved as `task_view`), a filter bar saved as `task_filter`, card drops on Kanban, Grid, Planner, Matrix and Calendar routed through `drops::Drops`, and "+" adds that open the task editor with the group's fields | `tasks/task-views.md`, `tasks/task-filters.md`, `tasks/drag-tasks.md` | `screens/views.tsx` (147), `views/task_views.tsx` (537), `views/task_filters.tsx` (93) | TaskRow/TaskCard, ListToolbar, SegmentedControl, MonthGrid (board, week), Chart, SortableList, Stepper, Select | K1, K2 (skyline, workload and matrix charts: check `Chart` covers them) | L |
| T4 | Projects and tag screens. **Done:** `screens::projects` and `ui/screens/projects.slint` (routes `projects` and `project/<id>`): project cards with progress, an Archived section with Restore, one project's open and done tasks, and the New/Edit project dialog (name, colour, keyword, page, Archive, Delete with confirm); `screens::tag` and `ui/screens/tag.slint` (`tag/<name>`): the tagged tasks and pages, rename, recolour and Delete straight to the server; `tag_menu` over `TagMenuHost` in app.slint (`TagMenuState.open(name, x, y)`); a "Projects" palette row; search project results open `project/<id>` | `tasks/projects.md`, `settings/tags.md` | `screens/projects.tsx` (223), `screens/tag.tsx` (86), `screens/tag_menu.tsx` (69) | RowList, Chip, ColorSwatches, Dialog, Form, Field, Popover, ProgressBar | none beyond F1 | S |
| D1 | Today dashboard, week report, dashboard tiles. **Done:** `screens::today` and `ui/screens/today.slint`: the `today_dashboard` cards in half and full widths (one column under 640 px), edited in place (move, drag, resize, remove, add with a record picker, reset), the summary, next, schedule, due, overdue and routine cards, the week report card with its week stepper, and the Calendar, Task list, Note, Task, Routine, Counts, Recent pages and Tags widgets; counts open the plain task list until task filter routes exist | `today/today-dashboard.md`, `today/week-report.md`, `shell/panes-and-widgets.md` (widgets section) | `screens/today.tsx` (291), `screens/week_card.tsx` (96), `screens/widgets.tsx` (360), `screens/screen_widget.tsx` (23), `today_dashboard.ts` (76) | DashboardTile, StatTile, Card, Table, ProgressBar, Chart, MonthGrid, TaskRow, Stepper, LauncherList | C7 (`Today` and `Week` report calls; types in `api/workspace.rs`) | M |
| C1 | Calendar (day, week, events, connected calendars). **Done:** `screens::calendar` and `ui/screens/calendar.slint`: day, 3 days and week columns (fewer when the pane is narrow), quarter-hour blocks in lanes, an all-day row with due tasks, the current-time line, Fit day, Autoplan, Focus, a click or drag in a column and "New event" opening the event dialog (title parse, Kind, times, All day, place, links, meeting link, tags, Delete with confirm), a task dropped on a column scheduled at that slot through the `calendar:` drop route, and a "Calendars" dialog listing connected calendars with "Sync now"; connecting one stays under Settings | `calendar/calendar-views.md`, `calendar/calendar-events.md`, `tasks/drag-tasks.md` | `screens/calendar.tsx` (629), `calendar.ts` (139) | MonthGrid (week grid), Stepper, SegmentedControl, Dialog, Form, DateTimeField, Select, ColorSwatches, ChipInput | C8 (events not in the store; types in `api/calendar.rs`), K1 (drag a task onto a day) | L |
| R1 | Routines and runs. **Done:** `screens::routines` and `ui/screens/routines.slint`: the list in order with step count and predicted time, Start, an "Archived" section with Restore; the routine dialog (icon, name, colour, days, cues, steps with minutes, Optional, note link, Move up, Move down, Remove step, Add step; Archive, Delete with confirm) sending the routine with its steps on Save; `routines/<id>` resumes or starts the run with the step clock, pace line, bar, Done, Skip, Later, Stop with confirm, the step list and the finished or stopped view | `routines/routines.md`, `routines/routine-runs.md` | `screens/routines.tsx` (362) | RowList, SortableList, Form, Checkbox, TextField, Select, ProgressBar, ActionBar, ConfirmDialog | none (routines in store; run calls need C9) | M |
| FO1 | Focus sessions. **Done:** `screens::focus` and `ui/screens/focus.slint` (routes `focus`, `focus/<id>`): the offer ("Scheduled now" or "Focus without a task", Start focus, Pick a task) with numbered "Up next", the running card (chips, Complete, time-used bar, time left and range from a one-second timer over the start time, subtasks with an add field, Extend, Auto-extend, the actions menu), the finished card (Resume, Next, Start another) and "Recent"; started from the palette ("Focus", "Start/Stop focus session"), the task editor and the calendar's Focus. The API has no finish note, so there is none | `focus/focus-sessions.md` | `screens/focus.tsx` (413) | CheckButton, Chip, Switch, ProgressBar, TextField, DropdownMenu, Kbd, TaskRow | K5 (timer tick and bare-key shortcuts: check shortcut registry bare-key rule), C10 (focus calls; store holds sessions) | M |
| SE1 | Search and Ask | `search/search.md`, `search/ask.md` | `screens/search.tsx` (165) | SearchField, LauncherList or RowList, EmptyState, Notice, Spinner | C11 (search and ask calls; types `Search`, `AskRequest`, `Answer`). **Done:** `ui/screens/search.slint` and `screens/search.rs`: debounced search grouped by kind (this device's records while unreachable), Enter or Ask for an answer with its "From" pages, the not-set-up and no-key notices; the palette has a Search row and a last "Search everything for “…”" row | S |
| PA1 | Command palette. **Done:** `palette.rs` and `ui/palette.slint`: Go and Do commands with their shortcut keys (including Focus, Start or Stop focus session, and a "Settings: <tab>" row per settings tab once something is typed), then pages, projects, routines and open tasks matched by title (prefix, word start, substring, then letters in order), the server's search results after a pause when few rows match, a last "Search everything" row, Up, Down and Enter, and "Nothing matches"; an empty query lists commands and then the most recently edited pages | `shell/command-palette.md` | `screens/palette.tsx` (176) | LauncherList, Dialog (launcher), Kbd | needs the shortcut registry's command list from the shell | S |
| NT1 | Notifications. **Done:** `notifications.rs` and `ui/notifications.slint`: a bell in the sidebar header with an unread Badge, a Popover with unread rows first, "Mark all read", and "Nothing yet"; opening a row marks it read through the outbox and follows its link (page, task, routine, settings, Today, Tasks or Inbox); a "Notifications" palette row opens the drawer and the popover on a narrow window | `shell/notifications.md` | `screens/notifications.tsx` (50) | Popover, RowList, Badge, StatusDot, EmptyState | none (store has notifications) | S |
| AI1 | AI bar and proposed actions. **Done:** `ai_bar` and `ui/ai_bar/ai_bar.slint` over `AiBarHost` in app.slint, opened with `AiBarState.open(route, selection)` for a user with AI on: a conversation per opening with the route's screen, page, extension and selected text as context ("With …" or "No selection"), Enter sends, "Working…" while the run is asked for again (300 ms, then every second), the reply, the failed run's or server's error (such as no provider), question options, and each proposed action with Details (open for a remote server's), Accept, Skip, Undo, "Accept all" and Done/Skipped/Failed/Undone; an applied change is followed by a sync. Opened by Primary+J (Primary+Shift+J with the selection) and an "Ask AI" palette row | `ai/ai-bar.md`, `ai/proposed-actions.md` | `screens/ai_bar.tsx` (203) | TextArea, Notice, Spinner, Button, RowList | C12 (AI run calls, streaming; types in `api/ai.rs`) | M |
| W1 | Workspace layout: tabs, panes, widget tray | `shell/tabs.md`, `shell/panes-and-widgets.md`, `shell/narrow-window.md`, `foundations/navigation.md` | `screens/workspace.tsx` (720), `layout.ts` (276), `dnd.ts` (195) | Tabs (closable, draggable), Resizer, DashboardTile, DropdownMenu, LauncherList | K1, K6 (pane split and drop targets) | L |
| ST0 | Settings frame and preferences | `settings/preferences.md` | `screens/settings.tsx` (228), `screens/preference_control.tsx` (83), `screens/settings/row.tsx` (15) | Tabs (vertical), SettingsRow, Select, Switch, SegmentedControl, ColorSwatches | C13 (preference option lists: kit-spec 4.7). **Done:** `screens::settings` and `ui/screens/settings.slint` (`settings`, `settings/<tab>` in any case, last tab kept while the app runs): the twelve tabs (a drop-down under 640 px), the Appearance, Preferences, Workday, Notifications and Ask preference rows and the Theme tab's custom CSS rows, each change saved as a folded `Write::Preferences` (text, number and CSS on Enter or focus leaving; unchanged values not sent), and the Workspace tab's custom domains; AI, Tags, Account, Integrations and Data show "Not built yet" | M |
| ST1 | Settings: theme editor | `settings/theme.md` | `screens/settings/theme.tsx` (234), `theme.ts` (314), `theme_styles.ts` (156) | SettingsRow, ColorSwatches, TextField, Select, Dialog, ConfirmDialog | K7 (colour input; theme runtime exists), plan item "Theme editor and importable theme file" | M |
| ST2 | Settings: members, passkeys, devices, sessions | `settings/members.md`, `settings/passkeys-and-devices.md`, `encryption/approve-a-device.md` | `settings/members.tsx` (66), `settings/passkeys.tsx` (47), `settings/devices.tsx` (172) | SettingsRow, SecretDisplay, Table, ConfirmDialog, Chip, Notice | C14 (passkey registration needs a platform WebAuthn bridge; types in `api/settings.rs`, `api/keys.rs`) | M |
| ST3 | Settings: tags, webhooks, connections | `settings/tags.md`, `settings/webhooks.md`, `settings/connections.md` | `settings/tags.tsx` (63), `settings/webhooks.tsx` (80), `settings/connections.tsx` (85) | SettingsRow, ColorSwatches, SecretDisplay, Switch, Form, ConfirmDialog | C15 (OAuth redirect and external browser open for connections). **Done:** `screens::settings::{tags, webhooks, connections}` and `ui/settings/*.slint`: the Tags tab (rename on Enter or focus leaving, colour, delete with confirm) and the Integrations tab's Connections (Connect in the browser, list read again on the first window activation after it, Sync now, settings, Disconnect) and Webhooks (add with the secret shown once, Disable/Enable, Remove); errors in the screen's toast; the extensions group (ST7) is not there yet | S |
| ST4 | Settings: AI providers, MCP servers, history, ask key | `ai/models-and-servers.md`, `ai/ai-history.md`, `settings/ask-key.md` | `settings/ai.tsx` (293), `settings/ai_history.tsx` (50), `settings/ask_key.tsx` (47) | SettingsRow, Form, Select, Switch, TextField (password), Table, Notice | C12 | M |
| ST5 | Settings: account key and collection encryption | `encryption/account-key.md`, `encryption/encrypt-a-collection.md`, `encryption/approve-a-device.md` | `settings/account_key.tsx` (215), `settings/collection_encryption.tsx` (60) | SecretDisplay, Dialog, ConfirmDialog, Field, TextField, Notice, ProgressBar | C16 (key calls over `keys.rs` types; recovery-code flow) | M |
| ST6 | Settings: import and export, workspace folder | `notes/import-and-export.md`, `workspace-folder/workspace-folder.md`, `start/choose-a-workspace-folder.md` | `settings/import.tsx` (35), `settings/export.tsx` (28), `vault_import.ts` (49) | SettingsRow, Dialog (preview plan), Table, ProgressBar, Notice | core `workspace_folder::import::preview/apply` exists; native file pick is an app-crate service (C17) | S |
| ST7 | Settings: extensions manager | `extensions/manage-extensions.md`, `extensions/community-extensions.md` | `settings/extensions.tsx` (128) | RowList, Switch, ConfirmDialog, Notice | blocked on the extension runtime (plan: `rquickjs` item) | S |
| X1 | Extension views and widgets, extension records | `extensions/extension-views-and-widgets.md`, `extensions/extension-records.md` | `extensions/view.tsx` (170), `extensions/widget.tsx` (69), `extensions/host.ts`, `extensions/sandbox.ts` | extension renderer (`extension.slint`), slots | blocked on the sandbox; vocabulary lacks image input, choices picker, record picker, mentions (plan follow-up) | L |
| ON1 | Onboarding and profile | `start/profile-and-onboarding.md`, `start/workspaces.md` | `screens/onboarding.tsx` (192) | Card, Field, TextField, ProgressBar, Button | confirm with the shell agent whether this ships with the gate | S |

Count: 27 units (the shell, sidebar and gate are excluded; see ground rules).
Not screens, listed for completeness: browser extension
(`behaviour/browser-extension/`, `clients/extension`) is out of Phase 4;
`behaviour/external/` (api tokens, email, integrations, MCP) is server side
except the token and webhook rows in ST3.

## 2. Dependencies

Edges read as "needs". Derived from imports in `clients/app/src/screens/` and
`views/`.

| Shared piece | Used by (current imports) | Build first as |
|---|---|---|
| Form fields: `Field`, `DateField`, `ColorSwatches`, `Picker`, `PageLinkField` (`shared_fields.tsx`) | projects, routines, tag_menu, calendar, pages, tag, task_editor, settings/tags | F1 |
| Record links field and reference picker (`record_links_field.tsx`, `reference_picker.tsx`, `open_reference.ts`) | calendar, task_editor, pages, page_editors | F1 |
| Confirm dialog (`confirm.tsx`) | 21 files, all settings pages | F1 (kit `ConfirmDialog` already built; F1 adds the app-side wrapper) |
| Task editor (`task_editor.tsx`) | tasks, calendar, focus, shell | T2 before C1 and FO1 |
| Task views and filters (`views/task_views.tsx`, `task_filters.tsx`) | views, projects, tag, today, widgets, page_tree, shared_fields | T3 before D1, T4 |
| Dashboard widgets (`widgets.tsx`) | today, workspace, focus, screen_widget | D1 before W1, FO1 |
| Page tree (`page_tree.tsx`) | shell, pages | N1 before N2 (the note screen opens from the tree) |
| Publish (`publish.tsx`) | pages | N3 after N2 |
| `preference_control.tsx` | settings, onboarding | ST0 before ON1 |
| AI bar (`ai_bar.tsx`) | shell, settings/ai_history | AI1 before ST4 |
| Tag chip and menu (`tag.tsx`, `tag_menu.tsx`) | shell, widgets | T4 |

Note: `shared_fields.tsx:6` imports only `tagChipClass` from
`views/task_views.tsx`. In the kit that is the Chip tag variant, so F1 does
not depend on T3.

## 3. Order

Each batch is two units that touch different new files: one module
`src/screens/<id>.rs` and one `ui/screens/<id>.slint` per unit. Router
registration is done by the coordinator after the batch merges, so units
never edit the same file. Gaps in section 4 marked "before" must be merged
before the unit starts. Builds queue (one heavy build at a time).

| Batch | Unit A | Unit B | Why this order | Gaps first |
|---|---|---|---|---|
| 1 | F1 form fields and pickers | N1 page tree | F1 is the shared base; N1 needs no shared new file and is the most used navigation | K4, C2 |
| 2 | N2 note screen | T2 task editor | Notes and tasks are the most used; both need F1 | C4, C6, K3 |
| 3 | T1 tasks inbox | T3 task views and filters | Tasks screen is T1 plus T2; views are needed by Today | K1, K2 |
| 4 | D1 Today | SE1 search and Ask | Today is the most used; needs T3 and widgets | C7, C11 |
| 5 | C1 calendar | T4 projects and tags | Calendar needs T2 and F1 | C8 |
| 6 | N3 publish and domains | R1 routines | N3 needs N2 | C5, C9 |
| 7 | FO1 focus | PA1 palette and NT1 notifications | FO1 needs T2 and D1 widgets | C10, K5 |
| 8 | ST0 settings frame and preferences | AI1 AI bar | ST0 gates every settings page | C13, C12 |
| 9 | ST3 tags, webhooks, connections | ST4 AI settings and ask key | both use ST0 | C15 |
| 10 | ST2 members, passkeys, devices | ST5 account key and collection encryption | both use ST0; keys code is sensitive, review closely | C14, C16 |
| 11 | ST1 theme editor | ST6 import, export, workspace folder | independent after ST0 | K7, C17 |
| 12 | W1 workspace tabs and panes | ON1 onboarding | W1 needs D1 and a stable router | K6 |
| Later | ST7 extensions manager, X1 extension views | none | blocked on the sandbox | extension runtime |

## 4. Gaps list

Each is a candidate for a small task. "Before" is the batch that needs it.

### Kit or extension vocabulary

| Id | Gap | Evidence | Before |
|---|---|---|---|
| K1 | Cross-container drag and drop: kit `SortableList` reorders inside one list only. Needed for task to day, task to project, page to folder, widget to pane. **Done:** `KitDrag` global with `dropped(item, target, index)`, `DragSource` and `DropZone` (kinds, nesting by depth, gap line); `SortableList` and `Tree` drag out and take drops; the item menu calls `KitDrag.move-to` for keyboard moves | `behaviour/tasks/drag-tasks.md`, `screens/workspace.tsx:178`, `dnd.ts` (195), kit-spec 1.5 | 1 (N1), 3 |
| K2 | Check that `Chart` covers the skyline, workload and matrix views, or add a view-specific component. **Done:** `Chart` is not needed; skyline, workload and matrix are card columns (a board and a 2 by 2 grid) in `ui/task_views/views.slint`, with no kit change | `views/task_views.tsx` (537), kit-spec 1.5 | 3 |
| K3 | Embedded image display inside the note editor, and image input for properties. **Done:** a `![alt](src)` line is drawn as the image, sized by its aspect ratio up to the column width, unless the caret is on it or source mode is on; the app loads each `src` through `EditorHost::on_image_request` and answers with `set_image`, with alt-text placeholders while loading and on failure; `ImageInput` with `image_input::shrink` (1024 px, 200 KB JPEG) | `screens/pages.tsx`, kit-spec `ImageInput`, editor spike | 2 |
| K4 | Field-level wiring: kit `Picker` and `ChipInput` take a source; confirm they take async sources (notes loaded in pages, record search). **Done:** they do; `aquamarine_kit::suggest::Suggestions` drops answers to older queries, and the list keeps the last results, with loading dots above them, while searching | `shared_fields.tsx:120-235`, `record_links_field.tsx` | 1 |
| K5 | Bare-key shortcuts while a session runs (1-9, S, P, Space, +, -) and their suppression in text inputs. **Done:** the focus screen binds the existing `focus.*` defaults in a `focus` screen scope; a focused text field takes typed keys before the screen scope sees them, so no kit change was needed | `focus.tsx:182`, `docs/rewrite/shortcuts.md` | 7 |
| K6 | Pane split model and drop-zone overlay for panes and widgets | `layout.ts`, `workspace.tsx:495-537`, `behaviour/shell/panes-and-widgets.md` | 12 |
| K7 | Colour value input (hex field with preview) for the theme editor; `ColorSwatches` is presets only | `settings/theme.tsx`, kit-spec 1.1 | 11 |
| K8 | Extension vocabulary: image input, choices picker, record picker, mentions; trees carry no vocabulary version (already noted in the plan under "Kit reference docs") | plan Phase 3 follow-up | X1 |

### Core or app crate

| Id | Gap | Evidence | Before |
|---|---|---|---|
| C1 | Typed request layer over `Transport` for every non-store endpoint (the `api/*.rs` modules are types only). One generic call plus a function per endpoint, with `ApiError` mapping. **Done:** `Store::request`/`request_or` and 112 endpoint methods; settings export/import (zip, multipart) and pre-token sign-in calls left out | `crates/aquamarine-core/src/api/mod.rs`, `store/sync.rs` | all |
| C2 | App-side state glue: the Slint view model for store records (tasks, projects, pages) as models with change events from `Store::take_events`. **Done:** `models::RecordList` (filtered, sorted `VecModel` rows that change one row per event) and the `Models` set the shell feeds from each sync, via `Context::models` and `Context::changed` | `store/event.rs` | 1 |
| C3 | Page tree view model: folders, sections, drag targets, rename via `links::rename_note`. **Done:** `models::PageTree`, flattened rows with open and closed state, drop targets as data with the `UpdatePage` move write, and rename through `rename_note`; open choices are not saved to disk yet | `links.rs`, `api/pages.rs` | 1 |
| C4 | Daily page, templates, backlink and link-index loading, conflict-copy listing. **Done:** `notes` module: `Store::open_daily_note` (found here by title, else the server's, else made here offline or when encrypted, from the "Daily note" template), `Store::duplicate_note` (server copy, or a queued sealed copy), `templates`, `render_template`, `backlinks` (opened sealed titles) and `conflict_copies` | `api/pages.rs` `DailyPage`, `links.rs` `LinkIndex`, `workspace_folder::ConflictCopy` | 2 |
| C5 | Publication and domain calls. **Done:** the endpoint calls were already in the core; added `store/publishing.rs`: `Store::publish_note` (queued edits sent first, refused with `UNSYNCED` while any wait), `change_publication`, `unpublish_note` and `check_publication` keep the answer on the note's row, a sealed note is sent with its opened title, body and link targets and a locked one refused, plus `public_url` and `Store::transport` | `api/pages.rs` `Publication`, `PublishingDomain`, `NewDomain` | 6 |
| C6 | Autoplan call; recurrence helpers. **Done:** `Store::plan_unscheduled` (autoplan, then sync) with `planned_note`; `recurrence` module: `next_occurrence` as the server's `spawn_next_occurrence` (month-end clamp, clock time kept across DST), `summary`, `Recurrence::CHOICES` and `rule_edit` | `api/tasks.rs` `Autoplan`, `behaviour/tasks/recurrence.md` | 2 |
| C7 | Today and week report calls. **Done:** already in the core as `Store::today` and `Store::week_report`; no change needed | `api/workspace.rs` `Today`, `Week`, `Report` | 4 |
| C8 | Calendar events: store collection or direct calls, with sealed text handling. **Done:** direct calls, not a collection, because the server expands repeating events per range and the change feed only marks the calendar stale. Event writes go through the outbox, which seals them with `Keys::events`; `Store::calendar` (`store/calendars.rs`) keeps the last 12 ranges sealed on disk, lays the waiting event writes over every answer, and builds the days from the kept ranges and local tasks when the server cannot be reached | `api/calendar.rs`, `Keys::events` | 5 |
| C9 | Routine run calls (start, advance). **Done:** direct typed calls, not outbox writes, because routine-runs.md has each press answered by the server and nothing queued; added `Store::open_run` (the run in progress on any device, else a new one; a routine not yet on the server is refused without a call), and the store now shows a routine's sent steps, in the order sent, before the server answers | `api/routines.rs` `StartRun`, `Advance` | 6 |
| C10 | Focus start, update, finish writes (types exist; check `Write` has them). **Done:** `Write::StartFocus`, `UpdateFocus` and `FinishFocus` already existed with their store handling and sync calls; no core change | `api/focus.rs`, `store/write.rs` | 7 |
| C11 | Search and Ask calls. **Done:** `Store::search` and `Store::ask` were already in the core; added `Store::search_here` (this device's records, for offline) and made `search` add the opened notes that match while the workspace encrypts its notes | `api/workspace.rs` `Search`, `api/ai.rs` `AskRequest` | 4 |
| C12 | AI run, providers, MCP servers, settings calls; streamed run results. **Done:** every call was already in the core from C1 (`start_ai_run`, `ai_run`, `apply_ai_action` sealing a new event, `reject_ai_action`, `undo_ai_action`, providers, MCP servers, web search, settings); the API does not stream (a run is polled with `GET /ai/runs/:id`), so nothing was added; accept goes to the server, not the outbox, as proposed-actions.md says. Added store tests for the run request and refusal and a 409 on Skip; provider, MCP server and settings calls are used by ST4 | `api/ai.rs` | 8 |
| C13 | Preference option lists in core (kit-spec 4.7). **Done:** `aquamarine_core::preferences` (`GROUPS` as `preference_fields.js`, `ACCENTS`, and `timezone_options` over the IANA names the server accepts, with the saved zone added when missing) | `docs/rewrite/kit-spec.md` 4.7 | 8 |
| C14 | Platform WebAuthn bridge for passkey registration | `api/settings.rs` `PasskeyOptions` | 10 |
| C15 | Open external browser and receive OAuth redirect. **Done:** `aquamarine_app::browser::Browser` in `Config` (the system browser; the gate's GitHub sign-in uses it too); the return is a `FocusScope` that holds the focus while the browser is in front and sees the window activation; the core calls already existed | `api/settings.rs` `Connect`, `Redirect` | 9 |
| C16 | Account-key and collection-encryption flows (create, rotate, grant, recovery code) | `api/keys.rs`, `crypto.rs`, `keys.rs` | 10 |
| C17 | Native file and folder picker, workspace folder service | `workspace_folder/` | 11 |

Suggested first small tasks: C1 (unblocks every unit), K4, C2, C3, then C4,
C6 for batch 2.
