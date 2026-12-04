# Keyboard shortcut inventory

Every keyboard shortcut in today's client (`clients/app`) and the extension API, as input to the kit's shortcut registry (`crates/aquamarine-kit/src/shortcuts`). The registry's default set (`shortcuts/defaults.rs`) is built from this table.

- **Mod** is Ctrl on Windows and Linux and Cmd on macOS. Today's code checks `ctrlKey || metaKey`, so Cmd also works on Windows and Linux and Ctrl also works on macOS. The registry binds only one of them per platform (`Primary`).
- **Scope** uses the registry's levels: global (any screen), screen (one screen is shown), component (a focused component), text (a focused text field or editor).
- **Status**: `removed` marks a chord the owner removed (Shell question 2 in `docs/behaviour/owner-questions.md`). `C1` to `C8` refer to the conflicts below the table.
- Paths are relative to `clients/app/src/` unless they start with `clients/`.
- **Web app.** A browser keeps Mod+N, R, T, W, P, Tab and the digits for itself, so the app binds them only on the desktop (`platform.ts`, `desktopKeys`). In the web app, Capture is Alt+N (⌥N) and the four screens are Alt+1 to Alt+4 (⌥1 to ⌥4), matched by key position; on macOS these apply only outside text fields, where Option types a character. The palette and the `?` list show the key for the platform the app runs on. Mod+T, W, Tab and R have no web key.

## Shell and workspace

| macOS | Windows / Linux | Action | Scope | Source | Status |
|---|---|---|---|---|---|
| ⌘K | Alt+K | Open palette | global | `screens/shell.tsx:207`, `screens/palette.tsx:41` | C1 |
| ⌘K | Ctrl+K | Open palette (earlier chord) | global | `screens/shell.tsx:214` | removed, C1 |
| ⌘P | Ctrl+P | Open palette (earlier chord) | global | `screens/shell.tsx:214` | removed |
| ⇧⌘F | Ctrl+Shift+F | Open palette (earlier chord) | global | `screens/shell.tsx:214` | removed |
| ⌘J | Ctrl+J | Ask AI; text selected on screen goes with the question | global | `screens/shell.tsx` (`keydown`) | Ctrl+Shift+J does the same |
| ⌘N | Ctrl+N | Capture (desktop app) | global | `screens/shell.tsx` (`keydown`) | |
| ⌥N | Alt+N | Capture (web app) | global | `screens/shell.tsx` (`webKey`) | |
| ⌘R | Ctrl+R | Sync now (desktop app) | global | `screens/shell.tsx` (`keydown`) | |
| ⌘1 to ⌘4 | Ctrl+1 to Ctrl+4 | Go to Today, Calendar, Lists, Notes (desktop app) | global | `screens/shell.tsx` (`keydown`) | |
| ⌥1 to ⌥4 | Alt+1 to Alt+4 | Go to Today, Calendar, Lists, Notes (web app) | global | `screens/shell.tsx` (`webKey`) | |
| ? | ? | Show the keyboard shortcuts, outside text fields | global | `screens/shell.tsx` (`keydown`) | |
| ⌘T | Ctrl+T | New workspace tab | global | `screens/workspace.tsx:706` | |
| ⌘W | Ctrl+W | Close workspace tab | global | `screens/workspace.tsx:707` | |
| ⌘Tab | Ctrl+Tab | Next workspace tab | global | `screens/workspace.tsx:708` | C2 |
| ⇧⌘Tab | Ctrl+Shift+Tab | Previous workspace tab | global | `screens/workspace.tsx:708` | C2 |
| ⎋ | Esc | Close the sidebar drawer | component (drawer) | `screens/shell.tsx:201` | C6 |
| ← → | Left, Right | Resize the sidebar by 16 px | component (resizer) | `screens/sidebar.tsx:224` | |
| ⌦ | Delete | Close the focused workspace tab | component | `screens/workspace.tsx:353` | |
| ⌦ | Delete | Remove the focused widget | component | `screens/workspace.tsx:518` | |
| ← ↑ / → ↓ | arrows | Previous / next widget tab | component | `screens/workspace.tsx:542` | |
| ⇧ + arrow | Shift+arrow | Dock the widget left, right, top or bottom | component | `screens/workspace.tsx:542` | |
| arrows | arrows | Move a pane divider | component (resizer) | `screens/workspace.tsx:484`, `:597` | |

## Screens

| macOS | Windows / Linux | Action | Scope | Source | Status |
|---|---|---|---|---|---|
| ⌘E | Ctrl+E | Pages: switch editor mode | screen (Pages) | `screens/pages.tsx:283` | C3 |
| ⌘S | Ctrl+S | Pages: save | screen (Pages) | `screens/pages.tsx:288` | C3 |
| ↩ | Enter | Pages: confirm title | text | `screens/pages.tsx:317` | C8 |
| 1 to 9 | 1 to 9 | Focus (idle): start the nth task | screen (Focus) | `screens/focus.tsx:191` | C4 |
| S | S | Focus (idle): start | screen (Focus) | `screens/focus.tsx:192` | C4 |
| P | P | Focus (idle): pick a task | screen (Focus) | `screens/focus.tsx:193` | C4 |
| ⌘E | Ctrl+E | Focus: finish now | screen (Focus) | `screens/focus.tsx:200` | C3 |
| ⌘S | Ctrl+S | Focus: add a subtask | screen (Focus) | `screens/focus.tsx:201` | C3 |
| E | E | Focus: finish | screen (Focus) | `screens/focus.tsx:203` | C4 |
| + or = | + or = | Focus: extend | screen (Focus) | `screens/focus.tsx:204` | C4 |
| - | - | Focus: shorten | screen (Focus) | `screens/focus.tsx:205` | C4 |
| A | A | Focus: toggle auto-extend | screen (Focus) | `screens/focus.tsx:206` | C4 |
| / | / | Focus: open actions | screen (Focus) | `screens/focus.tsx:207` | C4 |
| Space | Space | Focus: pause | screen (Focus) | `screens/focus.tsx:208` | C4 |
| ↩ | Enter | Focus: edit the task | screen (Focus) | `screens/focus.tsx:209` | |
| ↩ / ⎋ | Enter / Esc | Focus: add or cancel a subtask | text | `screens/focus.tsx:332` | C8 |
| ⌘↩ | Ctrl+Enter | Calendar: save the event | component (form) | `screens/calendar.tsx:565` | |
| ⎋ | Esc | Calendar: cancel a drag | component (drag) | `screens/calendar.tsx:234` | |
| ⌘↩ | Ctrl+Enter | Task editor: save | component (form) | `screens/task_editor.tsx:244` | |
| ↩ | Enter | Task editor: add a subtask | text | `screens/task_editor.tsx:344` | C8 |
| ↩ | Enter | Tasks: save the quick-add task (Shift+Enter is a newline) | text | `screens/tasks.tsx:129` | C8 |
| ↩ | Enter | AI bar: send (Shift+Enter is a newline) | text | `screens/ai_bar.tsx:161` | checks composition |
| ↑ ↓ | Up, Down | Settings: previous / next tab | component (tabs) | `screens/settings.tsx:108` | |
| ← → | Left, Right | Settings: previous / next tab | component (tabs) | `screens/settings.tsx:109` | |
| ↩ | Enter | Sign-in and setup: continue | text | `screens/gate.tsx:28` | C8 |
| ↩ / ⎋ | Enter / Esc | Publish: save or cancel the slug | text | `screens/publish.tsx:233` | C8 |
| ↩ | Enter | Publish: set the password | text | `screens/publish.tsx:242` | C8 |
| ⎋ | Esc | Page link editor: cancel | text | `screens/page_editors.tsx:184` | |

## Lists, trees and pickers

| macOS | Windows / Linux | Action | Scope | Source | Status |
|---|---|---|---|---|---|
| ↓ or J | Down or J | Next row | component (list) | `keys.ts:42` | |
| ↑ or K | Up or K | Previous row | component (list) | `keys.ts:43` | |
| ↖ / ↘ | Home / End | First / last row | component (list) | `keys.ts:44` | |
| ↩ | Enter | Open the row | component (list) | `keys.ts:46` | |
| Space or X | Space or X | Check the row | component (list) | `keys.ts:51` | |
| F | F | Start focus on the row's task | component (list) | `keys.ts:55` | |
| ⎋ | Esc | Leave the list | component (list) | `keys.ts:59` | C6 |
| ↑ ↓ ↩ | Up, Down, Enter | Palette: move, run | text | `screens/palette.tsx:142` | C8 |
| F2 | F2 | Page tree: rename | component (tree row) | `screens/page_tree.tsx:230`, `:265` | |
| ↩ | Enter | Page tree: expand or collapse | component (tree row) | `screens/page_tree.tsx:265`, `:312` | |
| ↩ / ⎋ | Enter / Esc | Page tree: confirm or cancel a rename | text | `screens/page_tree.tsx:111` | C8 |
| arrows | arrows | Colour swatches: previous / next | component (swatches) | `screens/shared_fields.tsx:79` | |
| ↑ ↓ ↩ ⎋ ⌫ | Up, Down, Enter, Esc, Backspace | Choice picker: move, choose, close, remove the last choice | text (picker) | `screens/shared_fields.tsx:175` | C8 |
| ↑ ↓ ↩ ⎋ ⌫ | Up, Down, Enter, Esc, Backspace | Record links field: same as the choice picker | text (picker) | `screens/record_links_field.tsx:53` | C8 |
| ↑ ↓ ↩ ⇥ ⎋ | Up, Down, Enter, Tab, Esc | Reference picker: move, choose, close | text (picker) | `screens/reference_picker.tsx:108` | C8 |
| ⎋ | Esc | Tag menu: close | component (menu) | `screens/tag_menu.tsx:40` | |
| ⎋ | Esc | Cancel a drag | component (drag) | `dnd.ts:118` | |
| ↑ ↓ ↖ ↘ ↩ Space ⎋ ⇥ | Up, Down, Home, End, Enter, Space, Esc, Tab | Dropdown: move, choose, close; a letter jumps to the first match | component (dropdown) | `site.ts:141` | |

## Editor

The rich editor (`editor/rich.ts`) and the source editor (`editor/source.ts`) use CodeMirror and ProseMirror key names; `Mod` is Cmd on macOS and Ctrl elsewhere.

| macOS | Windows / Linux | Action | Scope | Source | Status |
|---|---|---|---|---|---|
| ⌘B | Ctrl+B | Bold | text (editor) | `editor/rich.ts:159`, `editor/source.ts:23` | |
| ⌘I | Ctrl+I | Italic | text (editor) | `editor/rich.ts:159`, `editor/source.ts:23` | |
| ⇧⌘X | Ctrl+Shift+X | Strikethrough | text (editor) | `editor/rich.ts:159`, `editor/source.ts:23` | |
| ⌘` | Ctrl+` | Inline code | text (editor) | `editor/rich.ts:159`, `editor/source.ts:23` | |
| ⌥⌘0 | Ctrl+Alt+0 | Paragraph | text (editor) | `editor/rich.ts:159` | C7; Windows now Alt+0 |
| ⌥⌘1 to ⌥⌘3 | Ctrl+Alt+1 to Ctrl+Alt+3 | Heading 1 to 3 | text (editor) | `editor/rich.ts:159` | C7; Windows now Alt+1 to Alt+3 |
| ⇧⌘7 | Ctrl+Shift+7 | Numbered list | text (editor) | `editor/rich.ts:159` | replaced by palette command and Markdown typing; Shift+digit depends on layout |
| ⇧⌘8 | Ctrl+Shift+8 | Bulleted list | text (editor) | `editor/rich.ts:159` | replaced by palette command and Markdown typing; Shift+digit depends on layout |
| ⇧⌘9 | Ctrl+Shift+9 | Task list | text (editor) | `editor/rich.ts:159` | replaced by palette command and Markdown typing; Shift+digit depends on layout |
| ⇧⌘. | Ctrl+Shift+. | Quote | text (editor) | `editor/rich.ts:159` | replaced by palette command and Markdown typing; Shift+digit depends on layout |
| ⌘Z / ⇧⌘Z | Ctrl+Z / Ctrl+Shift+Z, Ctrl+Y | Undo / redo | text (editor) | `editor/rich.ts:298` | |
| ↩ ⇥ ⇧⇥ | Enter, Tab, Shift+Tab | Split, indent, outdent a list item | text (editor) | `editor/rich.ts:305` | |
| ⌘K | Ctrl+K | Insert a link | text (editor) | `editor/rich.ts:337`, `editor/source.ts:37` | C1 |
| ⇧⌘M | Ctrl+Shift+M | Switch between normal and source mode | text (editor) | new in the rewrite: `editor.toggle-source` | Not bound in `clients/app`; Ctrl/Cmd+E (Pages) switches the editor mode there. Ctrl+Shift+E is the IBus emoji picker on Linux |
| ⇧⌘↩ | Ctrl+Shift+Enter | Pages: turn writing mode on or off (Esc leaves it) | screen (Pages) | `screens/pages.tsx` (`shortcut`) | |
| ⌥↩ | Alt+Enter | Note suggestions: open the suggestion at the caret | text (editor) | `screens/note_suggestions.tsx` | |

## Extension API

| macOS | Windows / Linux | Action | Scope | Source | Status |
|---|---|---|---|---|---|
| any modified chord, ⎋ | any modified chord, Esc | Forwarded from the extension frame to the app's shell handler | screen (extension view) | `extensions/frame.js:726`, `extensions/frame_host.ts:262`, `extensions/view.tsx:148` | |
| any bare key | any bare key | A button with `key` (rendered as `data-key`) is clicked when the key is pressed outside a text field | screen (extension view) | `extensions/ui.js:340`, `extensions/frame.js:735`, `extensions/spec.json` | C5 |
| N | N | `ui.crud`: new record | screen (extension view) | `extensions/ui.js:628` | C5 |
| E | E | `ui.crud`: edit record | screen (extension view) | `extensions/ui.js:656` | C4, C5 |
| ⎋ | Esc | `ui.crud`: back to the list | screen (extension view) | `extensions/ui.js:656` | C6 |
| ⎋ | Esc | More menu, combo box, tag picker, chip chooser: close | component | `extensions/frame.js:178`, `:256`, `:351`, `:413` | |
| ⌥↑ / ⌥↓ | Alt+Up / Alt+Down | Move a sortable item up / down | component (sortable) | `extensions/frame.js:520` | |
| ⌥⇧A | Alt+Shift+A | Browser extension: capture the page | browser | `clients/extension/manifest.json` | outside the app |

Community extensions in the repository bind no shortcuts.

## Counts

- 92 rows (line numbers in the Source column are from an older commit and may have drifted; search the named function): 22 shell and workspace, 29 screens, 18 lists, trees and pickers, 15 editor (one new in the rewrite), 8 extension API (one of them the browser extension, outside the app).
- 3 removed: Ctrl/Cmd+K, Ctrl/Cmd+P and Ctrl/Cmd+Shift+F as palette chords. Alt+K, and Cmd+K on macOS, stays.
- 8 conflicts today, C1 to C8.

## Conflicts today

- **C1. Cmd+K on macOS opens the palette and inserts a link.** The shell skips presses the editor already handled (`shell.tsx:200`), so in the editor Cmd+K inserts a link and elsewhere it opens the palette. The removed Ctrl+K had the same overlap on Windows and Linux. Registry: `editor.link` is a text-field binding that shadows `palette.open`; the palette chord works everywhere outside the editor.
- **C2. Cmd+Tab and Cmd+Shift+Tab on macOS are the system app switcher.** The app never receives them, so workspace tab switching has no working chord on macOS. Registry: these are system chords nobody can bind, and the defaults use Ctrl+Tab and Ctrl+Shift+Tab on every platform.
- **C3. Mod+E and Mod+S are bound by both Pages and Focus.** Focus listens on the document whenever it is shown in any pane (`focus.tsx:178`), so with Pages and Focus open side by side both handlers run and listener order decides. Registry: the two screens are sibling scopes; only the focused screen's binding runs.
- **C4. Focus's bare-letter keys run in every pane.** E (finish), and 1 to 9, S, P, A, / and Space, fire whenever Focus is on screen and the keyboard is not in a text field, even with focus in another pane. Focus listens on the document (`focus.tsx:213`) and an extension view on the window (`extensions/view.tsx:148`), so with both on screen Focus takes E first and `ui.crud`'s Edit never runs. Registry: screen bindings only see presses from their own focus chain.
- **C5. Extensions bind any bare key with no check.** `data-key` takes any key, including the shell's and Focus's, and two buttons on one view can share a key. Registry: extension bindings go through conflict detection and cannot take reserved chords.
- **C6. Esc means three things at once.** The drawer close (`shell.tsx:201`) runs before the list's Leave and an extension's Back, so Esc with the drawer open never reaches the list or the view. Registry: Esc binds per component; the innermost focused one wins.
- **C7. Ctrl+Alt+digit is AltGr on Windows.** Windows reports AltGr as Ctrl+Alt, and on German, Polish and other layouts AltGr+0, 2 and 3 type `}`, `²` and `³`. The editor's heading chords take those characters away. Registry: on Windows, paragraph and headings 1 to 3 use Alt+0 to Alt+3; macOS keeps ⌥⌘0 to ⌥⌘3 and Linux keeps Ctrl+Alt+0 to Ctrl+Alt+3.
- **C8. Enter submits during input method composition.** Only the AI bar checks `isComposing` (`ai_bar.tsx:161`). Every other Enter handler marked C8 submits the text field while a Chinese, Japanese or Korean candidate is being chosen. Registry: no binding runs while a composition is in progress.

**Layout note.** The editor's Mod+Shift+7, 8, 9 and . depend on the keyboard layout: Shift+7 types `&` on US and `/` on German layouts, and Slint reports the shifted character. The registry rejects Shift with a digit or symbol, so these four actions have no chord. They stay reachable as palette commands, from the toolbar and by Markdown typing (`- `, `1. `, `[ ] `, `> `).
