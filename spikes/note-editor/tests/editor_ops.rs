use note_editor_spike::blocks::Kind;
use note_editor_spike::editor::{Caret, Editor, Key, Mods, Trigger};

fn at(pos: usize) -> Caret {
    Caret { anchor: pos, pos, first_line: true, last_line: true }
}

fn press(e: &mut Editor, key: Key, pos: usize) -> bool {
    let row = e.focus;
    e.key(row, key, Mods::default(), at(pos))
}

/// A key at the caret the editor already holds.
fn here(e: &mut Editor, key: Key) -> bool {
    let pos = e.caret;
    press(e, key, pos)
}

fn ctrl(e: &mut Editor, c: char) -> bool {
    let row = e.focus;
    let caret = e.caret;
    e.key(row, Key::Char(c), Mods { ctrl: true, ..Mods::default() }, at(caret))
}

/// Types `s` one character at a time at the caret, as the text input would.
fn type_text(e: &mut Editor, s: &str) {
    for c in s.chars() {
        let row = e.focus;
        let mut src = e.source(row);
        src.insert(e.caret, c);
        let caret = e.caret + c.len_utf8();
        e.edited(row, &src, caret);
    }
}

fn kinds(e: &Editor) -> Vec<Kind> {
    e.blocks().iter().map(|b| b.kind).collect()
}

#[test]
fn enter_splits_a_paragraph() {
    let mut e = Editor::new("Hello world\n");
    assert!(press(&mut e, Key::Enter, 5));
    assert_eq!(e.text(), "Hello\n\nworld\n");
    assert_eq!((e.focus, e.caret), (1, 0));
}

#[test]
fn enter_at_end_opens_an_empty_row_that_writes_nothing_until_typed() {
    let mut e = Editor::new("one\n\ntwo\n");
    press(&mut e, Key::Enter, 3);
    assert_eq!((e.row_count(), e.focus, e.text()), (3, 1, "one\n\ntwo\n"));
    type_text(&mut e, "new");
    assert_eq!(e.text(), "one\n\nnew\n\ntwo\n");
    assert_eq!((e.focus, e.caret), (1, 3));

    let mut e = Editor::new("one\n\ntwo\n");
    press(&mut e, Key::Enter, 3);
    press(&mut e, Key::Up, 0);
    assert_eq!((e.row_count(), e.focus, e.caret, e.text()), (2, 0, 3, "one\n\ntwo\n"));
}

#[test]
fn enter_at_the_end_of_the_note_keeps_its_final_newline() {
    let mut e = Editor::new("last\n");
    press(&mut e, Key::Enter, 4);
    type_text(&mut e, "x");
    assert_eq!(e.text(), "last\n\nx\n");
}

#[test]
fn enter_continues_lists_and_ends_them_on_an_empty_item() {
    let mut e = Editor::new("- a\n- b\n");
    press(&mut e, Key::Enter, 3);
    assert_eq!(e.text(), "- a\n- \n- b\n");
    assert_eq!((e.focus, e.caret), (1, 2));
    press(&mut e, Key::Enter, 2);
    assert_eq!(e.text(), "- a\n- b\n");
    type_text(&mut e, "p");
    assert_eq!(e.text(), "- a\n\np\n- b\n");
    assert_eq!(kinds(&e), vec![Kind::Bullet, Kind::Paragraph, Kind::Bullet]);

    let mut e = Editor::new("9. a\n");
    press(&mut e, Key::Enter, 4);
    assert_eq!(e.text(), "9. a\n10. \n");
    let mut e = Editor::new("- [x] done\n");
    press(&mut e, Key::Enter, 10);
    assert_eq!(e.text(), "- [x] done\n- [ ] \n");
    let mut e = Editor::new("  - nested words\n");
    press(&mut e, Key::Enter, 10);
    assert_eq!(e.text(), "  - nested\n  - words\n");
}

#[test]
fn enter_inside_code_is_left_to_the_input() {
    let mut e = Editor::new("```\ncode\n```\n");
    assert!(!press(&mut e, Key::Enter, 8));
}

#[test]
fn enter_in_a_quote_continues_it_and_an_empty_line_leaves_it() {
    let mut e = Editor::new("> quoted\n");
    press(&mut e, Key::Enter, 8);
    assert_eq!(e.text(), "> quoted\n> \n");
    assert_eq!((e.focus, e.caret), (0, 11));
    press(&mut e, Key::Enter, 11);
    assert_eq!(e.text(), "> quoted\n");
    assert_eq!((e.row_count(), e.focus), (2, 1));
}

#[test]
fn backspace_at_start_strips_the_prefix_then_merges() {
    let mut e = Editor::new("one\n\ntwo\n");
    e.focus = 1;
    press(&mut e, Key::Backspace, 0);
    assert_eq!(e.text(), "onetwo\n");
    assert_eq!((e.focus, e.caret), (0, 3));

    let mut e = Editor::new("para\n\n- item\n");
    e.focus = 1;
    press(&mut e, Key::Backspace, 0);
    assert_eq!(e.text(), "para\n\nitem\n");
    press(&mut e, Key::Backspace, 0);
    assert_eq!(e.text(), "paraitem\n");

    let mut e = Editor::new("- a\n\nb\n");
    e.focus = 1;
    press(&mut e, Key::Backspace, 0);
    assert_eq!(e.text(), "- ab\n");
}

#[test]
fn backspace_next_to_code_moves_instead_of_merging() {
    let mut e = Editor::new("```\nx\n```\n\nafter\n");
    e.focus = 1;
    press(&mut e, Key::Backspace, 0);
    assert_eq!(e.text(), "```\nx\n```\n\nafter\n");
    assert_eq!((e.focus, e.caret), (0, 9));
}

#[test]
fn delete_at_end_pulls_the_next_block_up() {
    let mut e = Editor::new("one\n\n- two\n");
    press(&mut e, Key::Delete, 3);
    assert_eq!(e.text(), "onetwo\n");
}

#[test]
fn arrows_cross_block_edges_only_at_the_edges() {
    let mut e = Editor::new("one\n\ntwo\nlines\n\nthree\n");
    assert!(press(&mut e, Key::Down, 1));
    assert_eq!((e.focus, e.caret), (1, 0));
    // Not on the last source line: the input moves within the block.
    assert!(!press(&mut e, Key::Down, 0));
    assert!(press(&mut e, Key::Down, 6));
    assert_eq!((e.focus, e.caret), (2, 0));
    assert!(press(&mut e, Key::Up, 0));
    assert_eq!((e.focus, e.caret), (1, 9));
    assert!(press(&mut e, Key::Left, 0) && e.focus == 0 && e.caret == 3);
    assert!(press(&mut e, Key::Right, 3) && e.focus == 1 && e.caret == 0);
    // The UI says the caret is on a wrapped middle line: left to the input.
    let row = e.focus;
    assert!(!e.key(row, Key::Up, Mods::default(), Caret { anchor: 0, pos: 0, first_line: false, last_line: false }));
}

#[test]
fn typing_is_one_undo_step_per_word_and_undo_crosses_blocks() {
    let original = "alpha\n\nbeta\n\ngamma\n";
    let mut e = Editor::new(original);
    e.caret = 5;
    type_text(&mut e, "abc");
    e.focus = 2;
    e.caret = 0;
    type_text(&mut e, "x y");
    press(&mut e, Key::Enter, 3);
    e.focus = 1;
    press(&mut e, Key::Backspace, 0);
    let edited = e.text().to_string();
    assert_eq!(edited, "alphaabcbeta\n\nx y\n\ngamma\n");

    let mut steps = 0;
    while e.text() != original {
        ctrl(&mut e, 'z');
        steps += 1;
        assert!(steps < 10);
    }
    // "abc"; "x"; " y" (a space starts a new step); split; merge.
    assert_eq!(steps, 5);
    for _ in 0..steps {
        ctrl(&mut e, 'y');
    }
    assert_eq!(e.text(), edited);
}

#[test]
fn undo_puts_focus_back_where_the_change_was() {
    let mut e = Editor::new("one\n\ntwo\n");
    e.focus = 1;
    press(&mut e, Key::Backspace, 0);
    ctrl(&mut e, 'z');
    assert_eq!(e.text(), "one\n\ntwo\n");
    assert_eq!((e.focus, e.caret), (1, 0));
}

#[test]
fn pasting_paragraphs_into_a_block_splits_it() {
    let mut e = Editor::new("start\n");
    e.edited(0, "startpasted one\n\n- item\n\n# head", 31);
    assert_eq!(e.text(), "startpasted one\n\n- item\n\n# head\n");
    assert_eq!(kinds(&e), vec![Kind::Paragraph, Kind::Bullet, Kind::Heading(1)]);
    assert_eq!((e.focus, e.caret), (2, 6));
}

#[test]
fn typing_markdown_changes_the_block_kind() {
    let mut e = Editor::new("text\n");
    e.edited(0, "## text", 3);
    assert_eq!(kinds(&e), vec![Kind::Heading(2)]);
    e.edited(0, "- [ ] text", 6);
    assert_eq!(kinds(&e), vec![Kind::Task(false)]);
}

#[test]
fn clearing_a_block_removes_it_and_its_spacing() {
    let mut e = Editor::new("one\n\ntwo\n\nthree\n");
    e.edited(1, "", 0);
    assert_eq!(e.text(), "one\n\nthree\n");
    assert_eq!((e.row_count(), e.focus), (3, 1));
    type_text(&mut e, "2");
    assert_eq!(e.text(), "one\n\n2\n\nthree\n");
}

#[test]
fn empty_and_frontmatter_only_notes_get_a_row() {
    let mut e = Editor::new("");
    assert_eq!(e.row_count(), 1);
    type_text(&mut e, "hi");
    assert_eq!(e.text(), "hi");

    let mut e = Editor::new("---\na: 1\n---\n");
    assert_eq!((e.row_count(), e.focus), (2, 1));
    type_text(&mut e, "body");
    assert_eq!(e.text(), "---\na: 1\n---\n\nbody\n");
    assert_eq!(kinds(&e), vec![Kind::Frontmatter, Kind::Paragraph]);
}

#[test]
fn wikilink_suggestions_open_at_the_trigger_and_insert() {
    let mut e = Editor::new("See \n");
    e.caret = 4;
    type_text(&mut e, "[[pro");
    let s = e.suggest.clone().expect("list open");
    assert_eq!((s.trigger, s.from, s.query.as_str()), (Trigger::Wiki, 4, "pro"));
    assert_eq!(s.items, vec!["Project plan".to_string()]);
    here(&mut e, Key::Enter);
    assert_eq!(e.text(), "See [[Project plan]] \n");
    assert_eq!(e.caret, 21);
    assert!(e.suggest.is_none());
}

#[test]
fn mention_suggestions_insert_a_reference() {
    let mut e = Editor::new("Ask \n");
    e.caret = 4;
    type_text(&mut e, "@");
    assert_eq!(e.suggest.as_ref().unwrap().items.len(), 4);
    type_text(&mut e, "a");
    let n = e.suggest.as_ref().unwrap().items.len();
    here(&mut e, Key::Down);
    assert_eq!(e.suggest.as_ref().unwrap().index, 1 % n);
    here(&mut e, Key::Up);
    here(&mut e, Key::Enter);
    assert_eq!(e.text(), "Ask [Ada Lovelace](aquamarine:people/ada) \n");
}

#[test]
fn no_mention_inside_an_email_or_code_block() {
    let mut e = Editor::new("mail \n");
    e.caret = 5;
    type_text(&mut e, "x@a");
    assert!(e.suggest.is_none());
    let mut e = Editor::new("```\n\n```\n");
    e.edited(0, "```\n@a\n```", 6);
    assert!(e.suggest.is_none());
}

#[test]
fn escape_closes_suggestions() {
    let mut e = Editor::new("x \n");
    e.caret = 2;
    type_text(&mut e, "[[");
    assert!(e.suggest.is_some());
    here(&mut e, Key::Escape);
    assert!(e.suggest.is_none());
}

#[test]
fn block_selection_copies_and_deletes_whole_blocks() {
    let text = "one\n\n- two\n- three\n\nfour\n";
    let mut e = Editor::new(text);
    let shift = Mods { shift: true, ..Mods::default() };
    assert!(e.key(0, Key::Down, shift, at(3)));
    assert!(e.key(0, Key::Down, shift, at(3)));
    assert_eq!(e.selected_rows(), Some((0, 2)));
    assert!(ctrl(&mut e, 'c'));
    assert_eq!(e.clipboard, "one\n\n- two\n- three");
    press(&mut e, Key::Backspace, 0);
    assert_eq!(e.text(), "four\n");
    ctrl(&mut e, 'z');
    assert_eq!(e.text(), text);
}

#[test]
fn select_all_twice_selects_every_block() {
    let mut e = Editor::new("a\n\nb\n\nc\n");
    // First press: the input selects its own text.
    assert!(!e.key(0, Key::Char('a'), Mods { ctrl: true, ..Mods::default() }, at(0)));
    let all = Caret { anchor: 0, pos: 1, first_line: true, last_line: true };
    assert!(e.key(0, Key::Char('a'), Mods { ctrl: true, ..Mods::default() }, all));
    assert_eq!(e.selected_rows(), Some((0, 2)));
}

#[test]
fn format_shortcuts_edit_the_source() {
    let mut e = Editor::new("make this bold\n");
    let sel = Caret { anchor: 5, pos: 9, first_line: true, last_line: true };
    assert!(e.key(0, Key::Char('b'), Mods { ctrl: true, ..Mods::default() }, sel));
    assert_eq!(e.text(), "make **this** bold\n");
    assert_eq!((e.anchor, e.caret), (7, 11));
    assert!(e.key(0, Key::Char('2'), Mods { ctrl: true, alt: true, ..Mods::default() }, at(0)));
    assert_eq!(e.text(), "## make **this** bold\n");
    ctrl(&mut e, 'z');
    ctrl(&mut e, 'z');
    assert_eq!(e.text(), "make this bold\n");
}

#[test]
fn ticking_a_task_changes_one_byte() {
    let mut e = Editor::new("- [ ] todo\n- [x] done\n");
    e.toggle_task(0);
    e.toggle_task(1);
    assert_eq!(e.text(), "- [x] todo\n- [ ] done\n");
}
