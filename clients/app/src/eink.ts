// Display settings that belong to this device, not the synced theme: the
// e-ink look, motion and bold text. Each is one localStorage key, like
// line_values/setting.ts, so an e-ink reader can be black and white and
// still while the same account's desktop keeps its colours. No Solid
// signals: theme.ts imports this, and the home and docs pages load theme.ts
// without Solid. Screens that react to a change use onDisplayChange.
const LOOK = "aquamarine.eink-look";
const MOTION = "aquamarine.motion";
const BOLD = "aquamarine.bold-text";

function stored(key: string, on: string) {
  try { return localStorage.getItem(key) === on; } catch { return false; }
}

function store(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

const state = { eink: stored(LOOK, "eink"), still: stored(MOTION, "off"), bold: stored(BOLD, "on") };
const listeners = new Set<() => void>();

function save(key: keyof typeof state, storageKey: string, on: boolean, value: string) {
  store(storageKey, value);
  if (state[key] === on) return;
  state[key] = on;
  for (const listener of listeners) listener();
}

export const einkOn = () => state.eink;
export const motionSettingOff = () => state.still;
export const boldText = () => state.bold;

export function saveEink(on: boolean) { save("eink", LOOK, on, on ? "eink" : "off"); }
export function saveMotionOff(off: boolean) { save("still", MOTION, off, off ? "off" : "on"); }
export function saveBoldText(on: boolean) { save("bold", BOLD, on, on ? "on" : "off"); }

// Calls `listener` after any of the three settings changes; returns the unsubscribe.
export function onDisplayChange(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Motion is off when this device turned it off, while the e-ink look is on
// (every frame flickers there), or when the system asks for less.
export function motionOff() {
  return state.still || state.eink || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
}

// The root element's attributes and the sheet for these settings. Values
// are always set, never left out, because applying a dataset only adds keys.
export function einkLook(): { dataset: Record<string, string>; css: string } {
  return {
    dataset: { eink: state.eink ? "on" : "off", motion: state.still || state.eink ? "off" : "on", bold: state.bold ? "on" : "off" },
    css: (state.eink ? EINK_CSS : "") + (state.bold ? BOLD_CSS : "")
  };
}

const E = `:root[data-eink="on"]`;
// Where an e-ink display has no tab strip.
export const EINK_NO_TABS = "(orientation: landscape) and (max-width: 1279.98px)";
// Where the phone bar drops Forward (ui/responsive.ts re-exports it).
export const PHONE_BAR_TIGHT = "(max-width: 599.98px)";

// Every colour is one of the panel's 16 grey levels (#000, #111 … #fff), so
// nothing dithers. Hierarchy comes from size and weight; fills become 1 px
// outlines, except in text fields, and the one filled button per area stays
// black.
export const EINK_TOKENS: Record<string, string> = {
  bg: "#ffffff", surface: "#ffffff", "surface-2": "#ffffff",
  line: "#888888", "line-strong": "#000000",
  ink: "#000000", "ink-2": "#000000", "ink-3": "#333333",
  accent: "#000000", "accent-ink": "#ffffff", "accent-text": "#000000", "accent-soft": "#ffffff",
  link: "#000000", focus: "#000000", "select-tint": "#000000",
  danger: "#000000", "danger-ink": "#ffffff", "danger-bg": "#ffffff",
  ok: "#000000", "ok-bg": "#ffffff", warn: "#000000", "warn-bg": "#ffffff",
  "scroll-thumb": "#888888", "scroll-thumb-hover": "#000000",
  "logo-bg": "#000000", "logo-ink": "#ffffff", "dusk-gradient": "#000000", "hue-event": "#000000",
  "gh-mark": "#000000",
  // Keys: a white case with black rules and outlined buttons.
  case: "#ffffff", "case-ink": "#000000", "case-ink-3": "#333333", "case-line": "#000000", "case-fill": "#ffffff",
  "case-accent": "#000000", "case-danger": "#000000", "case-warn": "#000000", "case-key": "#ffffff",
  key: "#ffffff", "accent-ledge": "transparent",
  "key-pressed": "#ffffff", "key-pressed-ink": "#000000", "now-bg": "#ffffff", field: "#ffffff",
  "field-fill": "#dddddd", "field-fill-on": "#bbbbbb", "field-fill-bad": "#cccccc", "field-fill-bad-on": "#aaaaaa",
  "tip-bg": "#000000", "tip-ink": "#ffffff", "focus-module": "#000000"
};

const HUES = ["gray", "blue", "teal", "green", "amber", "rose", "violet", "orange"];

// A shape for each swatch colour, so tags and projects stay apart in grey.
const SHAPES: Record<string, string> = {
  gray: "border: 1.5px solid #000; background: none;",
  blue: "border-radius: 50%;",
  teal: "border-radius: 1px;",
  green: "border-radius: 0; clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);",
  amber: "border-radius: 0; clip-path: polygon(50% 0, 100% 100%, 0 100%);",
  rose: "border-radius: 1px; border: 1.5px solid #000; background: none;",
  violet: "border-radius: 0; clip-path: polygon(0 0, 100% 0, 50% 100%);",
  orange: "border-radius: 0; clip-path: polygon(0 50%, 100% 0, 100% 100%);"
};

const DOTS = `:is(.dot, .tag-dot)`;
const SELECTED = [
  ".side nav a[aria-current=\"page\"]", ".tree-row[aria-current=\"page\"]", ".chip[aria-pressed=\"true\"]",
  ":is(.segment, .ext-toggle) button[aria-pressed=\"true\"]", ".segment button[aria-checked=\"true\"]",
  ".choices label:has(input:checked)", ".checks.letters label:has(input:checked)", ".publish-pills button[aria-pressed=\"true\"]",
  ".steps .step.current", ".timeline .item.now",
  "[data-selected]:is([role=\"option\"], [role=\"tab\"], [role=\"radio\"])",
  ":is(.btn, .btn-quiet, .ui-key, .icon-btn)[aria-pressed=\"true\"]", "[data-variant=\"ghost\"][aria-pressed=\"true\"]",
  ".widget-body .toc a[aria-current=\"location\"]", ".note-history-list button[aria-current=\"true\"]",
  ".pdf-highlights li[data-picked]", ".icon-grid.own-icons button[aria-pressed=\"true\"]",
  ".gview-kinds button[aria-checked=\"true\"]",
  ".vcol .vcard[data-opened]", ".message[data-open]", ".workflows-table .workflows-row[aria-current=\"true\"]",
  ".more-row[aria-current]", ".icon-grid button[aria-selected=\"true\"]",
  ".needs-row[aria-current]", ".asheet-day[aria-checked=\"true\"]", ".asheet-names > [aria-checked=\"true\"]",
  ".uc-receipt-item[aria-current=\"true\"] .uc-receipt", ".chip[aria-checked=\"true\"]",
  ".vcal-small .vcal-day[aria-pressed=\"true\"]"
].map((s) => `${E} ${s}`).join(",\n");
// The row the keyboard or pointer is on. In .tz-list and the public pages'
// .dropdown-list, aria-selected marks the chosen value instead.
const HIGHLIGHTED = [
  ":is([role^=\"menuitem\"], [role=\"option\"]):is([data-highlighted], [data-expanded], :focus-visible)",
  "[role=\"option\"][aria-selected=\"true\"]:not(.tz-list > li, .dropdown-list > li)",
  ".tz-list li.active", ".dropdown-list li[data-active]", ".sg-item[data-active]"
].map((s) => `${E} ${s}`).join(",\n");
const FLOATING = `${E} :is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"], [data-popover-content], .tray, .pick ul, .ai-card, .format-menu)`;
const BUTTONS = `${E} :is(.btn, .btn-primary, .btn-danger, .btn-quiet, .icon-btn, [data-variant])`;

const EINK_CSS = `
${E}[data-theme] {
  ${Object.entries(EINK_TOKENS).map(([k, v]) => `--${k}: ${v};`).join(" ")}
  ${HUES.map((h) => `--hue-${h}: #000000; --hue-${h}-dark: #000000;`).join(" ")}
  --shadow: none; --state-hover: transparent; --option-active: transparent; --scrim: transparent;
  --sg-shadow: none; --sg-line: #000000; --sg-surface: #ffffff;
  --btn-h: 56px; --btn-h-sm: 52px; --btn-h-lg: 56px; --row: 56px; --check-size: 24px;
  /* As tall as the 56 px icon buttons, so the tab strip and the Notes
     panel's action row end on one line. */
  --bar: 56px; --head: 48px; --foot: 48px;
  --text-2xs: calc(15px * var(--text-scale)); --text-xs: calc(15px * var(--text-scale)); --text-sm: calc(16px * var(--text-scale)); --text-base: calc(17px * var(--text-scale)); --text-md: calc(17px * var(--text-scale)); --text-lg: calc(18px * var(--text-scale)); --text-xl: calc(18px * var(--text-scale)); --text-line: calc(25px * var(--text-scale)); --note-text: calc(17px * var(--text-scale)); --note-h2: calc(20px * var(--text-scale));
  color-scheme: light;
}
${E} :is(.c-gray, .c-blue, .c-teal, .c-green, .c-amber, .c-rose, .c-violet) { --c: #000000; --c-dark: #000000; --c-ink: #000000; }
/* The colour G sits on the white page, with no circle behind it. */
${E}[data-theme] { --gsi-logo-bg: transparent; }

/* !important outranks the coarse-pointer 44 px minimum in application.css. */
${E} .icon-btn { min-width: 56px !important; min-height: 56px !important; }
${E} .segment button { min-width: 56px; min-height: 56px; }
${E} .app > .status :is(button, a) { min-width: 48px; height: 48px; justify-content: center; }
${E} button.workspace { min-height: 48px; }
${E} .side-rail nav :is(a, button.nav) { width: 48px; min-height: 48px; }
${E} .side-rail .rail-end .icon-btn { min-width: 48px !important; min-height: 48px !important; }
${E} .workspace-list :is(button, [role="option"]) { min-height: 48px; }
/* The drawer covers the page in white: an e-ink panel has no dimmed scrim. */
${E} .app.drawer-open > .drawer-scrim { background: #fff; }
${E} .app.drawer-open .side { box-shadow: 1px 0 0 #000; }
/* A star shows only on starred notes: there is no hover to find it by. */
${E} .page-tree .tree-star { opacity: 0; display: none; }
${E} .page-tree .tree-star[aria-pressed="true"] { opacity: 1; display: inline-flex; width: 44px; height: 44px; }
/* The bars' buttons are 48 px wide, so titles keep more of the row. */
${E} .workspace :is(.tabs, .leaf-head) .icon-btn { min-width: 48px !important; min-height: 48px !important; border-radius: var(--radius); }
${E} :is(.tab-item, .wtab-item) .close { right: 0; width: 48px; height: 48px; }
${E} .wtab[aria-selected="true"] + .close { visibility: visible; }
${E} .tab-list .tab-item { min-width: 106px; }
${E} .tab { height: 48px; padding-inline: 8px 46px; }
${E} .wtab { height: 48px; }
${E} .leaf.many .wtab { padding-right: 48px; }
@container leaf-head (width < 340px) {
  ${E} .leaf-actions .leaf-more { display: inline-flex; }
  ${E} .leaf-actions .leaf-actions-list { display: none; position: absolute; top: calc(100% + 4px); right: 0; z-index: var(--z-popover); padding: 4px; background: #fff; border: 1px solid #000; border-radius: var(--radius); }
  ${E} .leaf-actions.open .leaf-actions-list { display: flex; }
}
/* On its side a 7.8 inch panel has room for one pane: no tab strip. */
@media ${EINK_NO_TABS} { ${E} .workspace .tabs { display: none; } }
/* At 390 five 56 px buttons leave the title about 76 px: "Calendar" needs 79. */
@media ${PHONE_BAR_TIGHT} { ${E} .app > .mobile-bar { gap: 0; } ${E} .mobile-bar .pane-title { padding-inline: 4px; } }
/* More e-ink rules load with the Notes screen and the page bars (styles/notes.css). */
${E} .week > .head:has(.day-note) { min-height: 56px; padding-right: 52px; }
${E} .week .head .day-note { width: 48px; height: 48px; top: 4px; right: 4px; color: #000; }
${E} .calendar-page > header.compact { flex-wrap: wrap; }
${E} .calendar-page > header.compact .title-group { flex-basis: 100%; }
${E} .calendar-page > header.compact .actions { flex: 1 1 auto; min-width: 0; flex-wrap: wrap; justify-content: flex-end; }
${E} a:not(.btn, .btn-primary, .btn-quiet, [role], [aria-current], .tree-row, .bottom-nav > a, nav a, .tab, .note-card, .note-folder, .collections-rows .page-row) { text-decoration: underline; text-underline-offset: 2px; }
${E} :is(.link, .ext-link) { text-decoration: underline; text-underline-offset: 2px; }

${FLOATING} { border: 1px solid #000; box-shadow: none; }
${HIGHLIGHTED} { background: none; box-shadow: inset 0 0 0 1px #000; }
/* Outline buttons and modules are outlined in black. The header and footer
   have no rule: the modules' own lines are 2 px away. */
${E} :is(.btn, .ui-key):not(.btn-primary, .btn-danger, .btn-quiet, .ext-more-button, .ui-key-accent, .ui-key-danger) { border-color: #000; }
${E} :is(.btn, .btn-primary, .ui-key):active { background: #000 !important; color: #fff !important; }
${E}:not([data-phone="on"]) :is(.workspace .leaf, .side.rail .side-panel) { border-color: #000; }
/* Joined panes: one outline round them all, and one line between two. */
${E}[data-panels="flush"]:not([data-phone="on"]) .tiles { box-sizing: border-box; border: 1px solid #000; background: #000; }
/* In the field's height, which is less than a button's. */
${E} .search-field > .icon-btn { align-self: stretch; min-width: 48px !important; min-height: 0 !important; }
/* Fields on the case and the floating pill are white elsewhere, which would
   leave them no edge on a white page. */
${E} :is(.head-field, .ai-pill-ask .composer-box) { background: var(--field-fill); }
${E} :is(.head-field:focus-within, .head-search:has(.head-results) .head-field, .head-search.phone .head-field, .ai-pill-ask .composer-box:focus-within) { background: var(--field-fill-on); }
${SELECTED} { background: none; box-shadow: inset 0 0 0 1.5px #000; color: #000; font-weight: 600; }
/* A pane's pressed button and the sidebar's icons take a grey fill: a box there would sit
   against the pane's own outline. A pane with one widget has nothing to
   choose between, so its title is only bold. */
${E} .leaf-head .icon-btn[aria-pressed="true"], ${E} .side-rail nav a[aria-current="page"] { background: #dddddd; box-shadow: none; color: #000; font-weight: 600; }
${E} .leaf:not(.many) .wtab { color: #000; font-weight: 600; }
${E} .side-rail nav :is(a, button.nav) { border-radius: var(--radius); }
${E} input[role="switch"] + * { background: #fff; border-color: #000; }
${E} input[role="switch"] + * > * { background: #000; box-shadow: none; }
${E} input[role="switch"] + [data-checked] { background: #000; }
${E} input[role="switch"] + [data-checked] > * { background: #fff; }
${E} .bottom-nav > [aria-current="page"] { color: #000; font-weight: 600; }
${E} .bottom-nav > :is(a, button) { color: #000; }

/* Lists: a group's + is on its heading's line, reaching past the line so
   the heading stays as tall as its text. */
${E} :is(.vcol, .vgroup) > h2 { align-items: center; }
${E} .vadd.icon-btn { min-width: 48px !important; min-height: 48px !important; margin-block: -12px -8px; }
${E} .vmatrix > .vcol { background: #fff; }
${E} .vmatrix > .vcol > h2 > span:first-child { white-space: normal; line-height: 1.2; }
/* The coming events beside a month: the title has a line of its own. */
${E} .cal-widget [data-agenda="beside"] .cal-agenda button { flex-wrap: wrap; gap: 0 8px; }
${E} .cal-widget [data-agenda="beside"] .cal-agenda .title { flex: 0 0 100%; order: 1; }
${E} .cal-items .cal-item { background: none; }
${E} [data-tile-short] > .widget-body > .counts .count { padding-block: 0; }
/* On its side the panel's seven controls need 28 px more than the row has. */
${E} .calendar-page > header .actions .icon-btn { min-width: 48px !important; }
${E} .calendar-page > header .segment button { padding-inline: 8px; }
${E} .calendar-page .week > .head:first-child { border-left: 0; }
${E} .note-folder-name { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: normal; line-height: 1.25; }
/* The note's toolbar keeps one row in a 580 px column. */
${E} .doc .toolbar:not(.folded) { flex-wrap: wrap; }
${E} .doc .toolbar .icon-btn { min-width: 48px !important; }
${E} .doc .toolbar .add-property { min-width: 48px; justify-content: center; }
${E}:not([data-phone="on"]) .doc .toolbar .add-property-label { display: none; }
${E} .doc .toolbar .page-actions { margin-left: 0; padding-left: 0; border-left: 0; }
${E} .mode.segment { flex: none; flex-wrap: nowrap; }
${E} .empty-state-art { display: none; }
${E} :is(.ai-pending:not(.uc-result), .ai-proposal-bar) { background: #fff !important; border: 1px solid #000; }
${E} .ai-decide { gap: 8px; }
${E} .chip { background: none; border: 1px solid var(--line); color: #000; }
${E} button.chip { min-height: 48px; padding-inline: 12px; border-color: transparent; }
${E} .settings-tabs button, ${E} .settings .settings-list-row { min-height: 48px; }
${E} .page-tree .tree-menu { width: 48px; height: 48px; }
${E} .chip.tag::before { opacity: 1; }
${E} :is(.chip.proj, .chip[data-tone="accent"]) { background: none; color: #000; }
${E} .badge { background: #000; color: #fff; }

${BUTTONS}:is(:disabled, [aria-disabled="true"], [data-disabled]) { opacity: 1; color: #888888; border-color: #888888; }
${E} .btn-primary:is(:disabled, [aria-disabled="true"]) { background: #fff; color: #888888; }

${E} .week .block, ${E} .week .block.event, ${E} .allday-list .block, ${E} .allday-list .block.event, ${E} .allday-list .block.tagged { background: #fff; border: 1px solid #000; color: #000; }
${E} :is(.week .block, .week .block.done, .week .block .t) { opacity: 1; }
${E} .week .block.done .n { text-decoration: line-through; }
${E} :is(.week, .allday-list) .block.task { border: 0; box-shadow: inset 0 0 0 1px #888888; }
${E} :is(.week, .allday-list) .block.task .check-btn:not(.on) { border-color: #000; }
${E} .composer-send:disabled { background-color: transparent; box-shadow: inset 0 0 0 1px #888888; color: #888888; }
${E} .tl-now { background: #fff; border-color: #000; box-shadow: none; }
${E} .tl-row.now > i { box-shadow: none; }

${E} ${DOTS} { background: #000; }
${HUES.filter((h) => SHAPES[h]).map((h) => `${E} ${DOTS}.c-${h}, ${E} .c-${h} > .dot, ${E} .c-${h} .dot, ${E} .ext-dot.ext-hue-${h}::before { ${SHAPES[h]} }`).join("\n")}

${E} :is(.meter, .focus .bar, .bars .bar > i) { background: #fff; box-shadow: inset 0 0 0 1px #000; }
${E} .meter { --meter-h: 6px; }
${E} .bars .bar.peak > i { background: #000; }

${E} .preset { background: #fff; color: #000; border-color: var(--line); }
${E} .preset .swatches { display: none; }
${E} .preset[aria-pressed="true"] { border-color: #000; }
${E} .preset[aria-pressed="true"]::after { color: #000; }

${E} .ext-avatar { background: #fff; box-shadow: inset 0 0 0 1px #000; color: #000; }
${E} :is(.ext-note, .ext-ref):not(.unavailable) { background: none; text-decoration: underline; text-underline-offset: 2px; }
`;

const BOLD_CSS = `
:root[data-bold="on"] body { font-weight: 500; }
:root[data-bold="on"] :is(h1, h2, h3, h4, strong, b, th, .page-title) { font-weight: 700; }
`;
