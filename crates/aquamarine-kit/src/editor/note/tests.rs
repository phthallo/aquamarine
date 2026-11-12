use std::cell::RefCell;
use std::rc::Rc;

use parley::FontContext;

use super::*;
use crate::shortcuts::{Chord, Modifiers};

fn editor(source: &str) -> NoteEditor {
    let mut e = NoteEditor::with_font_context(
        source,
        EditorFonts::default(),
        Rc::new(RefCell::new(History::new())),
        FontContext::new(),
    );
    e.set_os(Os::Linux);
    e.resize(600.0, 400.0);
    e
}

fn at(e: &mut NoteEditor, off: usize) {
    e.set_selection(off, off);
}

fn press(e: &mut NoteEditor, mods: Modifiers, key: Key) -> KeyOutcome {
    e.key(&KeyEvent::new(Chord::new(mods, key)))
}

const NONE: Modifiers = Modifiers {
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
};
const SHIFT: Modifiers = Modifiers {
    ctrl: false,
    alt: false,
    shift: true,
    meta: false,
};
const CTRL: Modifiers = Modifiers {
    ctrl: true,
    alt: false,
    shift: false,
    meta: false,
};
const CTRL_SHIFT: Modifiers = Modifiers {
    ctrl: true,
    alt: false,
    shift: true,
    meta: false,
};

const NOTE: &str = "---\ntitle: Plans\n---\n# Plans\n\nCall [[Anna|Anna B]] about **the trip** and *dates*.\n- [ ] Book `train`\n- [x] Pack\n\n```rust\nfn main() {}\n```\n1. first\n> quote ==mark== <!-- c -->";

#[test]
fn source_round_trips_through_edits_and_undo() {
    let mut e = editor(NOTE);
    assert_eq!(e.source(), NOTE);
    let mut copy = NOTE.to_string();
    let edits = Rc::new(RefCell::new(Vec::new()));
    let sink = edits.clone();
    e.on_edit(move |edit| sink.borrow_mut().push(edit.clone()));

    at(&mut e, NOTE.find("trip").unwrap());
    e.insert("long ");
    e.enter();
    e.backspace();
    e.select_all();
    e.insert("gone");
    for edit in edits.borrow().iter() {
        copy.replace_range(edit.range.clone(), &edit.replacement);
    }
    assert_eq!(copy, e.source());
    assert_eq!(e.source(), "gone");

    while e.undo() {}
    assert_eq!(e.source(), NOTE);
}

#[test]
fn arrows_step_over_graphemes_items_and_hidden_markers() {
    let src = "# Hi\ne\u{301}👨‍👩‍👧x [[Anna]] y";
    let mut e = editor(src);
    assert_eq!(e.focus(), 2, "the caret starts after the heading marker");
    e.move_caret(Motion::Right, false);
    e.move_caret(Motion::Right, false);
    assert_eq!(e.focus(), 4);
    e.move_caret(Motion::Right, false);
    assert_eq!(e.focus(), 5, "the line break is one stop");
    e.move_caret(Motion::Right, false);
    assert_eq!(&src[5..e.focus()], "e\u{301}");
    e.move_caret(Motion::Right, false);
    assert_eq!(&src[8..e.focus()], "👨‍👩‍👧");
    let link = src.find("[[").unwrap();
    at(&mut e, link);
    e.move_caret(Motion::Right, false);
    assert_eq!(&src[link..e.focus()], "[[Anna]]");
    e.move_caret(Motion::Left, false);
    assert_eq!(e.focus(), link);
    at(&mut e, 5);
    e.move_caret(Motion::Left, false);
    assert_eq!(e.focus(), 4);
    e.move_caret(Motion::Left, false);
    e.move_caret(Motion::Left, false);
    e.move_caret(Motion::Left, false);
    assert_eq!(e.focus(), 2, "never inside the hidden marker");
}

#[test]
fn arrows_follow_the_paragraph_direction() {
    let src = "שלום עולם";
    let mut e = editor(src);
    at(&mut e, 0);
    e.move_caret(Motion::Left, false);
    assert_eq!(
        e.focus(),
        "ש".len(),
        "Left moves forward in a right-to-left paragraph"
    );
    e.move_caret(Motion::Right, false);
    assert_eq!(e.focus(), 0);
    e.move_caret(Motion::WordLeft, false);
    assert_eq!(e.focus(), "שלום".len());
}

#[test]
fn word_line_paragraph_and_document_moves() {
    let src = "one two three\nfour five";
    let mut e = editor(src);
    at(&mut e, 0);
    e.move_caret(Motion::WordRight, false);
    assert_eq!(e.focus(), 3);
    e.move_caret(Motion::WordRight, false);
    assert_eq!(e.focus(), 7);
    e.move_caret(Motion::WordLeft, false);
    assert_eq!(e.focus(), 4);
    e.move_caret(Motion::LineEnd, false);
    assert_eq!(e.focus(), 13);
    e.move_caret(Motion::LineStart, false);
    assert_eq!(e.focus(), 0);
    e.move_caret(Motion::ParagraphEnd, false);
    assert_eq!(e.focus(), 13);
    e.move_caret(Motion::ParagraphEnd, false);
    assert_eq!(e.focus(), src.len());
    e.move_caret(Motion::ParagraphStart, false);
    assert_eq!(e.focus(), 14);
    e.move_caret(Motion::DocumentStart, true);
    assert_eq!(e.selection(), 0..14);
    e.move_caret(Motion::DocumentEnd, false);
    assert_eq!(e.selection(), src.len()..src.len());
}

#[test]
fn up_and_down_keep_the_column_across_paragraphs_and_wrapped_lines() {
    let long = "word ".repeat(60);
    let src = format!("abcdef\nab\nabcdef\n{long}");
    let mut e = editor(&src);
    at(&mut e, 5);
    e.move_caret(Motion::Down, false);
    assert_eq!(e.focus(), 9, "the end of the short line");
    e.move_caret(Motion::Down, false);
    assert_eq!(e.focus(), 15, "the remembered column");
    e.move_caret(Motion::Down, false);
    let first_line = e.focus();
    assert!(first_line > 17 && first_line < 25);
    e.move_caret(Motion::Down, false);
    assert!(e.focus() > first_line + 20, "the next wrapped line");
    e.move_caret(Motion::Up, false);
    e.move_caret(Motion::Up, false);
    e.move_caret(Motion::Up, false);
    e.move_caret(Motion::Up, false);
    assert_eq!(e.focus(), 5);
    e.move_caret(Motion::Up, false);
    assert_eq!(e.focus(), 0, "up on the first line goes to the start");
}

#[test]
fn end_of_a_wrapped_line_stays_on_that_line() {
    let src = "word ".repeat(60);
    let mut e = editor(&src);
    at(&mut e, 0);
    let y = e.caret().y;
    e.move_caret(Motion::LineEnd, false);
    assert!(e.focus() > 0 && e.focus() < src.len());
    assert_eq!(e.caret().y, y);
    e.move_caret(Motion::LineStart, false);
    assert_eq!(e.focus(), 0);
}

#[test]
fn backspace_and_delete_join_paragraphs_and_take_whole_items() {
    let mut e = editor("ab\ncd [[Anna]]");
    at(&mut e, 3);
    e.backspace();
    assert_eq!(e.source(), "abcd [[Anna]]");
    e.delete();
    assert_eq!(e.source(), "abd [[Anna]]");
    let end = e.source().len();
    at(&mut e, end);
    e.backspace();
    assert_eq!(e.source(), "abd ");
    at(&mut e, 2);
    e.insert("\n");
    at(&mut e, 2);
    e.delete();
    assert_eq!(e.source(), "abd ");
    e.delete_word(false);
    assert_eq!(e.source(), "d ");
}

#[test]
fn backspace_after_a_heading_marker_makes_body_text() {
    let mut e = editor("## Title");
    assert_eq!(e.focus(), 3);
    e.backspace();
    assert_eq!(e.source(), "Title");
}

#[test]
fn enter_continues_and_ends_lists() {
    let mut e = editor("- [x] one");
    let end = e.source().len();
    at(&mut e, end);
    e.enter();
    assert_eq!(e.source(), "- [x] one\n- [ ] ");
    e.enter();
    assert_eq!(e.source(), "- [x] one\n");
    let mut e = editor("9. nine");
    at(&mut e, 7);
    e.enter();
    assert_eq!(e.source(), "9. nine\n10. ");
    press(&mut e, SHIFT, Key::Enter);
    assert_eq!(e.source(), "9. nine\n10. \n");
}

#[test]
fn typing_undoes_as_one_step_until_the_caret_moves() {
    let mut e = editor("");
    for c in ["h", "e", "y"] {
        e.insert(c);
    }
    e.move_caret(Motion::Left, false);
    e.insert("!");
    assert_eq!(e.source(), "he!y");
    assert_eq!(press(&mut e, CTRL, Key::Char('z')), KeyOutcome::Handled);
    assert_eq!(e.source(), "hey");
    assert_eq!(e.selection(), 2..2);
    e.undo();
    assert_eq!(e.source(), "");
    press(&mut e, CTRL_SHIFT, Key::Char('z'));
    assert_eq!(e.source(), "hey");
    press(&mut e, CTRL, Key::Char('y'));
    assert_eq!(e.source(), "he!y");
    assert!(!e.redo());
}

#[test]
fn the_history_belongs_to_the_app() {
    let history = Rc::new(RefCell::new(History::new()));
    let mut e = NoteEditor::with_font_context(
        "",
        EditorFonts::default(),
        history.clone(),
        FontContext::new(),
    );
    e.insert("a");
    assert!(history.borrow().can_undo());
    history.borrow_mut().clear();
    assert!(!e.undo());
}

#[test]
fn checkbox_toggles_the_source() {
    let mut e = editor("text\n  - [ ] task");
    e.toggle_task(7);
    assert_eq!(e.source(), "text\n  - [x] task");
    e.toggle_task(7);
    assert_eq!(e.source(), "text\n  - [ ] task");
    e.toggle_task(0);
    assert_eq!(e.source(), "text\n  - [ ] task", "not a task marker");
    e.undo();
    assert_eq!(e.source(), "text\n  - [x] task");
}

#[test]
fn preedit_shows_in_the_layout_without_touching_the_source() {
    let mut e = editor("ab [[x]]");
    at(&mut e, 1);
    let before = e.caret().x;
    e.set_preedit("にほ");
    assert_eq!(e.source(), "ab [[x]]");
    assert!(e.caret().x > before);
    assert_eq!(e.preedit_rects().len(), 1);
    let runs: String = e.runs(0).iter().map(|r| r.text.as_str()).collect();
    assert!(runs.contains("aにほb"), "{runs}");
    e.insert("日本");
    assert_eq!(e.source(), "a日本b [[x]]");
    assert!(e.preedit_rects().is_empty());
}

#[test]
fn selection_across_paragraphs_has_no_gaps() {
    let mut e = editor("first line\n# Heading\n\nlast");
    e.set_selection(3, e.source().len() - 2);
    let mut rects = e.selection_rects();
    rects.sort_by(|a, b| a.y.total_cmp(&b.y));
    let top = rects.first().unwrap().y;
    let bottom = rects.iter().map(|r| r.y + r.h).fold(0.0, f32::max);
    let mut covered = top;
    for r in &rects {
        assert!(r.y <= covered + 0.5, "gap above {r:?}");
        covered = covered.max(r.y + r.h);
    }
    assert_eq!(covered, bottom);
    let width = e.text_width();
    let full = rects.iter().filter(|r| (r.w - width).abs() < 0.5).count();
    assert!(
        full >= 2,
        "the empty paragraph and heading margin span the width: {rects:?}"
    );
}

#[test]
fn pills_sit_on_the_baseline() {
    let e = editor("see [[Anna]] today");
    let items = e.items();
    let pill = &items[0];
    assert_eq!(pill.kind, ItemKind::Reference);
    let l = &e.layouts[0];
    let baseline = l.y + l.top + l.lines[0].baseline;
    let placed = &l.placed[0];
    let label_baseline = pill.rect.y + pill.text_y + placed.label_ascent;
    assert!((label_baseline - baseline).abs() < 0.01);
    let line = l.lines[0];
    let run = &e.runs(0)[0];
    assert!(
        (l.y + run.y + line.ascent - baseline).abs() < 0.01,
        "runs share the baseline"
    );
}

#[test]
fn clicks_select_words_and_paragraphs() {
    let mut e = editor("alpha beta\ngamma");
    let first = e.layouts[0].lines[0];
    let y = e.layouts[0].y + (first.top + first.bottom) / 2.0;
    let x = e.padding() + 1.0;
    e.pointer_down(x, y, 1, false);
    e.pointer_up();
    assert_eq!(e.selection(), 0..0);
    e.pointer_down(x, y, 2, false);
    e.pointer_up();
    assert_eq!(e.selected_text(), "alpha");
    e.pointer_down(x, y, 3, false);
    assert_eq!(e.selected_text(), "alpha beta");
    let second = e.layouts[1].y + 4.0;
    e.pointer_drag(x + 2000.0, second);
    assert_eq!(e.selected_text(), "alpha beta\ngamma");
    e.pointer_up();
    assert!(!e.dragging());
}

#[test]
fn drag_below_the_view_scrolls() {
    let src = "line\n".repeat(200);
    let mut e = editor(&src);
    e.pointer_down(50.0, 30.0, 1, false);
    let height = e.height;
    for _ in 0..10 {
        e.pointer_drag(50.0, height + 30.0);
    }
    assert!(e.scroll() > 100.0);
    assert!(e.focus() > 0);
    e.pointer_up();
}

#[test]
fn keys_map_to_motions_and_outcomes() {
    let mut e = editor("one two");
    at(&mut e, 0);
    press(&mut e, CTRL, Key::Right);
    assert_eq!(e.focus(), 3);
    press(&mut e, SHIFT, Key::End);
    assert_eq!(e.selection(), 3..7);
    assert_eq!(press(&mut e, CTRL, Key::Char('c')), KeyOutcome::Copy);
    assert_eq!(press(&mut e, CTRL, Key::Char('x')), KeyOutcome::Cut);
    assert_eq!(press(&mut e, CTRL, Key::Char('v')), KeyOutcome::Input);
    assert_eq!(press(&mut e, NONE, Key::Char('q')), KeyOutcome::Input);
    assert_eq!(press(&mut e, CTRL, Key::Char('b')), KeyOutcome::Unhandled);
    assert_eq!(press(&mut e, NONE, Key::Escape), KeyOutcome::Unhandled);
    let composing = KeyEvent {
        chord: Chord::new(NONE, Key::Left),
        composing: true,
    };
    assert_eq!(e.key(&composing), KeyOutcome::Input);
    assert_eq!(e.selection(), 3..7, "nothing moves during a composition");

    e.set_os(Os::Mac);
    let cmd = Modifiers { meta: true, ..NONE };
    let opt = Modifiers { alt: true, ..NONE };
    at(&mut e, 0);
    press(&mut e, opt, Key::Right);
    assert_eq!(e.focus(), 3);
    press(&mut e, cmd, Key::Right);
    assert_eq!(e.focus(), 7);
    press(&mut e, Modifiers { ctrl: true, ..NONE }, Key::Char('a'));
    assert_eq!(e.focus(), 0);
}

#[test]
fn formatting_actions_wrap_and_unwrap() {
    let mut e = editor("make bold");
    e.set_selection(5, 9);
    assert!(e.run_action("editor.bold"));
    assert_eq!(e.source(), "make **bold**");
    assert_eq!(e.selected_text(), "**bold**", "a copy keeps the style");
    e.run_action("editor.bold");
    assert_eq!(e.source(), "make bold");
    e.run_action("editor.heading-2");
    assert_eq!(e.source(), "## make bold");
    e.run_action("editor.paragraph");
    assert_eq!(e.source(), "make bold");
}

fn typed(source: &str, caret: usize, text: &str) -> String {
    let mut e = editor(source);
    at(&mut e, caret);
    e.insert(text);
    e.source().to_string()
}

#[test]
fn arrows_never_stop_inside_hidden_syntax() {
    let mut e = editor("x **b** y");
    let mut stops = Vec::new();
    for _ in 0..5 {
        e.move_caret(Motion::Right, false);
        stops.push(e.focus());
    }
    assert_eq!(stops, [1, 2, 5, 8, 9]);
    stops.clear();
    for _ in 0..5 {
        e.move_caret(Motion::Left, false);
        stops.push(e.focus());
    }
    assert_eq!(stops, [8, 5, 2, 1, 0]);
}

#[test]
fn typing_at_a_style_edge_takes_the_style_before_the_caret() {
    // After the end of bold: still bold.
    assert_eq!(typed("x **b** y", 5, "c"), "x **bc** y");
    // Before its start, mid-line: not bold.
    assert_eq!(typed("x **b** y", 2, "a"), "x a**b** y");
    // At the start of a line: the style after the caret.
    assert_eq!(typed("**b** y", 2, "a"), "**ab** y");
    assert_eq!(typed("- *b*", 3, "a"), "- *ab*");
    // Links never grow.
    assert_eq!(typed("[l](u)", 6, "z"), "[l](u)z");
    assert_eq!(typed("[l](u)", 0, "z"), "z[l](u)");
    // Text elsewhere leaves a span's bytes alone.
    assert_eq!(typed("__b__ x", 7, "y"), "__b__ xy");

    // A space at the end of bold, then more text, stays inside it.
    let mut e = editor("**b**");
    at(&mut e, 3);
    e.insert(" ");
    assert_eq!(e.source(), "**b** ");
    e.insert("c");
    assert_eq!(e.source(), "**b c**");
    // Typing the closing marker leaves the caret after it.
    let mut e = editor("");
    for c in ["*", "*", "b", "*", "*", "c"] {
        e.insert(c);
    }
    assert_eq!(e.source(), "**b**c");
}

#[test]
fn backspace_and_delete_skip_hidden_markers() {
    let mut e = editor("x **b** y");
    at(&mut e, 2);
    e.backspace();
    assert_eq!(e.source(), "x**b** y", "deletes the space, not a marker");
    let mut e = editor("x **b** y");
    at(&mut e, 8);
    e.backspace();
    assert_eq!(e.source(), "x **b**y");
    let mut e = editor("x **bc** y");
    at(&mut e, 2);
    e.delete();
    assert_eq!(e.source(), "x **c** y");
    // Backspace that would leave a space at the end of bold moves it out,
    // and text typed next goes back in.
    let mut e = editor("**a b**");
    at(&mut e, 5);
    e.backspace();
    assert_eq!(e.source(), "**a** ");
    e.insert("c");
    assert_eq!(e.source(), "**a c**");
}

#[test]
fn deleting_all_of_a_span_removes_its_markers() {
    let mut e = editor("x **b** y");
    at(&mut e, 5);
    e.backspace();
    assert_eq!(e.source(), "x  y");
    let mut e = editor("a **bold** [l](u) c");
    e.set_selection(2, 8);
    e.backspace();
    assert_eq!(e.source(), "a  [l](u) c");
    let link = e.source().find('l').unwrap();
    e.set_selection(link - 1, link + 1);
    e.delete();
    assert_eq!(e.source(), "a   c", "the URL goes with the link text");
    // Typing over all of a span's text keeps the style.
    let mut e = editor("a **bold** c");
    e.set_selection(2, 8);
    e.insert("x");
    assert_eq!(e.source(), "a **x** c");
}

#[test]
fn line_breaks_close_and_reopen_spans() {
    let mut e = editor("**b**");
    at(&mut e, 3);
    e.enter();
    assert_eq!(e.source(), "**b**\n");
    let mut e = editor("**ab**");
    at(&mut e, 3);
    e.enter();
    assert_eq!(e.source(), "**a**\n**b**");
    assert_eq!(e.focus(), 8);
}

#[test]
fn formatting_without_a_selection_styles_the_next_text() {
    let mut e = editor("x ");
    at(&mut e, 2);
    e.run_action("editor.bold");
    e.insert(" ");
    e.insert("b");
    e.insert("c");
    assert_eq!(e.source(), "x  **bc**");
    e.run_action("editor.bold");
    e.insert(" d");
    assert_eq!(e.source(), "x  **bc** d");
    // Turning it off in the middle splits the span.
    let mut e = editor("**ab**");
    at(&mut e, 3);
    e.run_action("editor.bold");
    e.insert("x");
    assert_eq!(e.source(), "**a**x**b**");
    // A selection inside a span takes the style off that part only.
    let mut e = editor("**a b c**");
    e.set_selection(4, 5);
    e.run_action("editor.bold");
    assert_eq!(e.source(), "**a** b **c**");
    // Bold over part of a bold span joins them.
    let mut e = editor("**a** b");
    e.set_selection(2, 7);
    e.run_action("editor.bold");
    assert_eq!(e.source(), "**a b**");
    // Across paragraphs each line gets its own span, in one undo step.
    let src = "# one\n**two**\n- three";
    let mut e = editor(src);
    e.set_selection(2, src.len());
    e.run_action("editor.bold");
    assert_eq!(e.source(), "# **one**\n**two**\n- **three**");
    assert_eq!(e.selected_text(), "**one**\n**two**\n- **three**");
    e.run_action("editor.bold");
    assert_eq!(e.source(), "# one\ntwo\n- three");
    e.undo();
    e.undo();
    assert_eq!(e.source(), src);
}

#[test]
fn source_mode_shows_markers_and_keeps_the_selection() {
    let mut e = editor("x **b** y");
    e.set_selection(2, 5);
    assert!(e.run_action("editor.toggle-source"));
    assert!(e.source_mode());
    assert_eq!(e.selection(), 2..5);
    at(&mut e, 3);
    e.move_caret(Motion::Right, false);
    assert_eq!(e.focus(), 4, "every byte is a stop");
    e.insert("*");
    assert_eq!(e.source(), "x ***b** y");
    e.backspace();
    at(&mut e, 6);
    e.set_source_mode(false);
    assert_eq!(e.focus(), 5, "a caret inside a marker moves to its stop");
    assert_eq!(e.source(), "x **b** y");
}

#[test]
fn screen_readers_get_the_shown_text_and_selection() {
    let src = "# Hi\n- [ ] **b** [[Anna|A]] [l](u)";
    let mut e = editor(src);
    let b = src.find('b').unwrap();
    e.set_selection(b, b + 1);
    let (text, anchor, focus) = e.accessible_text();
    assert_eq!(text, "Hi\n\u{2610} b A l");
    assert_eq!(&text[anchor..focus], "b");
    let l = text.rfind('l').unwrap();
    e.select_accessible(l, l + 1);
    let (text, anchor, focus) = e.accessible_text();
    assert_eq!(&text[anchor..focus], "l");
    assert_eq!(e.selected_text(), "[l](u)");
    e.set_source_mode(true);
    assert_eq!(e.accessible_text().0, src);
}

#[test]
fn links_open_through_the_listener() {
    let src = "see [the site](https://example.com) now";
    let mut e = editor(src);
    let opened = Rc::new(RefCell::new(Vec::new()));
    let sink = opened.clone();
    e.on_open_link(move |url| sink.borrow_mut().push(url.to_string()));
    at(&mut e, src.find("site").unwrap());
    assert!(e.run_action("editor.open-link"));
    at(&mut e, 1);
    assert!(!e.run_action("editor.open-link"));
    assert_eq!(*opened.borrow(), ["https://example.com"]);
}

#[test]
fn only_edited_paragraphs_are_laid_out_again() {
    let mut e = editor("one\ntwo\nthree");
    let stamps = |e: &NoteEditor| {
        (0..e.paragraph_count())
            .map(|i| e.paragraph_box(i).2)
            .collect::<Vec<_>>()
    };
    let before = stamps(&e);
    at(&mut e, 5);
    e.insert("x");
    let after = stamps(&e);
    assert_eq!(after[0], before[0]);
    assert_ne!(after[1], before[1]);
    assert_eq!(after[2], before[2]);
}

#[test]
fn list_prefixes() {
    assert_eq!(list_prefix("  * item"), Some((4, "  * ".to_string())));
    assert_eq!(list_prefix("- [X] done"), Some((6, "- [ ] ".to_string())));
    assert_eq!(list_prefix("3) x"), Some((3, "4) ".to_string())));
    assert_eq!(list_prefix("-no"), None);
}
