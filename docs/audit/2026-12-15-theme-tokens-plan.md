# Theme and token consistency: audit and plan (2026-12-15)

Branch: `fix/theme-tokens`, on top of `fix/theme-tab-layout` (a4190de7, off main a0b3d4e0). One commit for each area below. Only this branch edits `theme_styles.ts`; C agreed to leave it alone.
Scope: clients/app/src (CSS, the UI kit and inline styles), in light, dark and the custom-theme presets.
Rule: the same role gets the same value. There is no visual redesign beyond that.

## How it was checked

- **Scanner** (`scan.mjs`, kept in the agent's scratch folder):
  - every `var()` name with no definition;
  - every token defined and never read;
  - literal colours, radii, font sizes, shadows, z-indexes and outlines in the CSS files and inline styles;
  - histograms of the values used.
- **Contrast** (`contrast.mjs`): it resolves each theme's tokens the way the cascade and `theme.ts` `declarations()` do, `color-mix` included. It covers:
  - 47 themes: default light and dark × 8 accents, plus 31 presets;
  - pairs: text on `bg`/`surface`/`surface-2` at 4.5:1, `line-strong` and `focus` on `bg`/`surface` at 3:1, plus `accent-ink` on `accent` and status text on its tint.

## Findings

### Hard-coded values that should be tokens
Theme preset CSS in `theme_styles.ts` is left out: it is each preset's own look.

1. **Shadow fallbacks.** Nine `var(--shadow, 0 8px 24px rgba(0,0,0,.16))`-style fallbacks in app.css, on the AI pill, card, command box, receipt, pop, review bar, tray and drag ghost.
   - `--shadow` is always defined, so these fallbacks never apply.
   - Each one is a different elevation, which suggests a spread that doesn't exist.
2. **Default event colour.** The calendar's colourless event uses `var(--c, #2f5fd0)`.
   - The hex repeats `.c-blue`.
   - In dark themes it stays the light-theme blue, while a `.c-blue` event switches to `--c-dark`. The same role looks different in dark.
3. **Small literal font sizes**:
   - `.prose .embed-off` at 13px (it is `--text-sm`);
   - `.canvas-linked-button .canvas-count` at 10px (a 14px badge, below `--text-2xs`: kept, see decisions).
   - The two 16px inputs are iOS no-zoom rules and are kept.
4. **Switch thumb.** The kit's `shadow-sm` falls through to Tailwind's default black shadow, because `@theme` maps only md and lg.

### Near-duplicate tokens
1. **Hues defined twice.** The accent hues (`[data-accent]`) and the tag/project swatches (`.c-*`) are the same six colours written twice: blue, teal, green, amber, rose and violet.
2. **Dark overrides copied.** The dark block (`[data-theme="dark"]`) is copied into the `prefers-color-scheme` block. This is needed for `system`, so it's kept, with a note to edit both.
3. **Unused tokens.** `--shadow-md`/`--shadow-lg` (ui.css) are aliases of `--shadow`; that's fine. Unused: `--btn-h-lg` (read only by the kit through Tailwind) and Tailwind's `--radius-md` (an alias).
4. **No mismatch in the type scale.** Tailwind v4 utilities read the CSS variable (`text-sm` is `var(--text-sm)`), and the app's unlayered `:root` wins over Tailwind's theme layer. So the kit's `text-*` sizes already are the app's.

### Same role, different values
1. **Menus.** The kit menu is `--bg`, a 1px `--line` border, `--radius`, `--shadow`, 4px padding, and items at `--radius-sm` with 6px 8px padding. Four app menus drift:
   - `.ref-picker` uses `--surface`;
   - `.ext-combo-list` uses `--radius-lg`, with items at `--radius` and 5px padding;
   - `.pick li` items use `--radius`.
2. **Menu dividers.** The kit's dropdown separator is `bg-muted` (`--surface`). Every other divider in the app is 1px `--line`.
3. **Record cards in a board column.** `.kcard` (task board) is `--radius` with no hover. `.vcard` (view board/list) is `--radius-lg` with a `--line-strong` hover border.
4. **Focus rings.** 28 rules use `2px solid var(--focus)`. Two focus rings use `--accent` instead: `.ai-others:focus-visible` and `.onb-answer:focus-visible`. One has a dead fallback: `.callout-title`'s `var(--focus, var(--accent))`. The other accent outlines mark selection or a pick, which is a different role.

### Contrast (WCAG AA)
- **Defaults pass.** Default light and dark with orange, blue, violet and gray pass every pair. (An earlier run reported gray at 4.31 on bg: the tool read the shared accent block as gray's, without its `--accent`.)
- **Light accents fail.** In light, `--accent-text`/`--link` fall below 4.5:1 for:
  - teal: 4.49 on bg, 3.86 on surface-2;
  - amber: 4.37 on surface;
  - green and rose: about 4.26 on surface-2.
  - Cause: `[data-accent]` sets `--accent-text: var(--accent)` unchanged.
- **Presets fail** on 28 of 31, almost all on `surface-2`. Cause: `theme.ts` `declarations()` makes the link, `--ink-3` and `--line-strong` readable against `bg` and `surface` only.
  - Raised rows, hover and code blocks sit on `surface-2`.
  - `line-strong` is checked only on `bg`.
- **Status colours.** Several presets (Nord, Retro, Dracula, Everforest Dark Soft) fail on the status colours, because presets never set `--danger`/`--ok`/`--warn`. They keep the default palette's values on a different ground.

## Research: how others structure tokens
- **Radix Colors.**
  - Each hue is a 12-step scale with fixed roles:
    - 1–2 app backgrounds;
    - 3–5 component backgrounds (normal, hover, pressed);
    - 6–8 borders (subtle, UI, strong);
    - 9–10 solid fills;
    - 11–12 text (low and high contrast).
  - Light and dark scales are separate, and there are alpha variants.
  - Every step is designed for its role, so contrast holds by construction.
- **Open Props.**
  - Primitive scales: `--size-1…`, `--font-size-0…`, `--radius-1…6`, `--shadow-1…6` (with `--shadow-color`/`--shadow-strength`), easing.
  - Apps build semantics on top.
  - The value is one scale for each kind of length, never a one-off.
- **Linear.** The 2024 redesign generates whole themes in LCH from three inputs: base colour, accent and contrast. Every surface, border and text colour is derived, so custom themes stay legible.
- **Obsidian.**
  - Layered CSS variables: base colours (`--color-base-00…100`), an accent split into H/S/L, then semantic tokens (`--background-primary/secondary`, `--text-normal/muted/faint`, `--interactive-accent`), then per-component variables.
  - Themes override any layer.

**What fits.** Aquamarine already has the Linear/Obsidian shape:
- a small set of inputs (`bg`, `surface`, `surface-2`, `line`, `ink`, `ink-2`, `accent`, `accent-ink`, `radius` in `theme.ts` TOKENS);
- semantic tokens derived from them;
- presets as overrides.

**Decisions:**
- Keep that shape and the current names. With zero users a rename costs churn and buys nothing.
- Don't adopt 12-step scales. That would change every colour (a redesign).
- Take from Radix the rule that **each token has one role and a guaranteed contrast against the grounds it sits on**. The fix is to derive against all three grounds, `surface-2` included.
- Take from Open Props the **one scale** rule:
  - one elevation (`--shadow`), with no ad-hoc fallbacks;
  - one hue list, shared by accents and swatches.
- Take from Linear the idea that derived tokens must hold for any input. `declarations()` already does this; it now also covers status colours and `surface-2`.

**Role map**, Radix steps in brackets, for extension authors:

| Role | Token |
|---|---|
| app background [1] | `--bg` |
| sidebar / panels [2] | `--surface` |
| raised rows, wells [3] | `--surface-2` |
| hover wash [4] | `--state-hover` |
| selected tint [4–5] | `--accent-soft` |
| border [6] | `--line` |
| input / strong border [7–8] | `--line-strong` |
| solid accent [9] | `--accent`, text on it `--accent-ink` |
| link and accent text [11] | `--accent-text` / `--link` |
| text [12] / [11] / faint | `--ink` / `--ink-2` / `--ink-3` |
| status | `--danger`, `--ok`, `--warn` and their `-bg` |
| hues for accents, tag and project swatches, events | `--hue-gray` … `--hue-violet`, `--hue-*-dark`, `--hue-event` |
| focus | `--focus` |
| radius | `--radius-sm` < `--radius` < `--radius-lg` < `--radius-xl` |
| elevation | `--shadow` |
| type | `--text-2xs` … `--text-display-lg` |
| density | `--space`, `--row` |
| sizes a style may change | `--check-size`, `--segment-gap`, `--segment-pad`, `--segment-item-pad`, `--heading-rule-gap` |
| layers | `--z-*` |

## Style presets set no layout
The owner's tab titles were cut in Graphite. Graphite's preset CSS set `flex: 1` on the tab list and on each tab, which split the strip into equal tabs. A preset that sizes or places things makes a screen lay out differently under one style, and no one checks it there.

Main's presets held 394 layout declarations across the 8 styles. These were display, position, z-index, order, flex, grid, gap, align/justify, width/height, margin, padding and overflow. Most were in the This week widget, which six styles re-laid out.

Decisions, with reasons:
- **A preset sets only colour, border, radius, shadow, font, text and generated `content`.** A test in `test/theme.test.ts` runs on every preset's CSS and fails on any layout property. Custom properties are allowed.
  - Allowed on purpose:
    - `content`: TUI's brackets and `#` marks, and the macOS dots, now as `●`/`○` glyphs;
    - `transform`: hover scale and press feedback;
    - `text-indent` and `line-height`: Retro's title bars;
    - border widths, `outline` and `backdrop-filter`.
  - None of these moves a neighbour.
- **Tab strip** (commit a4190de7, merged first as the owner's priority): Graphite and Clay lose their tab flex, width, padding and centring. The shared CSS owns the strip.
- **Five layout tokens** keep the per-style sizes that are part of a style's look. The base CSS reads them, and their defaults are today's values:
  - `--check-size`: TUI `auto` for its `[ ]` text, Graphite 18px, Retro 13px;
  - `--segment-gap`, `--segment-pad`, `--segment-item-pad`: separated pills in Green on black, Indigo and TUI, and an inset track in Slate, Graphite and Clay;
  - `--heading-rule-gap`: room above Slate's heading underlines.
- **The This week widget lays out the same in every style.** Styles keep its colours and fonts: text day heads, plain item lines, today's colour, and TUI's `[ ]`.
  - Reason: the widget sizes itself to its tile (the tiled-widget rule). The per-style grids fought that, and lost at the full tile size anyway, because the full-tile rules are more specific.
  - What is lost: Green on black's day cards, Indigo's stacked chips, Aubergine's pill day heads, and fixed day columns in Slate, TUI, Graphite, Retro and Clay.
- **Menus and menu items keep the kit's padding** in every style: 4px, with density-driven rows. Styles keep their radius, border, background and shadow.
  - Dropped: Aubergine's 12px/24px menu, Indigo's 6px 8px, Slate's 8px, TUI's 0, Graphite's 5px and 3px rows, Retro's 2px and its 20px indent, and Clay's 6px.
- **Chrome keeps one height and position**:
  - leaf headers at `--bar` (Green on black's taller head, Indigo's 40px);
  - Indigo no longer moves the note toolbar above the title;
  - Retro has no 2px pane inset and no status-bar panes;
  - Retro's dialog and card title bars keep their navy band, without negative margins;
  - Slate's cards drop the grey header band and the inner 16px margins;
  - Graphite's switch keeps the kit size.
- **Small paddings dropped**: inline `code` padding (Indigo, Slate), TUI chip padding, and Graphite's sidebar row padding.

## Steps (one commit each)
1. **Style presets set no layout** (above).
2. **Contrast.**
   - Light `[data-accent]` gets an `--accent-text` darkened toward `--ink` until it reaches 4.5:1 on `surface-2`.
   - `declarations()` checks links, `--ink-3` and status colours against `bg`, `surface` and `surface-2`, and `--line-strong` against `bg` and `surface`.
   - Presets get readable `--danger`/`--ok`/`--warn`.
   - Verified with `contrast.mjs`: 0 failing pairs.
3. **Hues.**
   - One hue list in `:root`: `--hue-gray`, `--hue-blue`, `--hue-teal`, `--hue-green`, `--hue-amber`, `--hue-rose`, `--hue-violet`, each with a lighter `--hue-*-dark` for text on dark surfaces.
   - `.c-*` swatches read `--hue-*`, and `--hue-*-dark` in dark themes.
   - `[data-accent]` fills read the light `--hue-*` in both themes, so white text stays readable on them. Gray's accent stays darker than the gray swatch for the same reason.
   - The default event uses `--hue-event`, which is `--hue-blue` in light and `--hue-blue-dark` in dark, so it follows dark like a blue event does.
4. **Elevation and dividers.**
   - Drop the nine dead shadow fallbacks.
   - Map Tailwind `--shadow-sm` to `--shadow`, so the switch thumb follows the theme.
   - The kit menu separator uses `--line`.
5. **Menus, cards and focus.**
   - `.ref-picker`, `.ext-combo-list` and `.pick li` match the kit menu.
   - `.kcard` matches `.vcard`.
   - `.ai-others` and `.onb-answer` focus use `--focus`.
   - `.embed-off` uses `--text-sm`.

## Not changed, and why
- **Spacing** stays literal px on the 2/4/6/8/12/16/24 steps already used: about 1,900 declarations, mostly on-scale. Tokenising it is a large churn with no visible change.
  - Off-scale values (3, 5, 7, 11px) are mostly optical nudges.
  - Item 5 fixes the one that broke a role.
- **The 10px badge count** on the canvas Linked button: a 14px badge has no room for `--text-2xs` (11px).
- **The 16px iOS input rule** stays: iOS zooms on focus for any field under 16px.
- **Header control heights** differ: icon buttons are 28px and `Button size="sm"` is 30px. Changing `--btn-h-sm` resizes every small button, which is a redesign. This is left for a decision, not done here.
- **Logo stroke `#f4ede4`** is brand art (the logo), not UI.
