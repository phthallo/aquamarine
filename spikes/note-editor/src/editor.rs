//! Editor state with no UI: the note text, its blocks, the focused block and
//! caret, undo history, block selection and the suggestion list. The Slint
//! layer forwards keys and edits here and redraws from `rows()`.

use crate::blocks::{self, Block, Inline, Kind};

/// A row the UI shows: a parsed block, or the empty paragraph that exists
/// only while focused (after Enter at the end of a block, or in an empty
/// note). Typing into it writes `before + typed + after` at `at`.
#[derive(Clone, Debug, PartialEq)]
pub struct Pending {
    pub at: usize,
    pub before: String,
    pub after: String,
    /// Row index it is shown at.
    pub row: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub kind: Kind,
    pub depth: usize,
    pub marker: String,
    pub source: String,
    pub display: String,
}

#[derive(Clone, Debug)]
struct Splice {
    at: usize,
    removed: String,
    inserted: String,
    caret_before: usize,
    caret_after: usize,
    typing: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    Wiki,
    Mention,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Suggest {
    pub trigger: Trigger,
    /// Local offset in the focused row where the trigger starts.
    pub from: usize,
    pub query: String,
    pub items: Vec<String>,
    pub index: usize,
}

/// Keys the editor acts on; anything else is left to the text input.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    Enter,
    Backspace,
    Delete,
    Up,
    Down,
    Left,
    Right,
    Tab,
    Escape,
    Char(char),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mods {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

/// Where the caret is in the focused row, as the UI reports it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Caret {
    pub anchor: usize,
    pub pos: usize,
    /// The caret is on the first or last visual line of the row's input,
    /// which can differ from the source lines when text wraps.
    pub first_line: bool,
    pub last_line: bool,
}

pub const PAGES: &[&str] = &["Inbox", "Project plan", "Reading list", "Recipes", "Weekly review", "Ideas"];
pub const PEOPLE: &[(&str, &str)] = &[("Ada Lovelace", "ada"), ("Grace Hopper", "grace"), ("Alan Turing", "alan"), ("Edsger Dijkstra", "edsger")];

pub struct Editor {
    text: String,
    blocks: Vec<Block>,
    pub pending: Option<Pending>,
    pub focus: usize,
    /// Caret the UI should place in the focused row after a change.
    pub caret: usize,
    pub anchor: usize,
    /// Block selection, as row indices (anchor, head).
    pub selection: Option<(usize, usize)>,
    pub suggest: Option<Suggest>,
    pub clipboard: String,
    undo: Vec<Splice>,
    redo: Vec<Splice>,
    /// Links the UI was asked to open.
    pub opened: Vec<String>,
}

impl Editor {
    pub fn new(text: &str) -> Self {
        let mut e = Editor {
            text: text.to_string(),
            blocks: blocks::parse(text),
            pending: None,
            focus: 0,
            caret: 0,
            anchor: 0,
            selection: None,
            suggest: None,
            clipboard: String::new(),
            undo: Vec::new(),
            redo: Vec::new(),
            opened: Vec::new(),
        };
        e.focus = e.blocks.iter().position(|b| b.kind != Kind::Frontmatter).unwrap_or(0);
        e.ensure_row();
        e
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn blocks(&self) -> &[Block] {
        &self.blocks
    }

    /// An empty note still needs a row to type into.
    fn ensure_row(&mut self) {
        if self.blocks.iter().all(|b| b.kind == Kind::Frontmatter) && self.pending.is_none() {
            let (at, before) = match self.blocks.last() {
                Some(b) => (b.end, "\n\n".to_string()),
                None => (self.text.len(), String::new()),
            };
            self.pending = Some(Pending { at, before, after: String::new(), row: self.blocks.len() });
            self.focus = self.blocks.len();
        }
    }

    pub fn row_count(&self) -> usize {
        self.blocks.len() + usize::from(self.pending.is_some())
    }

    /// The block behind a row, or None for the pending row.
    fn block_at(&self, row: usize) -> Option<usize> {
        match &self.pending {
            Some(p) if row == p.row => None,
            Some(p) if row > p.row => Some(row - 1),
            _ => Some(row),
        }
    }

    pub fn rows(&self) -> Vec<Row> {
        (0..self.row_count()).map(|r| self.row(r)).collect()
    }

    pub fn row(&self, r: usize) -> Row {
        match self.block_at(r) {
            None => Row { kind: Kind::Paragraph, depth: 0, marker: String::new(), source: String::new(), display: String::new() },
            Some(i) => {
                let b = &self.blocks[i];
                Row {
                    kind: b.kind,
                    depth: b.depth,
                    marker: b.marker.clone(),
                    source: self.text[b.start..b.end].to_string(),
                    display: b.display.clone(),
                }
            }
        }
    }

    pub fn source(&self, r: usize) -> String {
        self.row(r).source
    }

    // -- Text changes ------------------------------------------------------

    fn splice(&mut self, at: usize, remove: usize, insert: &str, caret_before: usize, caret_after: usize, typing: bool) {
        let removed = self.text[at..at + remove].to_string();
        self.text.replace_range(at..at + remove, insert);
        let s = Splice { at, removed, inserted: insert.to_string(), caret_before, caret_after, typing };
        self.redo.clear();
        match self.undo.last_mut() {
            // Consecutive typing in one place is one undo step.
            Some(prev)
                if typing
                    && prev.typing
                    && s.removed.is_empty()
                    && prev.at + prev.inserted.len() == at
                    && !insert.contains(char::is_whitespace) =>
            {
                prev.inserted.push_str(insert);
                prev.caret_after = caret_after;
            }
            _ => self.undo.push(s),
        }
        self.reparse();
    }

    fn reparse(&mut self) {
        self.blocks = blocks::parse(&self.text);
    }

    /// Moves focus to the block holding global offset `g`.
    fn focus_global(&mut self, g: usize) {
        self.pending = None;
        self.selection = None;
        let i = self
            .blocks
            .iter()
            .position(|b| g <= b.end || g < b.sep_end)
            .unwrap_or(self.blocks.len().saturating_sub(1));
        self.ensure_row();
        if let Some(b) = self.blocks.get(i).filter(|_| self.pending.is_none()) {
            self.focus = i;
            self.caret = g.clamp(b.start, b.end) - b.start;
        } else {
            self.caret = 0;
        }
        self.anchor = self.caret;
    }

    fn global(&self, row: usize, local: usize) -> usize {
        match self.block_at(row) {
            Some(i) => self.blocks[i].start + local,
            None => self.pending.as_ref().map_or(0, |p| p.at + p.before.len() + local),
        }
    }

    /// The text input of `row` now holds `new` with the caret at `caret`.
    pub fn edited(&mut self, row: usize, new: &str, caret: usize) {
        self.suggest = None;
        match self.block_at(row) {
            None => {
                let Some(p) = self.pending.clone() else { return };
                if new.is_empty() {
                    return;
                }
                let insert = format!("{}{new}{}", p.before, p.after);
                let g = p.at + p.before.len() + caret;
                self.splice(p.at, 0, &insert, p.at, g, false);
                self.focus_global(g);
            }
            Some(i) => {
                let b = self.blocks[i].clone();
                let old = &self.text[b.start..b.end];
                if old == new {
                    return;
                }
                if new.is_empty() {
                    // The block goes with its separator; the row stays as an
                    // empty pending paragraph.
                    let (from, to) = if i + 1 < self.blocks.len() || i == 0 {
                        (b.start, b.sep_end)
                    } else {
                        (self.blocks[i - 1].end, b.end)
                    };
                    self.splice(from, to - from, "", b.start, from, false);
                    let at = if i == 0 { b.start } else { self.blocks[i - 1].end };
                    let (before, after) = if i == 0 {
                        (String::new(), if self.blocks.is_empty() { String::new() } else { "\n\n".into() })
                    } else {
                        ("\n\n".into(), String::new())
                    };
                    self.pending = Some(Pending { at, before, after, row: i });
                    self.focus = i;
                    self.caret = 0;
                    self.anchor = 0;
                    return;
                }
                let (pre, old_mid, new_mid) = diff(old, new);
                let (at, remove) = (b.start + pre, old_mid.len());
                let caret_before = self.caret_global_hint(row);
                self.splice(at, remove, new_mid, caret_before, b.start + caret, true);
                self.focus_global(b.start + caret);
                self.detect_trigger();
            }
        }
    }

    fn caret_global_hint(&self, row: usize) -> usize {
        self.global(row, self.caret)
    }

    // -- Keys ----------------------------------------------------------------

    /// Handles a key in the focused row; false leaves it to the text input.
    pub fn key(&mut self, row: usize, key: Key, mods: Mods, caret: Caret) -> bool {
        self.focus = row;
        self.caret = caret.pos;
        self.anchor = caret.anchor;
        if self.suggest.is_some() && self.suggest_key(key) {
            return true;
        }
        if let Some(sel) = self.selection {
            return self.selection_key(sel, key, mods);
        }
        let src = self.source(row);
        let collapsed = caret.anchor == caret.pos;
        match (key, mods.ctrl, mods.shift) {
            (Key::Char('z' | 'Z'), true, false) => self.undo(),
            (Key::Char('z' | 'Z'), true, true) | (Key::Char('y' | 'Y'), true, _) => self.redo(),
            (Key::Char('a' | 'A'), true, false) => {
                if caret.anchor.min(caret.pos) == 0 && caret.anchor.max(caret.pos) == src.len() {
                    self.selection = Some((0, self.row_count() - 1));
                    true
                } else {
                    false
                }
            }
            (Key::Char('b' | 'B'), true, false) => self.inline(row, Inline::Bold, caret),
            (Key::Char('i' | 'I'), true, false) => self.inline(row, Inline::Italic, caret),
            (Key::Char('x' | 'X'), true, true) => self.inline(row, Inline::Strike, caret),
            (Key::Char('`'), true, false) => self.inline(row, Inline::Code, caret),
            (Key::Char(c @ '0'..='3'), true, false) if mods.alt => self.heading(row, c as usize - '0' as usize),
            (Key::Enter, false, false) => self.enter(row, caret.pos),
            (Key::Backspace, false, _) if collapsed && caret.pos == 0 => self.backspace_start(row),
            (Key::Delete, false, _) if collapsed && caret.pos == src.len() => self.delete_end(row),
            (Key::Up, false, false) if caret.first_line && !src[..caret.pos].contains('\n') => self.move_to(row, -1, true),
            (Key::Down, false, false) if caret.last_line && !src[caret.pos..].contains('\n') => self.move_to(row, 1, false),
            (Key::Left, false, false) if collapsed && caret.pos == 0 => self.move_to(row, -1, true),
            (Key::Right, false, false) if collapsed && caret.pos == src.len() => self.move_to(row, 1, false),
            (Key::Up, false, true) if caret.first_line && row > 0 => {
                self.selection = Some((row, row - 1));
                true
            }
            (Key::Down, false, true) if caret.last_line && row + 1 < self.row_count() => {
                self.selection = Some((row, row + 1));
                true
            }
            _ => false,
        }
    }

    fn move_to(&mut self, row: usize, dir: isize, to_end: bool) -> bool {
        let target = row as isize + dir;
        if target < 0 || target as usize >= self.row_count() {
            return false;
        }
        let had = self.pending.clone();
        self.leave_pending(row);
        let mut target = target as usize;
        if had.is_some() && self.pending.is_none() && dir > 0 {
            target -= 1;
        }
        let target = target.min(self.row_count() - 1);
        self.focus = target;
        self.caret = if to_end { self.source(target).len() } else { 0 };
        self.anchor = self.caret;
        true
    }

    /// Focus leaving an empty pending row drops it.
    fn leave_pending(&mut self, row: usize) {
        if self.pending.as_ref().is_some_and(|p| p.row == row) {
            self.pending = None;
            self.ensure_row();
        }
    }

    pub fn focus_row(&mut self, row: usize, caret: usize) {
        if row != self.focus {
            let p = self.pending.clone();
            self.leave_pending(self.focus);
            let row = match p {
                Some(p) if self.pending.is_none() && row > p.row => row - 1,
                _ => row,
            };
            self.focus = row.min(self.row_count() - 1);
        }
        self.caret = caret;
        self.anchor = caret;
        self.selection = None;
        self.suggest = None;
    }

    fn enter(&mut self, row: usize, caret: usize) -> bool {
        let Some(i) = self.block_at(row) else {
            return true;
        };
        let b = self.blocks[i].clone();
        if b.kind.keeps_enter() {
            return false;
        }
        let src = &self.text[b.start..b.end];
        let prefix = blocks::prefix_len(b.kind, src);
        let caret = if b.kind.is_list() { caret.max(prefix) } else { caret };
        let g = b.start + caret;
        if b.kind.is_list() {
            if src[prefix..].trim().is_empty() && caret >= prefix {
                // Enter on an empty item ends the list: the item becomes an
                // empty paragraph.
                let (from, to) = if i > 0 { (self.blocks[i - 1].end, b.end) } else { (b.start, b.sep_end) };
                self.splice(from, to - from, "", g, from, false);
                self.pending = Some(Pending {
                    at: from,
                    before: if i > 0 { "\n\n".into() } else { String::new() },
                    after: if i > 0 || self.blocks.is_empty() { String::new() } else { "\n\n".into() },
                    row: i,
                });
                self.focus = i;
                self.caret = 0;
                self.anchor = 0;
                return true;
            }
            let insert = format!("\n{}", blocks::next_item_prefix(src));
            let tail = src[caret..].trim_start_matches(' ').len();
            let skip = src.len() - caret - tail;
            let after = g + insert.len();
            self.splice(g, skip, &insert, g, after, false);
            self.focus_global(after);
            return true;
        }
        if b.kind == Kind::Quote || b.kind == Kind::Callout {
            let line_start = src[..caret].rfind('\n').map_or(0, |n| n + 1);
            let line = &src[line_start..];
            let line = &line[..line.find('\n').unwrap_or(line.len())];
            if line.trim() == ">" && line_start > 0 && caret == src.len() {
                // An empty last quote line ends the quote.
                self.splice(b.start + line_start - 1, src.len() - line_start + 1, "", g, b.start + line_start - 1, false);
                self.open_after(i);
                return true;
            }
            let after = g + 3;
            self.splice(g, 0, "\n> ", g, after, false);
            self.focus_global(after);
            return true;
        }
        if caret >= src.len() {
            self.open_after(i);
            return true;
        }
        if caret <= prefix {
            // At the start: an empty paragraph above, focused.
            let (at, before, after) =
                if i == 0 { (b.start, String::new(), "\n\n".to_string()) } else { (self.blocks[i - 1].end, "\n\n".into(), String::new()) };
            self.pending = Some(Pending { at, before, after, row: i });
            self.focus = i;
            self.caret = 0;
            self.anchor = 0;
            return true;
        }
        let rest = src[caret..].trim_start_matches([' ', '\t']).len();
        let skip = src.len() - caret - rest;
        let after = g + 2;
        self.splice(g, skip, "\n\n", g, after, false);
        self.focus_global(after);
        true
    }

    fn open_after(&mut self, i: usize) {
        let at = self.blocks[i].end;
        self.pending = Some(Pending { at, before: "\n\n".into(), after: String::new(), row: i + 1 });
        self.focus = i + 1;
        self.caret = 0;
        self.anchor = 0;
    }

    fn backspace_start(&mut self, row: usize) -> bool {
        let Some(i) = self.block_at(row) else {
            // An empty pending row: drop it and go to the end of the row above.
            if row == 0 {
                return true;
            }
            self.pending = None;
            self.focus = row - 1;
            self.ensure_row();
            self.caret = self.source(self.focus).len();
            self.anchor = self.caret;
            return true;
        };
        let b = self.blocks[i].clone();
        let src = &self.text[b.start..b.end];
        let prefix = blocks::prefix_len(b.kind, src);
        if prefix > 0 {
            // A list marker, heading or quote prefix goes first.
            self.splice(b.start, prefix, "", b.start, b.start, false);
            self.focus_global(b.start);
            return true;
        }
        if i == 0 {
            return true;
        }
        let prev = self.blocks[i - 1].clone();
        if !prev.kind.joinable() || !b.kind.joinable() {
            self.focus = row - 1;
            self.caret = self.source(row - 1).len();
            self.anchor = self.caret;
            return true;
        }
        self.splice(prev.end, b.start - prev.end, "", b.start, prev.end, false);
        self.focus_global(prev.end);
        true
    }

    fn delete_end(&mut self, row: usize) -> bool {
        let Some(i) = self.block_at(row) else { return true };
        let Some(next) = self.blocks.get(i + 1).cloned() else { return true };
        let b = self.blocks[i].clone();
        if !next.kind.joinable() || !b.kind.joinable() {
            return true;
        }
        let prefix = blocks::prefix_len(next.kind, &self.text[next.start..next.end]);
        self.splice(b.end, next.start + prefix - b.end, "", b.end, b.end, false);
        self.focus_global(b.end);
        true
    }

    fn inline(&mut self, row: usize, kind: Inline, caret: Caret) -> bool {
        let Some(i) = self.block_at(row) else { return true };
        let b = self.blocks[i].clone();
        let src = self.text[b.start..b.end].to_string();
        let (from, to) = (caret.anchor.min(caret.pos), caret.anchor.max(caret.pos));
        let (out, a, z) = blocks::toggle_inline(&src, from, to, kind);
        self.replace_block(i, &out, b.start + caret.pos, b.start + z);
        self.anchor = a;
        self.caret = z;
        true
    }

    fn heading(&mut self, row: usize, level: usize) -> bool {
        let Some(i) = self.block_at(row) else { return true };
        let b = self.blocks[i].clone();
        let src = &self.text[b.start..b.end];
        let out = blocks::set_heading(src, level);
        let caret = (self.caret as isize + out.len() as isize - src.len() as isize).max(0) as usize;
        self.replace_block(i, &out, b.start + self.caret, b.start + caret);
        true
    }

    fn replace_block(&mut self, i: usize, new: &str, caret_before: usize, caret_after: usize) {
        let b = self.blocks[i].clone();
        let (pre, old_mid, new_mid) = diff(&self.text[b.start..b.end], new);
        let (old_mid, new_mid) = (old_mid.len(), new_mid.to_string());
        self.splice(b.start + pre, old_mid, &new_mid, caret_before, caret_after, false);
        self.focus_global(caret_after);
    }

    /// Ticks or clears a task's box from the rendered checkbox.
    pub fn toggle_task(&mut self, row: usize) {
        let Some(i) = self.block_at(row) else { return };
        let b = self.blocks[i].clone();
        let Kind::Task(done) = b.kind else { return };
        let src = &self.text[b.start..b.end];
        let Some(p) = blocks::list_prefix(src) else { return };
        let Some(open) = src[..p.end].rfind('[') else { return };
        let at = b.start + open + 1;
        self.splice(at, 1, if done { " " } else { "x" }, at, at, false);
    }

    pub fn open_link(&mut self, url: &str) {
        self.opened.push(url.to_string());
    }

    // -- Undo ------------------------------------------------------------------

    pub fn undo(&mut self) -> bool {
        let Some(s) = self.undo.pop() else { return true };
        self.text.replace_range(s.at..s.at + s.inserted.len(), &s.removed);
        self.reparse();
        self.focus_global(s.caret_before);
        self.redo.push(s);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(s) = self.redo.pop() else { return true };
        self.text.replace_range(s.at..s.at + s.removed.len(), &s.inserted);
        self.reparse();
        self.focus_global(s.caret_after);
        self.undo.push(s);
        true
    }

    // -- Block selection -----------------------------------------------------

    pub fn selected_rows(&self) -> Option<(usize, usize)> {
        self.selection.map(|(a, h)| (a.min(h), a.max(h)))
    }

    fn selected_blocks(&self) -> Option<(usize, usize)> {
        let (a, z) = self.selected_rows()?;
        let blocks: Vec<usize> = (a..=z).filter_map(|r| self.block_at(r)).collect();
        Some((*blocks.first()?, *blocks.last()?))
    }

    fn selection_key(&mut self, (anchor, head): (usize, usize), key: Key, mods: Mods) -> bool {
        match (key, mods.ctrl, mods.shift) {
            (Key::Up, false, true) => {
                self.selection = Some((anchor, head.saturating_sub(1)));
                true
            }
            (Key::Down, false, true) => {
                self.selection = Some((anchor, (head + 1).min(self.row_count() - 1)));
                true
            }
            (Key::Char('c' | 'C'), true, _) => {
                self.copy_selection();
                true
            }
            (Key::Char('x' | 'X'), true, false) => {
                self.copy_selection();
                self.delete_selection();
                true
            }
            (Key::Backspace | Key::Delete, _, _) => {
                self.delete_selection();
                true
            }
            (Key::Char('a' | 'A'), true, false) => {
                self.selection = Some((0, self.row_count() - 1));
                true
            }
            (Key::Escape, _, _) => {
                self.selection = None;
                true
            }
            _ => {
                self.selection = None;
                false
            }
        }
    }

    fn copy_selection(&mut self) {
        if let Some((a, z)) = self.selected_blocks() {
            self.clipboard = self.text[self.blocks[a].start..self.blocks[z].end].to_string();
        }
    }

    fn delete_selection(&mut self) {
        let Some((a, z)) = self.selected_blocks() else {
            self.selection = None;
            return;
        };
        let (from, to) = if z + 1 < self.blocks.len() {
            (self.blocks[a].start, self.blocks[z + 1].start)
        } else if a > 0 {
            (self.blocks[a - 1].end, self.blocks[z].end)
        } else {
            (self.blocks[a].start, self.blocks[z].end)
        };
        self.pending = None;
        self.splice(from, to - from, "", self.blocks[a].start, from, false);
        self.focus_global(from);
    }

    // -- Suggestions -----------------------------------------------------------

    /// Opens the list when the text before the caret ends in `[[query` or
    /// `@query` at a word start.
    fn detect_trigger(&mut self) {
        self.suggest = None;
        let Some(i) = self.block_at(self.focus) else { return };
        if self.blocks[i].kind.is_raw() {
            return;
        }
        let src = self.source(self.focus);
        let before = &src[..self.caret.min(src.len())];
        let line = &before[before.rfind('\n').map_or(0, |n| n + 1)..];
        let line_start = before.len() - line.len();
        if let Some(open) = line.rfind("[[") {
            let query = &line[open + 2..];
            if !query.contains(']') && !query.contains('|') {
                self.open_suggest(Trigger::Wiki, line_start + open, query);
                return;
            }
        }
        if let Some(at) = line.rfind('@') {
            let query = &line[at + 1..];
            let word_start = at == 0 || line[..at].ends_with([' ', '\t', '(']);
            if word_start && query.chars().all(|c| c.is_alphanumeric() || c == ' ') && query.len() <= 24 && !query.ends_with("  ") {
                self.open_suggest(Trigger::Mention, line_start + at, query);
            }
        }
    }

    fn open_suggest(&mut self, trigger: Trigger, from: usize, query: &str) {
        let q = query.to_lowercase();
        let items: Vec<String> = match trigger {
            Trigger::Wiki => PAGES.iter().filter(|p| p.to_lowercase().contains(&q)).map(|p| p.to_string()).collect(),
            Trigger::Mention => PEOPLE.iter().filter(|p| p.0.to_lowercase().contains(&q)).map(|p| p.0.to_string()).collect(),
        };
        if items.is_empty() {
            return;
        }
        self.suggest = Some(Suggest { trigger, from, query: query.to_string(), items, index: 0 });
    }

    fn suggest_key(&mut self, key: Key) -> bool {
        let Some(s) = self.suggest.as_mut() else { return false };
        match key {
            Key::Up => s.index = s.index.checked_sub(1).unwrap_or(s.items.len() - 1),
            Key::Down => s.index = (s.index + 1) % s.items.len(),
            Key::Enter | Key::Tab => {
                let idx = s.index;
                self.accept_suggestion(idx);
            }
            Key::Escape => self.suggest = None,
            _ => return false,
        }
        true
    }

    pub fn accept_suggestion(&mut self, idx: usize) {
        let Some(s) = self.suggest.take() else { return };
        let Some(i) = self.block_at(self.focus) else { return };
        let item = &s.items[idx];
        let insert = match s.trigger {
            Trigger::Wiki => format!("[[{item}]] "),
            Trigger::Mention => {
                let id = PEOPLE.iter().find(|p| p.0 == item).map_or("", |p| p.1);
                format!("[{item}](aquamarine:people/{id}) ")
            }
        };
        let b = self.blocks[i].clone();
        let mut src = self.text[b.start..b.end].to_string();
        // A `]]` the person already typed after the query is replaced too.
        let mut to = self.caret;
        if s.trigger == Trigger::Wiki && src[to..].starts_with("]]") {
            to += 2;
        }
        src.replace_range(s.from..to, &insert);
        let caret = b.start + s.from + insert.len();
        self.replace_block(i, &src, b.start + self.caret, caret);
    }
}

/// Common prefix length and the differing middles of `a` and `b`, on char
/// boundaries.
fn diff<'a, 'b>(a: &'a str, b: &'b str) -> (usize, &'a str, &'b str) {
    let pre = a.char_indices().zip(b.chars()).take_while(|((_, x), y)| x == y).last().map_or(0, |((i, x), _)| i + x.len_utf8());
    let (ra, rb) = (&a[pre..], &b[pre..]);
    let suf = ra.chars().rev().zip(rb.chars().rev()).take_while(|(x, y)| x == y).map(|(x, _)| x.len_utf8()).sum::<usize>();
    let suf = suf.min(ra.len()).min(rb.len());
    (pre, &ra[..ra.len() - suf], &rb[..rb.len() - suf])
}
