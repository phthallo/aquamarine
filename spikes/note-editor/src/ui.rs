//! Binds the editor state to the Slint window.

use std::cell::RefCell;
use std::rc::Rc;

use slint::{ComponentHandle, Model, ModelRc, SharedString, StyledText, VecModel};

use crate::blocks::Kind;
use crate::editor::{Caret, Editor, Key, Mods, Row};

slint::include_modules!();

pub struct Ui {
    pub window: EditorWindow,
    pub state: Rc<RefCell<Editor>>,
}

fn row_data(r: &Row, selected: bool) -> RowData {
    let rendered = if r.kind.is_raw() {
        StyledText::default()
    } else {
        StyledText::from_markdown(&r.display).unwrap_or_else(|_| StyledText::from_plain_text(&r.source))
    };
    RowData {
        kind: r.kind.name().into(),
        depth: r.depth as i32,
        level: if let Kind::Heading(l) = r.kind { l as i32 } else { 0 },
        checked: matches!(r.kind, Kind::Task(true)),
        marker: r.marker.as_str().into(),
        source: r.source.as_str().into(),
        rendered,
        raw: if r.kind.is_raw() { r.display.as_str().into() } else { SharedString::new() },
        is_raw: r.kind.is_raw(),
        selected,
    }
}

fn key_of(text: &str) -> Option<Key> {
    let mut chars = text.chars();
    let c = chars.next()?;
    if chars.next().is_some() {
        return None;
    }
    Some(match c {
        '\n' | '\r' => Key::Enter,
        '\u{8}' => Key::Backspace,
        '\u{7f}' => Key::Delete,
        '\u{F700}' => Key::Up,
        '\u{F701}' => Key::Down,
        '\u{F702}' => Key::Left,
        '\u{F703}' => Key::Right,
        '\t' => Key::Tab,
        '\u{1b}' => Key::Escape,
        // Shift, Control, Alt, AltGr, CapsLock, right Shift/Control, Meta: a
        // modifier on its own must not end a block selection.
        '\u{10}'..='\u{18}' => return None,
        c => Key::Char(c),
    })
}

/// Brings the window in line with the state. `apply` re-places focus and
/// caret in the focused row's input.
fn sync(window: &EditorWindow, model: &VecModel<RowData>, e: &Editor, apply: bool) {
    let sel = e.selected_rows();
    let rows: Vec<RowData> = e
        .rows()
        .iter()
        .enumerate()
        .map(|(i, r)| row_data(r, sel.is_some_and(|(a, z)| (a..=z).contains(&i))))
        .collect();
    // Keep unchanged rows so their inputs (and the focused one) survive.
    let old = model.row_count();
    let pre = (0..old.min(rows.len())).take_while(|&i| model.row_data(i).as_ref() == Some(&rows[i])).count();
    let suf = (0..(old.min(rows.len()) - pre))
        .take_while(|&k| model.row_data(old - 1 - k).as_ref() == Some(&rows[rows.len() - 1 - k]))
        .count();
    let (old_mid, new_mid) = (old - pre - suf, rows.len() - pre - suf);
    for k in 0..old_mid.min(new_mid) {
        model.set_row_data(pre + k, rows[pre + k].clone());
    }
    for _ in new_mid..old_mid {
        model.remove(pre + new_mid);
    }
    for k in old_mid..new_mid {
        model.insert(pre + k, rows[pre + k].clone());
    }
    window.set_focus_row(e.focus as i32);
    window.set_caret(e.caret as i32);
    window.set_anchor(e.anchor as i32);
    if apply {
        window.set_caret_gen(window.get_caret_gen() + 1);
    }
    match &e.suggest {
        Some(s) => {
            window.set_suggest_items(ModelRc::new(VecModel::from(s.items.iter().map(SharedString::from).collect::<Vec<_>>())));
            window.set_suggest_index(s.index as i32);
            window.set_suggest_open(true);
        }
        None => window.set_suggest_open(false),
    }
    window.set_status(
        format!(
            "{} rows · {} bytes · row {} caret {}{}{}",
            e.row_count(),
            e.text().len(),
            e.focus,
            e.caret,
            sel.map_or(String::new(), |(a, z)| format!(" · blocks {a}–{z} selected")),
            if e.clipboard.is_empty() { String::new() } else { format!(" · copied {} bytes", e.clipboard.len()) },
        )
        .into(),
    );
}

impl Ui {
    pub fn new(text: &str) -> Result<Self, slint::PlatformError> {
        let window = EditorWindow::new()?;
        let state = Rc::new(RefCell::new(Editor::new(text)));
        let model = Rc::new(VecModel::<RowData>::default());
        window.set_rows(ModelRc::from(model.clone()));
        sync(&window, &model, &state.borrow(), true);

        let (w, s, m) = (window.as_weak(), state.clone(), model.clone());
        window.on_edited(move |row, text, caret| {
            let w = w.unwrap();
            let mut e = s.borrow_mut();
            let (row, caret) = (row as usize, caret as usize);
            e.edited(row, &text, caret);
            let settled = e.focus == row && e.caret == caret && e.source(row) == text.as_str();
            sync(&w, &m, &e, !settled);
        });

        let (w, s, m) = (window.as_weak(), state.clone(), model.clone());
        window.on_key(move |row, text, ctrl, shift, alt, anchor, pos, first, last| {
            let Some(key) = key_of(&text) else { return false };
            let w = w.unwrap();
            let mut e = s.borrow_mut();
            let caret = Caret { anchor: anchor as usize, pos: pos as usize, first_line: first, last_line: last };
            let had_selection = e.selection.is_some();
            let handled = e.key(row as usize, key, Mods { ctrl, shift, alt }, caret);
            if handled || had_selection {
                sync(&w, &m, &e, handled);
            }
            handled
        });

        let (w, s, m) = (window.as_weak(), state.clone(), model.clone());
        window.on_focused(move |row, caret| {
            let mut e = s.borrow_mut();
            if e.focus == row as usize && e.selection.is_none() {
                return;
            }
            let before = e.row_count();
            e.focus_row(row as usize, caret as usize);
            let shifted = e.row_count() != before;
            sync(&w.unwrap(), &m, &e, shifted);
        });

        let (w, s, m) = (window.as_weak(), state.clone(), model.clone());
        window.on_caret_moved(move |row, caret| {
            let mut e = s.borrow_mut();
            if e.focus == row as usize && e.suggest.is_some() && (caret as usize) < e.suggest.as_ref().unwrap().from {
                e.suggest = None;
                sync(&w.unwrap(), &m, &e, false);
            }
        });

        let (w, s, m) = (window.as_weak(), state.clone(), model.clone());
        window.on_toggle_task(move |row| {
            let mut e = s.borrow_mut();
            e.toggle_task(row as usize);
            sync(&w.unwrap(), &m, &e, false);
        });

        let (w, s, m) = (window.as_weak(), state.clone(), model.clone());
        window.on_pick(move |i| {
            let mut e = s.borrow_mut();
            e.accept_suggestion(i as usize);
            sync(&w.unwrap(), &m, &e, true);
        });

        let (w, s) = (window.as_weak(), state.clone());
        window.on_link(move |url| {
            s.borrow_mut().open_link(&url);
            w.unwrap().set_status(format!("open {url}").into());
        });

        Ok(Ui { window, state })
    }
}
