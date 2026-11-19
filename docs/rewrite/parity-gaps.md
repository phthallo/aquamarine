# Slint client parity gaps

What the Tauri client (clients/app/src) did that the Slint client
(crates/aquamarine-app, crates/aquamarine-kit) does not, from a read-only
audit on 2026-11-15 after the cutover. Old paths are under clients/app/src,
new paths under crates/. Tick an item when it ships.

## Tier 1: broken or blocks normal use

Account and workspace
- [ ] Sign out from inside the app (old settings.tsx:185, palette shell.tsx:365; new only on gate/profile, gate.rs:542)
- [ ] Switch workspace and New workspace after sign-in (old shell.tsx:396-461, settings.tsx:143-151; new chooser only at sign-in, gate.rs:464-474)
- [ ] Delete workspace with the published-pages confirm and 409 retry (old settings.tsx:87-105,178-183; store.delete_workspace has no caller)
- [ ] "Sign in with GitHub" when the server offers GitHub and email (old gate.tsx:224-228; new gate.rs:245-249 goes straight to email)
- [ ] No-keychain fallback keeps keys in an app-data file (old device_key.ts:170; new gate.rs:182 offers session-only sign-in)

Pages
- [ ] Pages screen: tree with star, tags, edit time and header actions (old pages.tsx:38-67; new route shows "Not built yet", shell.slint:230)
- [ ] Archived pages list and Restore (old pages.tsx:53-64; new only the delete toast's Restore)
- [ ] Web links in notes open in the browser (old pages.tsx:217-221; new page.rs:521-525 shows a toast)
- [ ] Task and event references open from notes (old open_reference.ts; new page.rs:528-530 shows a toast)
- [ ] Extension references open their record: page.rs:526 passes no claims or extensions, so every one says the extension is not installed

Workspace (in progress)
- [ ] Screen widget renders the screen in the pane (old screen_widget.tsx:8-15; new widgets.rs:434)
- [ ] Drop preview: half-pane overlay, line under 100px (old workspace.tsx:430-448, styles/app.css:263-273; new workspace.slint:151-157)
- [ ] Dropping onto the main view with no panes (old workspace.tsx:465; new workspace.slint:553 needs panes)
- [ ] Icons: status bar Settings, notifications bell (drawn as a dot), tree New section/New folder, nav and palette stand-ins, offline sync glyph

Settings that save but do nothing
- [ ] date_format (old format.ts:42-80; new task_line.rs:52-59 always day-month)
- [ ] double_click_new_tab and double_click_ms (old click_open.ts; nothing reads them)
- [ ] Custom CSS rules beyond variables and the page font (old theme_styles.ts; new look.rs)

Extensions (People and Recipes depend on these)
- [ ] ui.image and ui.imageInput (old extensions/spec.json; new kit/src/extension/schema.rs:21)
- [ ] ui.mentions, recordLink, recordPicker, notePicker, tagPicker, choicesPicker (same files)
- [ ] ui.confirm: People's Delete buttons act without asking (community/people/main.js:383,467,504)
- [ ] Undo button on extension toasts (old notify.ts:6; new aquamarine-ext/src/lib.rs:464, shell.rs:368 drop toast.undo)

## Tier 2: lost workflows

Editor and pages
- [ ] Insert references and mentions with a picker (old reference_picker.tsx, page_editors.tsx:386-393,555-560)
- [ ] Linked records panel: page's tasks with Add task, project and routine chips, records linking here (old pages.tsx:479-512)
- [ ] Floating formatting toolbar on selection (old page_editors.tsx:350-369,494-546)
- [ ] Ctrl+K link dialog: no "editor.link" arm in kit/src/editor/note.rs:803-833; also shadows the palette's Cmd+K on macOS
- [ ] Ctrl/Cmd+click follows links while editing: page.rs never registers on_open_link; link_at covers URLs only
- [ ] Tables and callouts render (old markdown.ts:79-126; new kit/src/editor/style.rs:25-32)
- [ ] Web and server-attachment images load (new page.rs:916-924 loads local paths only)
- [ ] Archive from the page itself, page commands in the palette (old pages.tsx:232-276)
- [ ] Open in new tab and double-click in the page tree (old page_tree.tsx:188-190,229)
- [ ] Backlinks from tasks and extension records (old pages.tsx:506-509; new page.rs:581-594 notes only)
- [ ] Workspace folder mirrors tasks, layout, theme, settings and sections (old vault.ts:9-19,104-139; new notes only)
- [ ] File watcher on the workspace folder picks up edits at once (old vault.ts:246-272)

Tasks
- [ ] Project bar above the task views with counts (old projects.tsx:23-114)
- [ ] Drop a task on a project, Inbox or the sidebar's Today (old task_drop.ts)
- [ ] Drag tasks from Today cards, the tag screen and the calendar all-day row
- [ ] Click a #tag or project chip on rows and cards; tag colour menu anywhere (old shell.tsx:233-254)
- [ ] Tabs and panes keep their own task filter (old views.tsx:167-214); Today "Left today"/"Overdue" stats open filtered lists
- [ ] "Linked from" in the task editor; linked chips open their record (old record_links_field.tsx)
- [ ] Reorder projects by drag (old projects.tsx:45-74)

Shell and workspace
- [ ] Shell palette commands: New tab/page/project/folder/section, theme, Reload, Open workspace folder, Switch workspace, New workspace, Sign out (old shell.tsx:336-365)
- [ ] Drag between the tab strip and panes; sidebar nav, projects and routines into panes (old workspace.tsx:204-263)
- [ ] Sidebar nav: drag to reorder, right-click menu (open in new tab, move, hide), Inbox count badge (old sidebar.tsx:104-171)
- [ ] Task list widget keeps its view and filters; Note widget renders Markdown with links (old widgets.tsx:248-289)
- [ ] Remove a pane on narrow screens (old workspace.tsx:420-422)
- [ ] Offline and back-online toasts (old shell.tsx:88-91); running-focus link in the status bar (old shell.tsx:432-434)

Settings and keys
- [ ] New MCP token with keys, MCP changes list with Undo, Revoke and re-key (old settings/devices.tsx)
- [ ] Add a passkey (old passkeys.tsx:42-44; new passkeys.slint:79-83 says not available)
- [ ] GitHub device-code fallback (old gate.tsx:238-270)

AI
- [ ] AI bar sends selected, focused and hovered tasks, events and pages (old ai_bar.tsx:26-37; new ai_bar.rs:388)
- [ ] Full Markdown in AI replies and Ask answers, with clickable links (new search.rs:333)

## Tier 3: polish

- Widget fixes: Counts Today/Overdue open filtered lists; Tags widget is a workspace tag cloud with counts; TOC jumps to the heading; Calendar widget opens the day's tasks and follows week_start; Links widget creates missing pages; Routine step emoji
- Drag from widget, search and tag-screen rows into panes; widget tabs as drag handles; routines draggable
- Extension: view icons, "Extension settings" menus on tabs and widgets, palette "<Extension>: name" labels, data-key shortcuts, ui.sortable, ui.date relative times, Rescan extensions folder
- Editor: outline in read mode, list/task/quote shortcuts and Tab indent, missing-link styling, live reference labels and icons, "Edited 3m ago", frontmatter fields in source mode, empty-page hint
- Publish: toolbar button with "changes not published" dot, Copy link and Unpublish outside the panel, Open page button
- Tasks: Events section on the tag screen, New task and Autoplan in the Tasks header, tag colours on chips and calendar blocks, 12h clock on cards, calendar drop preview length
- Settings: Sync group (server, last sync, error), settings/integrations/<id> deep link, theme file export/import, preset preview grid and colour picker, onboarding look previews
- Shell: middle-click closes a tab, sidebar resizer double-click reset, Mod+P and Mod+Shift+F, Widgets tray tile icons, dates older than a day shown as dates
