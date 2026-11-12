# Spike: note editor as Slint blocks

Phase 1 spike from `docs/rust-slint-rewrite.md`. Question: can the note editor
be a column of Slint `TextInput`s, one per Markdown block, that show the
block's source while focused and the rendered block otherwise, without losing
bytes of the note?

Code: `spikes/note-editor/` (standalone Cargo project, Slint 1.18.1,
comrak 0.59.0).

Owner decision (2026-11-11): the block editor is not accepted, because
mouse selection does not cross blocks. The plan falls back to an editable
styled text widget contributed to Slint upstream (Phase 3). The block model,
byte-range splicing, round trip tests and undo from this spike carry over to
`aquamarine-core`, since the widget edits the same Markdown source.

## Verdict

**Good enough, with the limits listed below.** Every requirement in the brief
passes in tests, including tests that drive the real Slint window headlessly.
The one requirement that does not fully pass is text selection across blocks:
a mouse drag stops at the edge of the block it started in. Whole-block
selection by keyboard works instead. The owner did not accept that limit
(see the decision above).

## How it works

- `blocks::parse` runs comrak with Obsidian options (frontmatter, wikilinks
  with title after pipe, `==highlight==`, `%%comments%%`, callouts, tables,
  tasks, footnotes) and turns each top-level block, and each list item at any
  depth, into a byte range of the original text plus the blank text after it.
- The note is the original string. Serializing never re-renders Markdown, so
  blocks nobody touched keep every byte. An edit is a splice into the string,
  followed by a full reparse.
- The focused row's `TextInput` shows the block source. Other rows show a
  `StyledText` built from the block (wikilinks become links, highlights become
  coloured text, inline comments are dropped), or the raw source in a
  monospace font for frontmatter, code, tables, HTML, block comments and
  footnote definitions.
- Undo and redo replay splices across the whole note. Typing coalesces into
  one step per word.

## Requirements

Test names are in `spikes/note-editor/tests/`. Shots are in
`spikes/note-editor/shots/`, written by `ui_headless.rs` with Slint's
software renderer.

| Requirement | Result | Evidence |
| --- | --- | --- |
| Lossless round trip; unedited blocks byte-identical | Pass | `roundtrip.rs`: `blocks_cover_the_text_exactly`, `editing_one_block_leaves_the_rest_byte_identical`. Corpus: `tests/corpus/obsidian.md`, `edge.md`, CRLF and no-final-newline variants of both, every `docs/**/*.md` in the repo, empty and blank notes |
| Corpus has frontmatter, `[[x\|y]]`, `%%comments%%`, `==highlights==`, tables, nested lists, code fences | Pass | `corpus_blocks_have_the_expected_kinds` (exact list of 25 blocks), `display_text_for_styled_blocks`; `shots/01-corpus.png` |
| Focused block shows source, others render | Pass, with StyledText limits | `shots/01-corpus.png` (heading focused shows `# Heading one`), `03-list-continued.png` |
| Enter splits a block | Pass | `enter_splits_a_paragraph`, `enter_continues_lists_and_ends_them_on_an_empty_item`, `enter_in_a_quote_continues_it_and_an_empty_line_leaves_it`; in the window: `ui_headless.rs`, `shots/02-after-split.png` |
| Backspace at start merges | Pass | `backspace_at_start_strips_the_prefix_then_merges`, `delete_at_end_pulls_the_next_block_up`; in the window: `ui_headless.rs` |
| Arrow keys move between blocks | Pass, caret goes to start/end, not same column | `arrows_cross_block_edges_only_at_the_edges`; in the window: `ui_headless.rs` |
| `[[` / `@` popup at the caret | Pass | `wikilink_suggestions_open_at_the_trigger_and_insert`, `mention_suggestions_insert_a_reference`, `no_mention_inside_an_email_or_code_block`; in the window the caret reported (99, 50) and the popup draws under it: `shots/04-wikilink-popup.png`, `05-mention-popup.png`, `06-links-rendered.png` |
| Undo across blocks | Pass | `typing_is_one_undo_step_per_word_and_undo_crosses_blocks`, `undo_puts_focus_back_where_the_change_was`; in the window 12 Ctrl+Z steps return to the starting note after split, merge, list edit |
| Selection across blocks | **Partial** | Mouse drag from row 0 to row 2 copied `"alpha beta g"`: it stays inside row 0 (`shots/08-drag-selection.png`). Shift+Up/Down at a block edge selects whole blocks; copy, cut, delete and undo work (`block_selection_copies_and_deletes_whole_blocks`, `select_all_twice_selects_every_block`, `shots/09-block-selection.png`) |
| Click on rendered text places the caret | Pass, approximate | Click at x=236 on "Second paragraph with several words in it" put the caret at byte 26 ("…seve\|ral"). Offsets drift by the width of hidden markup (`**`, `[[…]]`) |
| Paste of several paragraphs | Pass | `pasting_paragraphs_into_a_block_splits_it`; in the window `shots/07-after-paste.png` |
| Ctrl+click opens a rendered link, plain click edits | Pass | `ui_headless.rs` (the link step after `06-links-rendered.png`) |
| Task checkbox | Pass | `ticking_a_task_changes_one_byte`; click in the window: `shots/10-task-ticked.png` |

## Measurements

- Parse of a 200,260-byte note into 4,560 blocks: 76.9 ms in a debug build
  (`parse_speed_on_a_large_note`, ignored by default). The spike reparses the
  whole note on every keystroke. Fine for normal notes; a note of this size
  needs an incremental reparse (only the edited block and its neighbours) or
  a release-build measurement first.
- Headless UI test run: about 6 s for the whole scripted session.

## Limits found

Must decide before Phase 2:

1. No mouse selection across blocks. Each block is its own `TextInput`, and
   Slint keeps a drag inside the input that took the press. Keyboard
   whole-block selection is the substitute. Partial selections that span two
   blocks (half of one paragraph plus half of the next) are not possible.
2. Up/Down leaves a block at its start or end, not at the same column.
   Slint exposes the caret's pixel position but no "offset at point" query for
   another input, so column-preserving moves would need text measurement on
   our side.
3. Clicking rendered text maps to a source offset by position, so the caret
   lands off by the width of hidden markup. Measured exact on plain text.
4. `StyledText` cannot draw headings (the spike sets size and weight on the
   row instead), quotes, tables, images or background highlights. Highlights
   are coloured text; tables, HTML, frontmatter and block comments show as
   monospace source.
5. The focused row switches from rendered to source text, so the row's
   height and line breaks jump when focus moves in or out.

Smaller, fixable in Phase 2:

- No pills or icons for references; wikilinks and mentions render as links.
- Copy of a block selection goes to an internal clipboard: Slint 1.18 has no
  public API to write the system clipboard from Rust outside a `TextInput`.
- An empty row made by Enter is virtual and disappears when focus leaves it
  without typing.
- Enter on an empty nested list item leaves the list instead of outdenting
  one level.
- Two Shift+Enter presses can produce blank lines inside the separator that
  then hide.
- IME composition and accessibility (screen reader output) were not tested.

Found and fixed during the spike: pressing Shift on its own reached the
editor as a character and cleared the block selection, so the second
Shift+Down started a new selection. `key_of` in `src/ui.rs` now drops
modifier-only keys. The headless window test caught it; the model tests did
not.

## Gaps versus today's editor

Today's editor is ProseMirror plus markdown-it (`clients/app/src/editor/`).
Present today, missing in the spike:

- Tab / Shift-Tab to sink and lift list items.
- List and quote toggle shortcuts (Mod-Shift-8, 7, 9, .).
- Mod-k link popover and the selection format menu.
- Input rules that convert as you type (`# `, `> `, `- `, fences). In the
  spike the source is visible while editing, so typing the Markdown has the
  same effect once focus leaves the block (`typing_markdown_changes_the_block_kind`).
- Reference pills with live labels, and the extension-claimed prefixes that
  open the reference picker. The spike has fixed `[[` and `@` triggers over
  sample data.
- Frontmatter edited through property fields. The spike shows it as raw text.
- HTML paste sanitising for `data-ref`.
- The separate CodeMirror source mode. The spike has no whole-note source view.

Present in both: Mod-b, Mod-i, Mod-Shift-x, Mod-` inline toggles; Mod-Alt-0 to
3 heading levels; history across blocks; task checkbox; Ctrl+click opens a
link while a plain click edits; wikilinks, aliases,
highlights, comments and callouts kept byte for byte.

## Try it

Opens a real window; run it on your own desktop:

```
cd /home/phthallo/Documents/aquamarine/.claude/worktrees/spike-note-editor/spikes/note-editor && cargo run --features window -- tests/corpus/obsidian.md
```

Any note path works as the argument. If the text changed, it is written to
`<path>.edited` on close, never over the original.

Things worth trying by hand: typing speed in a long note, whether the height
jump on focus is acceptable, click accuracy on lines with links and bold, and
dragging a selection across two paragraphs.

## Decisions

1. Whole-block selection is not an acceptable substitute (owner). The editor
   becomes an editable styled text widget, contributed to Slint upstream.
2. `aquamarine-core` reparses incrementally: only the blocks a splice touches,
   plus neighbours whose kind can change (lists, fences, frontmatter).
3. References render as pills. The upstream widget needs inline items
   (pills, checkboxes) in its layout, so this is part of its design rather
   than a separate custom layout.
