# Theme audit

Phase 0 step of `docs/rust-slint-rewrite.md`. Lists everything the preset CSS
in `clients/app/src/theme_styles.ts` does beyond colour tokens, for every
preset, and maps each rule to a level of the theme schema.

Sources read: `clients/app/src/theme_styles.ts`, `clients/app/src/theme.ts`,
`clients/app/src/styles/app.css`, `clients/app/src/styles/ui.css` and the
shared stylesheet `app/assets/stylesheets/application.css` (the defaults the
presets override).

## Notation

- Level: **G** global token, **R** region token, **C** component token.
- Regions: `sidebar`, `status-bar`, `tab-strip` (the workspace tab bar and
  the split-pane header `.leaf-head`, which every preset styles together),
  `main`.
- Types: `color`, `length`, `number`, `string`, `shadow`, `font` (one of
  `sans | serif | mono`), `enum(...)`. Enums are listed in section 3.
- A colour written as `mix(a, b, n%)` is a `color-mix(in srgb, a n%, b)` of
  other tokens. See open question 1.
- "No-op" means the rule restates the default.

## 1. Base: tokens, schemes and preferences (`theme.ts`, shared CSS)

### Editable colour tokens (`TOKENS`)

| Token | Type | Default (light) | Notes |
|---|---|---|---|
| `bg` | color | `#ffffff` | |
| `surface` | color | `#f4f4f2` | |
| `surface-2` | color | `#e9e9e6` | "Raised surface" |
| `line` | color | `#d9d9d5` | |
| `ink` | color | `#1c1c1a` | |
| `ink-2` | color | `#5c5c57` | |
| `accent` | color | from accent pref | |
| `accent-ink` | color | | |
| `radius` | length | `6px` | |

### Derived tokens (`declarations()` and shared CSS)

| Token | Derived as |
|---|---|
| `focus`, `link` | `accent` (dark: `link` = `mix(accent, #fff, 50%)`, `focus` = `link`) |
| `accent-soft` | `mix(accent, bg, 18%)` when overridden; dark default `mix(accent, bg, 22%)` |
| `line-strong` | `mix(line, ink, 60%)` |
| `ink-3` | `mix(ink-2, bg, 90%)` |
| `radius-lg` | `radius + 4px` |

### Tokens only the base stylesheet sets (not editable today)

| Token | Value | Used by |
|---|---|---|
| `danger`, `danger-ink`, `danger-bg`, `ok`, `ok-bg`, `warn`, `warn-bg` | per scheme | status colours, chips, danger button |
| `shadow` | two-layer drop shadow, per scheme | dialogs, menus, popovers, drag previews |
| `ease-out`, `ease-in-out` | cubic-bezier curves | all transitions (120 to 150 ms) |
| `font-sans`, `font-serif`, `font-mono` | font stacks | `font` preference |
| `space` | `8px` | padding |
| `row` | `40px` | task row height |
| `sidebar` | `220px` | sidebar width |

### Look preferences (data attributes on `<html>`)

| Preference | Values | Effect |
|---|---|---|
| `theme` | `system`, `light`, `dark` | picks the scheme; token overrides are stored per scheme |
| `accent` | `blue`, `teal`, `green`, `amber`, `rose`, `violet`, `gray` | sets `accent` and `accent-soft`. No control any more; presets reset it to `blue` |
| `font` | `sans`, `serif`, `mono` | sets `font` to one of the three stacks |
| `density` | `comfortable`, `compact` | compact: `space` 8 to 6px, `row` 40 to 32px |
| `panels` | `flush`, `rounded` | rounded: gap 10px around and between panes, panel radius `radius-lg`, frame colour `mix(surface-2, #000, 88%)` (dark: `mix(bg, #000, 65%)`), borders on sidebar and panes, status bar and tab-strip backgrounds cleared |

### Region recolouring helper (`regionTokens(bg, ink, ink2)`)

Used by Spotify, Slack and Retro. Inside the region it sets:

| Token | Value |
|---|---|
| `surface-2` | `bg` |
| `surface` | `mix(ink, bg, 10%)` |
| `line` | `mix(ink, bg, 14%)` |
| `ink` | `ink` |
| `ink-2`, `ink-3` | `ink2` |

So a region override needs only three inputs if the schema keeps this
derivation.

### Presets with no CSS

Default (System, Light, Dark), Paper, Mono, Midnight, Forest, Catppuccin
(Latte, Frappé, Macchiato, Mocha), Dracula, Alucard, Everforest (six
variants), Nord, Nord Light. These are colour tokens plus `radius` only and
map to global tokens with nothing else to port.

## 2. Presets with CSS

### Spotify (`SPOTIFY_CSS`, dark)

| Rule | Effect | Target | Level | Token (type) |
|---|---|---|---|---|
| `.app > .side` | background `#000`; right border removed; region recolour (`#000`, `#fff`, `#b3b3b3`) | sidebar | R | `sidebar.bg`, `sidebar.ink`, `sidebar.ink-2` (color); `sidebar.separator = none` (enum) |
| `.app > .status` | background `#000`; top border removed | status-bar | R | `status-bar.bg` (color); `status-bar.separator = none` |
| `.workspace .tabs, .leaf-head` | background `#000`; bottom border removed | tab-strip | R | `tab-strip.bg` (color); `tab-strip.separator = none` |
| `.tab[aria-selected]` | background `bg`, text `ink` | tab | C | no-op |
| `.side nav a, button.nav` | weight 700 | nav-item | C | `nav-item.weight` (number) |
| `.side nav a[aria-current]` | no background, text `accent` | nav-item | C | `nav-item.current-bg = none`, `nav-item.current-ink = accent` (color) |
| `.workspace .main` | vertical gradient `mix(accent, bg, 22%)` to `bg`, stop at 280px | main | R | `main.background = vertical-gradient` (enum), `main.gradient-from`, `main.gradient-to` (color), `main.gradient-length = 280px` (length) |
| `.page > header h1` | 32px, weight 800, letter-spacing -0.03em | page-heading | C | `page-heading.size` (length), `.weight` (number), `.letter-spacing` (length, em) |
| `.btn*, .chip, .search-box` | radius 999px (pill) | button, chip, search-box | C | `button.radius`, `chip.radius`, `search-box.radius = full` (length or `full`) |
| `.btn-primary` | weight 700; transform transition (default already has it) | button primary | C | `button.primary.weight` (number) |
| `.btn-primary:hover` | no brightness filter; background `#1ed760`; scale 1.04 | button primary | C | `button.primary.hover-effect = scale` (enum), `.hover-scale = 1.04` (number), `.hover-bg = #1ed760` (color) |
| `.card` | no border; background `surface` | card | C | `card.border-width = 0` (length), `card.bg` (color) |
| `.card:hover` | background `surface-2` | card | C | `card.hover-bg` (color) |
| `.task` | no bottom divider | task-row | C | `task-row.divider = none` (enum) |
| `.task:hover` | background `mix(ink, transparent, 10%)` | task-row | C | `task-row.hover-bg` (color) |

### Discord (`DISCORD_CSS`, dark and light)

| Rule | Effect | Target | Level | Token (type) |
|---|---|---|---|---|
| `.app > .side` | right border removed | sidebar | R | `sidebar.separator = none` |
| `.app > .status` | top border removed | status-bar | R | `status-bar.separator = none` |
| `.workspace .tabs, .leaf-head` | bottom border `mix(surface-2, transparent, 70%)`; shadow `0 1px 0 rgba(0,0,0,.2)` | tab-strip | R | `tab-strip.separator = line-and-shadow` (enum), `tab-strip.separator-color` (color) |
| `.side .tree-head` | uppercase, letter-spacing 0.02em, 11px, weight 700 | sidebar-heading | C | `sidebar-heading.case = upper` (enum), `.letter-spacing`, `.size` (length), `.weight` (number) |
| `.side nav a, button.nav` | padding 6px 8px (no-op); weight 500 | nav-item | C | `nav-item.weight` |
| `nav a:hover` | background `mix(ink-2, transparent, 12%)` | nav-item | C | `nav-item.hover-bg` (color) |
| `nav a[aria-current]` | background `mix(ink-2, transparent, 20%)`; text `ink` | nav-item | C | `nav-item.current-bg`, `nav-item.current-ink` (color) |
| `nav a[aria-current]::before` | bar 4x20px, vertically centred, 8px left of the item, right corners 4px, colour `ink` | nav-item | C | `nav-item.current-bar = centred` (enum), `.current-bar-color` (color), `.current-bar-width = 4px`, `.current-bar-length = 20px` (length) |
| `.btn*` | radius 3px; weight 500 | button | C | `button.radius`, `button.weight` |
| `.btn-primary:hover` | brightness 0.88 | button primary | C | `button.primary.hover-effect = brightness`, `.hover-brightness = 0.88` (number) |
| `.chip` | radius 4px | chip | C | `chip.radius` |
| `.card` | no border; background `surface`; shadow `0 1px 2px rgba(0,0,0,.15)` | card | C | `card.border-width`, `card.bg`, `card.shadow` (shadow) |
| `.task` | no divider; radius 4px | task-row | C | `task-row.divider = none`, `task-row.radius` |
| `.task:hover` | background `mix(ink-2, transparent, 8%)` | task-row | C | `task-row.hover-bg` |

### Slack (`slackCss(side)`, `#3f0e40` light / `#19171d` dark)

| Rule | Effect | Target | Level | Token (type) |
|---|---|---|---|---|
| `.app > .side` | background `side`; right border removed; region recolour (`side`, `#fff`, `#cfc3cf`); `accent` and `focus` set to `#fff` | sidebar | R | `sidebar.bg`, `.ink`, `.ink-2`, `.accent`, `.focus` (color); `sidebar.separator = none` |
| `.app > .status` | background `side`; top border removed; text `#cfc3cf` | status-bar | R | `status-bar.bg`, `status-bar.ink` (color); `.separator = none` |
| `.side .workspace .name` | 18px, weight 900 | workspace-switcher | C | `workspace-switcher.name-size` (length), `.name-weight` (number) |
| `.side .tree-head` | 15px, weight 400 | sidebar-heading | C | `sidebar-heading.size`, `.weight` |
| `.side nav a, button.nav` | padding 4px 16px; radius 6px; 15px | nav-item | C | `nav-item.padding` (length pair), `.radius`, `.size` |
| `nav a[aria-current]` | background `#1164a3`; text `#fff`; weight 700 | nav-item | C | `nav-item.current-bg`, `.current-ink` (color), `.current-weight` (number) |
| `nav a[aria-current] .glyph` | glyph `#fff` | nav-item | C | `nav-item.current-glyph` (color; default `accent`) |
| `.page > header h1` | weight 900 | page-heading | C | `page-heading.weight` |
| `.btn*` | weight 700; radius 4px | button | C | `button.weight`, `button.radius` |
| `.task` | no divider | task-row | C | `task-row.divider = none` |
| `.task:hover` | background `surface` | task-row | C | no-op |

### GitHub (`githubCss(tab, current)`, light `#fd8c73`/`#0969da`, dark `#f78166`/`#4493f8`)

| Rule | Effect | Target | Level | Token (type) |
|---|---|---|---|---|
| `.workspace .tabs, .leaf-head` | background `surface` | tab-strip | R | `tab-strip.bg` |
| `.tab` | no border; top corners `radius` (no-op) | tab | C | `tab.border-width = 0` |
| `.tab[aria-selected]` | no background; text `ink`; weight 600; 2px inset underline in `tab` | tab | C | `tab.selected-style = underline` (enum), `tab.selected-marker-color` (color), `tab.selected-weight` (number), `tab.selected-bg = none` |
| `.side nav a` | position relative (for the bar) | nav-item | none | layout only |
| `nav a[aria-current]` | weight 600 (background stays default `surface`) | nav-item | C | `nav-item.current-weight` |
| `nav a[aria-current]::before` | bar 4px wide, full item height less 6px top and bottom, radius 6px, colour `current`, 8px left of the item | nav-item | C | `nav-item.current-bar = full-height`, `.current-bar-color`, `.current-bar-width` |
| `.side nav .count, .task .meta` | monospace, 12px | nav-item, task-row | C | `nav-item.count-font = mono`, `task-row.meta-font = mono` (font), `task-row.meta-size` (length) |
| `.page > header` | padding-bottom 8px; bottom border `line` | page-header | C | `page-header.divider = line` (enum) |
| `.page > header h1` | weight 600 | page-heading | C | no-op |
| `.btn, .btn-danger` | background `surface`; border `line`; weight 500; shadow `0 1px 0 rgba(31,35,40,.04)` | button default, danger | C | `button.default.bg`, `.border-color` (color), `button.weight`, `button.default.shadow` (shadow) |
| `.btn-primary` | weight 600; border `rgba(31,35,40,.15)`; shadow `0 1px 0 rgba(31,35,40,.1)` | button primary | C | `button.primary.weight`, `.border-color`, `.shadow` |
| `.chip` | no background; 1px border `line`; weight 500 | chip | C | `chip.style = outline` (enum), `chip.weight` |
| `.card` | radius `radius` instead of `radius-lg`; no shadow | card | C | `card.radius`, `card.shadow = none` |
| `.task` | radius 0 | task-row | C | `task-row.radius` |

### TUI (`TUI_CSS`, dark)

| Rule | Effect | Target | Level | Token (type) |
|---|---|---|---|---|
| `:root[data-font]` | `font` forced to mono whatever the font preference; `shadow` none | all | G | `font.locked = mono` (font, see Q7); `shadow = none` |
| `* { border-radius: 0 !important }` | square corners on everything, including pills and the round check button | all | G | `corners = square` (enum, see Q6) |
| `.app > .status` | background `accent`; text `accent-ink`; top border removed | status-bar | R | `status-bar.bg`, `status-bar.ink`, `.separator = none` |
| `.app > .status button, a, .running` | children inherit the status-bar text colour (`.running` is `accent` by default) | status-bar | R | covered by `status-bar.ink` |
| `.side .tree-head::before` | text prefix `── ` | sidebar-heading | C | `sidebar-heading.prefix` (string, see Q5) |
| `nav a[aria-current], nav a:hover, button.nav:hover` | background `accent`; text `accent-ink`; weight 400. Hover looks the same as current | nav-item | C | `nav-item.current-bg`, `.current-ink`, `.current-weight`; `nav-item.hover-bg = accent`, `nav-item.hover-ink = accent-ink` |
| `... .glyph` | glyph inherits text colour on current and hover | nav-item | C | `nav-item.current-glyph = inherit`, `nav-item.hover-glyph = inherit` |
| `.tab[aria-selected]` | background `bg`; text `accent`; border `line` | tab | C | `tab.selected-ink` (color) |
| `.tab[aria-selected] .label::before` | text prefix `* ` | tab | C | `tab.selected-prefix` (string) |
| `.btn*::before / ::after` | wrap label in `[` and `]` | button | C | `button.brackets` (bool, see Q5) |
| `.btn:hover, .btn-quiet:hover` | background `ink`; text `bg` | button default, quiet | C | `button.hover-effect = invert` |
| `.page > header h1::before` | prefix `# ` in `accent` | page-heading | C | `page-heading.prefix` (string), `.prefix-color` (color) |
| `.card` | 1px border `line`; background `bg`; no shadow | card | C | `card.border-width`, `card.bg`, `card.shadow` |
| `.check-btn` | border 1px (default 1.5px) | check-button | C | `check-button.border-width` |
| `.chip` | no background; 1px border `line` | chip | C | `chip.style = outline` |
| `.chip.tag::before` | `#` marker fully opaque, colour `accent` | chip | C | `chip.tag-marker-color` (color), `chip.tag-marker-opacity` (number) |
| `::selection` | background `accent`; text `accent-ink` | text selection | G | `selection-bg`, `selection-ink` (color) |

### macOS (`MACOS_CSS`, light and dark)

| Rule | Effect | Target | Level | Token (type) |
|---|---|---|---|---|
| `:root` | `font-sans` = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif` | all | G | `font-sans` (font stack, see Q7) |
| `.app > .side` | background `mix(surface-2, transparent, 85%)`; backdrop blur 30px, saturate 1.8 | sidebar | R | `sidebar.background = translucent` (enum), `sidebar.blur` (length), `sidebar.bg-opacity` (number). See Q3 |
| `.side nav a, button.nav` | padding 5px 8px; 13px | nav-item | C | `nav-item.padding`, `.size` |
| `nav a[aria-current]` | background `mix(ink, transparent, 10%)`; weight 400 | nav-item | C | `nav-item.current-bg`, `.current-weight` |
| `.side .tree-head` | 11px; weight 700; colour `mix(ink, transparent, 45%)` | sidebar-heading | C | `sidebar-heading.size`, `.weight`, `.ink` (color) |
| `.workspace .tabs, .leaf-head` | background `surface-2` | tab-strip | R | no-op |
| `.tab[aria-selected]` | background `bg`; text `ink`; 0.5px ring `rgba(0,0,0,.12)` plus shadow `0 1px 2px rgba(0,0,0,.08)` | tab | C | `tab.selected-style = raised` (enum), `tab.selected-shadow` (shadow), `tab.selected-ring` (color, 0.5px). See Q4 |
| `.page > header h1` | 26px (no-op); weight 700; letter-spacing -0.01em (no-op) | page-heading | C | `page-heading.weight` |
| `.btn, .btn-danger` | background `bg`; border transparent; 0.5px ring `rgba(0,0,0,.18)`; shadow `0 1px 1px rgba(0,0,0,.08)` | button default, danger | C | `button.default.bg`, `.border-width = 0`, `.ring` (color), `.shadow` |
| `.btn-primary` | vertical gradient `mix(accent, #fff, 80%)` to `accent`; border transparent; 0.5px ring `mix(accent, #000, 70%)`; shadow `0 1px 1px rgba(0,0,0,.12)` | button primary | C | `button.primary.background = vertical-gradient` (enum), `.gradient-from`, `.gradient-to`, `.ring` (color), `.shadow` |
| `.card` | no border; radius 12px; 0.5px ring `rgba(0,0,0,.1)` plus shadow `0 2px 8px rgba(0,0,0,.06)` | card | C | `card.border-width`, `card.radius`, `card.ring`, `card.shadow` |
| text inputs, `select`, `textarea` | radius 6px | text-input | C | `text-input.radius` |
| `.task` | divider `mix(line, transparent, 60%)` | task-row | C | `task-row.divider-color` (color) |

### Retro (`RETRO_CSS`, light)

`RAISED` and `SUNKEN` are four-layer inset shadows in `#0a0a0a`, `#ffffff`,
`#808080`, `#dfdfdf` that draw a Windows 95 style bevel.

| Rule | Effect | Target | Level | Token (type) |
|---|---|---|---|---|
| `:root` | `font-sans` = `"MS Sans Serif", "Microsoft Sans Serif", Tahoma, Geneva, "Pixelated MS Sans Serif", sans-serif`; `shadow` = raised bevel, so dialogs, menus and popovers get a bevel | all | G | `font-sans` (font stack); `shadow` (shadow, or `edge = raised` for overlays, see Q4) |
| `* { border-radius: 0 !important }` | square corners everywhere | all | G | `corners = square` |
| `.workspace .tabs, .leaf-head` | horizontal gradient `#000080` to `#1084d0`; bottom border removed; region recolour (`#000080`, `#fff`, `#dfdfdf`) | tab-strip | R | `tab-strip.background = horizontal-gradient`, `.gradient-from`, `.gradient-to`, `.ink`, `.ink-2`; `.separator = none` |
| `.tab` | text `#fff` | tab | C | `tab.ink` (color) |
| `.tab[aria-selected]` | background `#c0c0c0`; text `#000`; raised bevel | tab | C | `tab.selected-bg`, `tab.selected-ink`, `tab.selected-edge = raised` (enum) |
| `.app > .side` | right border removed; raised bevel | sidebar | R | `sidebar.separator = none`, `sidebar.edge = raised` |
| `nav a[aria-current], nav a:hover, button.nav:hover` | background `#000080`; text `#fff` | nav-item | C | `nav-item.current-bg`, `.current-ink`, `.hover-bg`, `.hover-ink` |
| `nav a[aria-current] .glyph` | glyph `#fff` | nav-item | C | `nav-item.current-glyph` |
| `.app > .status` | sunken bevel; top border removed | status-bar | R | `status-bar.edge = sunken`, `.separator = none` |
| `.btn*, .icon-btn` | background `#c0c0c0`; text `#000`; no border; raised bevel | button, icon-button | C | `button.bg`, `button.ink`, `button.border-width`, `button.edge = raised`; same for `icon-button` |
| `:active` on the above | sunken bevel; no scale | button, icon-button | C | `button.pressed-effect = sunken` (enum) |
| `.btn-primary` | 1px black outline inset by 1px; weight 700 | button primary | C | `button.primary.outline-color` (color), `.weight` |
| `.btn:hover, .btn-primary:hover, .btn-quiet:hover` | background stays `#c0c0c0`; no brightness filter | button | C | `button.hover-effect = none` |
| text inputs, `select`, `textarea` | background `#fff`; text `#000`; no border; sunken bevel | text-input | C | `text-input.bg`, `.ink`, `.border-width`, `.edge = sunken` |
| `.card` | no border; background `#c0c0c0`; raised bevel | card | C | `card.border-width`, `card.bg`, `card.edge = raised` |
| `.check-btn` | no border; background `#fff`; sunken bevel | check-button | C | `check-button.border-width`, `.bg`, `.edge = sunken` |
| `.check-btn.on` | background `#fff`; text `#000` (no accent fill) | check-button | C | `check-button.on-bg`, `.on-ink` (color) |
| `.chip` | background `#fff`; text `#000`; sunken bevel | chip | C | `chip.bg`, `chip.ink`, `chip.edge = sunken` |
| `.task` | dotted 1px divider `#808080` | task-row | C | `task-row.divider = dotted`, `.divider-color` |
| `.task:hover` | background `#000080`; title and meta `#fff` | task-row | C | `task-row.hover-bg`, `task-row.hover-ink` (color) |

### Claude (`CLAUDE_CSS`, light and dark)

| Rule | Effect | Target | Level | Token (type) |
|---|---|---|---|---|
| `:root` | `font-serif` = `"Tiempos Text", "Copernicus", ui-serif, Georgia, "Iowan Old Style", serif` | all | G | `font-serif` (font stack) |
| `.app > .side` | right border removed | sidebar | R | `sidebar.separator = none` |
| `.side nav a, button.nav` | radius 8px | nav-item | C | `nav-item.radius` |
| `nav a[aria-current]` | background `mix(ink, transparent, 6%)` | nav-item | C | `nav-item.current-bg` |
| `.page > header h1, .prose h1-h3, .card > header h2` | serif; weight 400; letter-spacing -0.01em | all headings | G | `heading-font = serif` (font), `heading-weight` (number), `heading-letter-spacing` (length). Spans several components, so global |
| `.page > header h1` | 30px | page-heading | C | `page-heading.size` |
| `.prose` | serif; 16.5px; line-height 1.7 | prose | C | `prose.font = serif` (font), `prose.size` (length), `prose.line-height` (number) |
| `.btn*` | radius 8px | button | C | `button.radius` |
| `.btn-primary:hover` | brightness 0.95 | button primary | C | `button.primary.hover-effect = brightness`, `.hover-brightness = 0.95` |
| `.card` | 0.5px border `line`; radius 16px; shadow `0 4px 20px rgba(0,0,0,.035)` | card | C | `card.border-width`, `card.radius`, `card.shadow` |
| text inputs, `select`, `textarea`, `.search-box` | radius 12px | text-input, search-box | C | `text-input.radius`, `search-box.radius` |
| `.chip` | radius 6px | chip | C | `chip.radius` |
| `.task` | no divider; radius 8px | task-row | C | `task-row.divider = none`, `task-row.radius` |

## 3. Consolidated draft

### Global tokens

| Token | Type | Set by presets today |
|---|---|---|
| `bg`, `surface`, `surface-2`, `line`, `ink`, `ink-2`, `accent`, `accent-ink` | color, per scheme | all |
| `radius` | length | most |
| `danger*`, `ok*`, `warn*` | color, per scheme | none (base only) |
| `focus`, `link`, `accent-soft`, `line-strong`, `ink-3`, `radius-lg` | derived, overridable | none directly |
| `font-sans`, `font-serif`, `font-mono` | font stack | macOS, Retro, Claude |
| `font` | `sans \| serif \| mono` (user preference) | TUI forces `mono` |
| `heading-font`, `heading-weight`, `heading-letter-spacing` | font, number, length | Claude |
| `corners` | `rounded \| square` | TUI, Retro |
| `shadow` (overlays: dialogs, menus, popovers, drag previews) | shadow, or `none`, or `edge = raised` | TUI (none), Retro (bevel) |
| `selection-bg`, `selection-ink` | color | TUI |
| `space`, `row` | length (density preference) | none |
| `ease-out`, `ease-in-out`, durations | curve, ms | none |

### Region tokens (each of `sidebar`, `status-bar`, `tab-strip`, `main`)

| Token | Type | Used by |
|---|---|---|
| `bg`, `ink`, `ink-2` (derives `surface`, `surface-2`, `line`, `ink-3`) | color | Spotify, Slack, Retro, TUI (status), Slack (status) |
| `accent`, `focus` | color | Slack (sidebar) |
| `background` | enum (below) | Spotify (main), Retro (tab-strip), macOS (sidebar) |
| `gradient-from`, `gradient-to`, `gradient-length` | color, color, length | Spotify, Retro |
| `separator` | enum (below) | Spotify, Discord, Slack, Claude, TUI, Retro |
| `separator-color` | color | Discord |
| `edge` | enum (below) | Retro |
| `blur`, `bg-opacity` | length, number | macOS (open, Q3) |

### Component tokens

| Component | Tokens |
|---|---|
| `button` (all variants) | `radius` (length or `full`), `weight`, `bg`, `ink`, `border-width`, `border-color`, `ring`, `shadow`, `edge`, `hover-effect`, `hover-bg`, `hover-scale`, `hover-brightness`, `pressed-effect`, `brackets` |
| `button.primary` / `.default` / `.danger` / `.quiet` | per-variant overrides of the above, plus `background` (`solid \| vertical-gradient`), `gradient-from`, `gradient-to`, `outline-color` |
| `icon-button` | `bg`, `ink`, `edge`, `pressed-effect` |
| `chip` | `radius`, `style` (`filled \| outline`), `bg`, `ink`, `weight`, `edge`, `tag-marker-color`, `tag-marker-opacity` |
| `card` | `bg`, `radius`, `border-width`, `border-color`, `ring`, `shadow`, `edge`, `hover-bg` |
| `task-row` | `radius`, `divider`, `divider-color`, `hover-bg`, `hover-ink`, `meta-font`, `meta-size` |
| `nav-item` | `padding`, `size`, `weight`, `radius`, `hover-bg`, `hover-ink`, `hover-glyph`, `current-bg`, `current-ink`, `current-weight`, `current-glyph`, `current-bar`, `current-bar-color`, `current-bar-width`, `current-bar-length`, `count-font` |
| `sidebar-heading` | `size`, `weight`, `ink`, `case`, `letter-spacing`, `prefix` |
| `workspace-switcher` | `name-size`, `name-weight` |
| `tab` | `ink`, `border-width`, `selected-style`, `selected-bg`, `selected-ink`, `selected-weight`, `selected-marker-color`, `selected-shadow`, `selected-ring`, `selected-edge`, `selected-prefix` |
| `page-header` | `divider` |
| `page-heading` | `size`, `weight`, `letter-spacing`, `prefix`, `prefix-color` |
| `prose` | `font`, `size`, `line-height` |
| `text-input` | `radius`, `bg`, `ink`, `border-width`, `edge` |
| `search-box` | `radius` |
| `check-button` | `border-width`, `bg`, `edge`, `on-bg`, `on-ink` |

### Fixed enums

| Enum | Values | Default | Seen in |
|---|---|---|---|
| `hover-effect` | `background` (tint to `hover-bg`), `brightness` (uses `hover-brightness`), `scale` (uses `hover-scale`, plus `hover-bg` if set), `invert` (bg `ink`, text `bg`), `none` | default/quiet: `background`; primary: `brightness` 1.08 | Spotify `scale`, Discord/Claude `brightness`, TUI `invert`, Retro `none` |
| `pressed-effect` | `scale` (0.97; check button 0.9), `sunken`, `none` | `scale` | Retro `sunken` |
| `current-bar` (nav indicator bar) | `none`, `centred` (fixed length), `full-height` | `none` | Discord `centred`, GitHub `full-height` |
| `tab.selected-style` | `lifted` (background + border, top corners), `underline`, `raised` (shadow ring), `plain` | `lifted` | GitHub `underline`, macOS `raised`, Retro `lifted` + `edge = raised` |
| `edge` (bevel) | `flat`, `raised`, `sunken` | `flat` | Retro only |
| `separator` (region border) | `line`, `none`, `line-and-shadow` | `line` | see region table |
| `divider` (task row, page header) | `none`, `solid`, `dotted` | task row `solid`; page header `none` | Retro `dotted`, GitHub page header `solid` |
| `background` (region, primary button) | `solid`, `vertical-gradient`, `horizontal-gradient`, `translucent` | `solid` | Spotify main vertical, Retro tab-strip horizontal, macOS primary vertical, macOS sidebar translucent |
| `case` (headings) | `as-written`, `upper` | `as-written` | Discord sidebar heading |
| `chip.style` | `filled`, `outline` | `filled` | GitHub, TUI |
| `corners` | `rounded`, `square` | `rounded` | TUI, Retro |
| font role | `sans`, `serif`, `mono` | per component | Claude headings and prose, GitHub counts and meta, TUI all |

Notes on the plan's list under Themes: "uppercase section headings" is only the
sidebar heading (Discord). "Shadows on cards" is Discord, macOS and Claude;
GitHub and TUI remove them. The plan's list misses: text prefixes and
brackets (TUI), bevels (Retro), square-corner override (TUI, Retro),
translucent blurred sidebar (macOS), gradient buttons (macOS), font stack
replacement (macOS, Retro, Claude), forced font (TUI), selection colours
(TUI), monospace counts and meta (GitHub), tab underline (GitHub), hover
looking like current (TUI, Retro) and overlay shadow changes (TUI, Retro).

## 4. Open questions

| # | Question | Presets |
|---|---|---|
| 1 | Token values are often expressions over other tokens (`color-mix`, `transparent`, `var(--bg)`). Does the schema allow references and a `mix(a, b, n%)` form, or does each theme file store resolved colours per scheme? Region recolouring also relies on `surface`, `line` and `ink-3` being derived inside the region. | all with CSS |
| 2 | Some component colours differ per scheme (Slack sidebar, GitHub tab and nav-bar colours) while others are fixed hex. Component and region tokens need per-scheme values, not only global colour tokens. | Slack, GitHub |
| 3 | macOS sidebar uses `backdrop-filter: blur(30px) saturate(1.8)` over a translucent background. Slint has no backdrop blur; the window would need platform translucency. Drop it, or keep `translucent` without blur? | macOS |
| 4 | Retro bevels are four stacked inset shadows; GitHub's tab underline is an inset shadow; macOS uses 0.5px ring shadows. Slint's `drop-shadow-*` is one outer shadow. Proposal: `edge` enum drawn by the kit, rings as 0.5px borders, underline as a drawn bar. Confirm the shadow type is limited to one outer shadow. | Retro, GitHub, macOS |
| 5 | TUI adds text through pseudo-elements: `── ` before sidebar headings, `* ` before the selected tab, `# ` before page headings, `[ ]` around buttons. Free strings or a fixed set (`none`, `brackets`, ...)? Free strings are simplest but are text inside a theme file. | TUI |
| 6 | `* { border-radius: 0 !important }` beats every component radius, including pills and the round check button. The schema needs a precedence rule: does `corners = square` override component radii, or does a theme set each radius to 0? | TUI, Retro |
| 7 | Fonts: TUI ignores the user's `font` preference; macOS, Retro and Claude replace the font stacks behind it. Named fonts (SF Pro Text, Tiempos Text, MS Sans Serif) are system or proprietary fonts that Slint must find on the system or that must be bundled. Can a theme lock the font preference, and which fonts ship? | TUI, macOS, Retro, Claude |
| 8 | The `panels = rounded` rules outrank preset region backgrounds by specificity (`[data-panels] .app > .side` beats `.app > .side`), so with rounded panels Spotify's sidebar shows `surface` (the region's derived `#1a1a1a`) instead of `#000`, and the status bar and tab-strip backgrounds are cleared. The new schema needs an explicit order between the panels preference and region tokens. | Spotify, Slack, Retro, TUI |
| 9 | `tab-strip` covers both the workspace tab bar and the split-pane header (`.leaf-head`); every preset styles them together. Keep one region, or two regions that default to the same tokens? | all |
| 10 | Spotify's hover combines `scale` with a background colour. Either `hover-effect` stays an enum with optional `hover-bg`, or it becomes independent settings (`hover-bg`, `hover-scale`, `hover-brightness`), which is not a fixed set. | Spotify |
| 11 | `hover-ink` on task rows (Retro) recolours child elements (title, meta). The kit components must pass row hover colours down to their children. | Retro |
| 12 | `site.ts` also applies preset CSS to the Rails site's theme picker, where most selectors don't match. Is the Rails site in scope for the schema? | all |
