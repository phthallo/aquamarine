# Spike: web (wasm)

Phase 1 of the [Rust and Slint rewrite](../../rust-slint-rewrite.md), step
"Web". Code: `spikes/web/` on `rewrite/spike-web`. Slint 1.18.1 (pinned),
Rust 1.95.0, winit backend, FemtoVG renderer on WebGL, measured 2026-11-11.

## Verdict

**Pass with limits.** A kit-style button, text field, list and dialog built
from Slint primitives (no std-widgets) work in Firefox with mouse and
keyboard, text arrives through the browser IME path, every screen has a URL
driven from Rust through the history API, and the back and forward buttons
work. No must-have failed. The limits:

- The download is about twice today's web bundle: 1308 KiB gzipped against
  604 KiB, or 1002 KiB with brotli. Slint embeds the Inter font (205 KiB
  brotli) in every wasm build, and that cannot be turned off in 1.18.
- No CJK glyphs without an extra font. The spike loads one at runtime
  (works), but a CJK user downloads it on top: 1.66 MiB brotli for Droid
  Sans Fallback, less for a per-language subset.
- The on-screen keyboard on a real phone is untested (see "Phone test").
  One gap is already known from the code: Slint's hidden `<input>` ignores
  `input` events that delete without a key event.
- Slint 1.18 does not follow the canvas's CSS size on the web. The app has
  to size the window to the viewport itself (done in the spike, about 15
  lines in core).

## What was built

`ui/app.slint` holds `KitButton` (focusable, Space and Enter activate),
`KitTextField` (label, placeholder, `TextInput`), `KitList` (Flickable rows,
arrow keys, Enter) and `KitDialog` (`PopupWindow`, no auto close, Escape
cancels), each with an accessible role and label. Three screens: list,
note and settings. `src/lib.rs` owns routing: `/app/`, `/app/note/<n>`,
`/app/settings`, and `#delete` while the delete dialog is open. Each history
entry stores its depth, so the in-app Back button never leaves the app after
a deep link. A `popstate` listener applies the URL; an unknown note URL is
rewritten to `/app/`.

Build: `spikes/web/build.sh` (cargo release with `opt-level = "z"`, LTO, one
codegen unit, `panic = "abort"`, then wasm-bindgen 0.2.130 `--target web`,
then binaryen 133 `wasm-opt -Oz --strip-debug --strip-producers`).
`serve.py` serves `www/` under `/app/` with an SPA fallback and the
precompressed `.br`/`.gz` files. `test/drive.mjs` drives headless Firefox
151 through WebDriver BiDi (puppeteer-core 24, no browser download).

## Download size

Release build, `wasm-opt -Oz`. KiB = 1024 bytes. gzip `-9`, brotli `-q 11`.

| File | Raw | gzip | brotli |
|---|---|---|---|
| wasm | 3025.5 KiB | 1294.1 KiB | 990.3 KiB |
| JS glue | 96.1 KiB | 14.0 KiB | 11.7 KiB |
| **Total, with the embedded font** | **3121.7 KiB** | **1308.1 KiB** | **1002.0 KiB** |
| Total without Inter (estimate) | 2629.7 KiB | 1058.3 KiB | 788.8 KiB |
| wasm before `wasm-opt` (for comparison) | 4602.4 KiB | 1586.0 KiB | 1190.9 KiB |
| Inter, embedded by Slint on wasm | 492.0 KiB | 248.9 KiB | 205.2 KiB |
| CJK fallback loaded on demand (Droid Sans Fallback Full) | 3939.0 KiB | 2081.6 KiB | 1659.6 KiB |
| Today's web bundle, JS + CSS | | 604 KiB | |

"Without Inter" subtracts the font's measured share of the compressed wasm
(the difference between the pre-`wasm-opt` wasm with and without the font
bytes: 249.8 KiB gzip, 213.2 KiB brotli). A build without it needs a patched
`i-slint-common`, since `sharedfontique.rs` includes the font unconditionally
on `target_family = "wasm"`.

This is the floor for Slint plus four components. The real app adds the kit,
`aquamarine-core` and its crypto.

## Time to first paint

From navigation start to the end of Slint's first rendered frame (a
rendering notifier sets a `performance.mark`). Five fresh headless Firefox
launches, empty profile, served from localhost with brotli.

| Mark | Median (ms) |
|---|---|
| HTML received | 15 |
| wasm fetched | 79 |
| Rust `start()` entered (after compile and instantiate) | 120 |
| `AppWindow` created | 125 |
| First frame drawn | 210 |

Runs: 267, 193, 205, 223, 210 ms. The very first launch of the session took
1884 ms (first WebGL context in a new Firefox process), so a cold browser
start costs much more than the app does. Over a network, the download
dominates: 1002 KiB takes about 0.8 s at 10 Mbit/s and about 5 s at
1.6 Mbit/s.

## Interaction results

`node test/drive.mjs`: 30 of 31 passed. Desktop viewport 480 x 640. Input is
WebDriver BiDi input inside headless Firefox; it does not touch the real
pointer.

| Check | Result |
|---|---|
| Mouse click focuses text field; keyboard typing goes in | Pass |
| Mouse click on Add adds the note | Pass |
| Mouse click on list row opens the note at `/app/note/1` | Pass |
| In-app Back button goes back through history | Pass |
| Browser Forward, then Back | Pass |
| Enter in the text field submits | Pass |
| Tab to button, Space activates | Pass |
| Tab to list, arrow keys select, Enter opens `/app/note/2` | Pass |
| Typing, End, Backspace, Shift+Home then typing over the selection | Pass |
| Delete opens the dialog and pushes `#delete` | Pass |
| Escape closes the dialog and pops its entry | Pass |
| Browser Back closes the dialog | Pass |
| Typing with the dialog open does not reach the field underneath | Pass |
| Click on the backdrop neither closes the dialog nor reaches the screen | Pass |
| Tab from Cancel to Delete, Enter confirms; URL becomes `/app/` | Pass |
| Tab stays inside the dialog | Pass, with one invisible stop (below) |
| Deep link `/app/settings`; its Back button stays in the app | Pass |
| `/app/note/99` falls back to the list and rewrites the URL | Pass |
| Deep link to `/app/note/3#delete` opens the note without the dialog | Pass |
| Reload keeps the screen | Pass |
| Field focus moves DOM focus to Slint's hidden `<input>` | Pass |
| IME: `compositionupdate` shows preedit without committing; `compositionend` commits once (`日本`) | Pass |
| IME: second composition appends (`日本語`) | Pass |
| CJK font fetched and registered at runtime as fallback | Pass |
| `input` event with text and no keydown (virtual keyboard path) inserts | Pass |
| `input` event `deleteContentBackward` with no keydown deletes | **Fail**: ignored |
| Pressing an already focused field after a DOM blur refocuses the hidden `<input>` | Pass |
| Real device pixel ratio 2 (`layout.css.devPixelsPerPx`) renders sharp at 2x | Pass |

IME events were dispatched by script on Slint's hidden `<input>`, because
headless Firefox has no input method. They go through the same listeners a
real IME uses, but a real Fcitx or IBus session on the desktop, and a phone
keyboard, are still to be tried.

Findings for the kit and core:

- **Canvas size.** In 1.18 the winit backend resizes the canvas to the
  window's preferred size when the canvas has a CSS size, so `width: 100vw`
  is overwritten. The spike calls `window().set_size()` with the viewport
  size at start and on `resize`. Belongs in core's web startup.
- **Device pixel ratio emulation.** WebDriver viewport emulation
  (`deviceScaleFactor` 2 or 3) leaves the canvas buffer at 1x while Slint
  scales by 2 or 3, so the UI draws two or three times too large. With a
  real ratio set through the Firefox pref, the buffer is 2x and the result
  is correct. Treat it as an emulation artifact, but check on a phone.
- **Dialog Tab order.** Tab goes Cancel, Delete, then a stop with no visible
  focus (the dialog's own `FocusScope` that handles Escape), then Cancel.
  Focus never reaches the screen underneath. The kit's dialog needs that
  scope out of the Tab order.
- **Placeholder during composition.** The placeholder stays visible under
  the preedit text, because `TextInput` in 1.18 has no property for preedit
  state. Preedit is drawn with the selection colour, with no underline.
- **IME candidate window position.** Slint's hidden `<input>` covers the
  whole canvas and is never moved to the caret, so a desktop IME's
  candidate window opens at the canvas's top left.
- **Stale history entries.** After a delete, Back lands on `/app/note/2`,
  which now shows whatever note took index 1. Real routes must use stable
  note IDs so a stale entry resolves to "not found".
- **Find in page** cannot see canvas text (known, already in the plan).

## Phone test (needs a real device)

Firefox's WebDriver emulation does not enable touch (`maxTouchPoints` stays
0) and cannot open an on-screen keyboard, so none of this was tested:

1. Android Chrome with Gboard and iOS Safari: tapping the text field opens
   the keyboard; typing, autocorrect and swipe typing insert the right text
   once.
2. Backspace on Gboard, including inside a composing word and after a
   committed word. Slint's helper drops `deleteContentBackward` input events
   that arrive without a key event (the one failed check above).
3. A CJK keyboard (Gboard Japanese or Chinese pinyin): preedit, candidate
   selection, commit.
4. The keyboard dismissed by the system and the field tapped again: the
   keyboard comes back (the DOM-blur version passed on desktop).
5. The page with the keyboard open: `interactive-widget=resizes-content` in
   the viewport meta and the `resize` handler shrink the window so the
   focused field stays visible.
6. Touch: tap on buttons and rows, drag-scroll the list with momentum,
   device pixel ratio 3 renders sharp.
7. Back gesture on Android closes the dialog, then goes back a screen.
8. Download and first paint on the phone over mobile data.

How to run it: build with `spikes/web/build.sh`, serve `www/` on the LAN
(`serve.py` binds 127.0.0.1; change the address), open `/app/` on the phone.

## Proposed wasm size target

- **Initial download for the first screen: at most 1.5 MiB brotli** (wasm,
  JS glue and any font the first screen needs), and at most 2 MiB gzip for
  servers without brotli. The spike's floor is 1.0 MiB brotli, which leaves
  0.5 MiB for the kit, `aquamarine-core` and crypto.
- **Fonts beyond Latin are fetched on demand** when text in that script
  first appears, never in the initial download.
- **First frame within 300 ms of the wasm finishing download** on the
  development machine (the spike: 131 ms median from wasm fetched to first
  frame), with the phone figure taken in the phone test.
- The CI build reports the brotli size and fails over the target.

This is more than today's 604 KiB gzipped. The gap is the price of drawing
the UI in a canvas with Slint's runtime and an embedded font. Going below
it would need upstream work: an opt-out for the embedded Inter font (about
205 KiB brotli) is the largest single saving.

## Decisions

- The size target above is adopted. It goes into
  `docs/rewrite/performance-baseline.md` with the client targets, and CI
  enforces it from the first web build in Phase 4. An upstream opt-out for
  Slint's embedded font is filed as a nice-to-have.
- wasm32 toolchain: a user-space rustup toolchain under `~/.cache`, pinned in
  `rust-toolchain.toml`, so no system packages change. CI uses the same pin.
- Core sizes the window to the viewport, and routes use stable note ids.
- The Gboard Backspace failure (`deleteContentBackward` with no keydown) is
  checked in the owner's phone test before the web build ships; if it
  fails, the fix is a small upstream patch to Slint's wasm input helper.

## Setup notes

- Fedora's `rust` package has no wasm32 standard library for 1.95, and
  `rust-std-static-wasm32-unknown-unknown` in the repos is 1.99.1, which
  would need a matching `rust` upgrade with sudo. The spike used a rustup
  1.95.0 toolchain with the wasm32 target installed in a user directory,
  without changing PATH or the profile. Phase 2 needs a decision on where
  that toolchain lives (see open questions in the report).
- wasm-bindgen CLI 0.2.130 (must match the crate in `Cargo.lock`) and
  binaryen 133 came from their GitHub release archives, checked against the
  published SHA-256 sums.
- The toolchain and the cargo target directory were deleted after the
  spike.
