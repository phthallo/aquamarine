# Spike: editor text surface on stock Slint

Phase 3 spike from the [Rust and Slint rewrite](../../rust-slint-rewrite.md),
for the item "Editable styled text, built in `aquamarine-kit` on stock Slint".
Code: `spikes/editor-surface/` (standalone crate, Slint `=1.18.1`, parley
`=0.11.1`, swash `=0.2.10`). Measured 2026-11-12 on the baseline machine
(Ryzen 5 7640U), headless, in-process only.

## Question

Can one custom text surface on stock Slint 1.18.1 be the note editor, and how
should it draw the text? The surface needs one text area over many
paragraphs, a caret, mouse selection across paragraphs, IME, and inline items
(reference pills, task checkboxes). It edits the Markdown source.

## Verdict

**Yes, with approach A.** Typing into a 2,016-word, 200-paragraph note costs
0.5 to 1.2 ms per keystroke at p95 (1.8 ms for Enter), from key event to finished frame, on the
software renderer. That leaves almost all of the 8 ms allowed over the GNOME
Text Editor floor. Mouse selection crosses paragraphs, IME preedit and commit
work through a hidden `TextInput`, and the input method's cursor rectangle
follows the surface caret. The open gaps are accessibility (no caret or
selection for screen readers) and surrounding text for the input method.

## Approaches

Shared by both approaches (`src/doc.rs`, `src/surface.rs`):

- The note is its Markdown source string. Each source line is a paragraph.
  A line is cut into segments: shown text, hidden markers (the heading `#`),
  and inline items (`[[x]]` becomes a pill, `- [ ] ` a checkbox). Caret and
  selection are source byte offsets. An edit splices the source and reparses
  only the lines it touched.
- parley 0.11.1 (the version Slint 1.18.1 uses for its own text) lays out
  each paragraph separately, with an `InlineBox` reserved for each inline
  item. Typing relayouts one paragraph. The paragraphs are stacked by Rust.
- Hit testing, caret geometry and selection rectangles come from parley's
  `Cursor` and `Selection`, per paragraph. A selection spanning paragraphs is
  one source range, so a mouse drag works across the whole note.
- Slint draws the selection and caret as `Rectangle`s and the inline items as
  real Slint elements placed on the boxes parley reserved. The checkbox has
  its own `TouchArea` and toggles one byte of the source.
- Only paragraphs within one screen above and two below the viewport get
  content. The rest are empty rows of the right height.
- A `FocusScope` around everything takes editing keys (Backspace, Enter,
  arrows, shortcuts) in `capture-key-pressed`, before the hidden input sees
  them. Printable keys and IME composition go to the hidden `TextInput`; its
  `edited` callback hands the text to Rust and clears the input.

The two approaches differ only in how paragraph text reaches the screen:

- **A. `Text` runs.** For each parley glyph run, Rust adds a model row with
  the run's text, position, size and weight. Slint draws each row as an
  absolutely positioned `Text`. Slint shapes the run again itself, with the
  same parley and fontique system fonts, so glyph positions match. In the
  render the selection rectangles line up with the text.
- **B. Rasterised paragraphs.** Rust renders each paragraph's glyphs with
  swash into a premultiplied RGBA `SharedPixelBuffer` at the window scale,
  caching glyph masks, and Slint shows it as an `Image`.

Renders (scratchpad, not committed), 1100x740 at scale 1.33 with a
13-paragraph selection, pills and a checkbox:

- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/editor-surface/a.png`
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/editor-surface/b.png`
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/editor-surface/ime-preedit.png`
  (preedit "にほん" drawn inline with an underline, caret after it)

The two renders look the same.

## Results

`editor-surface bench a` and `bench b`, release build. The window is a
`MinimalSoftwareWindow` with a reused buffer, 1100x740 logical at scale 1.33
(1463x984 px, the baseline's window). Input goes in through
`Window::dispatch_event`. One sample is the time from dispatching the key (or
pointer move) to `draw_if_needed` returning, so it includes our layout, the
model updates, Slint's property and repeater updates, and the software render.
Typing alternates `m` and Backspace, as in the baseline, 200 presses after 20
warm-up presses (60 for Enter / Backspace). Every press is checked to have
changed the source. A second run gave figures within 0.4 ms of the table,
with A peaking at 19 MB.

The note: 2,016 words, 200 paragraphs separated by blank lines (399 source
lines, 13,584 bytes), with headings every 20 paragraphs, task items, `[[Topic]]`
pills and some paragraphs long enough to wrap.

| Case | A p50 | A p95 | B p50 | B p95 |
|---|---|---|---|---|
| Typing, start of note | 0.92 ms | 1.12 ms | 0.87 ms | 1.23 ms |
| Typing, middle of a wrapping paragraph | 0.88 ms | 1.24 ms | 0.79 ms | 0.96 ms |
| Typing, end of note | 0.43 ms | 0.52 ms | 0.45 ms | 0.57 ms |
| Enter / Backspace (paragraph split and join) | 1.05 ms | 1.82 ms | 1.16 ms | 1.36 ms |
| Drag selection in view, 13 paragraphs, per pointer move | 0.38 ms | 2.38 ms | 0.66 ms | 5.50 ms |
| Drag with autoscroll across 50 paragraphs, per step | 2.33 ms | 3.21 ms | 5.40 ms | 6.77 ms |
| Scroll one line (whole window repaints) | 1.60 ms | 2.05 ms | 4.56 ms | 5.80 ms |
| Open: layout of the whole note and first frame | 35 ms | | 49 ms | |
| Peak RSS of the process | 23 MB | | 47 MB | |

Of each typing sample, our layout and model work is 0.08 to 0.27 ms at p50
(B pays more because it rasterises the edited paragraph). The rest is Slint.
The drag with autoscroll took 77 steps: each step scrolls one line, moves the
pointer at the bottom edge, extends the selection, and repaints the window.
Peak RSS is VmHWM for the whole process; before the UI was created it was
9 to 10 MB. B's extra 24 MB is the paragraph bitmaps for about three screens
of text at scale 1.33, and it grows with the square of the scale.

**Against the target.** The baseline target is a median typing latency within
8 ms of GNOME Text Editor, measured end to end with a compositor. These
in-process figures cover only the app's own share. At p95 the worst typing
case is 1.8 ms (A, Enter), so the app side is far inside the budget. Neither
approach misses the target.

Not measured: a GPU renderer (FemtoVG or Skia) in a real window, and the end
to end figure with `script/perf-baseline.sh type`. Both need the editor in a
windowed build.

## IME findings

`editor-surface ime <dir>` runs on `i-slint-backend-testing` with its software
renderer, which records the `InputMethodRequest`s the hidden `TextInput`
sends. Composition events are dispatched with
`WindowEvent::internal(InternalKeyEvent { event_type: UpdateComposition | CommitComposition, .. })`,
the same events winit's backend sends. 12 checks, 0 failed.

| Check | Result |
|---|---|
| Focus on the surface enables the input method | Pass (Enable request) |
| Cursor rectangle at the surface caret | Pass: request (171.4, 147.0) 0x20.4, caret (171.4, 147.0) |
| Preedit reaches Rust through `changed preedit-text` | Pass |
| Preedit drawn inline with an underline, source unchanged | Pass (`ime-preedit.png`). The surface draws it, so the underline that plain `TextInput` lacks (input spike) is there |
| Cursor rectangle follows the preedit | Pass: request x 216.4, surface caret x 216.4 |
| Commit inserts once at the caret, preedit cleared, caret after | Pass |
| Cancelled composition (preedit then empty) leaves the source | Pass |
| Mouse selection across paragraphs, then Ctrl+C, Right, Ctrl+V | Pass: 131 bytes over 4 line breaks pasted |

Gaps:

1. **Surrounding text.** The hidden input holds no text, so the input method
   gets an empty `text` with the caret. winit 0.30 does not send surrounding
   text anyway (input spike), so nothing is lost today. When it does, the
   kit can keep the current paragraph in the hidden input with the caret
   mirrored. That is not built.
2. **Cursor inside the preedit.** `TextInput`'s `preedit-selection` is
   private, so the surface cannot draw the input method's cursor or
   highlighted clause inside the preedit. The caret is drawn after the
   preedit.
3. **First composition after focus.** The winit 0.30 bug from the input spike
   (cursor rectangle not resent when the text input is enabled) affects this
   surface the same way. The workaround there, resending the rectangle after
   focus, applies here too.
4. Composition events can only be dispatched through doc-hidden API
   (`WindowEvent::internal`, `i-slint-core`) in tests. The app itself does not
   need it, since winit sends them.
5. **Clipboard.** Slint 1.18.1 has no public API to write the system
   clipboard. Copy works by putting the selected source into the hidden input,
   selecting all, and letting the input handle Ctrl+C; paste lets the input
   handle Ctrl+V and inserts what arrives in `edited`. Checked against the
   testing backend's clipboard only.

Not tried: a real input method (Fcitx5, IBus) in a nested compositor. The
input spike's `im-client` and `ime-nested.sh` can be pointed at a windowed
build of this surface when it moves into the kit.

## Accessibility findings

Not built. What Slint 1.18.1 offers:

- The surface `FocusScope` can be `accessible-role: text-input` with
  `accessible-value` set to the text and an `accessible-label`. The prototype
  sets these. A screen reader would get the whole text as one value.
- No property carries the caret or selection offsets, line geometry or text
  runs. `accessible-action-set-selection-offsets` lets assistive technology
  move the selection, but the element cannot report it back.
- In the winit backend's AccessKit code, text runs with caret and selection
  are emitted only for a real `TextInput`. A wrapper with a text-input role
  reports the runs of the `TextInput` inside it (`find_exposed_text_input`).
  So the likely route is to keep the text a screen reader should read in the
  hidden input, with its selection mirrored from the surface, and expose the
  wrapper. The run positions would then be the hidden input's, not the
  surface's. This needs a windowed test with Orca before the editor depends
  on it.
- The hidden input has `accessible-role: none`, so it does not show up as a
  second, empty field.

## Recommendation

Build the kit's editor surface on approach A.

- It is as fast as B when typing and twice as fast when the whole window
  repaints (scrolling, autoscroll drags), because Slint's software renderer
  draws glyphs from its own cache faster than it blends large images.
- It uses half the memory. B keeps a bitmap per visible paragraph, scaled
  with the display, and would also cost a texture upload per edited paragraph
  on a GPU renderer.
- Slint still draws the text, so its colour emoji support and the text
  fixes expected in Slint 1.19 (accessibility spike) apply to the editor.
  B would have to reimplement them in the kit.

What carries into `aquamarine-kit`: the per-paragraph parley layout and
stacking, source-offset caret and selection, the segment mapping between
source and display text, the hidden-input IME and clipboard path, and
viewport-limited rows.

## Risks

- **Two shapers must agree.** A positions runs with parley, then Slint shapes
  each run again. Both use parley 0.11.1 and the same system fonts, so they
  match today. If the kit's font settings (family, features, letter spacing)
  differ from what the `Text` element gets, the caret and selection drift
  from the glyphs. The kit should set both from one style table, and a
  reference render should check caret alignment. A Slint upgrade that changes
  its parley version has to move the kit's with it.
- **Runs with mixed styles.** The prototype has one weight per paragraph.
  Bold, italic, code and links make more, shorter runs and more `Text`
  elements. A dense paragraph might have 20 to 40; this was not measured.
- **Accessibility** may need the hidden input to hold the text, which is
  untested (above).
- **Not built:** Up/Down and Home/End, word movement, undo, double-click
  word selection, RTL, scrolling the caret into view, and incremental
  Markdown parsing (lines are parsed alone, so multi-line constructs like
  fences are not handled). These are editor features and do not affect the
  choice between A and B.
- **GPU renderers** were not measured. The software figures are well inside
  the budget, so a GPU path would have to be much slower to matter.

## Try it

```
cd spikes/editor-surface
cargo run --release -- bench a /tmp/a.png
cargo run --release -- bench b /tmp/b.png
cargo run --release -- ime /tmp/ime
```

All three run headless and send no input outside the process.
