# Spike: input (IME, drag and drop, text editing)

Phase 1 spikes from the [Rust and Slint rewrite](../../rust-slint-rewrite.md),
Linux only. Code: `spikes/input/` (standalone crate, one build for all three
spikes). Slint `=1.18.1`, winit backend with FemtoVG for the windowed run,
software renderer for the headless runs. Fedora 43, Hyprland 0.55.2, measured
2026-11-11.

## Summary

| Spike | Verdict |
|---|---|
| IME (CJK through the Wayland input method) | **Pass with limits** |
| Drag and drop (reorder, drop on day, drop on project) | **Pass**, with a kit-built drag. Slint's own `DragArea` does not meet today's rules |
| Text: RTL, mixed scripts, emoji | **Pass with limits.** Rendering passes. Editing needs kit fixes for emoji Backspace and RTL Home/End/arrows |

No must-have failed. Every limit below either has a kit workaround (two of
them proven here) or is an upstream gap with a known cause.

## How the spikes were run

- `input-spike dnd <out>` and `input-spike text <out>` run headless. A custom
  `Platform` hands out `MinimalSoftwareWindow`s, and the tests dispatch
  `WindowEvent`s (pointer press/move/release, key press/release) straight
  into Slint. No real pointer or keyboard is involved. Each check prints PASS
  or FAIL with expected and observed values, and some steps write PNGs.
- `input-spike ime` opens a window with a text field. `im-client` is a small
  scripted input method on `zwp_input_method_v2`. It stands in for Fcitx5 or
  IBus: it sends preedit and commit strings, maps a popup surface (the
  candidate window), logs where the compositor puts it, and takes a `grim`
  screenshot after each step. Neither Fcitx5 nor IBus was running on this
  machine (IBus is installed but stopped), and nothing was installed or
  started.
- The IME run happens inside a **nested Hyprland** (`ime-nested.sh`, minimal
  `nested.conf` with no autostart). The window and the input method connect
  to the nested socket and seat, so committed text cannot reach any other
  window. An earlier run on the live session went wrong: focus-follows-mouse
  moved focus to another window mid-run, and one scripted commit ("語") went
  into it. `im-client` now also refuses to send unless the spike window is
  the active window, and live-session runs were stopped.

## 1. IME

**Verdict: pass with limits.**

Run inside the nested compositor (`spikes/input/ime-nested.sh`), monitor scale 1.

| Check | Observed | Result |
|---|---|---|
| Field focus enables text-input-v3 | IM gets `activate`, content type `Normal`, hint none | Pass |
| Preedit shown, not committed | "にほん" drawn inline in the selection colour, `text` unchanged; `preedit-text` = "にほん" | Pass |
| Preedit styling | Selection background, **no underline**. Standard is an underline | Limit |
| Commit inserts once | `edited "日本"`, then `edited "日本語"` after a second composition | Pass |
| Caret after commit | Byte offset 0 → 6 → 9; caret x 60 → 80 logical, at the end of the committed text | Pass |
| Cancelled composition | Preedit "かんじ" then empty: nothing committed, text stays "日本語" | Pass |
| IME cursor inside preedit | IM sent cursor 0..3 ("か" highlighted); Slint draws the caret after "か" and highlights the whole preedit | Limit (minor) |
| Candidate window position, after the first commit | Popup directly under the caret (`text_input_rectangle` y = -27, h = 27, popup left edge at the caret x) | Pass |
| Candidate window position, **first composition after focus** | Compositor default rectangle (500×500 above the popup): the candidate window appeared at the bottom-left of the window, not at the caret | **Limit (upstream)** |
| Candidate window during composition | Stays at the preedit start, does not follow the IME cursor inside the preedit | Acceptable (Fcitx5 often does the same) |
| Placeholder during composition | Hidden by the kit through the internal `preedit-text` property (`text == "" && preedit-text == ""`) | Pass (kit) |
| Surrounding text | Never sent to the IM. winit 0.30 does not implement `set_surrounding_text` | Limit (upstream) |

Cause of the candidate-window limit: winit 0.30.13 `set_ime_cursor_area`
(`platform_impl/linux/wayland/window/state.rs`) sends the rectangle only to
text inputs that exist at that moment, and does not keep it. When the text
input is enabled on keyboard enter, the rectangle is not sent again, so the
compositor has no caret position until Slint sends an `Update`, which
happens after the caret moves. The same result appeared with focus set from
`init` (live-session run) and 300 ms after show (nested runs), so focus
timing is not the cause.

What the kit or core must do:

- Text field: hide the placeholder while `preedit-text` is not empty. The
  property is internal and undocumented, so pin a test on it.
- Text field: until upstream fixes it, resend the IME cursor area once
  after focus, for example by setting the selection to its current value on
  the next frame. **Not tested.** Check this first when the kit text field
  is built.
- Track whether winit 0.31 or a Slint release fixes the cached cursor area
  and surrounding text. Neither was checked on master here.

What the owner should still try by hand (only a scripted input method was
used):

1. Start Fcitx5 with Mozc or Rime (or IBus with Anthy or libpinyin) and type
   Japanese and Chinese into `input-spike ime`. Check that the candidate
   window is at the caret for the **first** word after clicking into the
   field, and that candidate selection with arrows and number keys works.
2. Korean (Hangul) composition with IBus-hangul: syllables combine in
   preedit and commit on the next syllable.
3. With the field holding text, click into the middle of it and compose:
   the commit lands at the click position.

## 2. Drag and drop

**Verdict: pass** with a drag built in the kit from `TouchArea`, `FocusScope`
and `Timer` (`ui/dnd.slint`, `DndView`). Today's rules come from
`clients/app/src/dnd.ts`, `task_drop.ts` and the reorder target in
`screens/tasks.tsx`. They are ported in `src/main.rs` (`move_task`, `reorder`).

`input-spike dnd`: **31 checks, 0 failed.** Two checks failed on the first
run because the test itself was wrong: an expected gap index that did not
match `indexAt`, and a press on a row scrolled out of view. Both tests were
fixed; the drag code did not change.

| Check | Observed | Result |
|---|---|---|
| 4.24 px move | No drag | Pass |
| 5 px move (Euclidean, like `THRESHOLD = 5`) | Drag starts, task 1 | Pass |
| Press and release under the threshold | Click opens the task | Pass |
| Release after a drag | No click on the row (today's `swallow`) | Pass |
| Reorder: insertion gap under the pointer | Gap 3; result `2,3,1,4,...`, same splice rule as `tasks.tsx` | Pass |
| List highlighted while dragging over it; insertion line drawn | Yes (`dnd-reorder-hover.png`) | Pass |
| Day chip highlighted on hover | `Fri 13` highlighted, list not highlighted (`dnd-day-hover.png`) | Pass |
| Drop unscheduled task on a day | `due_on` set to that day | Pass |
| Drop scheduled task on its own day / another day | No change / date moved, 09:30 kept | Pass |
| Drop on another project / same project | Project changed / no change | Pass |
| Drop a done task | Ignored | Pass |
| Escape during a drag | Drag ends, highlight cleared, later moves do not restart it, release drops nothing and is not a click | Pass |
| Drop outside any target | Nothing happens | Pass |
| Auto-scroll near the bottom edge (24 px band) | 0 → 114 px in 400 ms; stops away from the edges | Pass |
| Drop after auto-scroll | Lands at the gap under the pointer in the scrolled list | Pass |
| Auto-scroll near the top edge | Scrolls back up | Pass |

Today's `dnd.ts` has no auto-scroll code. It was added here as the task
asked, so it is new behaviour rather than a port.

Slint's built-in `DragArea` / `DropArea` (shipped in 1.18), probed in
`BuiltinDndView`:

| Check | Observed |
|---|---|
| Threshold | No drag at 5 or 8 px, drag at 9 px. Fixed at `> 8` px (`flickable::DISTANCE_THRESHOLD`), not configurable |
| `DropArea.has-drag` highlight | Works |
| Payload | `data-transfer` built and read in Rust (`set_plain_text`), delivered on drop, `drag-finished` reports `move` |
| Escape | Does not cancel; the drag continues |
| Auto-scroll | None. `Flickable` ignores `DragMove` |
| Native (OS) drag | The winit backend does not implement `start_drag` in 1.18.1, so only drags inside one window work |

Kit work:

- A `DragSource` / `DropTarget` pair in the kit, built as in `dnd.slint`: a
  global drag state, targets that test the pointer against their
  `absolute-position`, a `changed hot` handler that registers the hovered
  target, Escape through `capture-key-pressed` on a root `FocusScope`, and
  a `Timer` for edge auto-scroll. Starting a drag focuses that scope, so the
  kit must hand focus back when the drag ends.
- `Flickable` needs `mouse-drag-pan-enabled: false` in draggable lists.
  Otherwise mouse drags pan the list instead of moving the row.
- Touch was not tested. On touch, the `Flickable` still pans, so Android
  needs long-press-to-drag in the kit.
- Drags between windows (a popped-out tile) and file drops from other apps
  are not possible with the 1.18 winit backend.

What the owner should still try by hand: run a windowed build of `DndView`
and drag with a real mouse and a touchpad. Check that the drag feels like
today's (ghost offset, highlight timing, auto-scroll speed) and that
scrolling with the wheel during a drag behaves.

## 3. Text: RTL, mixed scripts, emoji

**Verdict: pass with limits.** Shaping, ordering and selection drawing are
correct. Three editing behaviours need kit fixes.

`input-spike text`: 51 checks, 14 failed. All 14 are the findings below,
and none is a test error.

Rendering (`text-gallery@1.5x.png`, software renderer; windowed FemtoVG in
the IME screenshots):

| Sample | Result |
|---|---|
| Arabic, Hebrew | Shaped and joined correctly, right-to-left |
| Latin+Arabic, Arabic+Latin | Runs in the right visual order |
| Latin+CJK | Correct |
| Devanagari (`नमस्ते क्षत्रिय`) | Conjuncts and vowel signs correct |
| Selection in Arabic and mixed text | Contiguous logical range; in mixed text it is drawn as two visual segments, which is correct |
| `TextInput` default alignment for RTL text | Left. The kit has to set `right` for RTL paragraphs, as for `StyledText` in the rich-text spike |
| Emoji | Monochrome on the 1.18.1 software renderer (known). FemtoVG draws colour only with `font-family: "Noto Color Emoji"`; with default fallback, ZWJ, skin-tone and flag sequences break apart, as found in the accessibility spike |

Editing (headless key events):

| Check | Observed | Result |
|---|---|---|
| Right/Left over a cluster (Devanagari, ZWJ family, skin tone, flags, ❤️ VS16, CJK) | Moves one whole grapheme cluster | Pass |
| Shift+Right ×2 then typing (LTR and mixed) | Replaces two whole clusters | Pass |
| Delete before an emoji | Removes the whole cluster | Pass |
| Backspace after an emoji | Removes **one code point**: `a👩‍👩‍👧b` (broken ZWJ), `a👍b` (tone lost), 🇳🇿🇯🇵 → `🇳🇯🇵` (wrong flags), `a❤b` | **Fail (Slint by design)** |
| Backspace with the kit workaround | Whole emoji removed in all four cases; Devanagari still deletes one code point (`नमस्ते` → `नमस्त`) | Pass (kit) |
| Arrows in RTL text | Logical: Right moves to the next character in memory, which is **left** on screen (offset 0 → 2, x 608 → 598) | Limit |
| Home/End in RTL text | Visual: Home goes to the left edge, the **logical end** (offset 25 of 25); End goes to offset 0. So Backspace after End deletes nothing | **Fail (Slint)** |
| Mixed Latin+Arabic caret walk | Logical order; the caret jumps to the far end of the Arabic run and walks back through it, like browsers in logical mode | Acceptable |

Slint source (1.18.1 `items/text.rs`): Backspace maps to
`PreviousCharacter` with the comment "backspace breaks the grapheme and
selects the previous character". That is right for Indic scripts and wrong
for emoji. Home and End are `visual_move(0)` / `visual_move(MAX)`. Left and
Right are logical grapheme moves.

Kit work:

- Backspace (proven): in `key-pressed`, when there is no selection and the
  cluster before the caret is a multi-code-point emoji sequence, select it
  with `set-selection-offsets` and return `reject`, so the default Backspace
  deletes the selection. The cluster check is a small Rust function on
  `unicode-segmentation` (`emoji_cluster_start` in `src/main.rs`). It uses
  the internal `cursor-position-byte-offset` and
  `anchor-position-byte-offset`, so pin a test on them.
- Home/End in RTL fields (not tested): map Home to offset 0 and End to the
  text length, with Shift extending the selection from the anchor.
- Arrows in RTL fields: decide between logical movement (Slint today) and
  visual movement (GTK, macOS: Right always moves right). Swapping Left and
  Right in RTL paragraphs gives visual movement for pure RTL text. Mixed text
  stays logical. Not tested.
- The kit text field detects paragraph direction (first strong character) to
  set alignment and the key mapping above. The rich-text spike already
  needs the same detection for `StyledText`.
- Colour emoji: a fallback order that puts Noto Color Emoji first (same as
  earlier spikes).
- Report Backspace-over-emoji and RTL Home/End upstream. Slint master was not
  checked for these.

What the owner should still try by hand: an Arabic or Hebrew keyboard layout
in a windowed `TextInput`, checking Home, End, arrows and Shift+arrows
against what they expect. Whether logical arrow movement is acceptable is
the owner's call.

## Re-running

```sh
export CARGO_TARGET_DIR=~/.cache/aquamarine-input-target
cargo build --manifest-path spikes/input/Cargo.toml
$CARGO_TARGET_DIR/debug/input-spike dnd  <out-dir>
$CARGO_TARGET_DIR/debug/input-spike text <out-dir>
spikes/input/ime-nested.sh $CARGO_TARGET_DIR <out-dir>   # nested Hyprland, ~12 s
```

`ime-nested.sh` starts a nested Hyprland window on the current session,
runs the spike window and `im-client` inside it, then closes it and gives
focus back to the window that had it.

## Decisions

- RTL arrows move visually, as in GTK and in today's WebKit client. The kit
  text field handles Left/Right, Home and End itself in RTL runs.
- The kit owns drag and drop (not Slint's `DragArea`), with the 5 px
  threshold, Escape cancel and auto-scroll.
- The kit text field deletes a whole emoji cluster on Backspace and
  right-aligns RTL text.
- The IME candidate position on the first composition is fixed with a
  small upstream winit patch that re-sends the cursor area when text input
  is enabled; until then the kit re-sends it on focus.
- Test windows run only in a nested compositor, never on the owner's
  session.

## Open questions

- Fcitx5 or IBus by hand (see section 1), since only a scripted input method
  was run. Owner, when convenient.
