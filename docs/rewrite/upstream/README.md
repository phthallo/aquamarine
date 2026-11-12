# Upstream issues

Slint bugs the kit works around. Not filed upstream yet.

## FlexboxLayout with buttons inside a scrolling dialog

- Slint version: 1.18.1, software renderer.
- Symptom: opening a dialog from a click prints "Recursion detected"
  (`properties.rs:641`) when its scrolling content holds a FlexboxLayout
  (the kit's `Row`) with a `Button` as a direct child. Dialogs opened from
  code at startup do not show it.
- Cause: a height-for-width loop. The FlexboxLayout's height depends on its
  layout cache, which reads the Button's vertical layout info, which reads
  the Button's width, which comes from the same layout cache.
- Repro: [`flexbox-recursion.slint`](flexbox-recursion.slint). It is reduced
  from the kit's Dialog and has not been run on its own here (no
  `slint-viewer` on this machine); the kit case is
  `crates/aquamarine-kit-gallery/tests/behaviour.rs` with the gallery
  Dialog footer changed back to a
  `Row`.
- Workaround: rows of buttons in kit containers use `HorizontalLayout`, with
  the end items listed twice under `Device.right-to-left` so the row still
  mirrors. Done in `ConfirmDialog`, `FormActions` and the gallery's Dialog
  footer. `Toolbar` keeps its FlexboxLayout: each IconButton sits in its own
  HorizontalLayout, not directly in the flexbox, and a box layout cannot
  reverse its `for` items without a reversed model.
  Remove the workaround once a Slint release fixes the loop.

## Accessibility gaps

Missing features rather than bugs, found while building the lists, rows
and display parts. Slint version 1.18.1.

- `accessible-role` must be a constant. A part that is a button only in
  some uses is a derived component with its own role: `ChipButton`,
  `StatButton`, and the Table's private `SortHeader`.
- There is no link role. `Link` is a button with the description "Link" or
  "Link to {url}".
- `accessible-delegate-focus` on a `ListView` counts the delegates it has
  built, not model rows. `RowList` passes the selected row's place among
  the rows in view, and -1 when that row is scrolled out.
