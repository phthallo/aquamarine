# Spike: rich text display

Phase 1 spike from the [Rust and Slint rewrite](../../rust-slint-rewrite.md).
Code: `spikes/rich-text/` (standalone crate, not part of a workspace).

## Verdict

**Pass with limits.** `StyledText` has shipped since Slint 1.16.0, bold works,
and the planned split holds: blocks laid out with Slint elements, `StyledText`
for inline spans only. Every block and inline type in the sample note rendered
at phone and desktop widths. No must-have failed. The limits below are
workarounds in our code or fixes already on Slint master, not blockers.

## Release state (checked 2026-11-11)

- `StyledText` element, `styled-text` type and `@markdown(...)` macro: added
  in **1.16.0** (2026-04-16). slint-ui/slint#9560 is closed under milestone
  1.16; its scope lists links, text colours, bold, italic, underline and lists.
- Runtime parsing from Rust, `slint::StyledText::from_markdown(&str)`: added in
  **1.17.0** (2026-06-24). The read view needs this, since note bodies are not
  known at compile time.
- 1.18.0 added `max-lines`, and inline code from Markdown now renders in a
  monospace font on a capsule background.
- Latest release: **1.18.1** (2026-09-21). The spike was built against
  `slint = "=1.18.1"`.
- Slint master (1.19.0, unreleased) was also built, at commit `2e88227f`, to
  check colour emoji. See the emoji row below.

## How the spike works

`src/main.rs` parses the note with `pulldown-cmark` into a flat list of blocks
(paragraph, heading, list, code, image, table, rule). For each block it takes
the block's inline Markdown source slice and passes it to
`StyledText::from_markdown`. Block quotes are flattened into a `quote-depth`
field, because Slint components cannot recurse. `ui/note.slint` draws each
block with plain Slint elements: `StyledText` for text, `Text` for code
blocks, `Image`, `Rectangle` rules and quote bars, and a row of `StyledText`
cells per table row.

Rendering uses `MinimalSoftwareWindow` behind a custom `Platform`, so no window
opens. The program renders into a pixel buffer and writes PNGs. It also clicks
a grid of points until a `link-clicked` callback fires, which tests link
handling.

## What renders

| Feature | Result | Notes |
|---|---|---|
| Bold | Works | `**x**` maps to font weight 700. Bold italic and bold inside headings work. |
| Italic | Works | |
| Strikethrough | Works | Also inside table cells and RTL text. |
| Inline code | Works | Monospace on a capsule background. |
| Links | Works | Drawn in `link-color`, underlined. `link-clicked` fired with the URL, including the custom scheme `aq://note/7`. |
| `<u>` | Works, except at scale 1.0 | See "Underline at scale 1.0" below. |
| `<font color>` | Works | Hex and named colours, nested inside `<u>`. |
| Lists | Works | Ordered, unordered and nested, rendered by `StyledText` itself. |
| Headings | Works (our layout) | `StyledText` rejects `#`. Our code passes the heading's inline source and sets the font size. `StyledText` has no `font-weight` property, so the source is wrapped in `**...**`. |
| Block quotes | Works (our layout) | Bars drawn per `quote-depth`; nested quotes work. |
| Code blocks | Works (our layout) | A `Text` with a named monospace font. The generic family name `"monospace"` falls back to a proportional font in `Text`, so the kit has to name the theme's mono font. Long lines are clipped; the kit needs a horizontal scroll container. |
| Images | Works (our layout) | Decoded with the `image` crate here because the headless build has no windowing backend, which is what turns on Slint's own decoders. |
| Tables | Works (our layout) | One `StyledText` per cell. Equal columns need `preferred-width: 0px` plus `horizontal-stretch: 1` on each cell; without that, columns do not line up between rows. |
| Horizontal rule | Works (our layout) | `StyledText` rejects `---`. |
| Right-to-left text | Works, with a workaround | Arabic and Hebrew shape and order correctly, including bold, links, inline code and strikethrough inside RTL text, and mixed-direction lines. `horizontal-alignment: start` resolves to left even for RTL paragraphs (also on master), so our code detects the direction and sets `right`. |
| Emoji | Monochrome on 1.18.1; colour on master | Placement, wrapping and bold around emoji are fine. Colour needs Slint 1.19 for the software renderer, and the right fallback font. See below. |
| Task lists | Not supported | `- [ ]` renders as literal text. Needs a checkbox drawn by our layout. |
| Inline images, `<sup>`, other HTML | Rejected | `from_markdown` returns an error for the whole paragraph. The spike shows the error in its place. |
| Soft line breaks | Differ from CommonMark | A single newline starts a new line instead of becoming a space. This matches Obsidian's default, but it should be a deliberate choice. |

PNGs (scratchpad, not committed):

- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/rich-text/note-desktop-1000.png` (1000 px wide, scale 1.0)
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/rich-text/note-desktop-1000@1.33x.png` (scale 1.33, the owner's panel)
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/rich-text/note-phone-360@2x.png` (360 px logical, scale 2.0)
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/rich-text/crop-underline-1x.png` (zoomed crop of the underline problem)
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/rich-text/crop-underline-1.33x.png` (same paragraph at scale 1.33)
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/rich-text-master/` (same three renders on Slint master)
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/rich-text-master-emojifont/crop-emoji.png` (master, `default-font-family: "Noto Color Emoji"`)

### Emoji

On 1.18.1 the software renderer draws glyph outlines only
(`swash::scale::Source::Outline`), so colour emoji come out as black outlines,
and ZWJ sequences and flags show missing-glyph boxes. Slint master adds
`COLR` and `CBDT`/`sbix` support to the software renderer.

The master build still drew monochrome emoji with the default font settings.
On this machine the font fallback picks Noto Emoji (monochrome) or Symbola,
both installed alongside Noto Color Emoji, and neither has the skin-tone or
flag sequences. With `default-font-family: "Noto Color Emoji"` set as a test,
the master build drew 🎉, 👩🏽‍💻 (ZWJ with skin tone), 🇳🇿, ❤️ and 🔥 in
colour and as single glyphs. So the renderer works on master. The app has to
make sure the colour emoji font wins the fallback, for example by bundling and
registering one.

The Skia renderer (planned for desktop and Android) hands the fonts to Skia,
which draws colour glyphs. That path was not rendered here, because the Skia
renderer needs a window or a GPU surface.

### Underline at scale 1.0

At scale 1.0 and 15 px text, underlines on `<u>` and links disappear on some
lines and show on others (first paragraph versus its second line in the
desktop PNG). Strikethrough is fine. At scale 1.33 and 2.0 every underline
shows. Slint master draws them at 1.0 as well, so this is fixed upstream and
only matters until 1.19.

### Layout height

`column.preferred-height` on the outer `VerticalLayout` does not follow the
width: it returned the same value at 360 and 1000 px wide, larger than the
real content height at both (2589 px against 1220 and 1654). Measuring the
laid-out position of an empty element after the last block gave the right
height. On master, `preferred-height` follows the width and matches the
laid-out height. Until 1.19, the kit's render harness and anything that sizes
a `Flickable` viewport from `preferred-height` should measure the laid-out
position instead.

Master also renders body text slightly smaller and tighter than 1.18.1 with
the same settings (laid-out height 1154 against 1220 at 1000 px), so the kit
gallery's reference PNGs will need regenerating on upgrade.

## Binary size

Release build, stripped, default `opt-level` 3, no LTO: **8.9 MB**
(8,933,800 bytes) on 1.18.1, 9.2 MB (9,231,664 bytes) on master. This contains Slint with the software renderer and system
fonts, `pulldown-cmark` and the `image` PNG decoder. It has no windowing
backend, no GPU renderer and no accessibility, so it is a floor for the app,
not an estimate. The current Tauri client is 8.2 MB with `opt-level = "s"`,
LTO and one codegen unit.

## What this means for the read view

- The plan holds. Block layout belongs to the kit (heading, quote, code block,
  image, table, rule, task item), and each kit block takes a `styled-text`.
- The Markdown-to-blocks step lives in `aquamarine-core`: parse with
  `pulldown-cmark`, cut the inline source of each block, call
  `StyledText::from_markdown`. Nested containers become a depth field.
- Mentions and references can be links with an `aq://` scheme, routed from
  `link-clicked`. The callback only gives the URL string, so the link has to
  encode everything the router needs.
- `from_markdown` fails the whole paragraph on one unsupported construct. Core
  has to strip or rewrite what `StyledText` does not support (inline images,
  `<sup>`, other HTML, wiki links) before calling it, and fall back to plain
  text rather than show an error.
- Kit work found: heading weight, RTL alignment, equal table columns, code
  block scrolling, named mono font, task list checkbox.
- `StyledText` has no selection, so text in the read view cannot be selected
  or copied. This was expected (#9560 excludes it), but people will notice in
  a notes app.

## Decisions

- Pin Slint 1.18.1. Move to 1.19 when it is released, and regenerate the kit
  reference PNGs in the same change.
- Soft line breaks stay CommonMark, as today (`breaks: false` in
  `clients/app/src/markdown.ts`). The core crate turns a soft break into a
  space before calling `from_markdown`.
- Copying text: each block in the editor is a text input, so text is
  selected and copied there. Whether the read view itself needs selection
  is settled by the behaviour spec.
- The core crate strips or rewrites inline images and HTML tags before
  `from_markdown`, and falls back to plain text when it still fails.

## Open questions

- Colour emoji on the Skia renderer, not rendered here. It is checked in the
  first windowed build (accessibility spike). Either way, the font fallback
  has to prefer a colour emoji font; whether to bundle one (about 10 MB, Noto
  Color Emoji) is weighed against the size targets in Phase 3.
