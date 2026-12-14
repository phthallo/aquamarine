// The CSS that style presets add on top of their colour tokens. Each loads
// after the token overrides and before the custom CSS. Presets restyle
// panels, headings, tabs, rows and chips; the sidebar keeps its layout and
// only takes the preset's colours, current-row highlight and font.

// Recolours a region by redefining the tokens inside it, so every rule that
// reads --ink or --surface there follows.
const regionTokens = (bg: string, ink: string, ink2: string) =>
  `--surface-2: ${bg}; --surface: color-mix(in srgb, ${ink} 10%, ${bg}); --line: color-mix(in srgb, ${ink} 14%, ${bg}); --ink: ${ink}; --ink-2: ${ink2}; --ink-3: ${ink2};`;

const TEXT_INPUTS = `:is(input:is([type="text"], [type="email"], [type="password"], [type="number"], [type="time"], [type="date"], [type="datetime-local"], [type="url"], [type="search"]):not(.title-input), select, textarea:not(.title-input))`;
// Resting field looks go in the theme-fields layer (see application.css), so
// any component rule, such as a borderless field inside a bordered box, wins
// over them. Focus stays unlayered so fields with their own border still
// show it. Use only border properties: a box-shadow or outline would reach
// fields that reset only their border.
const fields = (rest: string, focus: string) => `@layer theme-fields {
${TEXT_INPUTS} { ${rest} }
}
${TEXT_INPUTS}:focus { ${focus} }`;
const HEADINGS = `:is(.prose, .doc .rich-host)`;

// Shared components across every screen: the stylesheet's buttons and the
// solid-ui kit's (by data-variant), Kobalte's dialogs, popovers, menus and
// tooltips (by role), switches, segmented controls, cards and rows. The
// :root prefix lifts these above the kit's Tailwind utilities, including
// their :hover variants.
const PRIMARY = `:root :is(.btn-primary, [data-variant="default"])`;
const SECONDARY = `:root :is(.btn, [data-variant="outline"], [data-variant="secondary"])`;
const QUIET = `:root :is(.btn-quiet, [data-variant="ghost"], [data-variant="danger-quiet"])`;
const DANGER = `:root :is(.btn-danger, [data-variant="destructive"])`;
const BUTTONS = `:root :is(.btn, .btn-primary, .btn-danger, .btn-quiet, [data-variant="default"], [data-variant="outline"], [data-variant="secondary"], [data-variant="ghost"], [data-variant="danger-quiet"], [data-variant="destructive"])`;
const DIALOG = `:root [role="dialog"]`;
const MENU = `:root :is([role="menu"], [role="listbox"])`;
const ITEM = `:root :is([role^="menuitem"], [role="option"])`;
const ITEM_ON = `:root :is([role^="menuitem"], [role="option"]):is([data-highlighted], :focus)`;
const TOOLTIP = `:root [role="tooltip"]`;
const SWITCH = `:root input[role="switch"] + *`;
const SEGMENTS = `.segment`;
const SEGMENT_ON = `.segment button:is([aria-pressed="true"], [aria-checked="true"])`;
const CARDS = `:is(.card, .kcard, .vcard)`;
const ROWS = `:is(.task, .page-row, .project-row)`;
const SECTION_HEADS = `:is(.page > header h1, .section > h2)`;

const WEEK = `:root .this-week`;
// The This week widget as one row per day at every tile size, with a
// `head`-wide column for the day.
const weekRows = (head: string) => `
${WEEK} { grid-template-columns: minmax(0, 1fr); }
${WEEK} .wday { grid-template-columns: ${head} minmax(0, 1fr); min-height: 0; }
${WEEK} :is(.witem, .witem > button) { flex-direction: row; gap: 6px; }
${WEEK} .witem .title { white-space: nowrap; }`;
// The day as plain "Mon 16" text instead of a name over a round number.
const WEEK_TEXT_HEAD = `
${WEEK} .wday-head { flex-direction: row; align-items: baseline; justify-content: flex-start; gap: 4px; font: inherit; color: var(--ink); text-align: left; }
${WEEK} .wday-head .num { display: inline; min-width: 0; width: auto; height: auto; padding: 0; border-radius: 0; font-size: inherit; color: inherit; }
${WEEK} .wday.today .wday-head .num { background: none; color: inherit; }
@media (hover: hover) and (pointer: fine) {
  ${WEEK} .wday-head:hover .num { background: none; color: inherit; }
  ${WEEK} .wday-head:hover { text-decoration: underline; }
}`;
// Events and tasks as plain lines instead of tinted chips.
const WEEK_PLAIN_ITEMS = `
${WEEK} .witem:is(.wevent, .wtask) > button { padding: 0; border-radius: 0; background: none; }
@media (hover: hover) and (pointer: fine) { ${WEEK} .witem:is(.wevent, .wtask) > button:hover { background: none; text-decoration: underline; } }`;
// For a day head that sits above its items or in a pill: the name takes its
// own width instead of the column that lines the numbers up in a list.
const WEEK_DOW_AUTO = `
${WEEK} .wday-head { height: auto; }
${WEEK} .wday-head .dow { width: auto; }`;

// Black chrome, a gradient page header, a heavy title, pill tabs and chips.
export const SPOTIFY_CSS = `
.app > .side { background: #000000; border-right: 0; ${regionTokens("#000000", "#ffffff", "#b3b3b3")} }
.app > .status { background: #000000; border-top: 0; }
.side nav a[aria-current="page"] { background: #2a2a2a; color: var(--ink); font-weight: 700; }
.workspace .tabs { background: #000000; border-bottom: 0; }
.tab { border: 0; border-radius: 8px 8px 0 0; }
.tab[aria-selected="true"] { background: var(--bg); color: var(--ink); font-weight: 700; }
.leaf-head { background: var(--surface); border-bottom: 0; height: auto; min-height: var(--bar); padding-top: 6px; font-size: 16px; font-weight: 800; color: var(--ink); }
.leaf-body { background: var(--surface); }
.workspace .main { background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 45%, var(--bg)) 0, color-mix(in srgb, var(--accent) 18%, var(--bg)) 190px, var(--bg) 380px); }
.doc .title-input { font-size: 56px; font-weight: 900; line-height: 1.05; letter-spacing: -0.04em; }
.page > header h1 { font-size: 32px; font-weight: 800; letter-spacing: -0.03em; }
${HEADINGS} h2 { font-weight: 800; }
.doc :is(.properties, .props-editor) .chip { background: rgba(0, 0, 0, 0.35); color: var(--ink); }
${SECTION_HEADS} { font-weight: 800; letter-spacing: -0.02em; }
${BUTTONS}, .chip, .search-box { border-radius: 999px; font-weight: 700; }
${PRIMARY} { transition: transform 120ms var(--ease-out); }
@media (hover: hover) and (pointer: fine) { ${PRIMARY}:hover { filter: none; background: #1ed760; transform: scale(1.04); } }
${SECONDARY} { background: transparent; border: 1px solid #727272; color: var(--ink); }
@media (hover: hover) and (pointer: fine) {
  ${SECONDARY}:hover { background: transparent; border-color: var(--ink); transform: scale(1.04); }
  ${QUIET}:hover { background: none; color: var(--ink); }
}
${DIALOG}, ${MENU}, ${TOOLTIP} { background: #282828; border: 0; color: var(--ink); box-shadow: 0 16px 24px rgba(0, 0, 0, 0.3), 0 6px 8px rgba(0, 0, 0, 0.2); }
${DIALOG} { border-radius: 8px; }
${MENU} { border-radius: 4px; padding: 4px; }
:root { --sg-surface: #282828; --sg-line: transparent; --sg-radius: 8px; --sg-shadow: 0 16px 24px rgba(0, 0, 0, 0.3), 0 6px 8px rgba(0, 0, 0, 0.2); }
${ITEM} { border-radius: 2px; }
${ITEM_ON} { background: #3e3e3e; color: var(--ink); }
${fields("background: #242424; border-color: transparent; border-radius: 4px;", "border-color: var(--ink);")}
${SEGMENTS} { border: 0; background: none; gap: 8px; }
${SEGMENTS} :is(a, button) { border-radius: 999px; background: #2a2a2a; color: var(--ink); }
${SEGMENT_ON} { background: var(--ink); color: #000000; }
${CARDS} { border: 0; background: var(--surface); box-shadow: none; }
@media (hover: hover) and (pointer: fine) { ${CARDS}:hover { background: #282828; } }
${ROWS} { border-bottom: 0; border-radius: 4px; }
@media (hover: hover) and (pointer: fine) { ${ROWS}:hover { background: color-mix(in srgb, var(--ink) 10%, transparent); } }
.task .meta { font-variant-numeric: tabular-nums; }
${WEEK_TEXT_HEAD}
${WEEK_PLAIN_ITEMS}
${WEEK_DOW_AUTO}
${WEEK}, ${WEEK}[data-size] { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
${WEEK} .wday { grid-template-columns: minmax(0, 1fr); gap: 3px; min-height: 64px; align-content: start; padding: 10px; border-radius: 6px; background: #2a2a2a; color: #ffffff; }
${WEEK} .wday + .wday { border-top: 0; }
:root [data-tile] .this-week .wday > .empty { white-space: normal; }
${WEEK} .wday.today { background: #ffffff; color: #000000; }
${WEEK} .wday-head { font-size: 14px; font-weight: 800; color: inherit; }
${WEEK} .witem, ${WEEK} .witem > button, ${WEEK} .witem .time { font-size: 12px; color: inherit; opacity: 0.85; }
${WEEK} .witem .time { opacity: 1; }`;

// Channel-style headers with a hairline shadow, quiet square-ish chips and
// a darker well for the status bar.
export const DISCORD_CSS = `
.app > .side { border-right: 0; }
.app > .status { border-top: 0; background: color-mix(in srgb, var(--surface-2) 70%, var(--surface)); }
.side nav a, .side nav button.nav { font-weight: 500; }
@media (hover: hover) and (pointer: fine) { .side nav a:hover, .side nav button.nav:hover { background: color-mix(in srgb, var(--ink-2) 12%, transparent); } }
.side nav a[aria-current="page"] { background: color-mix(in srgb, var(--ink-2) 20%, transparent); color: var(--ink); font-weight: 600; }
.workspace .tabs { background: var(--surface); border-bottom: 0; }
.tab { border: 0; border-radius: 6px 6px 0 0; }
.tab[aria-selected="true"] { background: var(--bg); font-weight: 600; }
.leaf-head { background: var(--surface); border-bottom: 0; box-shadow: 0 1px 0 rgba(0, 0, 0, 0.2); height: 40px; font-size: 14px; font-weight: 700; color: var(--ink); position: relative; z-index: var(--z-raised); }
.leaf-body { --pane-bg: var(--surface); background: var(--pane-bg); }
.doc .toolbar { order: -1; margin: -48px -48px 24px; padding: 0 48px; min-height: 48px; box-shadow: 0 1px 0 rgba(0, 0, 0, 0.2); }
.doc .title-input { font-size: 32px; font-weight: 800; letter-spacing: 0; }
${HEADINGS} h2 { font-weight: 700; }
${HEADINGS} code { background: var(--surface); border: 1px solid var(--surface-2); border-radius: 4px; padding: 1px 4px; }
${SECTION_HEADS} { font-weight: 700; }
${BUTTONS} { border-radius: 3px; font-weight: 500; }
@media (hover: hover) and (pointer: fine) { ${PRIMARY}:hover { filter: none; background: color-mix(in srgb, var(--accent) 85%, #000000); } }
${SECONDARY} { border: 0; background: color-mix(in srgb, var(--ink-2) 30%, var(--bg)); color: var(--ink); }
@media (hover: hover) and (pointer: fine) {
  ${SECONDARY}:hover { background: color-mix(in srgb, var(--ink-2) 40%, var(--bg)); }
  ${QUIET}:hover { background: none; text-decoration: underline; }
}
${DIALOG} { border: 0; border-radius: 8px; background: var(--bg); box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.15), 0 8px 24px rgba(0, 0, 0, 0.3); }
${MENU}, ${TOOLTIP} { border: 0; border-radius: 4px; background: color-mix(in srgb, var(--surface-2) 70%, #000000); color: var(--ink); box-shadow: 0 8px 16px rgba(0, 0, 0, 0.24); }
${MENU} { padding: 6px 8px; }
:root { --sg-surface: color-mix(in srgb, var(--surface-2) 70%, #000000); --sg-line: transparent; --sg-radius: 4px; --sg-shadow: 0 8px 16px rgba(0, 0, 0, 0.24); }
${ITEM} { border-radius: 2px; font-weight: 500; }
${ITEM_ON} { background: var(--accent); color: var(--accent-ink); }
${fields("border-color: transparent; border-radius: 3px; background: var(--surface-2);", "border-color: var(--accent);")}
${SWITCH} { border-color: transparent; background: #80848e; }
${SWITCH}[data-checked] { background: #23a55a; }
${SEGMENTS} { border: 0; background: none; gap: 4px; }
${SEGMENTS} :is(a, button) { border-radius: 4px; }
${SEGMENT_ON} { background: color-mix(in srgb, var(--ink-2) 20%, transparent); color: var(--ink); box-shadow: none; }
.chip { border-radius: 4px; }
${CARDS} { border: 0; background: var(--surface); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15); }
${ROWS} { border-bottom: 0; border-radius: 4px; }
@media (hover: hover) and (pointer: fine) { ${ROWS}:hover { background: color-mix(in srgb, var(--ink-2) 8%, transparent); } }
.task .title { font-weight: 500; }
${weekRows("1fr")}
${WEEK_TEXT_HEAD}
${WEEK_DOW_AUTO}
${WEEK} .wday { grid-template-columns: minmax(0, 1fr); gap: 6px; }
${WEEK} .wday-head { font-size: 12px; font-weight: 600; color: var(--ink-3); }
${WEEK} .wday.today .wday-head { color: var(--ok); }
${WEEK} .witems { gap: 6px; padding: 0; }
${WEEK} :is(.witem, .witem > button) { flex-direction: column; align-items: stretch; gap: 1px; }
${WEEK} .witem:is(.wevent, .wtask) > button { padding: 6px 10px; border-radius: 8px; background: rgba(0, 0, 0, 0.28); font-size: 13px; font-weight: 500; color: var(--ink); }
@media (hover: hover) and (pointer: fine) { ${WEEK} .witem:is(.wevent, .wtask) > button:hover { background: rgba(0, 0, 0, 0.4); } }
${WEEK} .witem .time { font-size: 12px; }`;

// Slack's sidebar stays its brand colour in both schemes; tabs underline in
// ink and panel titles are black-weight.
export const slackCss = (side: string) => `
:root { --font-sans: Lato, "Helvetica Neue", Arial, sans-serif; }
.app > .side { background: ${side}; border-right: 0; ${regionTokens(side, "#ffffff", "#cfc3cf")} --accent: #ffffff; --focus: #ffffff; }
.app > .status { background: ${side}; border-top: 0; color: #cfc3cf; }
.side .workspace .name { font-size: 18px; font-weight: 900; }
.side .tree-head { font-size: 15px; font-weight: 400; }
.side nav a, .side nav button.nav { border-radius: 6px; font-size: 15px; }
.side nav a[aria-current="page"] { background: #1164a3; color: #ffffff; font-weight: 700; }
.side nav a[aria-current="page"] .glyph { color: #ffffff; }
.workspace .tabs { background: var(--bg); }
.tab { border: 0; border-radius: 0; }
.tab[aria-selected="true"] { background: none; color: var(--ink); font-weight: 700; box-shadow: inset 0 -2px 0 var(--ink); }
.leaf-head { background: var(--bg); font-size: 15px; font-weight: 900; color: var(--ink); }
.doc .title-input, .page > header h1 { font-weight: 900; letter-spacing: 0; }
${HEADINGS} h2 { font-weight: 900; }
.doc :is(.properties, .props-editor) .chip { border-radius: 4px; border: 1px solid var(--line); background: var(--surface); color: var(--ink); font-weight: 700; }
${SECTION_HEADS} { font-weight: 900; }
${BUTTONS} { font-weight: 700; border-radius: 4px; }
${SECONDARY} { background: var(--bg); border: 1px solid color-mix(in srgb, var(--ink) 30%, transparent); color: var(--ink); }
@media (hover: hover) and (pointer: fine) { ${SECONDARY}:hover { background: var(--surface); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08); } }
${DIALOG} { border: 0; border-radius: 8px; box-shadow: 0 0 0 1px rgba(29, 28, 29, 0.13), 0 18px 48px rgba(0, 0, 0, 0.35); }
${DIALOG} h2 { font-size: 22px; font-weight: 900; }
${MENU} { border-radius: 6px; padding: 12px 0; box-shadow: 0 0 0 1px rgba(29, 28, 29, 0.13), 0 4px 12px rgba(0, 0, 0, 0.12); }
:root { --sg-surface: var(--bg); --sg-line: transparent; --sg-radius: 6px; --sg-shadow: 0 0 0 1px rgba(29, 28, 29, 0.13), 0 4px 12px rgba(0, 0, 0, 0.12); }
${ITEM} { border-radius: 0; padding-left: 24px; padding-right: 24px; font-size: 15px; }
${ITEM_ON} { background: #1264a3; color: #ffffff; }
${TOOLTIP} { border: 0; background: #1d1c1d; color: #ffffff; font-weight: 700; }
${fields("border-radius: 4px; border-color: color-mix(in srgb, var(--ink) 30%, transparent);", "border-color: #1264a3;")}
${SEGMENTS} { border: 0; border-bottom: 1px solid var(--line); border-radius: 0; background: none; gap: 0; }
${SEGMENTS} :is(a, button) { border-radius: 0; background: none; font-weight: 700; }
${SEGMENT_ON} { background: none; color: var(--ink); box-shadow: inset 0 -2px 0 var(--accent); }
${CARDS} { border: 1px solid var(--line); border-radius: 8px; box-shadow: none; }
.card > header h2 { font-size: 15px; font-weight: 900; color: var(--ink); }
${ROWS} { border-bottom: 0; }
@media (hover: hover) and (pointer: fine) { ${ROWS}:hover { background: var(--surface); } }
.task .title { font-weight: 700; }
${weekRows("1fr")}
${WEEK_TEXT_HEAD}
${WEEK_PLAIN_ITEMS}
${WEEK_DOW_AUTO}
${WEEK} { gap: 4px; }
${WEEK} .wday { grid-template-columns: minmax(0, 1fr); gap: 4px; }
${WEEK} .wday + .wday { border-top: 0; }
${WEEK} .wday-head { align-items: center; gap: 0; font-size: 13px; font-weight: 700; }
${WEEK} .wday-head::before, ${WEEK} .wday-head::after { content: ""; flex: 1; border-top: 1px solid var(--line); }
${WEEK} .wday-head .dow { padding: 2px 4px 2px 14px; border: 1px solid var(--line); border-right: 0; border-radius: 24px 0 0 24px; background: var(--bg); }
${WEEK} .wday-head .num { padding: 2px 14px 2px 0; border: 1px solid var(--line); border-left: 0; border-radius: 0 24px 24px 0; }
${WEEK} .wday .wday-head .num, ${WEEK} .wday.today .wday-head .num { background: var(--bg); }
@media (hover: hover) and (pointer: fine) {
  ${WEEK} .wday .wday-head:hover .num { background: var(--bg); }
  ${WEEK} .wday-head:hover { text-decoration: none; }
  ${WEEK} .wday-head:hover :is(.dow, .num) { border-color: var(--ink-3); }
}
${WEEK} .witem > button { display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: 8px; font-size: 14px; color: var(--ink); }
${WEEK} .witem .time, ${WEEK} .witem .time:empty { display: block; padding-top: 2px; font-size: 12px; text-align: right; }`;

// Primer: underlined tabs, grey-headed panels and mono counters. `tab` is
// the underline colour, `link` the topic-label colour.
export const githubCss = (tab: string, link: string) => `
.side nav a[aria-current="page"] { background: color-mix(in srgb, var(--ink) 8%, transparent); font-weight: 600; }
.side nav .count, .task .meta, .doc .doc-status { font-family: var(--font-mono); font-size: 12px; }
.workspace .tabs { background: var(--surface); }
.tab { border: 0; border-radius: var(--radius) var(--radius) 0 0; }
.tab[aria-selected="true"] { background: none; color: var(--ink); font-weight: 600; box-shadow: inset 0 -2px 0 ${tab}; }
.leaf-head { background: var(--surface); font-size: 14px; font-weight: 600; color: var(--ink); }
.doc .title-input { font-size: 32px; font-weight: 600; letter-spacing: 0; }
.page > header { padding-bottom: 8px; border-bottom: 1px solid var(--line); }
.page > header h1 { font-weight: 600; }
${HEADINGS} h2 { font-weight: 600; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
${HEADINGS} code { background: color-mix(in srgb, var(--ink-2) 15%, transparent); border-radius: 6px; padding: 2px 5px; }
.doc :is(.properties, .props-editor) .chip { background: color-mix(in srgb, ${link} 14%, var(--bg)); color: ${link}; font-weight: 500; }
.section > h2 { font-weight: 600; padding-bottom: 8px; border-bottom: 1px solid var(--line); }
${BUTTONS} { border-radius: 6px; font-weight: 500; }
${SECONDARY}, ${DANGER} { background: var(--surface); border: 1px solid var(--line); box-shadow: 0 1px 0 rgba(31, 35, 40, 0.04); color: var(--ink); }
@media (hover: hover) and (pointer: fine) { ${SECONDARY}:hover { background: var(--surface-2); } }
${DANGER} { color: var(--danger); }
@media (hover: hover) and (pointer: fine) { ${DANGER}:hover { background: var(--danger); border-color: var(--danger); color: #ffffff; } }
${PRIMARY} { font-weight: 600; border: 1px solid rgba(31, 35, 40, 0.15); box-shadow: 0 1px 0 rgba(31, 35, 40, 0.1); }
${DIALOG} { border: 0; border-radius: 12px; box-shadow: 0 0 0 1px var(--line), 0 24px 48px rgba(37, 41, 46, 0.24); }
${MENU} { border: 0; border-radius: 12px; padding: 8px; box-shadow: 0 0 0 1px var(--line), 0 6px 12px -3px rgba(37, 41, 46, 0.04), 0 6px 18px rgba(37, 41, 46, 0.12); }
:root { --sg-surface: var(--bg); --sg-line: transparent; --sg-radius: 12px; --sg-shadow: 0 0 0 1px var(--line), 0 6px 12px -3px rgba(37, 41, 46, 0.04), 0 6px 18px rgba(37, 41, 46, 0.12); }
${ITEM} { border-radius: 6px; }
${ITEM_ON} { background: color-mix(in srgb, var(--ink-2) 12%, transparent); color: var(--ink); }
${TOOLTIP} { border: 0; border-radius: 6px; background: #25292e; color: #ffffff; font-size: 12px; }
${fields("border-radius: 6px; border-color: var(--line); background: var(--bg);", `border-color: ${link};`)}
${SEGMENTS} { border: 1px solid var(--line); border-radius: 6px; padding: 2px; background: var(--surface-2); gap: 0; }
${SEGMENTS} :is(a, button) { border-radius: 6px; }
${SEGMENT_ON} { background: var(--bg); color: var(--ink); font-weight: 600; box-shadow: 0 0 0 1px var(--line); }
.chip { background: none; border: 1px solid var(--line); font-weight: 500; }
${CARDS} { border: 1px solid var(--line); border-radius: 6px; box-shadow: none; }
.card { padding: 0 0 12px; overflow: hidden; }
.card > header { margin: 0 0 8px; padding: 6px 16px; background: var(--surface); border-bottom: 1px solid var(--line); }
.card > header h2 { color: var(--ink); }
.card > :not(header) { margin-left: 16px; margin-right: 16px; }
${ROWS} { border-radius: 0; border-bottom: 1px solid var(--line); }
.task .title { font-weight: 600; }
${weekRows("64px")}
${WEEK_TEXT_HEAD}
${WEEK_PLAIN_ITEMS}
${WEEK} { gap: 0; }
${WEEK} .wday { grid-template-columns: 72px minmax(0, 1fr); gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--line); }
${WEEK} .wday-head .dow { width: 34px; }
${WEEK} .wday-head { justify-self: start; padding: 0 4px; border-radius: 6px; font-size: 14px; font-variant-numeric: tabular-nums; }
${WEEK} .wday.today .wday-head { background: color-mix(in srgb, ${link} 15%, transparent); font-weight: 600; }
${WEEK} .witems { padding: 0; gap: 2px; }
${WEEK} .witem, ${WEEK} .witem > button { font-size: 14px; color: var(--ink-2); }`;

// A terminal: monospace everywhere, square corners, inverse-video
// selection, bracketed buttons and chips, Markdown-style heading marks.
export const TUI_CSS = `
:root[data-font] { --font: var(--font-mono); --shadow: none; }
* { border-radius: 0 !important; }
.app > .status { background: var(--accent); color: var(--accent-ink); border-top: 0; }
.app > .status button, .app > .status a, .app > .status .running { color: inherit; }
.side .tree-head::before { content: "── "; }
.side nav a[aria-current="page"] { background: var(--accent); color: var(--accent-ink); font-weight: 400; }
.side nav a[aria-current="page"] .glyph { color: inherit; }
.tab { border: 0; border-right: 1px solid var(--line); }
.tab[aria-selected="true"] { background: var(--bg); color: var(--accent); }
.tab[aria-selected="true"] .label::before { content: "* "; }
.leaf-head { background: var(--bg); color: var(--accent); font-weight: 700; }
.leaf-head .wtab .title::before { content: "┤ "; color: var(--line); }
.leaf-head .wtab .title::after { content: " ├"; color: var(--line); }
${BUTTONS}::before { content: "["; }
${BUTTONS}::after { content: "]"; }
${BUTTONS} { font-weight: 400; box-shadow: none; transform: none; }
${SECONDARY}, ${QUIET} { background: none; border: 0; color: var(--ink); }
@media (hover: hover) and (pointer: fine) { ${SECONDARY}:hover, ${QUIET}:hover { background: var(--ink); color: var(--bg); } }
${DIALOG} { border: 3px double var(--ink-2); background: var(--bg); box-shadow: none; }
${DIALOG} h2::before { content: "# "; color: var(--accent); }
${MENU} { border: 1px solid var(--ink-2); background: var(--bg); box-shadow: none; padding: 0; }
:root { --sg-surface: var(--bg); --sg-line: var(--ink-2); --sg-shadow: none; --sg-chip-radius: 0; }
${ITEM_ON} { background: var(--accent); color: var(--accent-ink); }
${TOOLTIP} { border: 0; background: var(--ink); color: var(--bg); box-shadow: none; }
${fields("border-width: 0 0 1px; border-style: dashed; border-color: var(--ink-2); background: none;", "border-style: solid; border-color: var(--accent);")}
${SWITCH} { border: 1px solid var(--ink-2); background: var(--bg); }
${SWITCH}[data-checked] { background: var(--accent); }
${SWITCH} > * { background: var(--ink); box-shadow: none; }
${SEGMENTS} { border: 0; background: none; gap: 8px; }
${SEGMENTS} :is(a, button) { padding: 0 4px; box-shadow: none; }
${SEGMENT_ON} { background: var(--accent); color: var(--accent-ink); box-shadow: none; }
${SECTION_HEADS} { font-size: 1.1em; }
.section > h2::before, .card > header h2::before { content: "## "; color: var(--accent); }
.card > header h2 { color: var(--accent); }
.doc .title-input { font-size: 22px; font-weight: 700; letter-spacing: 0; }
.page > header h1::before { content: "# "; color: var(--accent); }
${HEADINGS} h2 { font-size: 1em; }
${HEADINGS} h2::before { content: "## "; color: var(--accent); }
${HEADINGS} li::marker { content: "- "; color: var(--accent); }
.card { border: 1px solid var(--line); background: var(--bg); box-shadow: none; }
.check-btn { width: auto; height: auto; border: 0; background: none; color: var(--ink-2); font-size: inherit; }
.check-btn::before { content: "[ ]"; }
.check-btn.on::before { content: "[x]"; color: var(--accent); }
.check-btn.on { background: none; color: transparent; font-size: 0; }
.check-btn.on::before { font-size: var(--text, 14px); }
.chip { background: none; border: 0; padding: 0; color: var(--ink); }
.chip::before { content: "["; color: var(--ink-3); }
.chip::after { content: "]"; color: var(--ink-3); }
.chip.tag::before { opacity: 1; }
@media (hover: hover) and (pointer: fine) { .task:hover { background: var(--surface); } }
::selection { background: var(--accent); color: var(--accent-ink); }
${weekRows("8ch")}
${WEEK_TEXT_HEAD}
${WEEK_PLAIN_ITEMS}
${WEEK} { gap: 0; }
${WEEK} .wday { gap: 12px; padding: 3px 0; }
${WEEK} .wday-head { white-space: nowrap; }
${WEEK} .wday.today .wday-head { color: var(--accent); }
${WEEK} .witems { padding: 0; gap: 0; }
${WEEK} .witem, ${WEEK} .witem > button { gap: 12px; font-size: inherit; color: var(--ink); }
${WEEK} .witem .time, ${WEEK} .witem .time:empty { display: block; flex: 0 0 7ch; white-space: nowrap; }
${WEEK} .witem.wtask .title::before { content: "[ ] "; color: var(--ink-2); }`;

// A Mac source list: tinted sidebar, Safari-style equal tabs with a raised
// current one, Reminders-style ring checkboxes and soft rounded panels.
export const MACOS_CSS = `
:root { --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif; }
.app > .side { background: color-mix(in srgb, var(--surface-2) 85%, transparent); backdrop-filter: blur(30px) saturate(1.8); }
.side nav a, .side nav button.nav { padding: 5px 8px; font-size: 13px; }
.side nav a[aria-current="page"] { background: color-mix(in srgb, var(--ink) 10%, transparent); font-weight: 400; }
.side nav .glyph { color: var(--accent); }
.side .tree-head { font-size: 11px; font-weight: 700; color: color-mix(in srgb, var(--ink) 45%, transparent); }
.workspace .tabs { background: var(--surface-2); align-items: center; padding: 0 6px; }
.workspace .tabs .tab-list { flex: 1; margin-bottom: 0; gap: 6px; }
.workspace .tabs .tab-item { flex: 1; max-width: 260px; }
.tab { width: 100%; justify-content: center; border: 0; border-radius: 6px; padding-top: 4px; padding-bottom: 4px; font-size: 12px; }
.tab[aria-selected="true"] { background: var(--bg); color: var(--ink); box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.12), 0 1px 2px rgba(0, 0, 0, 0.08); }
.leaf-head { background: var(--bg); border-bottom: 0; font-size: 15px; font-weight: 700; color: var(--ink); }
.doc .title-input, .page > header h1 { font-size: 26px; font-weight: 700; letter-spacing: -0.01em; }
${HEADINGS} h2 { font-size: 17px; font-weight: 600; }
.doc :is(.properties, .props-editor) .chip { background: var(--surface); box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.14); color: var(--ink); }
.section > h2 { font-size: 17px; font-weight: 600; }
${BUTTONS} { border-radius: 6px; font-weight: 400; }
${SECONDARY}, ${DANGER} { background: var(--bg); border: 0; color: var(--ink); box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.18), 0 1px 1px rgba(0, 0, 0, 0.08); }
@media (hover: hover) and (pointer: fine) { ${SECONDARY}:hover { background: var(--bg); filter: brightness(0.97); } }
${DANGER} { color: var(--danger); }
${PRIMARY} { background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 80%, #ffffff), var(--accent)); border: 0; box-shadow: 0 0 0 0.5px color-mix(in srgb, var(--accent) 70%, #000000), 0 1px 1px rgba(0, 0, 0, 0.12); }
@media (hover: hover) and (pointer: fine) { ${PRIMARY}:hover { background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 80%, #ffffff), var(--accent)); filter: brightness(0.96); } }
${DIALOG}, ${MENU} { border: 0; background: color-mix(in srgb, var(--bg) 82%, transparent); backdrop-filter: blur(40px) saturate(1.8); box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.22), 0 20px 40px rgba(0, 0, 0, 0.22); }
${DIALOG} { border-radius: 12px; }
${MENU} { border-radius: 8px; padding: 5px; }
:root { --sg-surface: color-mix(in srgb, var(--bg) 94%, transparent); --sg-line: transparent; --sg-radius: 10px; --sg-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.22), 0 20px 40px rgba(0, 0, 0, 0.22); }
.sg-card { backdrop-filter: blur(40px) saturate(1.8); }
${ITEM} { border-radius: 4px; font-size: 13px; padding-top: 3px; padding-bottom: 3px; }
${ITEM_ON} { background: var(--accent); color: #ffffff; }
${TOOLTIP} { border: 0; border-radius: 4px; background: var(--bg); color: var(--ink); font-size: 11px; box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.2), 0 2px 6px rgba(0, 0, 0, 0.15); }
${fields("border-radius: 6px; border-color: color-mix(in srgb, var(--ink) 20%, transparent);", "border-color: var(--accent);")}
${SWITCH} { width: 38px; height: 22px; border: 0; background: color-mix(in srgb, var(--ink) 12%, transparent); }
${SWITCH}[data-checked] { background: var(--accent); }
${SWITCH} > * { width: 20px; height: 20px; box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 2px 4px rgba(0, 0, 0, 0.2); }
${SWITCH} > [data-checked] { transform: translateX(16px); }
${SEGMENTS} { border: 0; border-radius: 7px; padding: 2px; background: color-mix(in srgb, var(--ink) 6%, transparent); gap: 0; }
${SEGMENTS} :is(a, button) { border-radius: 5px; padding-top: 2px; padding-bottom: 2px; }
${SEGMENT_ON} { background: var(--bg); color: var(--ink); box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 1px 2px rgba(0, 0, 0, 0.12); }
${CARDS} { border: 0; border-radius: 12px; box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 2px 8px rgba(0, 0, 0, 0.06); }
.card > header h2 { font-size: 15px; font-weight: 700; color: var(--ink); }
.check-btn { width: 18px; height: 18px; border-color: color-mix(in srgb, var(--ink) 22%, transparent); }
${ROWS} { border-radius: 0; border-bottom: 0.5px solid color-mix(in srgb, var(--line) 80%, transparent); }
${ROWS}:hover { background: none; }
.task .title { font-size: 14px; }
${weekRows("44px")}
${WEEK_PLAIN_ITEMS}
${WEEK} { gap: 6px; }
${WEEK} .wday { grid-template-columns: 72px minmax(0, 1fr); }
${WEEK} .wday-head { height: 30px; font-weight: 600; color: var(--ink-3); }
${WEEK} .wday.today .wday-head { color: var(--accent); }
${WEEK} .wday-head .num { min-width: 28px; height: 28px; padding: 0; font-size: 16px; font-weight: 500; }
${WEEK} .wday.today .wday-head .num { background: var(--accent); color: #ffffff; }
${WEEK} .witems { padding-top: 5px; }
${WEEK} .witem, ${WEEK} .witem > button { align-items: center; gap: 8px; font-size: 13px; color: var(--ink); }
${WEEK} .witem .time { order: 2; margin-left: auto; }
${WEEK} .witem .title { flex: 1; }
${WEEK} .witem.wevent > button::before { content: ""; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
${WEEK} .witem.wtask > button::before { content: ""; flex: none; width: 8px; height: 8px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--ink-3); }`;

// Classic 90s desktop: bevelled grey controls, navy title bars on the tab
// strip and every panel, sunken white wells and status panes.
const RAISED = "inset -1px -1px #0a0a0a, inset 1px 1px #ffffff, inset -2px -2px #808080, inset 2px 2px #dfdfdf";
const SUNKEN = "inset -1px -1px #ffffff, inset 1px 1px #808080, inset -2px -2px #dfdfdf, inset 2px 2px #0a0a0a";
export const RETRO_CSS = `
:root { --font-sans: Tahoma, "MS Sans Serif", "Microsoft Sans Serif", Geneva, sans-serif; --shadow: ${RAISED}; }
* { border-radius: 0 !important; }
.app { background: #c0c0c0; }
.workspace .tabs, .leaf-head { background: linear-gradient(90deg, #000080, #0864a6); border-bottom: 0; ${regionTokens("#000080", "#ffffff", "#dfdfdf")} }
.leaf-head { font-size: 13px; font-weight: 700; color: #ffffff; }
.leaf { border: 3px solid #c0c0c0; box-shadow: ${RAISED}; }
.leaf-body { box-shadow: ${SUNKEN}; margin: 2px; }
.tab { border: 0; color: #ffffff; }
.tab[aria-selected="true"] { background: #c0c0c0; color: #000000; box-shadow: ${RAISED}; }
.app > .side { border-right: 0; box-shadow: ${RAISED}; }
.side nav a[aria-current="page"] { background: #000080; color: #ffffff; }
.side nav a[aria-current="page"] .glyph { color: #ffffff; }
.app > .status { box-shadow: ${SUNKEN}; border-top: 0; }
.doc .title-input { font-size: 22px; font-weight: 700; letter-spacing: 0; }
.doc .doc-status { border-top: 0; gap: 2px; padding: 2px 0; background: #c0c0c0; }
.doc .doc-status > span { padding: 2px 8px; box-shadow: ${SUNKEN}; }
.doc .toolbar .mode, .doc .toolbar .page-actions button { border: 0; background: #c0c0c0; box-shadow: ${RAISED}; }
${BUTTONS}, .icon-btn { background: #c0c0c0; color: #000000; border: 0; font-weight: 400; box-shadow: ${RAISED}; }
@media (hover: hover) and (pointer: fine) { :is(${BUTTONS}, .icon-btn):hover { background: #c0c0c0; color: #000000; filter: none; transform: none; } }
:is(${BUTTONS}, .icon-btn):active { box-shadow: ${SUNKEN}; transform: none; }
${PRIMARY} { outline: 1px solid #000000; outline-offset: -1px; font-weight: 700; }
${QUIET} { box-shadow: none; background: none; }
@media (hover: hover) and (pointer: fine) { ${QUIET}:hover { box-shadow: ${RAISED}; } }
${DIALOG} { border: 0; background: #c0c0c0; color: #000000; box-shadow: ${RAISED}, 0 0 0 1px #000000; }
${DIALOG} h2 { margin: -24px -24px 8px; padding: 4px 8px; background: linear-gradient(90deg, #000080, #0864a6); color: #ffffff; font-size: 13px; font-weight: 700; text-align: left; }
${MENU} { border: 0; background: #c0c0c0; color: #000000; padding: 2px; box-shadow: ${RAISED}; }
:root { --sg-surface: #c0c0c0; --sg-line: transparent; --sg-radius: 0; --sg-chip-radius: 0; --sg-shadow: ${RAISED}; }
.suggest-menu { --ink: #000000; }
${ITEM} { padding-left: 20px; }
${ITEM_ON} { background: #000080; color: #ffffff; }
${TOOLTIP} { border: 1px solid #000000; background: #ffffe1; color: #000000; box-shadow: none; font-size: 12px; }
${fields("background: #ffffff; color: #000000; border-width: 2px; border-style: solid; border-color: #808080 #ffffff #ffffff #808080; border-radius: 0;", "border-color: #0a0a0a #dfdfdf #dfdfdf #0a0a0a;")}
${SWITCH} { border: 0; background: #ffffff; box-shadow: ${SUNKEN}; }
${SWITCH}[data-checked] { background: #000080; }
${SWITCH} > * { background: #c0c0c0; box-shadow: ${RAISED}; }
${SEGMENTS} { border: 0; background: none; padding: 0; gap: 0; }
${SEGMENTS} :is(a, button) { background: #c0c0c0; color: #000000; box-shadow: ${RAISED}; }
${SEGMENT_ON} { background: #dfdfdf; color: #000000; box-shadow: ${SUNKEN}; }
${SECTION_HEADS} { font-weight: 700; letter-spacing: 0; }
.kcard, .vcard { border: 0; background: #ffffff; box-shadow: ${SUNKEN}; }
.card { border: 0; background: #c0c0c0; box-shadow: ${RAISED}; padding-top: 0; }
.card > header { margin: 3px -13px 8px; padding: 0 8px; min-height: 22px; background: linear-gradient(90deg, #000080, #0864a6); }
.card > header h2 { color: #ffffff; font-weight: 700; }
.check-btn { width: 13px; height: 13px; border: 0; background: #ffffff; box-shadow: ${SUNKEN}; }
.check-btn.on { background: #ffffff; color: #000000; }
.chip { background: #c0c0c0; color: #000000; box-shadow: ${RAISED}; }
${ROWS} { border-bottom: 0; }
@media (hover: hover) and (pointer: fine) {
  ${ROWS}:hover { background: #000080; color: #ffffff; }
  ${ROWS}:hover :is(.title, .meta, a, .count) { color: #ffffff; }
}
${weekRows("80px")}
${WEEK_TEXT_HEAD}
${WEEK_PLAIN_ITEMS}
${WEEK} { gap: 0; padding: 2px; background: #ffffff; box-shadow: ${SUNKEN}; }
${WEEK} .wday { gap: 0; }
${WEEK} .wday-head { padding: 2px 6px; color: #000000; }
${WEEK} .wday.today, ${WEEK} .wday.today :is(.wday-head, .witem, .witem > button, .time) { background: #000080; color: #ffffff; }
${WEEK} .witems { padding: 0; gap: 0; }
${WEEK} .witem, ${WEEK} .witem > button { gap: 0; padding: 2px 0; font-size: inherit; color: #000000; }
${WEEK} .witem .time, ${WEEK} .witem .time:empty { display: block; flex: 0 0 56px; padding: 0 6px; color: inherit; }
${WEEK} .witem .title { padding: 0 6px; }`;

// Claude.ai: warm paper, serif headings and prose, white rounded panels
// with a soft shadow, and a quiet pill for the open tab.
export const CLAUDE_CSS = `
:root { --font-serif: "Tiempos Text", "Copernicus", "Source Serif 4", ui-serif, Georgia, "Iowan Old Style", serif; }
.app > .side { border-right: 0; }
.side nav a, .side nav button.nav { border-radius: 8px; }
.side nav a[aria-current="page"] { background: color-mix(in srgb, var(--ink) 6%, transparent); }
.app > .status { border-top: 0; background: var(--bg); }
.workspace .tabs { background: var(--bg); border-bottom: 0; align-items: center; }
.workspace .tabs .tab-list { margin-bottom: 0; }
.tab { border: 0; border-radius: 8px; padding-top: 6px; padding-bottom: 6px; }
.tab[aria-selected="true"] { background: var(--surface-2); }
.leaf-head { background: var(--surface); border-bottom: 0.5px solid var(--line); font-family: var(--font-serif); font-size: 17px; font-weight: 400; color: var(--ink); }
.leaf-body { --pane-bg: var(--surface); background: var(--pane-bg); }
.doc .title-input, .page > header h1, ${HEADINGS} :is(h1, h2, h3), .card > header h2 { font-family: var(--font-serif); font-weight: 400; letter-spacing: -0.01em; }
.doc .title-input { font-size: 32px; }
.page > header h1 { font-size: 30px; }
.prose, .doc .rich-host { font-family: var(--font-serif); font-size: 16.5px; line-height: 1.7; }
.doc .doc-status { border-top-width: 0.5px; }
.section > h2, ${DIALOG} h2 { font-family: var(--font-serif); font-weight: 400; letter-spacing: -0.01em; }
${BUTTONS} { border-radius: 8px; }
@media (hover: hover) and (pointer: fine) { ${PRIMARY}:hover { filter: none; background: color-mix(in srgb, var(--accent) 90%, #000000); } }
${SECONDARY} { background: var(--bg); border: 0.5px solid var(--line-strong); color: var(--ink); }
@media (hover: hover) and (pointer: fine) { ${SECONDARY}:hover { background: var(--surface-2); } }
${DIALOG} { border: 0.5px solid var(--line); border-radius: 16px; background: var(--surface); box-shadow: 0 0.25rem 1.25rem rgba(0, 0, 0, 0.06); }
${MENU} { border: 0.5px solid var(--line); border-radius: 12px; padding: 6px; background: var(--surface); box-shadow: 0 0.25rem 1.25rem rgba(0, 0, 0, 0.06); }
:root { --sg-radius: 12px; --sg-shadow: 0 0.25rem 1.25rem rgba(0, 0, 0, 0.06); }
${ITEM} { border-radius: 8px; }
${ITEM_ON} { background: var(--surface-2); color: var(--ink); }
${TOOLTIP} { border: 0; border-radius: 8px; background: var(--ink); color: var(--bg); }
.search-box { border-radius: 12px; border: 0.5px solid var(--line-strong); background: var(--surface); }
${fields("border-radius: 12px; border-width: 0.5px; border-color: var(--line-strong); background: var(--surface);", "border-color: var(--ink-3);")}
${SEGMENTS} { border: 0.5px solid var(--line); border-radius: 10px; padding: 3px; background: var(--surface-2); gap: 0; }
${SEGMENTS} :is(a, button) { border-radius: 7px; }
${SEGMENT_ON} { background: var(--surface); color: var(--ink); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06); }
${CARDS} { border: 0.5px solid var(--line); border-radius: 16px; background: var(--surface); box-shadow: 0 0.25rem 1.25rem rgba(0, 0, 0, 0.035); }
.card > header h2 { font-size: 17px; color: var(--ink); }
.chip { border-radius: 6px; }
${ROWS} { border-bottom: 0; border-radius: 8px; }
${weekRows("76px")}
${WEEK_TEXT_HEAD}
${WEEK_PLAIN_ITEMS}
${WEEK} { gap: 0; }
${WEEK} .wday { grid-template-columns: 72px minmax(0, 1fr); gap: 10px; padding: 8px 0; border-top: 0.5px solid var(--line); }
${WEEK} .wday-head .dow { width: 34px; }
${WEEK} .wday:first-child { border-top: 0; }
${WEEK} .wday-head { font-family: var(--font-serif); font-size: 15px; }
${WEEK} .wday.today .wday-head { color: var(--accent); }
${WEEK} .witems { gap: 2px; }
${WEEK} .witem, ${WEEK} .witem > button { font-size: 13px; color: var(--ink); }
${WEEK} .witem .time { order: 2; color: var(--ink-3); }`;
