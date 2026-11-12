//! Undo history. The app creates it and keeps it, so it can outlive an
//! editor view, be cleared when a note is synced, or be shared with the
//! code that applies edits to aquamarine-core; the editor records into it
//! and reads from it on undo and redo.

use std::ops::Range;

/// One replacement in the Markdown source: `range` (byte offsets into the
/// source before the edit) becomes `replacement`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Edit {
    pub range: Range<usize>,
    pub replacement: String,
}

/// How an edit was made, which decides what an undo step takes back.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EditKind {
    /// Typed text. Consecutive typing on one line undoes as one step.
    Typing,
    /// Backspace or Delete over single characters, which group the same way.
    Deleting,
    /// Anything else: paste, Enter, cut, a toggled checkbox. Always its own step.
    Other,
}

#[derive(Clone, Debug)]
struct Change {
    at: usize,
    removed: String,
    inserted: String,
}

#[derive(Clone, Debug)]
struct Entry {
    kind: EditKind,
    changes: Vec<Change>,
    before: (usize, usize),
    after: (usize, usize),
}

/// The edits to apply for one undo or redo step, in order, and the
/// selection (anchor, focus) to restore after them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    pub edits: Vec<Edit>,
    pub selection: (usize, usize),
}

#[derive(Debug)]
pub struct History {
    undo: Vec<Entry>,
    redo: Vec<Entry>,
    sealed: bool,
    limit: usize,
}

impl Default for History {
    fn default() -> History {
        History::new()
    }
}

impl History {
    pub fn new() -> History {
        History {
            undo: Vec::new(),
            redo: Vec::new(),
            sealed: true,
            limit: 1000,
        }
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    pub fn clear(&mut self) {
        self.undo.clear();
        self.redo.clear();
        self.sealed = true;
    }

    /// Ends the current typing or deleting run, so the next edit starts a
    /// new undo step. The editor seals on caret movement and clicks.
    pub fn seal(&mut self) {
        self.sealed = true;
    }

    /// Records that `removed` at `at` was replaced with `inserted`, with the
    /// selection before and after.
    pub fn record(
        &mut self,
        kind: EditKind,
        at: usize,
        removed: &str,
        inserted: &str,
        before: (usize, usize),
        after: (usize, usize),
    ) {
        self.redo.clear();
        let change = Change {
            at,
            removed: removed.to_string(),
            inserted: inserted.to_string(),
        };
        if let Some(last) = self
            .undo
            .last_mut()
            .filter(|e| !self.sealed && e.kind == kind)
        {
            let prev = last.changes.last().expect("entries hold a change");
            let joins = match kind {
                EditKind::Typing => {
                    change.removed.is_empty() && change.at == prev.at + prev.inserted.len()
                }
                EditKind::Deleting => {
                    change.inserted.is_empty()
                        && (change.at + change.removed.len() == prev.at || change.at == prev.at)
                }
                EditKind::Other => false,
            };
            if joins {
                last.changes.push(change);
                last.after = after;
                return;
            }
        }
        self.undo.push(Entry {
            kind,
            changes: vec![change],
            before,
            after,
        });
        if self.undo.len() > self.limit {
            self.undo.remove(0);
        }
        self.sealed = kind == EditKind::Other;
    }

    /// Takes the last step back.
    pub fn undo(&mut self) -> Option<Step> {
        let entry = self.undo.pop()?;
        let edits = entry
            .changes
            .iter()
            .rev()
            .map(|c| Edit {
                range: c.at..c.at + c.inserted.len(),
                replacement: c.removed.clone(),
            })
            .collect();
        let step = Step {
            edits,
            selection: entry.before,
        };
        self.redo.push(entry);
        self.sealed = true;
        Some(step)
    }

    /// Applies the last undone step again.
    pub fn redo(&mut self) -> Option<Step> {
        let entry = self.redo.pop()?;
        let edits = entry
            .changes
            .iter()
            .map(|c| Edit {
                range: c.at..c.at + c.removed.len(),
                replacement: c.inserted.clone(),
            })
            .collect();
        let step = Step {
            edits,
            selection: entry.after,
        };
        self.undo.push(entry);
        self.sealed = true;
        Some(step)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply(source: &mut String, step: &Step) {
        for e in &step.edits {
            source.replace_range(e.range.clone(), &e.replacement);
        }
    }

    #[test]
    fn typing_coalesces_until_sealed() {
        let mut h = History::new();
        let mut s = String::new();
        for (i, c) in ["a", "b", "c"].iter().enumerate() {
            s.insert_str(i, c);
            h.record(EditKind::Typing, i, "", c, (i, i), (i + 1, i + 1));
        }
        h.seal();
        s.insert(3, 'd');
        h.record(EditKind::Typing, 3, "", "d", (3, 3), (4, 4));

        let step = h.undo().unwrap();
        apply(&mut s, &step);
        assert_eq!(s, "abc");
        let step = h.undo().unwrap();
        apply(&mut s, &step);
        assert_eq!(s, "");
        assert_eq!(step.selection, (0, 0));
        assert!(h.undo().is_none());

        let step = h.redo().unwrap();
        apply(&mut s, &step);
        assert_eq!(s, "abc");
        assert_eq!(step.selection, (3, 3));
    }

    #[test]
    fn backspaces_coalesce_and_other_edits_do_not() {
        let mut h = History::new();
        let mut s = String::from("hello");
        for at in [4, 3] {
            let removed = s[at..at + 1].to_string();
            s.replace_range(at..at + 1, "");
            h.record(
                EditKind::Deleting,
                at,
                &removed,
                "",
                (at + 1, at + 1),
                (at, at),
            );
        }
        s.insert(3, '\n');
        h.record(EditKind::Other, 3, "", "\n", (3, 3), (4, 4));
        apply(&mut s, &h.undo().unwrap());
        assert_eq!(s, "hel");
        apply(&mut s, &h.undo().unwrap());
        assert_eq!(s, "hello");
    }

    #[test]
    fn a_new_edit_drops_the_redo_steps() {
        let mut h = History::new();
        h.record(EditKind::Other, 0, "", "a", (0, 0), (1, 1));
        h.undo();
        assert!(h.can_redo());
        h.record(EditKind::Other, 0, "", "b", (0, 0), (1, 1));
        assert!(!h.can_redo());
    }
}
