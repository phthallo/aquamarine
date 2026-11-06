// The CSS that style presets add on top of their colour tokens. Each loads
// after the token overrides and before the custom CSS.

// Recolours a region by redefining the tokens inside it, so every rule that
// reads --ink or --surface there follows.
const regionTokens = (bg: string, ink: string, ink2: string) =>
  `--surface-2: ${bg}; --surface: color-mix(in srgb, ${ink} 10%, ${bg}); --line: color-mix(in srgb, ${ink} 14%, ${bg}); --ink: ${ink}; --ink-2: ${ink2}; --ink-3: ${ink2};`;

const TEXT_INPUTS = `input[type="text"], input[type="email"], input[type="password"], input[type="number"], input[type="time"], input[type="date"], input[type="datetime-local"], input[type="url"], input[type="search"], select, textarea`;

export const SPOTIFY_CSS = `
.app > .side { background: #000000; border-right: 0; ${regionTokens("#000000", "#ffffff", "#b3b3b3")} }
.app > .status { background: #000000; border-top: 0; }
.workspace .tabs, .leaf-head { background: #000000; border-bottom: 0; }
.tab[aria-selected="true"] { background: var(--bg); color: var(--ink); }
.side nav a, .side nav button.nav { font-weight: 700; }
.side nav a[aria-current="page"] { background: none; color: var(--accent); }
.workspace .main { background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 22%, var(--bg)) 0, var(--bg) 280px); }
.page > header h1 { font-size: 32px; font-weight: 800; letter-spacing: -0.03em; }
.btn, .btn-primary, .btn-danger, .btn-quiet, .chip, .search-box { border-radius: 999px; }
.btn-primary { font-weight: 700; transition: transform 120ms var(--ease-out); }
.btn-primary:hover { filter: none; background: #1ed760; transform: scale(1.04); }
.card { border: 0; background: var(--surface); }
.card:hover { background: var(--surface-2); }
.task { border-bottom: 0; }
.task:hover { background: color-mix(in srgb, var(--ink) 10%, transparent); }`;

export const DISCORD_CSS = `
.app > .side { border-right: 0; }
.app > .status { border-top: 0; }
.workspace .tabs, .leaf-head { border-bottom: 1px solid color-mix(in srgb, var(--surface-2) 70%, transparent); box-shadow: 0 1px 0 rgba(0, 0, 0, 0.2); }
.side .tree-head { text-transform: uppercase; letter-spacing: 0.02em; font-size: 11px; font-weight: 700; }
.side nav a, .side nav button.nav { position: relative; padding: 6px 8px; font-weight: 500; }
.side nav a:hover, .side nav button.nav:hover { background: color-mix(in srgb, var(--ink-2) 12%, transparent); }
.side nav a[aria-current="page"] { background: color-mix(in srgb, var(--ink-2) 20%, transparent); color: var(--ink); }
.side nav a[aria-current="page"]::before { content: ""; position: absolute; left: -8px; top: 50%; width: 4px; height: 20px; transform: translateY(-50%); border-radius: 0 4px 4px 0; background: var(--ink); }
.btn, .btn-primary, .btn-danger, .btn-quiet { border-radius: 3px; font-weight: 500; }
.btn-primary:hover { filter: brightness(0.88); }
.chip { border-radius: 4px; }
.card { border: 0; background: var(--surface); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15); }
.task { border-bottom: 0; border-radius: 4px; }
.task:hover { background: color-mix(in srgb, var(--ink-2) 8%, transparent); }`;

// Slack's sidebar stays its brand colour in both schemes.
export const slackCss = (side: string) => `
.app > .side { background: ${side}; border-right: 0; ${regionTokens(side, "#ffffff", "#cfc3cf")} --accent: #ffffff; --focus: #ffffff; }
.app > .status { background: ${side}; border-top: 0; color: #cfc3cf; }
.side .workspace .name { font-size: 18px; font-weight: 900; }
.side .tree-head { font-size: 15px; font-weight: 400; }
.side nav a, .side nav button.nav { padding: 4px 16px; border-radius: 6px; font-size: 15px; }
.side nav a[aria-current="page"] { background: #1164a3; color: #ffffff; font-weight: 700; }
.side nav a[aria-current="page"] .glyph { color: #ffffff; }
.page > header h1 { font-weight: 900; }
.btn, .btn-primary, .btn-danger, .btn-quiet { font-weight: 700; border-radius: 4px; }
.task { border-bottom: 0; }
.task:hover { background: var(--surface); }`;

// Primer: underlined tabs, a blue bar on the current nav item, outlined
// labels and hairline-shadowed buttons. `tab` is the underline colour.
export const githubCss = (tab: string, current: string) => `
.workspace .tabs, .leaf-head { background: var(--surface); }
.tab { border: 0; border-radius: var(--radius) var(--radius) 0 0; }
.tab[aria-selected="true"] { background: none; color: var(--ink); font-weight: 600; box-shadow: inset 0 -2px 0 ${tab}; }
.side nav a, .side nav button.nav { position: relative; }
.side nav a[aria-current="page"] { font-weight: 600; }
.side nav a[aria-current="page"]::before { content: ""; position: absolute; left: -8px; top: 6px; bottom: 6px; width: 4px; border-radius: 6px; background: ${current}; }
.side nav .count, .task .meta { font-family: var(--font-mono); font-size: 12px; }
.page > header { padding-bottom: 8px; border-bottom: 1px solid var(--line); }
.page > header h1 { font-weight: 600; }
.btn, .btn-danger { background: var(--surface); border-color: var(--line); font-weight: 500; box-shadow: 0 1px 0 rgba(31, 35, 40, 0.04); }
.btn-primary { font-weight: 600; border-color: rgba(31, 35, 40, 0.15); box-shadow: 0 1px 0 rgba(31, 35, 40, 0.1); }
.chip { background: none; border: 1px solid var(--line); font-weight: 500; }
.card { border-radius: var(--radius); box-shadow: none; }
.task { border-radius: 0; }`;

// A terminal: monospace everywhere, square corners, inverse-video
// selection and bracketed buttons.
export const TUI_CSS = `
:root[data-font] { --font: var(--font-mono); --shadow: none; }
* { border-radius: 0 !important; }
.app > .status { background: var(--accent); color: var(--accent-ink); border-top: 0; }
.app > .status button, .app > .status a, .app > .status .running { color: inherit; }
.side .tree-head::before { content: "── "; }
.side nav a[aria-current="page"], .side nav a:hover, .side nav button.nav:hover { background: var(--accent); color: var(--accent-ink); font-weight: 400; }
.side nav a[aria-current="page"] .glyph, .side nav a:hover .glyph { color: inherit; }
.tab[aria-selected="true"] { background: var(--bg); color: var(--accent); border-color: var(--line); }
.tab[aria-selected="true"] .label::before { content: "* "; }
.btn::before, .btn-primary::before, .btn-danger::before, .btn-quiet::before { content: "["; }
.btn::after, .btn-primary::after, .btn-danger::after, .btn-quiet::after { content: "]"; }
.btn:hover, .btn-quiet:hover { background: var(--ink); color: var(--bg); }
.page > header h1::before { content: "# "; color: var(--accent); }
.card { border: 1px solid var(--line); background: var(--bg); box-shadow: none; }
.check-btn { border-width: 1px; }
.chip { background: none; border: 1px solid var(--line); }
.chip.tag::before { opacity: 1; color: var(--accent); }
::selection { background: var(--accent); color: var(--accent-ink); }`;

// Aqua-era-to-today Mac: a tinted source-list sidebar, system font,
// rounded cards with soft shadows and gradient default buttons.
export const MACOS_CSS = `
:root { --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif; }
.app > .side { background: color-mix(in srgb, var(--surface-2) 85%, transparent); backdrop-filter: blur(30px) saturate(1.8); }
.side nav a, .side nav button.nav { padding: 5px 8px; font-size: 13px; }
.side nav a[aria-current="page"] { background: color-mix(in srgb, var(--ink) 10%, transparent); font-weight: 400; }
.side .tree-head { font-size: 11px; font-weight: 700; color: color-mix(in srgb, var(--ink) 45%, transparent); }
.workspace .tabs, .leaf-head { background: var(--surface-2); }
.tab[aria-selected="true"] { background: var(--bg); color: var(--ink); box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.12), 0 1px 2px rgba(0, 0, 0, 0.08); }
.page > header h1 { font-size: 26px; font-weight: 700; letter-spacing: -0.01em; }
.btn, .btn-danger { background: var(--bg); border-color: transparent; box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.18), 0 1px 1px rgba(0, 0, 0, 0.08); }
.btn-primary { background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 80%, #ffffff), var(--accent)); border-color: transparent; box-shadow: 0 0 0 0.5px color-mix(in srgb, var(--accent) 70%, #000000), 0 1px 1px rgba(0, 0, 0, 0.12); }
.card { border: 0; border-radius: 12px; box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 2px 8px rgba(0, 0, 0, 0.06); }
${TEXT_INPUTS} { border-radius: 6px; }
.task { border-bottom-color: color-mix(in srgb, var(--line) 60%, transparent); }`;

// Classic 90s desktop: bevelled grey controls, a navy title-bar gradient
// on the tab strip and sunken white fields.
const RAISED = "inset -1px -1px #0a0a0a, inset 1px 1px #ffffff, inset -2px -2px #808080, inset 2px 2px #dfdfdf";
const SUNKEN = "inset -1px -1px #ffffff, inset 1px 1px #808080, inset -2px -2px #dfdfdf, inset 2px 2px #0a0a0a";
export const RETRO_CSS = `
:root { --font-sans: "MS Sans Serif", "Microsoft Sans Serif", Tahoma, Geneva, "Pixelated MS Sans Serif", sans-serif; --shadow: ${RAISED}; }
* { border-radius: 0 !important; }
.workspace .tabs, .leaf-head { background: linear-gradient(90deg, #000080, #1084d0); border-bottom: 0; ${regionTokens("#000080", "#ffffff", "#dfdfdf")} }
.tab { color: #ffffff; }
.tab[aria-selected="true"] { background: #c0c0c0; color: #000000; box-shadow: ${RAISED}; }
.app > .side { border-right: 0; box-shadow: ${RAISED}; }
.side nav a[aria-current="page"], .side nav a:hover, .side nav button.nav:hover { background: #000080; color: #ffffff; }
.side nav a[aria-current="page"] .glyph { color: #ffffff; }
.app > .status { box-shadow: ${SUNKEN}; border-top: 0; }
.btn, .btn-primary, .btn-danger, .btn-quiet, .icon-btn { background: #c0c0c0; color: #000000; border: 0; box-shadow: ${RAISED}; }
.btn:active, .btn-primary:active, .btn-danger:active, .btn-quiet:active, .icon-btn:active { box-shadow: ${SUNKEN}; transform: none; }
.btn-primary { outline: 1px solid #000000; outline-offset: -1px; font-weight: 700; }
.btn:hover, .btn-primary:hover, .btn-quiet:hover { background: #c0c0c0; filter: none; }
${TEXT_INPUTS} { background: #ffffff; color: #000000; border: 0; box-shadow: ${SUNKEN}; }
.card { border: 0; background: #c0c0c0; box-shadow: ${RAISED}; }
.check-btn { border: 0; background: #ffffff; box-shadow: ${SUNKEN}; }
.check-btn.on { background: #ffffff; color: #000000; }
.chip { background: #ffffff; color: #000000; box-shadow: ${SUNKEN}; }
.task { border-bottom: 1px dotted #808080; }
.task:hover { background: #000080; }
.task:hover .title, .task:hover .meta { color: #ffffff; }`;

// Claude.ai: warm paper, serif headings and prose, soft rounded fields.
export const CLAUDE_CSS = `
:root { --font-serif: "Tiempos Text", "Copernicus", ui-serif, Georgia, "Iowan Old Style", serif; }
.app > .side { border-right: 0; }
.side nav a, .side nav button.nav { border-radius: 8px; }
.side nav a[aria-current="page"] { background: color-mix(in srgb, var(--ink) 6%, transparent); }
.page > header h1, .prose h1, .prose h2, .prose h3, .card > header h2 { font-family: var(--font-serif); font-weight: 400; letter-spacing: -0.01em; }
.page > header h1 { font-size: 30px; }
.prose { font-family: var(--font-serif); font-size: 16.5px; line-height: 1.7; }
.btn, .btn-primary, .btn-danger, .btn-quiet { border-radius: 8px; }
.btn-primary:hover { filter: brightness(0.95); }
.card { border: 0.5px solid var(--line); border-radius: 16px; box-shadow: 0 0.25rem 1.25rem rgba(0, 0, 0, 0.035); }
${TEXT_INPUTS}, .search-box { border-radius: 12px; }
.chip { border-radius: 6px; }
.task { border-bottom: 0; border-radius: 8px; }`;
