# Kit spec

Output of the Phase 0 duplication inventory of the Rust rewrite.
It lists every distinct component `aquamarine-kit` needs, how the extension
vocabulary maps onto them, the slots extensions can add to, the logic that
moves to `aquamarine-core`, and the keyboard handlers the shortcut registry
replaces.

Sources: three read-only inventories (screens and views; `src/ui`, extensions
and core modules; Rails `app/**` and `clients/extension`) and
`docs/rewrite/theme-audit.md` for component tokens. Line numbers are from the
worktree at commit `8f18d0a`. Claims taken from the inventories were spot
checked, not all re-verified; section 7 and the last section list what was not.

Paths are relative to `clients/app/src/` unless they start with `app/`,
`clients/`, `community/`, `docs/` or `test/`. "Screens" means `screens/**` and
`views/**`.

## 1. Kit components

### Conventions

- Accessible role uses Slint's `AccessibleRole` names. A component cannot be
  built without a role and a label (kit rule in the plan).
- States: D default, H hover, F focus, P pressed, X disabled, L loading,
  E error. Only the states that apply are listed. Components that open or
  select add their own (open, selected, checked, current, expanded).
- Theme tokens are the component and region tokens in
  `docs/rewrite/theme-audit.md` section 3. "global" means the component reads
  only global tokens because the audit defines none for it. These are gaps
  to fill when the schema is written (section 7, question 9).
- "Wraps" is the Slint std-widget the component builds on. "none" means it is
  built from kit primitives. Whether a std-widget fits is checked in the
  Phase 1 accessibility spike, so every "wraps" entry is a proposal.
- "Replaces" gives up to three `path:line` sites and a count. Counts come
  from the greps listed in the inputs; `G*` ids are the screens inventory's.
- Variants named in the plan's `{ "button": { ... } }` form are the values an
  extension may choose.

### 1.1 Buttons and toggles

| Component | Variants | States | Role | Theme tokens | Wraps | Replaces |
|---|---|---|---|---|---|---|
| Button | default, primary, outline, ghost, destructive, link, quiet; size sm, default, lg; optional confirm dialog | D H F P X L | button | `button.*` (radius, weight, bg, ink, border, ring, shadow, edge, hover-effect, pressed-effect, brackets), `button.primary.*` | Button | `ui/button.tsx` (37 importers, 174 `<Button` uses in screens); raw `<button>` in screens, views and `extensions/ui.js` (122 in `src`, section 6); `.btn` classes in `app/assets/stylesheets/application.css:260-279`; popup and options buttons in `clients/extension`. Examples: `screens/shell.tsx:416`, `screens/today.tsx:147`, `extensions/ui.js:329` |
| IconButton | glyph or Lucide icon; sizes | D H F P X, expanded, pressed | button | `icon-button.*`, falls back to `button.*` | Button | `icon-btn` 15 sites (`screens/shell.tsx:416-419`, `screens/workspace.tsx:363`, `screens/widgets.tsx:228`), `tool` 7 sites (`screens/shell.tsx:387-411`). Two class bundles for one control |
| AdaptiveButton | label plus icon; icon-only at or below a tile size; `never` | as Button | button | `button.*` | none | `ui/adaptive-button.tsx`; `ui.js:351-383` (CSS version) |
| ActionBar (overflow) | actions with `collapse: compact\|medium\|never`, primary action | as Button, plus menu open | group, with a menu button | `button.*` | none | `ui/overflow-menu.tsx:47` (4 uses: `screens/pages.tsx`, `routines.tsx:52`, `today.tsx`, `views.tsx`); `ui.js:363` plus `extensions/frame.js:171` |
| Stepper (previous, today, next) | text arrows, icons | D H F P X | group | `button.*` | none | 4 copies: `screens/calendar.tsx:303-305`, `screens/week_card.tsx:41-43`, `views/task_views.tsx:286-288`, `screens/widgets.tsx:228-230` |
| CheckButton (round completion toggle) | task, subtask | on, off, X | checkbox | `check-button.*` | none | `screens/tasks.tsx:78`, `views/task_views.tsx:329`, `screens/focus.tsx:304,319` (4). `focus.tsx:304` has no on state; two render a text check mark |
| SegmentedControl | text, icon, toggle pill with check | selected per option, X | radio-group with radio-button children (or tab-list; decide in the accessibility spike) | global (the audit has no `segment` token; the extension options page copies `.segment`, `clients/extension/options.html:7-35`, with drift) | none | 6 hand-made groups, all `aria-pressed` buttons: `screens/preference_control.tsx:27-30`, `calendar.tsx:296-298,572-574`, `onboarding.tsx:56`, `pages.tsx:334-337`, `publish.tsx:205`; `ext-toggle` (1 extension); `clients/extension/options.js:203` |
| Switch | label, description | on, off, F, X, E | switch | global | Switch | `ui/switch.tsx` (1 importer, `screens/focus.tsx:350`). Every other on/off is a raw checkbox |
| Checkbox | inline with label, with hint, indeterminate | checked, F, X, E | checkbox | global | CheckBox | `ui/checkbox.tsx` (0 importers); 16 raw `type="checkbox"` in 9 files (`screens/routines.tsx:204-220`, `settings/devices.tsx:142`, `settings/ai.tsx:261`); `ext-check` (4 uses) |
| CheckboxGroup / Checklist | list of checkboxes that fire an action | as Checkbox | group | global | none | `ui.checklist` (`ui.js:296`); `ext-fieldset` in `ui.js` form fields; `clients/extension/popup.js:56-90` task rows |
| Select | single, labelled, optional None | open, F, X, E, selected | combobox | global | ComboBox | `ui/select.tsx` (0 importers); 16 native `<select>` in 10 files (`screens/preference_control.tsx:35`, `task_editor.tsx:255-280`, `settings/ai.tsx:110,177,280`); `ui.js` enum fields |
| ColorSwatches | colour radio group, preset tiles | selected, F | radio-group | global | none | `screens/shared_fields.tsx:75-103` (used at `tag.tsx:45`, `tag_menu.tsx:64`, `projects.tsx:184`); separate copies at `preference_control.tsx:40-42`, `settings/theme.tsx:31,109,183`; `clients/extension/options.js` |

### 1.2 Text input and forms

| Component | Variants | States | Role | Theme tokens | Wraps | Replaces |
|---|---|---|---|---|---|---|
| TextField | text, email, url, password, number (with unit), time | D H F X E | text-input | `text-input.*` | LineEdit | `ui/text-field.tsx` (1 importer: `screens/gate.tsx`, 5 inputs); 60 raw `<input>` in screens (`routines.tsx:187-219`, `focus.tsx:324`, `publish.tsx:232,242`, `settings/ask_key.tsx:41`); `ui.js` field kinds; `clients/extension/options.html` |
| SearchField | with clear, debounced | D F X, searching | text-input (search) | `search-box.*`, `text-input.*` | LineEdit | `ext-search`, `ui.list` toolbar (`ui.js:408`); search inputs in `screens/search.tsx`, `palette.tsx`, `views/task_filters.tsx:81` |
| TextArea | plain, auto-growing, Enter submits, one-per-line (`lines`), monospace code | D F X E | text-input (multi-line) | `text-input.*` | TextEdit | `screens/ai_bar.tsx:184`, `tasks.tsx:124`, `task_editor.tsx:308`; `ext-notes`; `clients/extension/popup.html`, options css field |
| DateField / DateTimeField / TimeField | date, datetime-local, time | D F X E, empty | text-input with a picker popup | `text-input.*` | DatePickerPopup, TimePickerPopup if the pinned Slint version has them | `screens/shared_fields.tsx` `DateField`, `task_editor.tsx`, `calendar.tsx` EventEditor, `views/task_filters.tsx:86,87` (7 `type="date`); `ext-date`, `ext-date-input` |
| Field | label, hint, error, required mark; inline or grid | D, E | group | global | none | `screens/shared_fields.tsx` `Field` (25 uses, 5 files); settings `Row` (52 uses, 16 files, section 7 question 3); raw `div.field` (`gate.tsx:67,274,287,314,357`, `onboarding.tsx:111,145`); `ui/label.tsx` (0 importers); `ext-field`; Rails `.field` (5) |
| Form / FormActions | schema-driven; Save, Cancel, Delete order fixed; Mod+Enter submits | D, saving, E | group | `button.*` | none | `form-actions` 11 in 9 files (`screens/confirm.tsx:26`, `calendar.tsx:611`, `routines.tsx:230`, `task_editor.tsx:348`); `ui.form` (`ui.js:229`); `ext-form` |
| Picker (combobox with suggestions) | single value, notes source | open, active option, empty, searching, X, E | combobox with list | `text-input.*`, `chip.*` | none | `screens/shared_fields.tsx:120-235`, `record_links_field.tsx:51-94`, `reference_picker.tsx:101-130`, `extensions/frame.js:208-305` (`combo`, `notePicker`); `site.ts:75-170`. 5 listbox and 3 combobox sites in screens |
| ChipInput | free text plus suggestions (tags), fixed options (choices), record source with icons | as Picker, chip removing | combobox with list | `chip.*`, `text-input.*` | none | `frame.js:307-441` (`tagPicker`, `chipChooser`, `choicesPicker`, `recordPicker`, with duplicate paint code at `:322-343` and `:384-407`); `screens/shared_fields.tsx:200-202` removable chip; `ui.tagPicker`, `ui.choicesPicker`, `ui.recordPicker` |
| ImageInput | pick, shrink to 1024 px and 200 KB, preview | D, L, E | button | `button.*` | none | `extensions/frame.js:460-501`; `ui.imageInput` (`ui.js:318`); `ext-photo-field` |
| ListToolbar | search, sort select, filter selects, Clear, Show more | D | toolbar | `search-box.*`, `button.*` | none | `ui.list` (`ui.js:408-490`); `views/task_filters.tsx` |

### 1.3 Overlays and menus

| Component | Variants | States | Role | Theme tokens | Wraps | Replaces |
|---|---|---|---|---|---|---|
| Dialog | default (centred), launcher (pinned near top, no close button); imperative open that returns a result | open, close, saving, record deleted | dialog | `card.*`, global `shadow` | none (std-widgets has popup windows only) | `ui/dialog.tsx` (12 importers); 11 copies of `render(() => <Dialog ...>)` plus `queueMicrotask(dispose)` (`screens/confirm.tsx:18`, `icon_picker.tsx:24`, `task_editor.tsx:42`, `calendar.tsx:438`) |
| ConfirmDialog | title, body, confirm label, danger | open | alertdialog | as Dialog, `button.*` | none | `screens/confirm.tsx`; 34 `confirm(` calls in 21 files; `data-confirm*` (`frame.js:589-598`); `ui.confirm` |
| Drawer | start edge, at most 300 px and 85% of the window | open | dialog | the region's fill, `overlay.shadow` | none | the narrow-window sidebar in `screens/shell.tsx` |
| LauncherList (palette and record picker) | commands, records | open, active option, empty "Nothing matches" | dialog with list | as Dialog | none | `screens/palette.tsx:141-168`, `widgets.tsx:87-116` (`pickRecord`, no keyboard navigation), `search.tsx` |
| Popover | anchored, clamped to the window | open | dialog (non-modal) | `card.*` | none | `ui/popover.tsx` (2 importers); hand-clamped `screens/tag_menu.tsx:60`, `reference_picker.tsx:129`, `page_editors.tsx:166` (3 `<Portal`) |
| DropdownMenu | items, shortcut hint, check item, radio item, sub-menu | open, F, X, checked | menu | `card.*`, `nav-item.*` for hover | none | `ui/dropdown-menu.tsx` (3 importers); `<details>` menu `extensions/frame.js:171-186`; `site.ts` dropdown |
| ContextMenu | as DropdownMenu, danger item | open, F, X | menu | as DropdownMenu | none | `ui/context-menu.tsx` (3 importers: `sidebar`, `page_tree`, `extensions/menu.tsx`) |
| Tooltip | text, shortcut | open | tooltip | global | none | `ui/tooltip.tsx` (0 importers); `title=` attributes; `ext-chart-tip` |
| Toast | text, optional Undo, error and warning longer | visible | status | global | none | `notify.ts:6` (hand-built button at `:17`); `{ toast, undo }` in extension action results |

### 1.4 Navigation and layout

| Component | Variants | States | Role | Theme tokens | Wraps | Replaces |
|---|---|---|---|---|---|---|
| Tabs | horizontal, vertical, closable, draggable, link tabs (navigation) with count | selected, F, X, roving focus | tab-list, tab | `tab.*` | TabWidget (proposal; the app needs closable and draggable tabs) | `ui/tabs.tsx` (0 importers); `screens/settings.tsx:118-120`, `workspace.tsx:343-358,405-416,505-523` (4 `tablist`, 5 `tab`); `ui.tabs` (`ui.js:324`) |
| Tree (rows for note, folder, section) | expanded, renaming, drop before, after or into | selected, X | tree, tree-item | `nav-item.*` | none | `screens/page_tree.tsx:226,259,312` (folder and section rows are near copies); `sidebar.tsx` |
| NavItem | with glyph, count, current bar | D H F, current | button | `nav-item.*` | none | `screens/shell.tsx`, `sidebar.tsx` nav links and `button.nav` |
| Resizer | horizontal, vertical; pointer plus arrow keys | D F, dragging | separator | global | none | `screens/sidebar.tsx:214-223` (arrows plus or minus 16 px), `workspace.tsx:476-484` (arrows plus or minus 5 percent) |
| Toolbar | icon row, format bar | D | toolbar | `button.*` | none | `screens/projects.tsx:82`, `page_editors.tsx:169` |
| BackButton | text, with arrow | as Button | button | `button.*` | none | `ext-back` (6 uses) |
| PageHeader / Heading / Section | title, actions slot, count, divider | D | text (heading) | `page-header.*`, `page-heading.*`, `sidebar-heading.*` | none | `Section` `screens/today.tsx:23`; inline sections in 7 files (15 `class="section`); `ext-profile`; Rails `header h1` |
| Card | plain, soft, with hover | D H | group | `card.*` | none | Rails `.card`; `screens/today.tsx` `DashboardCard`; `.card` in `styles/app.css` |
| Stack / Row (layout) | gap from spacing tokens, wrap, trailing slot | none | none | `space`, `row` (global) | none | 26 `style={{` in 17 files (spacing literals in `settings/account_key.tsx:179,194`, `devices.tsx:153,163`); `ext-row`, `ext-repeat`, `ext-inline`, `ext-foot`; Rails `margin-top:16px` (7 sites) |
| Separator | horizontal, vertical | none | none | `separator` region token | none | `ui/separator.tsx` (0 importers) |

### 1.5 Lists, rows and display

| Component | Variants | States | Role | Theme tokens | Wraps | Replaces |
|---|---|---|---|---|---|---|
| RowList / ListRow | button, link or static; leading icon or avatar, title, subtitle, trailing time or count; archived with Restore | D H F, selected, archived, X | list, list-item | `task-row.*` for hover and divider | ListView | `page-row` 9 sites (`screens/focus.tsx:260,399`, `pages.tsx:57`, `tag.tsx:60,72`, `search.tsx:102-138`); `a.recent` `widgets.tsx:356`; `notif` `notifications.tsx:40`; `ext-rows`, `ext-person`, `ext-item`; Rails `.published-list` |
| TaskRow / TaskCard | row, card, compact, subtask, next card | done, overdue, dragging, X | list-item | `task-row.*`, `check-button.*` | none | `screens/tasks.tsx:78-90`, `views/task_views.tsx:294-340`, `focus.tsx:318-321`, `today.tsx:232`; `clients/extension/popup.js:56-90` |
| SortableList | pointer drag and Alt+Up/Down; drop before or after; vertical or horizontal | dragging, drop target | list | `task-row.*` | none | `reorderTarget` x2 (`screens/tasks.tsx:25`, `projects.tsx:45`), `listTarget` (`workspace.tsx:178`), `dnd.ts:100-160`, `extensions/frame.js:510-558`; 27 `draggable(` and 9 `dropTarget(` sites; `ui.sortable` |
| SettingsRow | label, hint, control; with destructive action; with secret | D | group | global | none | `screens/settings/row.tsx` `Row` (52 uses); 8 settings lists built on `<For fallback=Row>` plus `confirm()` plus `attempt()` (`settings/passkeys.tsx:33-40`, `members.tsx:40-43`, `webhooks.tsx:50-54`, `domains.tsx:63-68`) |
| SecretDisplay | token, pairing code, large copyable code; copy button | D, copied | text with button | `text-input.*` | none | `class="token"` 4 sites (`settings/account_key.tsx:128,148`, `devices.tsx:112`, `webhooks.tsx:45`); copy only at `publish.tsx:180`; `clients/extension/options.html:53-65` |
| Table | sortable headers, row link, end-aligned columns | D H, sorted | table | global | StandardTableView | `settings/domains.tsx:73`, `week_card.tsx` (3 `<table`); `ui.table` (`ui.js:491`) |
| DescriptionList | stacked, inline facts | D | list | global | none | `ext-facts-list`, `ext-facts`; `dl` in `ui.crud` |
| StatTile | number, label, hint; as button | D H F | group | `card.*` | none | `screens/today.tsx:214`, `widgets.tsx:335`, `week_card.tsx` `stat`; `ui.stats` (`ui.js:285`) |
| ProgressBar | determinate, over limit, with text | D | progress-indicator | global | ProgressIndicator | 5 sites (`screens/focus.tsx:308`, `routines.tsx:335`, `today.tsx:199`, `onboarding.tsx:120`); `ui.progress`; `<progress>` in extension HTML |
| Chart | bar, line, spark; accessible data table; hover tip | D, hover | image with a text alternative | global | none | `extensions/frame.js:17-165`; `screens/week_card.tsx:60` (div bars); `ui.chart` (`ui.js:394`) |
| MonthGrid / Calendar | month grid, week grid, board | today, busy, selected, dragging | table or grid | global | none | `screens/widgets.tsx:205-246`, `calendar.tsx` week grid, `views/task_views.tsx:205` (3 grids; section 7 question 6) |
| DashboardTile | drag handle, tools, tile size, editing | editing, dragging | group | `card.*` | none | `screens/today.tsx` `DashboardCard`; `workspace.tsx:370,495-537`; extension widgets |

### 1.6 Small display parts

| Component | Variants | States | Role | Theme tokens | Wraps | Replaces |
|---|---|---|---|---|---|---|
| Chip | plain, project colour with dot and count, tag with `#`, add, quiet, removable, openable | D H F, removing | button or text | `chip.*` | none | 13 sites (`screens/focus.tsx:296-300`, `projects.tsx:83-102`, `record_links_field.tsx:67`, `settings/members.tsx:41`); `ext-chips`, `ext-tags` |
| Badge / CountBadge | text, count; colours default, success, warning, error | D | text | `chip.*`, `nav-item.count-font` | none | `ui/badge.tsx` (0 importers); `span.count` 19 sites in 10 files; `ui.tabs` count |
| StatusDot | stale, unread, project colour, publish state | D | none (decorative) with text alternative | global | none | 8 sites (`screens/shell.tsx:405`, `publish.tsx:73,170`, `pages.tsx:497`, `tasks.tsx:88`); `clients/extension/background.js` badge |
| Kbd | in button, in row, in menu | D | text | global | none | 11 sites (`screens/focus.tsx:253-355`, `palette.tsx:168`, `page_tree.tsx:193`, `tasks.tsx:133`) and `DropdownMenuShortcut` |
| Link / RecordLink | note, record reference ("Unavailable" when gone), url | D H F | link | global | none | `ui.note`, `ui.recordLink`, `ui.mentions` buttons; `data-note`, `data-ref`, `data-url`; `ext-ref`, `ext-link` |
| BacklinkList | link plus kind label; empty state | D | list | global | none | `ui.mentions` (`ui.js:308`); `extensions/enhance.ts:74` `fillHostParts` |
| Text | tones muted, danger, ok; styles lede, mono, pre; max lines; hint; eyebrow | D | text | `prose.*` | none | `class="muted` 39 sites in 18 files; `hint` 16 outside settings; `ext-lede`, `ext-clamp`, `ext-pre`, `ext-aside`; Rails `.muted`, `.hint` |
| Time | absolute or relative, full date as tooltip | D | text | global | none | `ui.date` (`ui.js:103`); `<time>` in extension HTML; `screens/widgets.tsx:229`, `publish.tsx:253` |
| Avatar / Image | initials circle, round image, sized thumbnail | D, loading, missing | image | global | none | `ui.image` (`ui.js:312`); `ext-avatar`, `ext-image` |
| Logo | size | D | image | global | none | `ui/logo.tsx` (2 importers); `logo.ts:7`, Rails `site_helper.rb:21`, `public/icon.svg` (3 vector copies) |
| EmptyState | empty, loading, error, record deleted; optional action | D | text (status) | global | none | `class="empty"` 27 sites in 12 files; local `Empty` at `screens/widgets.tsx:118`; `ext-empty` (6); `ui.table` `ext-empty`; "Record was deleted" in 6 places |
| Spinner / LoadingRow | spinner with text, plain "Loading", aria-busy row | L | progress-indicator | global | Spinner | 4 forms: `screens/gate.tsx:206`, `onboarding.tsx:127`, `ai_bar.tsx` `ai-busy`, `record_links_field.tsx` "Looking for more…" |
| Notice (inline) | ok, error, warning | D | alert or status | global (`danger*`, `ok*`, `warn*`) | none | `role="alert"` at `screens/ai_bar.tsx:61,199`; `ext-notice`, `ext-error`; Rails `.flash`; `clients/extension` status line |

### 1.7 Non-visual kit parts

| Part | What it does | Replaces |
|---|---|---|
| ShortcutRegistry | Screens and extensions register keys; conflicts reported in one place; rules for when a bare key may fire (section 5) | 28 files with key handling in `src` (the plan says about 21) |
| Responsive helpers | Tile sizes compact (below 420), medium (below 640), full; short-height 420; wide 1100 | `ui/responsive.ts:8-13`, `ui.js:336`, `extensions/frame.js:680`, `frame_host.ts:43-46`, `calendar.tsx:86` second observer |
| Theme runtime | Global, region and component tokens; per-scheme values | `theme.ts`, `theme_styles.ts`, `styles/ui.css:25-40` |
| Icon set | One named set for the app, views and extensions | `extensions/icons.tsx:12` (32 icons), `extensions/view.tsx:31` (6 icons), Lucide imports in screens |
| Menu defer | Runs a menu item after focus returns to the trigger (400 ms fallback) | `ui/menu-defer.ts`; likely unnecessary in Slint, confirm in the accessibility spike |

### 1.8 Duplication inside `src/ui` itself

These collapse when the kit is written once.

| What | Where |
|---|---|
| Menu content class string | `ui/context-menu.tsx:15`, `ui/dropdown-menu.tsx:35,148` |
| Menu item class string | `ui/context-menu.tsx:43`, `ui/dropdown-menu.tsx:59` |
| Menu-defer wiring | `ui/context-menu.tsx:21-28,39-47`, `ui/dropdown-menu.tsx:29-38,55-63` |
| Sub-trigger chevron SVG | `ui/context-menu.tsx:76`, `ui/dropdown-menu.tsx:120` |
| Checkmark SVG | `ui/checkbox.tsx:26`, `ui/dropdown-menu.tsx:176`, `ui/select.tsx:91` |
| `labelVariants` | `ui/select.tsx:110`, `ui/text-field.tsx:85` |
| Popover surface classes | `ui/popover.tsx:26`, `ui/tooltip.tsx:26`, `ui/select.tsx:62`, menus |
| Two button systems | Tailwind `ui/button.tsx` and the shared stylesheet `.btn*` (`app/assets/stylesheets/application.css:260-279`) |

### 1.9 Variant and size usage today (screens)

| Item | Count |
|---|---|
| Button `variant` | outline 69, ghost 41, destructive 17, link 1, secondary 0, none written 43 (screens inventory, G3). The `src`-wide grep gives outline 71, ghost 41, destructive 17, launcher 3 (a Dialog variant), link 1 |
| Button `size` | sm 135 (screens) or 138 (`src`), lg 1, default and icon never written |
| Misuse to fix in the kit | `class="danger"` on a ghost Button at `screens/calendar.tsx:612`, `task_editor.tsx:354`; editor Delete is ghost (`routines.tsx:234`, `settings/theme.tsx:228`) while 13 settings rows use destructive (section 7 question 2) |

## 2. Extension vocabulary mapping

The vocabulary has three layers: `aquamarine.ui.*` builders in
`extensions/ui.js` (documented in `extensions/spec.json` and
`docs/extensions/components.md`), controls `extensions/frame.js` builds from
`data-*` hooks, and hand-written HTML with `ext-*`, `btn*`, `muted` and
`small` classes (the bundled extensions in `community/` are mostly this).

### 2.1 `ui.js` builders

| Builder (line) | Emits today | Kit component | 1:1 |
|---|---|---|---|
| `ui.html`, `ui.raw`, `ui.escape` (26, 33, 14) | escaped HTML string | none | No (section 2.5) |
| `ui.date` (103) | `time.ext-time` | Time | Yes |
| `ui.form` (229) | `form.ext-form` plus fields plus `.form-actions` | Form with Field and FormActions | Yes |
| form field kinds (116-221): text, email, url | `label.ext-field` plus input | Field with TextField | Yes |
| form field kind: textarea, `lines` | textarea | Field with TextArea (one-per-line mode) | Yes |
| form field kind: number with min, max | input number | Field with TextField (number) | Yes |
| form field kinds: date, datetime | input | Field with DateField or DateTimeField | Yes |
| form field kind: enum | select, optional None | Field with Select | Yes |
| form field kind: boolean | checkbox | Field with Checkbox | Yes |
| form field kind: multi enum | `fieldset.ext-fieldset` | Field with CheckboxGroup | Yes |
| form field kind: hidden | hidden input | form value, no component | Yes |
| `ui.readForm` (244) | `{ data, errors, ok }` | none: validation logic, moves to `aquamarine-core` | n/a |
| `ui.notePicker` (147) | `input.ext-picker[data-picker=note]` | Picker (source notes) | Yes |
| `ui.tagPicker` (151) | `data-picker=tags` | ChipInput (source tags) | Yes |
| `ui.choicesPicker` (156) | `select[multiple]` | ChipInput (fixed options) | Yes |
| `ui.recordPicker` (167) | `data-picker=records` | ChipInput (source records) | Yes |
| `ui.recordLink` (172) | `button.ext-ref` | RecordLink | Yes |
| `ui.stats` (285) | `dl.ext-stats` | StatTile row | Yes |
| `ui.progress` (290) | `div.ext-progress` | ProgressBar | Yes |
| `ui.checklist` (296) | `ul.ext-checklist` | CheckboxGroup (Checklist) | Yes |
| `ui.note` (302) | `button.ext-note` | Link (kind note) | Yes |
| `ui.mentions` (308) | `div.ext-mentions` | BacklinkList | Yes |
| `ui.image` (312) | `span.ext-image` | Avatar / Image | Yes |
| `ui.imageInput` (318) | `label.ext-image-input` | ImageInput | Yes |
| `ui.tabs` (324) | `nav.ext-tabs` | Tabs (link mode, with count) | Yes, needs link mode |
| `ui.confirm` (329) | `button` with `data-confirm*` | Button with ConfirmDialog | Yes |
| `ui.adaptiveButton` (351) | `button.ext-adaptive` | AdaptiveButton | Yes |
| `ui.overflowMenu` (363) | `div.ext-overflow` | ActionBar | Yes; second implementation of the app component |
| `ui.sortable` (385) | `ol.ext-sortable` | SortableList | Yes |
| `ui.chart` (394) | `figure.ext-chart` | Chart | Yes |
| `ui.list` (408) | `div.ext-toolbar` plus search, sort, filter, Show more | ListToolbar | Mostly; state ownership is section 7 question 8 |
| `ui.table` (491) | `div.ext-table` | Table | Yes, except `column.html` cells |
| `ui.crud` (579) | list header, `ul.ext-rows`, back button, `dl`, form, delete confirm, undo toast | composition: PageHeader, RowList, BackButton, DescriptionList, Form, ConfirmDialog, Toast | Composition, not one component |

Behaviour hooks every builder relies on (`extensions/frame.js:688-743`,
`frame_host.ts:226-273`): `data-action` with `data-value`, `data-go`,
`data-command`, `data-note`, `data-ref`, `data-url`, `data-key`,
`data-confirm`, `data-confirm-body`, `data-confirm-label`, and form submit
with `data-action`. These become the props `action`, `go`, `command`, `link`,
`shortcut` and `confirm` on each component.

### 2.2 `frame.js` controls

| Function (line) | Builds | Kit component |
|---|---|---|
| `drawChart`, `barPath`, `niceMax`, `watchCharts` (17-165) | SVG charts, gridlines, hover tip, redraw on resize | Chart |
| `enhanceMenus` (171-186) | `<details>` More menu, closes on pick, Escape, focus loss | DropdownMenu |
| `combo` (208-272) | combobox, Up/Down/Enter/Escape, max 8 suggestions, stale-answer guard | Picker |
| `notePicker` (274-305) | single-value combobox, hidden id | Picker (source notes) |
| `tagPicker` (307-367) | chips plus free text, Enter or comma adds, `#` stripped | ChipInput |
| `chipChooser` (371-421) | chips from fixed or suggested options | ChipInput |
| `choicesPicker` (424-432) | multiple select to chips | ChipInput |
| `recordPicker` (436-441) | chips over host-suggested records | ChipInput |
| `shrinkPhoto`, `enhancePhotoInputs` (460-501) | resize to 1024 px and 200 KB | ImageInput |
| `enhanceReorder` (510-558) | pointer drag, Alt+Up/Down, `aria-roledescription` | SortableList |
| `shortcutTarget`, key handler (567-572, 726-743) | bare-key shortcuts to `[data-key]` | ShortcutRegistry |
| `fieldInUse`, `restore` (634-656) | keeps focus, text and selection across re-render | none; Slint keeps widget state across property updates (confirm in a spike) |
| `confirmOf` (589-598) | reads `data-confirm*` into a dialog request | ConfirmDialog prop |
| tile message (678-683) | mirrors tile size into the frame | Responsive helpers |

Host-side fills in `extensions/enhance.ts` (`prepareHtml` line 120,
`fillHostParts` 74, `suggestions` 42) become data sources that Picker,
ChipInput, RecordLink, Image and BacklinkList request.

### 2.3 Hand-written class vocabulary (`styles/app.css`, `community/*`)

Use counts are from `community/*/main.js`.

| Class | Uses | Kit component | 1:1 |
|---|---|---|---|
| `btn`, `btn-primary`, `btn-danger`, `btn-quiet`, `small` | 28, 10, 2, 1, 23 | Button (default, primary, destructive, quiet; size sm) | Yes |
| `muted`, `danger` | 33, 5 | Text tone muted, danger | Yes |
| `ext-field`, `ext-inline-field` | 13, 1 | Field | Yes |
| `ext-form`, `ext-form-section` | 2, 9 | Form, FormSection | Yes |
| `ext-row`, `ext-row-actions`, `ext-repeat`, `ext-foot`, `ext-inline` | 5, 1, 5, 2, 0 | Row (layout) | Yes |
| `ext-date`, `ext-date-input` | 1, 1 | DateField | Yes |
| `ext-rows` | 7 | RowList | Yes |
| `ext-person`, `ext-person-text`, `ext-item`, `ext-item-text` | 2, 2, 1, 1 | RowList item with avatar, title, subtitle | Yes |
| `ext-avatar` | via `ui.image` | Avatar | Yes |
| `ext-profile` | 1 | PageHeader with avatar | Yes |
| `ext-tags`, `ext-chips` | 2, 3 | Chip, chip list | Yes |
| `ext-toggle` | 1 | SegmentedControl | Yes (new component; section 7 question 7) |
| `ext-check` | 4 | Checkbox | Yes |
| `ext-log`, `ext-log-head`, `ext-log-list` | 4, 5, 5 | RowList variant or Timeline | Unclear: one extension's layout |
| `ext-notice`, `ext-error` | 2, 2 | Notice (ok, error) | Yes |
| `ext-empty` | 6 | EmptyState | Yes |
| `ext-back` | 6 | BackButton | Yes |
| `ext-link` | 9 | Button variant link | Yes |
| `ext-aside` | 2 | RowList trailing slot | Yes |
| `ext-lede`, `ext-clamp`, `ext-pre` | 1, 1, 0 | Text styles | Yes |
| `ext-notes` | 1 | TextArea | Yes |
| `ext-photo-field` | 2 | ImageInput | Yes |
| `ext-facts` | 0 | DescriptionList (inline) | Yes |
| `section`, `h1`, `h2`, `header`, `.actions` | 26, 13, 24 | Section, Heading, PageHeader | Yes |
| `ext-index`, `ext-entry` | 0 | app settings screen, not extension vocabulary | n/a |

Raw elements extensions write with no builder: `<details>`, `<summary>`,
`<progress>`, `<time>`, `<table>`, `<dl>`, `<input type=time>`,
`<input type=search>`, `<a>` (href is stripped; use `data-url`). Each needs a
kit equivalent or a rule that it is not allowed (section 7 question 15).

### 2.4 Browser extension (`clients/extension`) controls

Not part of the extension SDK. Listed because the same kit components cover
them if the browser extension is rebuilt on the kit (section 7 question 28).

Text field, text area, primary and secondary Button, SegmentedControl,
ColorSwatches, Select, CheckboxGroup, time field, number field with unit,
Checkbox with hint, monospace TextArea, disclosure, TaskRow (checkbox, time,
overdue, done), EmptyState, status line (neutral, ok, error), SecretDisplay,
Badge, context-menu entry, keyboard shortcut. The popup is fixed at 360 px.

### 2.5 What does not map 1:1

| # | Item | Why |
|---|---|---|
| 1 | `ui.html`, `ui.raw`, `column.html` table cells, hand-written markup in `community/` (the people extension alone is 958 lines of string templates) | A JSON tree has no raw HTML. Moving to it rewrites every extension and bumps the SDK major version |
| 2 | `ui.adaptiveButton` and `ui.overflowMenu` | Same thresholds in two implementations (CSS in `ui.js:351-383`, JS in `ui/adaptive-button.tsx` and `ui/overflow-menu.tsx`). The kit has one |
| 3 | `ui.list`, `ui.table`, `ui.crud` state | Search, sort, filter, page and drafts live in the extension's worker. A kit Table would hold sort state itself. Who owns state is open |
| 4 | `ext-log`, `ext-toggle` | One extension each; no `src/ui` counterpart |
| 5 | `fieldInUse`, `restore` | Exist because a re-render replaces the DOM. May disappear in Slint |
| 6 | Two icon tables (32 and 6 names) | Kit needs one set |
| 7 | `ui.readForm` | Validation, not UI. Belongs in core |
| 8 | Raw elements without a builder (section 2.3) | No kit node unless added |
| 9 | Per-extension `escape()` helpers (`community/people/main.js:43`, `recipes/main.js:42`, `word-count/main.js:10`) | Disappear with a JSON tree |
| 10 | Extension-supplied CSS and `custom_css_in_extensions` | Not possible in Slint; extensions follow the theme |

## 3. Slots extensions can add to

The plan lists seven slots. Only some exist today.

| Slot | Exists today | Where | Notes |
|---|---|---|---|
| Palette commands | Yes | `commands.register { id, name, run }` in `extensions/spec.json`; `extensions/guest.js:113` wires `namespaces.views.register`; commands show as "<extension>: <name>" | |
| Sidebar view (tab) | Yes | `views.register { id, name, icon, render, action }`; `extensions/view.tsx` (renders sanitised HTML; `VIEW_ICONS` at `:31`). `ui.crud` registers one (`ui.js:702`) | The plan lists "tiles"; a view is the nearest existing thing. Confirm that views and tiles are the same slot |
| Widgets (dashboard tiles) | Yes | `widgets.register`; `extensions/widget.tsx` (DOMPurify, forbids form, input, textarea, select; allows `data-command`, `data-note`, `data-chart`, `data-points`, `data-icon`, `data-icon-only`, `data-collapse`) | |
| Menu items | No | Only `ExtensionMenu` (`extensions/menu.tsx:17`) adds one app-owned item, "Extension settings", to a right-click menu around extension content | New slot |
| Toolbar actions | No | `ui.overflowMenu` and `ui.adaptiveButton` draw buttons inside an extension's own view or widget only | New slot |
| Dialog bodies | No | Extensions can request the app's confirm dialog through `data-confirm*` and `ui.confirm`; no custom body | New slot |
| Settings panels | Partly | `settings.get` and `settings.set` store values; `screens/settings/extensions.tsx` and the route `settings/integrations/<id>` (`menu.tsx:11`) draw the panel. Whether the manifest declares fields for that panel is not verified | Verify in `extensions/manifest.ts` before writing the slot |
| Tiles | See "Sidebar view" and "Widgets" | `workspace.tsx` Leaf (`:495-537`) and `widget-tile` (`:370`) host both | Decide which of the two the plan means |

Other extension entry points that are not slots: `events.on` (`change`, `view`),
`workspace.view`, `workspace.open`, `workspace.layout`, `files.*`, `records.*`.

## 4. Shared logic that moves to `aquamarine-core`

### 4.1 Markdown

| Item | Locations | Notes |
|---|---|---|
| Two parsers | `markdown.ts:1,94-121` (`marked`, GFM, rendering); `editor/markdown_doc.ts:1,117-119` (`markdown-it` CommonMark plus strikethrough plus table, via prosemirror-markdown, editing) | A third renderer, Commonmarker, renders repo docs: `app/helpers/docs_helper.rb:19`. A fourth rule set rewrites published pages: `app/models/publication.rb` |
| Wikilink regex | `markdown.ts:10`; `editor/markdown_doc.ts:62-79` (`63,67,74`); `app/models/page.rb:9`; `app/models/publication.rb:17` `LINK` (identical to `markdown.ts:10`); `publication.rb:360-372` rewrite | Rails has two regexes for one syntax (`page.rb:9` and `publication.rb:17`) |
| Highlight `==x==` | `markdown.ts:11`; `editor/markdown_doc.ts:99-115,162` | |
| Callouts, task items | `markdown.ts:12,105-119` | Viewer only |
| Frontmatter regex | `markdown.ts:9`; `vault.ts:32`; `app/models/page.rb:15`; used at `publication.rb:295,318,383`, `vault_export.rb:34` | |
| Properties (frontmatter to hash) | `app/models/page.rb:182`; `publication.rb:382` | The publication one also flattens links |
| Inline tag regex | `markdown.ts:132` (comment says "Same rule as Page::TAG"); `page.rb:14` | |
| Record-reference regex (`aquamarine:` links) | `markdown.ts:99-100` via `references.ts:11,21`; `editor/markdown_doc.ts:82-97`; `page.rb:11` `RECORD_REF` (length limits); `publication.rb:19` `REFERENCE` (no limits) | Rails copies disagree (section 7 question 22) |
| Code-skipping rules | `publication.rb:24` `FENCE`, `:26` `RAW_HTML_BLOCK` (fenced only); `page.rb:195` (fenced and inline, naive); `Page#wikilink_titles` `page.rb:159` (skips nothing) | Three different rules |
| Comment stripping `%%`, `<!-- -->` | `publication.rb:29,127` | Client side not checked |
| Link label flattening | `publication.rb:387,395` | Same lambda twice |
| Derived page fields | `markdown.ts:140-150` `derivedFields` mirrors `Page#apply_frontmatter` (`page.rb:220`) | Needed because the server cannot read sealed bodies |
| Meta description text | `app/controllers/published_pages_controller.rb:128` | Fourth rough Markdown-to-text rule |
| Heading slug | `published.ts:42-52`; `app/helpers/docs_helper.rb:10,24` | Two slug rules on the docs site |
| Vault file layout (dedupe `(n).md`, name sanitising, frontmatter if missing) | `vault.ts:54,69,78`; `app/models/vault_export.rb:29-38` | Rails writes `to_yaml`; client writes by hand |
| Quick-add parser | `app/models/capture_parser.rb`; `app/assets/javascripts/home.js:23` (copy); `screens/task_editor.tsx:119`, `calendar.tsx:497` (title parsing as you type) | Home copy drops project lookup |
| Editor formatting shortcuts and edits | `editor/rich.ts:159-172` `KEYS`; `editor/source.ts:23-37` `formatKeymap`; `editor/rich.ts` `command()`; `editor/format.ts:34-93` | Same 12 bindings twice; two formatting models. The Slint editor needs one |

### 4.2 Crypto and sealing

| Item | Locations |
|---|---|
| Collection crypto | TS `collection_crypto.ts` (WebCrypto); Ruby `app/models/collection_crypto.rb`; Rust `clients/app/src-tauri/src/keys/crypto.rs` and `keys/messages.rs` |
| Constants `WRAP_INFO`, `TOKEN_INFO`; IV 12, tag 16, key 32 | `collection_crypto.ts:16-17`; `collection_crypto.rb:22-23`; `crypto.rs:26-27` |
| Functions in all three | encode, decode, encrypt, decrypt, hkdf, token key, unwrap, verify, digest. `digits` in TS (`:200`) and Rust (`:210`); `wrap` in TS (`:139`) and Rust (`:140`). Rust only: `recovery_keys`, `recovery_code`, `sign`, `hmac` (`crypto.rs:79-200`) |
| Signed messages and AAD strings | TS `collection_crypto.ts:73-77`, `account_keys.ts:174-182`; Ruby `collection_crypto.rb:63-96`; Rust `keys/messages.rs:5-40`. `rotation` exists in TS and Rust, not Ruby |
| Shared vectors | `test/fixtures/files/collection_crypto_vectors.json` (Ruby, vitest, `src-tauri/src/keys/tests.rs:41`); separate `src-tauri/src/keys/ruby_vectors.json` |
| Row sealing | `app/models/concerns/sealed.rb` (pages, calendar events) and `app/models/extension_record.rb:87-167`: 8 parallel method pairs (`readable?`, `assign_ciphertext`, `sealed_aad`, `sealed_key`, `locked_message`, `seal_fields`, `match_current_key`, `ciphertext_is_acceptable`). Limits differ (8 MB and 256 KB) |
| Sealed field lists | `sealing.ts:9-11`; `page.rb:7`; `calendar_event.rb:10` |
| P-256 public key check | `identity_key_grant.rb:23`, `identity_key.rb:46`, `collection_key.rb:49`, `session.rb:133,151` (5) |
| Account keys, device keys | `account_keys.ts`; `src-tauri/src/keys/mod.rs` |

### 4.3 API types

| Item | Locations |
|---|---|
| Hand-kept types | `types.ts` (54 exported types) against `app/controllers/api/v1/serializer.rb:4-71` (one `case` over 19 model classes) |
| Ad-hoc `*_json` | `calendar_controller.rb`, `collection_keys_controller.rb`, `identity_keys_controller.rb`; models `ai_action.rb`, `ai_provider.rb`, `ai_run.rb`, `extension_record.rb`, `remote_mcp_server.rb`, `web_search_provider.rb` |
| Hidden drift | 7 interfaces carry `[key: string]: unknown`. `Task` lacks `scheduled_end` (serialized; read untyped at `store.ts:28`); `Page` lacks `position`, `category`, `date` |
| Second serializer | `app/models/export.rb:10-18` (own field lists) against `serializer.rb:7-34` |
| Scope tables | `mcp_workspace.rb:37-83` `TOOLS`, `:83` `RESOURCES`; `api_scope.rb:52-55` `RULES`; `session.rb:8` `KEY_TOKEN_SCOPES` |
| Workspace list shape | `api/v1/sessions_controller.rb:85`, `profiles_controller.rb:13`, `me_controller.rb:26` |
| Error shape | 91 `render json: { error: ... }` calls in controllers, no shared helper |
| Record refs storage | tasks store an array, events a comma string (`RecordRefs.from_param`: `tasks_controller.rb:105`, `calendar_events_controller.rb:83`, `mcp_workspace.rb:367,385`) |

### 4.4 Date and format helpers

| Helper | Copies |
|---|---|
| Parse "YYYY-MM-DD" to local Date | `screens/calendar.tsx:419` `localDate`, `week_card.tsx:9` `localDate`, `views/task_views.tsx:438` `parseYmd` |
| Date to "YYYY-MM-DD" | `views/task_views.tsx:434` `ymd`, `screens/widgets.tsx:202,221`; shared version `format.ts:105` `isoDate` |
| Add or subtract days | `views/task_views.tsx:448`, `screens/today.tsx:220` `dayBefore`, `widgets.tsx:322` `fmtPrev` |
| Add months | `screens/widgets.tsx:199` `shiftMonth`, `views/task_views.tsx:443` `nextMonth` |
| Date to datetime-local value | `screens/task_editor.tsx:370`, `calendar.tsx:621` |
| Zero-pad to 2 | `views/task_views.tsx:516`, `task_editor.tsx:374`, `calendar.tsx:286,623`, `widgets.tsx:202,221`, `ui.js:67`, `format.ts:115` |
| Format minutes | `screens/task_editor.tsx:25`, `views/task_views.tsx:509`, `format.ts:12` (three outputs) |
| Time of day (12 or 24 hour, timezone) | `views/task_views.tsx:501`, `screens/calendar.tsx:285`, `format.ts:2` (not timezone aware) |
| Relative and short dates | `ui.js:72-112` against `format.ts:51-112`; `published.ts:32`; `screens/widgets.tsx:229`, `publish.tsx:253` |
| Platform check (Mac) | `screens/palette.tsx:36`, `focus.tsx:25`, `page_editors.tsx:17` (three regexes) |
| Shortcut label | `palette.tsx:47`, `page_editors.tsx:18`, `focus.tsx:26` |
| Sort comparator (empties last, locale numeric) | `ui.js:436-447`, `ui.js:507-514` |
| Tag names from tasks | `views/task_filters.tsx:64`, `screens/widgets.tsx:180`, `shared_fields.tsx` `knownTags`; Rails `tags.map(&:name)` 7 sites |
| Timezone list | `app/helpers/application_helper.rb:13` against `preference_fields.js:77` |
| Look keys | `theme.ts:33-34` `LOOK_KEYS`, `LOOK_DEFAULTS`; `app/models/publication.rb:12`; `clients/extension/api.js:69` |
| Capture API call | `api.ts:264` `capture`; `clients/extension/popup.js:32-40`, `background.js:41-51` (different title and notes rules) |

### 4.5 Escape and sanitise

| Item | Locations |
|---|---|
| HTML escape | `ui.js:14` `escapeHtml`, `extensions/enhance.ts:60` `escapeText`, `markdown.ts:179` `escapeAttr`, three private `escape()` in `community/` |
| DOMPurify configs | `markdown.ts:126`, `extensions/view.tsx:21-29`, `extensions/widget.tsx:13-18` (the two extension lists drift; widgets lack `data-key`, `data-go`, `data-action`) |
| Request validation | `ui.js:53` control id pattern `^[a-z0-9_-]+$`; UUID regex defined twice in Rails (`extension_files_controller.rb:30`, `extension_records_controller.rb:73`) and borrowed 5 times |
| Open redirect guard | `sessions/githubs_controller.rb:74` `local_path?` (one copy, needed once in Rust) |

### 4.6 Record-ref regex

Eight copies of one pattern, plus the extension id rule:

| Location |
|---|
| `extensions/ui.js:163` |
| `extensions/enhance.ts:10` |
| `extensions/frame_host.ts:196` |
| `link_index.ts:107` |
| `references.ts:11,21` |
| `editor/markdown_doc.ts:82` |
| `app/models/page.rb:11` |
| `app/models/publication.rb:19` |
| extension id part: `extensions/manifest.ts:46` |

### 4.7 Preference option lists

| Item | Locations |
|---|---|
| `preference_fields.js` | `preference_fields.js` and `clients/extension/preference_fields.js`: byte identical (sha256 `dd7f85a8…`), kept equal by `test/clients/preference_fields_test.rb:8` |
| Option lists in Ruby | `app/models/account/preferences.rb:5-14` (ACCENTS, FONTS, DENSITIES), `:16-30` DEFAULTS, `:75` timezone check |
| Option lists in TS | `theme.ts:33-34` |
| Preference form | `screens/preference_control.tsx` against `clients/extension/options.js:172-284`, `:203` `prefControl` (same controls and class names built twice) |
| Accent colours (three sets) | applied `app/assets/stylesheets/application.css:82-88`, `:110-116`; swatches `preference_fields.js:10-13`; tag colours `.c-*` |
| GitHub device flow | `api.ts:128-131`, `screens/gate.tsx:167`, `store.ts:266`; `clients/extension/api.js:35,56-57` |
| Request helper | `api.ts:74` `request`; `clients/extension/api.js:15` (different error shapes) |

### 4.8 Other duplicated client logic (kit or screen layer, not core)

| Item | Copies |
|---|---|
| Imperative dialog (`render` plus `queueMicrotask(dispose)`) | 11 in 9 files |
| Busy wrapper `act()` | `screens/focus.tsx:51`, `routines.tsx:275`; `ai_bar.tsx:144` differs |
| One-second clock | `focus.tsx:37`, `routines.tsx:272`; `calendar.tsx:177` (30 s) |
| Debounced search with generation counter | `palette.tsx` (250 ms), `search.tsx` (250 ms), `record_links_field.tsx` (150 ms), `reference_picker.tsx` (120 ms) |
| Generation-guarded fetch | `calendar.tsx:100`, `week_card.tsx` |
| Debounced save | `pages.tsx:188` (800 ms), `views.tsx` (400 ms), `workspace.tsx:118` (400 ms) |
| Mod+Enter submits form | `task_editor.tsx:244`, `calendar.tsx:565` |
| Enter runs action | `gate.tsx:28` `onEnter`; inline at `pages.tsx:317`, `publish.tsx:242`, `task_editor.tsx:344`, `focus.tsx:332` |
| localStorage read with try/catch | `page_tree.tsx:37,57`, `calendar.tsx:65,136` |
| Glyph | `palette.tsx:28` (exported), `sidebar.tsx:41` (private copy) |
| Workspace list | `shell.tsx:443`, `gate.tsx:335` |
| Tag recolour and uses lookup | `tag.tsx`, `tag_menu.tsx:18,29` |
| "Is the person typing" | `keys.ts:6` `isTyping`, `extensions/view.tsx:61`, `extensions/frame.js:562` (three rules) |
| Bare-key shortcut match | `extensions/frame.js:567-572`, `frame_host.ts:276-279` |
| Pointer drag | `dnd.ts:100-160`, `extensions/frame.js:510-558` |
| Tile sizes | `ui/responsive.ts:8-13`, `ui.js:336`, `frame.js:680`, `frame_host.ts:43-46` |
| Test-only seam in production | `extensions/frame_host.ts:156-181` `inlineFrame` ("Only for tests"), for the test purge |

### 4.9 Rails-only duplication (matters for Phase 5, not the kit)

| Item | Locations |
|---|---|
| Public-controller filter skips | `skip_before_action :require_profile, :set_current_account`: 5 controllers |
| Sign-in rate limit | `rate_limit to: 10, within: 3.minutes`: 5 controllers |
| `McpController` copies `Api::V1::BaseController` | `mcp_controller.rb:23-41` against `api/v1/base_controller.rb:30-41` |
| `Current.*` assignment | `concerns/authentication.rb:37-45,86-94`, `mcp_controller.rb:23-29` (`start_new_session_for` omits `Current.key_ring`) |
| CSP blocks | `app_controller.rb:14`, `site_controller.rb:12`, `published_pages_controller.rb:9` |
| dist HTML rewrite | `app_controller.rb:6`, `site_helper.rb:2,12`, `published_pages_controller.rb:5,105` |
| API and MCP twins | `mcp_workspace.rb` against REST controllers: tasks list and get, routines get, param shaping for tasks, events, notes, search |
| Other | `archive`/`restore` x2, `reorder` x2, tag CSV x5, page ownership check x8, sign-in error strings (4 strings repeated 2 to 4 times), signed handoff token x2 |
| Views | inline `margin-top:16px` x7, form error banner x2, `docs-table` markup x4, ERB and Markdown docs in two formats, dark tokens written twice (`application.css:40-80`), 34 `.home-app-ext` rules copied from `clients/app/src/styles/app.css`, home page still says MIT (`home/show.html.erb:1,189,191`), stale comment `public.js:1` |
| Mail | HTML and text reports differ (`report_mailer/daily.html.erb:11`, `weekly.html.erb:4`), empty style block in `layouts/mailer.html.erb:6` |
| Browser extension | `$` helper, `setStatus`, `describe` (two versions), dark tokens x2, "Save page as task" built twice, `ai_enabled` hint shown with no key field (`preference_fields.js:69`), tokens drifted from `application.css` |

## 5. Keyboard shortcuts

Every handler site found. "doc" means a listener on `document` or `window`.
The first table is screens and views; the second is the rest of `src`.

### 5.1 Screens and views

| Site | Element | Keys | Action |
|---|---|---|---|
| `screens/shell.tsx:198` (listener `:274`) | doc | Escape; palette key; Mod+J; Mod+K, Mod+P, Mod+Shift+F; Mod+N; Mod+R; Mod+1..5 | close drawer, palette, AI bar, capture; refresh; navigate. Defers to `screen.shortcut`, `ws.shortcut`, `listKey` |
| `screens/workspace.tsx:705` `shortcut` | via shell | Mod+T, Mod+W, Mod+Tab, Mod+Shift+Tab | new, close, cycle tabs |
| `screens/pages.tsx:281` `shortcut` | via shell | Mod+E, Mod+S | cycle mode, save |
| `screens/focus.tsx:182` (listener `:213`) | doc | 1-9, S, P (idle); Mod+E, Mod+S, E, + or =, -, A, /, Space, Enter (running) | start, pick, finish, add subtask, extend, auto-extend, actions menu, pause, edit |
| `screens/tag_menu.tsx:43` | doc, capture | Escape | close menu |
| `screens/calendar.tsx:234` (listener `:238`) | window during drag | Escape | cancel drag-select |
| `screens/palette.tsx:41` `isPaletteKey` | via shell | palette chord | open palette |
| `screens/palette.tsx:141` (bound `:161`) | input | ArrowDown, ArrowUp, Enter | move, open |
| `screens/shared_fields.tsx:173` (bound `:220`) | Picker input | ArrowDown, ArrowUp, Enter, Escape, Backspace | move, pick, close, remove last chip |
| `screens/record_links_field.tsx:51` (bound `:90`) | input | ArrowDown, ArrowUp, Enter, Escape, Backspace | same as Picker |
| `screens/reference_picker.tsx:101` | input | Escape, ArrowDown, ArrowUp (wraps), Enter, Tab | move, pick, close |
| `screens/shared_fields.tsx:78` (bound `:98`) | ColorSwatches | arrows | move selection |
| `screens/settings.tsx:106` (bound `:118`) | tablist | ArrowDown/Right, ArrowUp/Left | next, previous tab, refocus |
| `screens/workspace.tsx:353` | tab | Delete | close tab |
| `screens/workspace.tsx:518`, `widgetKeys` `:542` | widget tab | Delete; arrows; Shift+arrows | remove; move focus; dock to edge |
| `screens/workspace.tsx:484`, `resizeByKey` `:597` | divider | arrows | resize 5 percent |
| `screens/sidebar.tsx:223` | resizer | ArrowLeft, ArrowRight | resize 16 px |
| `screens/page_tree.tsx:110` | rename input | Enter, Escape | commit, cancel |
| `screens/page_tree.tsx:230` | note row | F2 | rename |
| `screens/page_tree.tsx:265` | folder row | Enter, F2 | toggle, rename |
| `screens/page_tree.tsx:312` | section row | Enter, F2 | toggle, rename (copy of `:265`) |
| `screens/page_editors.tsx:184` | link input | Escape | close link form |
| `screens/pages.tsx:317` | title input | Enter | switch to edit |
| `screens/publish.tsx:232` | slug input | Enter, Escape | save, cancel |
| `screens/publish.tsx:242` | password input | Enter | save password |
| `screens/ai_bar.tsx:160` (bound `:191`) | textarea | Enter without Shift (respects `isComposing`) | submit |
| `screens/tasks.tsx:129` | capture textarea | Enter without Shift (no `isComposing` check) | save |
| `screens/task_editor.tsx:244` | form | Mod+Enter | save |
| `screens/calendar.tsx:565` | form | Mod+Enter | save (copy) |
| `screens/task_editor.tsx:344` | subtask input | Enter | add subtask |
| `screens/focus.tsx:331` | subtask input | Enter, Escape | add, cancel |
| `screens/gate.tsx:28` `onEnter` (bound `:69,276,289,316,359`) | TextFieldInput | Enter | submit step |
| `screens/settings/ask_key.tsx:41` | password input | Enter (inline) | save key |
| `screens/settings/theme.tsx:216` | name input | Enter (inline) | save theme |

`views/` has no keydown handlers.

### 5.2 Rest of `src`

| Site | Keys | Action |
|---|---|---|
| `keys.ts:6` `isTyping`, `:11` `overlayOpen`, `:17` `screenKey` | n/a | rules for when a single-letter shortcut may fire |
| `keys.ts:33-69` `listKey` | ArrowUp/Down, j/k, Home, End, Enter, Space, x, f, Escape | list row navigation (used by screens) |
| `dnd.ts:114,117-119,163` | Escape | cancel drag (window listener) |
| `site.ts:140` dropdown trigger | ArrowUp/Down | open listbox |
| `site.ts:147-170` dropdown list | ArrowUp/Down, Home, End, Enter, Space, Escape, Tab, typeahead | listbox navigation |
| `editor/rich.ts:159-172` `KEYS` | Mod-b, Mod-i, Mod-Shift-x, Mod-\`, Mod-Alt-0..3, Mod-Shift-7/8/9, Mod-Shift-. | formatting |
| `editor/rich.ts:298-312` | Mod-z, Mod-y, Mod-Shift-z, Backspace, Enter, Shift-Enter, Tab, Shift-Tab, `baseKeymap` | history, lists |
| `editor/rich.ts:335-343` `handleKeyDown` | `onKey` passthrough, Mod-Shift-k | link dialog |
| `editor/source.ts:23-37` `formatKeymap` | same 12 as rich, plus Mod-Shift-k | formatting as text edits |
| `editor/source.ts:45-47` | `onKey` passthrough, `defaultKeymap`, `historyKeymap`, `indentWithTab` | |
| `extensions/frame.js:178` `enhanceMenus` | Escape | close More menu |
| `extensions/frame.js:256-270` `combo` | ArrowUp/Down, Enter, Escape | picker suggestions |
| `extensions/frame.js:351-361` `tagPicker` | Enter, comma, Backspace | add, remove tag |
| `extensions/frame.js:413-417` `chipChooser` | Backspace | remove last chip |
| `extensions/frame.js:520-529` `enhanceReorder` | Alt+ArrowUp/Down | move item |
| `extensions/frame.js:726-743` frame key handler | any with Ctrl, Meta or Alt; Escape (forwarded); bare keys to `[data-key]` | extension shortcuts. Blocks webview defaults except editing keys (`:601`) |
| `extensions/frame_host.ts:262-270` `keydown` message | forwarded modified keys, Escape | re-dispatch so app shortcuts work |
| `extensions/frame_host.ts:276-279` `shortcut` | bare keys | match the frame's `data-key` list |
| `extensions/view.tsx:148-159` `key` | bare keys | clicks an extension's `data-key` element when its view is visible and no dialog is open |
| `clients/extension/manifest.json:19-24`, `background.js:19-23` | Alt+Shift+A | browser extension capture command |

Extensions register shortcuts only through `data-key` (`ui.js:340-345`,
`spec.json`), with no conflict check against the app's keys.

## 6. Counts

| Item | Command | Result |
|---|---|---|
| Raw `<button` in `clients/app/src` | `grep -rho '<button' clients/app/src \| wc -l` (run in the rust-slint worktree) | 122 |

Breakdown, same grep per directory: `screens/` 93, `views/` 7, `ui/` 0,
`extensions/` 22 (21 in `ui.js`, 1 in `enhance.ts`). By file type:
`--include='*.tsx'` 100, `--include='*.js' --include='*.ts'` 22.

Why the inputs disagree: the screens inventory's 91 used
`<(button|...)[ >/]`, which skips a tag followed by a newline. That pattern
(`grep -rhoE '<button[ >]' clients/app/src`) gives 113 over all of `src`, so
9 are followed by a newline. The extension inventory's 100 is the `.tsx`
total (93 plus 7). The plan's 121 is one lower than the recount.

Not counted by that grep: `createElement("button")` at `notify.ts:17`,
`site.ts:80`, `extensions/frame.js:327`, `extensions/frame.js:391`, and
`el("button")` at `published.ts:63` (5 hand-built buttons).

Other counts used above come from the inputs and were not rerun:
`<Button` 174, `<input` 60, `<select` 16, `<label` 25, `<form` 14,
`<textarea` at least 4 (the grep undercounts), `confirm(` 34, `class="empty"`
27, `class="muted` 39, `style={{` 26, `draggable(` 27, `dropTarget(` 9, 47
distinct `ext-*` tokens emitted by `ui.js` and `frame.js`, 82 distinct
`.ext-*` CSS selectors, 28 files with key handling.

## 7. Open questions

Privacy questions are in `docs/privacy-model.md` section 6 and are not
repeated (sealed export against API, REST and MCP search, `record_refs`
plaintext, and the others there).
Theme questions 1 to 12 are in `docs/rewrite/theme-audit.md` section 4.

### Kit API

1. Unused `src/ui` modules (`select`, `tabs`, `checkbox`, `badge`, `tooltip`,
   `label`, `separator`) have no importers in screens. Should the kit take
   their props from the shadcn-shaped `src/ui` API or from what screens
   render (native select, hand-made tabs, raw checkbox)?
2. Delete buttons: settings rows use `destructive`, editors use `ghost` or
   ghost with `class="danger"`. Which does the kit use?
3. Should `Field` (shared_fields) and settings `Row` become one form-row
   component, or stay two (inline form against settings list)?
4. The three combobox pickers differ in debounce (none, 150 ms, 120 ms),
   wraparound (only `reference_picker`) and Tab handling (only
   `reference_picker`). Which behaviour does the single Picker keep?
5. Should the suggestion sources keep the current rate limit
   (`frame_host.ts:198-199`, 20 asks per 5 s, only after activation) as a
   kit-level rule?
6. Is one kit calendar wanted, or are the three grids (`calendar.tsx` week
   grid, `widgets.tsx` month grid, `views/task_views.tsx` calendar view)
   separate screens?
7. Are `SegmentedControl` and a log or timeline component kit components,
   or dropped from the extension vocabulary? `ext-toggle` and `ext-log` are
   used by one extension each; `SegmentedControl` already has 6 app sites.
8. Who owns list and table state (search, sort, filter, page, drafts): the
   kit Table and ListToolbar, or the extension's worker as today?
9. The audit defines component tokens for button, chip, card, task-row,
   nav-item, tab, text-input and a few others, but none for switch,
   checkbox, select, segmented control, dialog, menu, popover, tooltip,
   toast, progress or chart. Does the schema add tokens for them, or do they
   read global tokens only?
10. Should `Textarea` own Enter-to-submit? `tasks.tsx:129` submits without
    checking `isComposing` (a bug for IME input); `ai_bar.tsx:160` checks.
11. Which minutes format is canonical? `format.ts`, `task_editor.tsx:25` and
    `views/task_views.tsx:509` give different strings.
12. Which shortcut label and platform check does the kit use (`palette.tsx`,
    `page_editors.tsx` and `focus.tsx` disagree on Mod and Alt output)?
13. One icon set: the 32 names in `extensions/icons.tsx` or a superset that
    covers the 6 view icons and the app's Lucide imports?

### Extensions

14. JSON tree against HTML: is breaking every extension and bumping the SDK
    major version accepted, or is there an HTML-subset importer that maps
    `ext-*` classes to kit nodes for a transition period?
15. Which raw elements with no builder (`details`, `progress`, `time`,
    `table`, `dl`, `input type=time`, `input type=search`) get a kit node,
    and which are disallowed?
16. Should extension `data-key` shortcuts be checked against app shortcuts
    (`j`, `k`, `x`, `f`, `e`, `n`, the editor's `Mod-*` keys) at
    registration, and what wins on a conflict?
17. Do the plan's "tiles" and today's "views" and "widgets" name the same
    slots? Which of menu items, toolbar actions and dialog bodies are new
    slots (section 3 says none exist today)?
18. Do any extensions depend on their own CSS or on `custom_css_in_extensions`?
    They cannot ship CSS today (`style` is stripped), so the answer should be
    no; confirm before removing it.
19. Does `fieldInUse` and `restore` (keep focus and text across re-render)
    become unnecessary in Slint? Needs a spike.

### Markdown

20. Which Markdown dialect is canonical? `marked` GFM (viewing) and
    `markdown-it` CommonMark plus strikethrough plus table (editing) differ
    (autolinks, footnotes). Callouts and task lists exist only in the viewer.
    The Rust core needs one parser and one spec.
21. Wikilinks inside code count as backlinks (`page.rb:159`) but not as
    publish links (`publication.rb:24`). Which does the core parser keep?
22. Record reference syntax: `page.rb:11` caps lengths (`{1,63}/{1,64}`),
    `publication.rb:19` does not. Which is the spec?

### Colours and theme

23. Accent palette: the settings swatches (`#2f6fed`, `#0f8f8a`, ...) differ
    from the applied accents (`#2f5fd0`, `#0f7f82`, ...). Which set goes into
    the theme files?
24. `.muted` uses `--ink-2` in `application.css:157` and `--ink-3` in
    `styles/app.css:1115`. Which colour is correct?
25. Published pages snapshot `theme accent font density` (`publication.rb:12`);
    the client's `LOOK_KEYS` adds `panels`. Should published pages carry
    `panels`?

### Data and Rails

26. `tasks.record_refs` is an array and `calendar_events` stores a comma
    string. Does the Rust schema keep both? The plan says the schema does not
    change in Phase 5.
27. Workspace order: `/me` lists workspaces unordered (`me_controller.rb:26`);
    sign-in and profile order by `created_at`. Which order does the contract
    suite assert?
28. Does the browser extension keep a full settings form (a second copy of the
    settings UI) or link to the app's settings? Removing the form removes
    `preference_fields.js` from the extension.
29. `invitation_mailer.rb:7` sends `new_session_url(email: ...)` but
    `sessions/new.html.erb:17` does not prefill the email. Bug or intended?
30. Should the text reports include "Still open" and "Peak day"
    (`report_mailer/daily.text.erb`, `weekly.text.erb`), or are the HTML
    extras intended?
31. Docs format: port the four ERB docs pages as templates, or convert them
    to Markdown so every docs page uses one renderer? `docs/api.html.erb` and
    `docs/mcp.html.erb` are generated from `ApiDocs` and `McpWorkspace`.
32. Timezones: one list from the server, or the browser's `Intl` list checked
    by the server (`application_helper.rb:13` against
    `preference_fields.js:77`)?
33. `site.ts` is the Rails site's theme picker. Does it stay web code until
    Phase 5 and stay out of the kit? (The plan says it stays web; the theme
    audit asks the same in its question 12.)

## Not verified or not covered

- All counts and line numbers come from the three inputs, except the button
  recount. Spot checks done: `ui.js` builder names against `spec.json`; the
  `ExtensionMenu` and settings route in `extensions/menu.tsx`.
- Slint std-widget fit (the "wraps" column) is a proposal, not tested.
- Whether the extension manifest declares fields for a settings panel is not
  checked (section 3).
- The inputs did not read `app/models/ai/*`, `remote_mcp_server.rb`,
  `web_search_provider.rb`, `outbound_url.rb`, `planner.rb`,
  `weekly_report.rb`, the jobs, most integrations sync code, and three key
  controllers line by line. Further duplication may exist there.
- `gate.tsx`, `onboarding.tsx`, `settings/*.tsx` and `views/task_views.tsx`
  were read in part by the screens input. CSS files were out of scope there,
  so class bundles are named, not described.
- `open_reference.ts`, `routes.ts`, `takedown.ts` have no JSX.
- Ruby, TypeScript and Rust crypto, and `serializer.rb` against `types.ts`,
  were taken from the extension and core input; no function-by-function
  comparison was run.
