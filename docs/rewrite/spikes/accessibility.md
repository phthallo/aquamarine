# Spike: accessibility

Phase 1 spike from the [Rust and Slint rewrite](../../rust-slint-rewrite.md).
Code: `spikes/accessibility/` (standalone crate, not part of a workspace).

## Verdict

| Platform | Verdict |
|---|---|
| Linux (AT-SPI, what Orca reads) | **Pass with limits** |
| Android (TalkBack) | **Fail on Slint 1.18.1 and on current master.** Not run on a device or emulator. |

**Android is a must-have failure, and the plan cannot go ahead as written
until it is resolved.** Slint's Android backend exposes no accessibility tree
at all. `i-slint-backend-android-activity` 1.18.1 has no AccessKit dependency,
no `AccessibilityNodeProvider` and no accessibility code in its Java helper.
Slint master (`2e88227f`, 2026-11-11) is the same. The only "accessibility"
mention in that backend is the reduced-motion setting. TalkBack would see one
opaque native view. No open Slint issue or PR tracks Android screen reader
support. See "Android" below for the options.

Linux works for every property the plan needs, with three upstream gaps:
disabled buttons are reported as enabled, there is no dialog role or modal
state, and text fields have no EditableText interface. The first and third
are fixed in AccessKit releases that Slint master already uses, but no Slint
release includes them yet.

## Setup

- Slint `=1.18.1` (latest release), `backend-winit` with `renderer-femtovg`
  and `accessibility`. AccessKit 0.24.1, `accesskit_winit` 0.33.2,
  `accesskit_unix` 0.22.1, `accesskit_atspi_common` 0.19.1.
- Skia (`renderer-skia`, `SLINT_BACKEND=winit-skia`) was also built and run
  once. Its AT-SPI tree and focus results were identical to femtovg. The build
  was then dropped to save disk and RAM, so femtovg is the tested backend.
- Fedora 43, Hyprland 0.55.2, Wayland, scale 1.33.
- The window was opened floating on the owner's desktop for under a minute
  per run, five runs in total.
- `atspi_probe.py` reads the tree through `gi.repository.Atspi`, the same
  library Orca uses. AccessKit publishes nothing until
  `org.a11y.Status.IsEnabled` is true. Orca sets this flag when it starts, so
  the test script set it for each run and reset it to `false` afterwards.
- Keys were sent with `hyprctl dispatch sendshortcut` to the spike window.
  No `wtype`, `ydotool` or `dotool` is installed, and the pointer was never
  moved.

## Kit API: label required

Slint has no required properties. A component's `in property` always has a
default, so the compiler cannot reject a missing label. The spike enforces it
in `build.rs` instead. The build script parses every `.slint` file with
`i_slint_compiler::parser` and fails the build when a `KitButton`,
`KitTextField`, `KitCheckbox`, `KitList` or `KitDialogPanel` instance has no
`label` binding, or binds it to `""`. A self-test with a known-bad snippet
runs on every build. The real kit needs this as a lint shared by the app
build and CI (the plan already has a CI check for raw primitives, so both can
live in the same check).

The role cannot be forgotten, because each kit component sets
`accessible-role` itself and screens cannot set it: Slint rejects a
non-constant `accessible-role`, and rejects any other `accessible-*` property
on an element that has no role. Extensions get the same guarantee from the
Rust side: their JSON tree is deserialised into structs where `label` is a
non-optional `String`.

Components in the spike (`ui/kit.slint`):

- `KitButton`: custom drawing (`FocusScope`, `Rectangle`, `TouchArea`), role
  `button`, label, description, enabled, default action, and Space/Enter.
- `KitTextField`: wraps std `LineEdit`, puts the label and description on the
  inner `LineEdit` node, and hides the visible caption from AT.
- `KitCheckbox`: wraps std `CheckBox`.
- `KitList`: wraps std `StandardListView`.
- `KitDialogPanel`: role `groupbox` with label and description, shown inside
  a `PopupWindow` with `close-policy: no-auto-close` and a scrim.

## Results (Linux, AT-SPI)

| Component | Property | Expected | Observed | Result |
|---|---|---|---|---|
| Window | role, name | frame, window title | `frame` "Aquamarine a11y spike", `active` when focused | Pass |
| Button | role | push button | `button` | Pass |
| Button | name, description | label, description | "Save", "Saves the note title" | Pass |
| Button | focusable, focused | yes, on Tab | `focusable`; `focused` when tabbed to | Pass |
| Button | action | click | `click`; AT-SPI `do_action` ran the callback | Pass |
| Button | children | none | Before the fix: a duplicate `label` child with the same text. After `accessible-role: none` on the inner `Text`: none | Pass (kit rule) |
| Button (disabled) | enabled, sensitive | absent | Still `enabled,sensitive`. Tab skips it correctly | **Fail (upstream)** |
| Text field | role | entry | `entry`, `single_line`, `editable` | Pass |
| Text field | name, description | label, description | "Note title", "Shown at the top of the note" | Pass |
| Text field | placeholder | attribute | `placeholder-text: Untitled` | Pass |
| Text field | text value | typed text | `text='Hi'` after typing H, I | Pass |
| Text field | EditableText interface | present | Missing: AT cannot set the text | Limit (upstream) |
| Text field | children | none | An unnamed `image` child appears once there is text (std `LineEdit` clear icon) | Limit |
| Checkbox | role, name, description | check box, label | `check box` "Pin to top", description set | Pass |
| Checkbox | checked | toggles | `checkable`; `checked` after AT-SPI click | Pass |
| List | role, name, description | list box, label | `list box` "Notes", description set | Pass |
| List | selection | count | Selection interface, `n_selected=1` after an item was selected | Pass |
| List item | role, name | list item, text | `list item` "Groceries", "🎉 Party plan", ... | Pass |
| List item | position | posinset/setsize | `posinset 1..4`, `setsize 4` | Pass |
| List item | selected, focused | yes | `selectable`, `selected`, `focused` on the current item | Pass |
| Dialog | role | dialog | Unnamed `frame` (the popup) holding a `panel` named "Delete note?" with the description. Slint's `AccessibleRole` has no dialog value | **Limit (upstream)** |
| Dialog | modal | `modal` state | Absent. The window behind stays in the AT tree and is not marked hidden | **Limit (upstream)** |
| Dialog | initial focus | first button | "Cancel" `focused` on open (set by the kit with `init => { self.focus() }`) | Pass |
| Dialog | focus trap | Tab stays inside | Tab cycles Cancel → Delete note → Cancel | Pass |
| Dialog | focus on close | back to opener | Focus returned to the element focused before the dialog opened | Pass |
| Dialog | Escape | closes | Nothing happens with `no-auto-close`; the kit has to handle Escape | Kit work |
| Status text | live region | `live: polite` attribute | No attribute visible over AT-SPI | Not verified |

## Focus order

Tab, as reported by AT-SPI `focused` and by the kit's own focus log:

1. Note title (entry)
2. Pin to top (check box)
3. Notes list, item "Groceries". Tabbing into the list also *selects* item 0,
   which is `StandardListView` behaviour.
4. Save
5. Delete
6. Archive (disabled) is skipped and focus wraps to Note title.

The order follows the layout, wraps at the end and skips disabled controls.

**Shift+Tab was not verified.** Every injected Shift+Tab moved focus
forward. Slint tracks modifiers from modifier *key events* (in
`i-slint-core` `window.rs`, `modifiers.state_update`). `sendshortcut` sets the
modifier mask without sending a Shift key press, so Slint never saw Shift,
even though the same injection typed a capital "H". Slint's source handles
Shift+Tab as "previous item", so a real keyboard should work. The owner needs
to check this by hand.

A11y focus is only reported while the window has OS focus. This is correct,
but it made runs flaky whenever the owner's focus moved during a run. The
results above come from runs where the window stayed active.

## Emoji in the windowed renderer

Femtovg on 1.18.1 can draw colour emoji, but the default font fallback picks
a monochrome emoji font.

- With the default font, `😀 🎉 👍🏽 🇦🇺 ❤️ 🧑‍💻 ✅` came out as black outlines.
  The skin tone showed as a separate box, the flag as two letter boxes, and
  the ZWJ sequence as two glyphs. Skia looked the same. Fallback picks Noto
  Emoji (mono) or Symbola, which are installed alongside Noto Color Emoji.
- With `font-family: "Noto Color Emoji"` on the same text, femtovg drew every
  emoji in colour, including 👍🏽, 🇦🇺 and 🧑‍💻 as single glyphs. Noto Color
  Emoji's space glyph is very wide, so naming it as the primary family spreads
  out the Latin text.

This fits the rich-text spike result: the renderers support colour glyphs,
and fallback order is the problem. The kit needs one of these: a fallback
list that puts the colour emoji font ahead of the mono ones, a bundled
colour emoji font registered with Slint, or splitting emoji runs into their
own spans. Slint 1.18 `font-family` takes a single family.

Screenshots (scratchpad, not committed):

- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/a11y-run/femtovg/emoji-named.png` (default fallback row and named-font row)
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/a11y-run/femtovg/window-dialog.png` (dialog open, Cancel focused)
- `/tmp/claude-1000/-home-phthallo-Documents-aquamarine/8e1be5c7-d614-44c9-a5ab-87e1b25ad14b/scratchpad/a11y-run/skia/window.png` (skia, default fallback)

## Upstream state

- Disabled state: `accesskit_atspi_common` 0.19.1 adds `Enabled | Sensitive`
  to every node unless its role supports read-only (text inputs, check boxes,
  lists and similar), so disabled buttons, tabs and list items read as
  enabled. AccessKit fixed this in #788 (2026-09-01, "Expose non-disabled
  nodes as enabled and sensitive on Unix"). The EditableText interface came in
  #779 (2026-08-25).
- Slint master moved to AccessKit 0.25 / `accesskit_winit` 0.34 in #14226, so
  both fixes should ship in Slint 1.19. This was not built or tested here.
- No dialog role or modal state exists in Slint 1.18.1 or on master. AccessKit
  itself has `Role::Dialog` and `set_modal`, so the change belongs in Slint's
  `AccessibleRole` enum and the winit adapter mapping.
- Slint issue #3867 (open) reports a large slowdown from the `accessibility`
  feature on big list views. Worth checking in the performance baseline.

## Android

Not tested: the emulator was skipped to protect the owner's RAM. The verdict
comes from reading the source, as described in the Verdict section. Other
notes:

- `accesskit_winit` 0.33 and later supports Android through `accesskit_android`.
  Slint's backend selector excludes winit on Android
  (`i-slint-backend-selector` `lib.rs`: `cfg(not(target_os = "android"))`), so
  that path is not available either.
- Rust from Fedora has no Android standard library. An isolated rustup was
  installed under `~/.cache` to prepare the build and then removed when
  Android was dropped.

Options for the owner:

1. Add AccessKit's Android adapter to Slint's android-activity backend and
   send it upstream. This means mapping the same tree the winit adapter
   builds and adding an `AccessibilityNodeProvider` to the Java helper. The
   work is substantial but well bounded, because the Slint side (roles,
   properties, actions) already exists.
2. Ask Slint (SixtyFPS) whether Android accessibility is on their roadmap,
   possibly as paid support.
3. Ship Android without screen reader support at first, the same way the plan
   already ships web. This contradicts the plan's accessibility rule for
   mobile.

Owner decision (2026-11-11): option 3. Android ships without screen reader
support and gets it when Slint's Android backend does. The plan records this
under "Web app" and the Android build step.

Other decisions:

- Disabled buttons reading as enabled and the missing EditableText are fixed
  by moving to Slint 1.19 when it is released, as for the rich text limits.
  Re-run `atspi_probe.py` then.
- The kit handles Escape in dialogs and hides decorative text from screen
  readers; see the next section.

## What the kit API must enforce

- A `label` on every kit component, enforced by the build lint. Description
  stays optional.
- The role is set inside the component and never by screens.
- `accessible-role: none` on every decorative child: inner `Text` of buttons,
  visible captions of fields, dialog titles that are already the panel's name.
  Otherwise labels are read twice.
- Built-in focus: `forward-focus` to the real focus target, a visible focus
  ring, Space/Enter activation, and `FocusScope.enabled` tied to `enabled` so
  disabled controls drop out of the Tab order.
- Dialogs: initial focus on open, Escape to close, focus returned on close,
  and a scrim that blocks pointer input. Until Slint has a dialog role, the
  panel uses `groupbox` with the title as its label.
- Lists: decide whether focusing a list should select its first item. Std
  `StandardListView` does, which can trigger navigation in a master/detail
  screen.
- Emoji: a font fallback order that puts the colour emoji font first.

## What the owner should check by ear

With Orca (Super+Alt+S on most setups, or `orca` from a terminal), run
`spikes/accessibility` and check:

1. Shift+Tab moves backwards (injection could not test this).
2. The disabled "Archive" button: expect Orca to read it as available on
   1.18.1. Confirm whether that is acceptable until Slint 1.19.
3. Opening "Delete": does Orca announce the "Delete note?" panel and its
   description when focus lands on Cancel, or only "Cancel, button"? With no
   dialog role, it may skip the context.
4. Whether Orca's flat review or browse mode can reach the window behind the
   open dialog (expect yes, since there is no modal state).
5. The status line ("Saved", "Delete cancelled"): is it announced on change?
   The live-region attribute was not visible over AT-SPI.
6. List: arrow keys read each item with "1 of 4"-style position.

TalkBack cannot be checked until Android exposes a tree.

## Re-running

```sh
cargo build --manifest-path spikes/accessibility/Cargo.toml
busctl --user set-property org.a11y.Bus /org/a11y/bus org.a11y.Status IsEnabled b true
target/debug/a11y-spike &
python3 spikes/accessibility/atspi_probe.py dump      # or: focused, click NAME
busctl --user set-property org.a11y.Bus /org/a11y/bus org.a11y.Status IsEnabled b false
```

The kit components print `kit-focus: ...` to stderr on each focus change.
