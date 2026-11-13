//! Editing in normal mode, where Markdown syntax is hidden. Deleting text
//! takes the markers of a span along only when all of its text goes. Typed
//! text takes the style of the text before the caret, or at the start of a
//! line the style of the text after it, and never extends a link.
//! Formatting actions add and remove markers around the selection, or
//! choose the style of the next typed text.

use std::ops::Range;

use super::super::doc::{Mark, Seg};
use super::super::history::EditKind;
use super::super::style::flag;
use super::NoteEditor;

/// Styles whose closing marker has to follow text directly: whitespace
/// typed at their end goes after the marker.
const TIGHT: u8 = flag::STRONG | flag::EMPHASIS | flag::STRIKE | flag::HIGHLIGHT;

/// The marker a formatting action writes for `kind`.
pub(super) fn marker(kind: u8) -> &'static str {
    match kind {
        flag::STRONG => "**",
        flag::EMPHASIS => "*",
        flag::STRIKE => "~~",
        flag::CODE => "`",
        _ => "==",
    }
}

fn blank(text: &str) -> bool {
    text.chars().all(char::is_whitespace)
}

/// The style the next typed text takes, chosen at caret `at`.
#[derive(Clone, Debug, Default)]
pub(super) struct Pending {
    pub at: usize,
    /// A style flag, and whether to turn it on or off.
    toggles: Vec<(u8, bool)>,
    /// Whitespace typed at the end of a span went after its closing
    /// markers, which sit at `.0..1`; the whitespace runs from `.1` to the
    /// caret. Text typed next goes back inside the span.
    rejoin: Option<(usize, usize)>,
}

impl NoteEditor {
    fn marks_near(&self, r: &Range<usize>) -> Vec<Mark> {
        self.doc.marks(self.doc.paras_in(r))
    }

    fn shown(&self, r: Range<usize>) -> impl Iterator<Item = usize> + '_ {
        r.filter(|&b| self.doc.src.is_char_boundary(b) && !self.doc.hides(b))
    }

    /// What deleting `r` removes, as one replacement: the range it covers,
    /// the bytes it keeps, and where in those the deleted text was. A span
    /// whose text is all deleted goes with its markers; other spans keep
    /// theirs. With `keep`, a span that holds all the deleted text also
    /// keeps its markers, for text typed over a selection.
    fn removal(&self, r: Range<usize>, keep: bool) -> (Range<usize>, String, usize) {
        let marks = self.marks_near(&r);
        let shown: Vec<usize> = self.shown(r.clone()).collect();
        let encloses = |m: &Mark| keep && shown.iter().all(|b| m.inner().contains(b));
        let mut emptied = vec![false; marks.len()];
        let mut r = r;
        loop {
            let mut grew = false;
            for (k, m) in marks.iter().enumerate() {
                let o = m.outer();
                if m.kind == 0 {
                    // A comment goes only when the deletion spans all of it.
                    emptied[k] = r.start <= o.start && o.end <= r.end;
                    continue;
                }
                if emptied[k] || encloses(m) || o.start >= r.end || r.start >= o.end {
                    continue;
                }
                let mut text = self.shown(m.inner()).peekable();
                if text.peek().is_none() || !text.all(|b| r.contains(&b)) {
                    continue;
                }
                emptied[k] = true;
                r = r.start.min(o.start)..r.end.max(o.end);
                grew = true;
            }
            if !grew {
                break;
            }
        }
        let kept_marker = |b: usize| {
            marks
                .iter()
                .zip(&emptied)
                .any(|(m, gone)| !gone && m.is_marker(b))
        };
        let mut kept = String::new();
        let mut split = None;
        for (i, c) in self.doc.src[r.clone()].char_indices() {
            if kept_marker(r.start + i) {
                kept.push(c);
            } else if split.is_none() {
                split = Some(kept.len());
            }
        }
        let split = split.unwrap_or(kept.len());
        (r, kept, split)
    }

    /// Replaces `r` with `text` in normal mode; see [`Self::removal`].
    pub(super) fn replace_shown(&mut self, r: Range<usize>, text: &str, kind: EditKind) {
        let (range, mut kept, split) = self.removal(r, !text.is_empty());
        if text.is_empty() && kept == self.doc.src[range.clone()] {
            let at = self.focus.min(range.end);
            (self.anchor, self.focus) = (at, at);
            return;
        }
        kept.insert_str(split, text);
        let caret = range.start + split + text.len();
        self.splice(range, &kept, Some(kind), (caret, caret));
    }

    /// Deletes the character or item before the caret in normal mode.
    pub(super) fn backspace_shown(&mut self) {
        let caret = self.focus;
        let i = self.doc.para_of(caret);
        let p = &self.doc.paras[i];
        let mut rel = caret - p.start;
        while let Some(run) = p.hidden_at(rel).filter(|h| h.end == rel && h.start < rel) {
            rel = run.start;
        }
        if rel == 0 {
            if let super::Block::Heading(level) = p.block {
                let start = p.start;
                let len = usize::from(level) + 1;
                self.splice(
                    start..start + len,
                    "",
                    Some(EditKind::Other),
                    (start, start),
                );
            } else if i > 0 {
                let at = p.start - 1;
                self.splice(at..at + 1, "", Some(EditKind::Deleting), (at, at));
            }
            return;
        }
        if let Some(item) = p.item_ending_at(rel) {
            let r = p.start + item.start..p.start + item.end;
            self.splice(r.clone(), "", Some(EditKind::Other), (r.start, r.start));
            return;
        }
        let line = self.doc.line(i);
        let emoji = crate::text::emoji_before(line, rel);
        let len = if emoji > 0 {
            emoji
        } else {
            line[..rel].chars().next_back().map_or(1, char::len_utf8)
        };
        let to = p.start + rel;
        let from = to - len;

        // Deleting the last character before a span's closing marker must
        // not leave whitespace inside the span, so it moves out.
        let marks = self.marks_near(&(from..to));
        let space = self.doc.src[..from].len() - self.doc.src[..from].trim_end().len();
        if space > 0
            && let Some(m) = marks.iter().find(|m| {
                m.kind & TIGHT != 0 && m.close.start == to && m.inner().start + space < from
            })
        {
            let ws = from - space;
            let close = self.doc.src[m.close.clone()].to_string();
            let spaces = self.doc.src[ws..from].to_string();
            let caret = ws + close.len() + spaces.len();
            let replacement = format!("{close}{spaces}");
            self.splice(
                ws..m.close.end,
                &replacement,
                Some(EditKind::Other),
                (caret, caret),
            );
            self.pending = Some(Pending {
                at: caret,
                toggles: Vec::new(),
                rejoin: Some((ws, ws + close.len())),
            });
            return;
        }
        self.replace_shown(from..to, "", EditKind::Deleting);
    }

    /// Deletes the character or item after the caret in normal mode.
    pub(super) fn delete_shown(&mut self) {
        let caret = self.focus;
        let i = self.doc.para_of(caret);
        let p = &self.doc.paras[i];
        let mut rel = caret - p.start;
        while let Some(run) = p.hidden_at(rel).filter(|h| h.start == rel && h.end > rel) {
            rel = run.end;
        }
        if rel >= p.len {
            if i + 1 < self.doc.paras.len() {
                let at = p.end();
                self.splice(at..at + 1, "", Some(EditKind::Deleting), (caret, caret));
            }
            return;
        }
        if let Some(item) = p.item_starting_at(rel) {
            let r = p.start + item.start..p.start + item.end;
            self.splice(r, "", Some(EditKind::Other), (caret, caret));
            return;
        }
        let from = p.start + rel;
        let to = p.start + crate::text::step(self.doc.line(i), rel, true);
        let (range, kept, split) = self.removal(from..to, false);
        let at = caret.min(range.start + split);
        self.splice(range, &kept, Some(EditKind::Deleting), (at, at));
    }

    /// Where text with a line break goes so it does not split a span, and
    /// the markers that close the spans before it and open them after.
    fn break_out(&self, c: usize) -> (usize, String, String) {
        let src = &self.doc.src;
        let mut marks: Vec<Mark> = self
            .marks_near(&(c..c))
            .into_iter()
            .filter(|m| m.kind != 0 && m.inner().start <= c && c <= m.inner().end)
            .collect();
        marks.sort_by_key(|m| m.inner().len());
        let (mut pos, mut before, mut after) = (c, String::new(), String::new());
        for m in &marks {
            if pos == m.inner().end {
                pos = m.close.end;
            } else if pos == m.inner().start {
                pos = m.open.start;
            } else if m.inner().contains(&pos) {
                before.push_str(&src[m.close.clone()]);
                after.insert_str(0, &src[m.open.clone()]);
            }
        }
        (pos, before, after)
    }

    /// The innermost span of `kind` that typing at `c` would extend.
    fn active(&self, kind: u8, c: usize) -> Option<Mark> {
        self.marks_near(&(c..c))
            .into_iter()
            .filter(|m| m.kind == kind && m.inner().start <= c && c <= m.inner().end)
            .min_by_key(|m| m.inner().len())
    }

    /// The end of the closing markers that start at `c`.
    fn closes_from(&self, c: usize) -> usize {
        let marks = self.marks_near(&(c..c));
        let mut pos = c;
        while let Some(m) = marks
            .iter()
            .find(|m| m.kind & TIGHT != 0 && !m.close.is_empty() && m.close.start == pos)
        {
            pos = m.close.end;
        }
        pos
    }

    /// Inserts `text` at the caret in normal mode.
    pub(super) fn insert_shown(&mut self, text: &str, kind: EditKind) {
        let c = self.focus;
        let pending = self.pending.take().filter(|p| p.at == c);
        let src = &self.doc.src;

        let (range, replacement, caret, next) = if text.contains('\n') {
            let (pos, before, after) = self.break_out(c);
            let caret = pos + before.len() + text.len();
            (pos..pos, format!("{before}{text}{after}"), caret, None)
        } else if let Some(Pending {
            rejoin: Some((close, space)),
            ..
        }) = pending
        {
            if blank(text) {
                let next = Pending {
                    at: c + text.len(),
                    toggles: Vec::new(),
                    rejoin: Some((close, space)),
                };
                (c..c, text.to_string(), c + text.len(), Some(next))
            } else {
                let replacement = format!("{}{text}{}", &src[space..c], &src[close..space]);
                let caret = close + (c - space) + text.len();
                (close..c, replacement, caret, None)
            }
        } else if let Some(p) = pending.filter(|p| !p.toggles.is_empty()) {
            if blank(text) {
                let next = Pending {
                    at: c + text.len(),
                    ..p
                };
                (c..c, text.to_string(), c + text.len(), Some(next))
            } else {
                let (mut pos, mut before, mut after) = (c, String::new(), String::new());
                for &(kind, on) in &p.toggles {
                    if on {
                        before.push_str(marker(kind));
                        after.insert_str(0, marker(kind));
                    } else if let Some(m) = self.active(kind, c) {
                        if c == m.inner().end && pos == c {
                            pos = m.close.end;
                        } else if c == m.inner().start && pos == c {
                            pos = m.open.start;
                        } else {
                            before.insert_str(0, &src[m.close.clone()]);
                            after.push_str(&src[m.open.clone()]);
                        }
                    }
                }
                let caret = pos + before.len() + text.len();
                (pos..pos, format!("{before}{text}{after}"), caret, None)
            }
        } else if blank(text) && self.closes_from(c) > c {
            let pos = self.closes_from(c);
            let next = Pending {
                at: pos + text.len(),
                toggles: Vec::new(),
                rejoin: Some((c, pos)),
            };
            (pos..pos, text.to_string(), pos + text.len(), Some(next))
        } else {
            (c..c, text.to_string(), c + text.len(), None)
        };
        let kind = if range.is_empty() {
            kind
        } else {
            EditKind::Other
        };
        self.splice(range, &replacement, Some(kind), (caret, caret));
        // Typing the last character of a closing marker hides it; the caret
        // stays after it, so the next character is outside the span.
        if self.focus < caret && self.shown(self.focus..caret).next().is_none() {
            (self.anchor, self.focus) = (caret, caret);
        }
        self.pending = next;
    }

    /// Bold, italic and the other formatting actions in normal mode.
    pub(super) fn format(&mut self, kind: u8) {
        let r = self.selection();
        if r.is_empty() {
            let c = self.focus;
            let mut p = self
                .pending
                .take()
                .filter(|p| p.at == c)
                .unwrap_or(Pending {
                    at: c,
                    ..Pending::default()
                });
            p.rejoin = None;
            if let Some(i) = p.toggles.iter().position(|t| t.0 == kind) {
                p.toggles.remove(i);
            } else {
                p.toggles.push((kind, self.active(kind, c).is_none()));
            }
            self.pending = Some(p);
            return;
        }
        let paras = self.doc.paras_in(&r);
        if paras.start() == paras.end() {
            self.format_part(kind, r, Some(EditKind::Other), None);
            return;
        }
        // Each paragraph is styled on its own, all on or all off, as one
        // undo step.
        let parts: Vec<Range<usize>> = paras
            .clone()
            .map(|i| {
                let p = &self.doc.paras[i];
                r.start.max(p.start)..r.end.min(p.end())
            })
            .collect();
        let on = !parts.iter().all(|part| {
            self.visible(part.clone())
                .is_none_or(|v| self.styled(kind, &v).is_some())
        });
        let before = (self.anchor, self.focus);
        let span = self.doc.paras[*paras.start()].start..self.doc.paras[*paras.end()].end();
        let removed = self.doc.src[span.clone()].to_string();
        let len = self.doc.src.len();
        let mut sel: Option<(usize, usize)> = None;
        let mut changed = false;
        // Last paragraph first, so the offsets of the ones before stay put.
        for part in parts.into_iter().rev() {
            let before = self.doc.src.len();
            let did = self.format_part(kind, part.clone(), None, Some(on));
            let after = self.doc.src.len();
            changed |= did;
            let (ps, pe) = if did {
                let s = self.selection();
                (s.start, s.end)
            } else {
                (part.start, part.end)
            };
            match &mut sel {
                None => sel = Some((ps, pe)),
                Some(s) => {
                    s.0 = ps;
                    s.1 = s.1 + after - before;
                }
            }
        }
        let (Some((start, end)), true) = (sel, changed) else {
            return;
        };
        self.set_selection(start, end);
        let span_end = span.end + self.doc.src.len() - len;
        let inserted = self.doc.src[span.start..span_end].to_string();
        self.history.borrow_mut().record(
            EditKind::Other,
            span.start,
            &removed,
            &inserted,
            before,
            (self.anchor, self.focus),
        );
    }

    /// The shown text of `r` without the white space at its ends or a list
    /// bullet.
    fn visible(&self, r: Range<usize>) -> Option<Range<usize>> {
        let p = &self.doc.paras[self.doc.para_of(r.start)];
        let r = r.start.max(p.start + p.lead)..r.end;
        let shown: Vec<usize> = self.shown(r).collect();
        let (&first, &last) = (shown.first()?, shown.last()?);
        let src = &self.doc.src;
        let last = last + src[last..].chars().next().map_or(1, char::len_utf8);
        let text = &src[first..last];
        let vs = first + (text.len() - text.trim_start().len());
        let ve = last - (text.len() - text.trim_end().len());
        (vs < ve).then_some(vs..ve)
    }

    /// The innermost span of `kind` holding all of `v`.
    fn styled(&self, kind: u8, v: &Range<usize>) -> Option<Mark> {
        self.marks_near(v)
            .into_iter()
            .filter(|m| m.kind == kind && m.inner().start <= v.start && v.end <= m.inner().end)
            .min_by_key(|m| m.inner().len())
    }

    /// Toggles `kind` on the text of `r`, inside one paragraph. `want` skips
    /// the change when the text already has that state. Returns whether the
    /// source changed.
    fn format_part(
        &mut self,
        kind: u8,
        r: Range<usize>,
        record: Option<EditKind>,
        want: Option<bool>,
    ) -> bool {
        let Some(v) = self.visible(r) else {
            return false;
        };
        let (vs, ve) = (v.start, v.end);
        let inside = self.styled(kind, &v);
        if want == Some(inside.is_some()) {
            return false;
        }
        let marks = self.marks_near(&v);
        let src = &self.doc.src;
        if let Some(m) = inside {
            let (open, close) = (&src[m.open.clone()], &src[m.close.clone()]);
            let wrap = |s: &str| {
                let t = s.trim();
                if t.is_empty() {
                    return s.to_string();
                }
                let lead = &s[..s.len() - s.trim_start().len()];
                let trail = &s[s.trim_end().len()..];
                format!("{lead}{open}{t}{close}{trail}")
            };
            let before = wrap(&src[m.inner().start..vs]);
            let after = wrap(&src[ve..m.inner().end]);
            let mid = &src[vs..ve];
            let start = m.open.start + before.len();
            let sel = (start, start + mid.len());
            let replacement = format!("{before}{mid}{after}");
            self.splice(m.outer(), &replacement, record, sel);
            return true;
        }
        let mut hull = vs..ve;
        let mut merged = Vec::new();
        for m in marks.iter().filter(|m| m.kind == kind) {
            let o = m.outer();
            if o.start < hull.end && hull.start < o.end {
                hull = hull.start.min(o.start)..hull.end.max(o.end);
                merged.push(m);
            }
        }
        let body: String = src[hull.clone()]
            .char_indices()
            .filter(|(i, _)| !merged.iter().any(|m| m.is_marker(hull.start + i)))
            .map(|(_, c)| c)
            .collect();
        let mk = marker(kind);
        let start = hull.start + mk.len();
        let sel = (start, start + body.len());
        let replacement = format!("{mk}{body}{mk}");
        self.splice(hull, &replacement, record, sel);
        true
    }

    /// The selection as Markdown: the selected text with the markers of the
    /// spans it shows text from, so copying bold text copies it bold.
    pub(super) fn copy_text(&self) -> String {
        let r = self.selection();
        let src = &self.doc.src;
        let marks = self.marks_near(&r);
        let shows = |m: &Mark| {
            let i = m.inner();
            self.shown(i.start.max(r.start)..i.end.min(r.end))
                .next()
                .is_some()
        };
        let mut opens: Vec<&Mark> = marks
            .iter()
            .filter(|m| m.kind != 0 && m.open.start < r.start && shows(m))
            .collect();
        opens.sort_by_key(|m| m.open.start);
        let mut closes: Vec<&Mark> = marks
            .iter()
            .filter(|m| m.kind != 0 && m.close.end > r.end && shows(m))
            .collect();
        closes.sort_by_key(|m| m.close.start);
        let mut out: String = opens.iter().map(|m| &src[m.open.clone()]).collect();
        for (i, c) in src[r.clone()].char_indices() {
            let b = r.start + i;
            let stray = marks
                .iter()
                .any(|m| m.kind != 0 && m.is_marker(b) && !shows(m));
            if !stray {
                out.push(c);
            }
        }
        out.extend(closes.iter().map(|m| &src[m.close.clone()]));
        out
    }

    /// The text a screen reader reads: what is shown, with each item's
    /// label. Each piece maps a source range to its place in that text.
    fn spoken(&self) -> (String, Vec<Piece>) {
        let mut text = String::new();
        let mut pieces = Vec::new();
        for (i, p) in self.doc.paras.iter().enumerate() {
            if i > 0 {
                pieces.push(Piece {
                    src: p.start - 1..p.start,
                    at: text.len(),
                    len: 1,
                    text: true,
                });
                text.push('\n');
            }
            pieces.push(Piece {
                src: p.start..p.start,
                at: text.len(),
                len: 0,
                text: true,
            });
            if let (Some(image), Some(_)) = (&p.image, self.layouts[i].image) {
                // Read by its alt text, or else its file name.
                let name = if image.alt.trim().is_empty() {
                    image.src.rsplit('/').next().unwrap_or_default()
                } else {
                    image.alt.as_str()
                };
                pieces.push(Piece {
                    src: p.start..p.end(),
                    at: text.len(),
                    len: name.len(),
                    text: false,
                });
                text.push_str(name);
                continue;
            }
            for seg in &p.segs {
                let (src, words, is_text) = match seg {
                    Seg::Text { src, .. } => (
                        src,
                        &self.doc.src[p.start + src.start..p.start + src.end],
                        true,
                    ),
                    Seg::Hidden { src, .. } => (src, "", false),
                    Seg::Item {
                        src, kind, label, ..
                    } => (
                        src,
                        match kind {
                            super::ItemKind::Reference => label.as_str(),
                            super::ItemKind::Task { checked: true } => "\u{2611} ",
                            super::ItemKind::Task { checked: false } => "\u{2610} ",
                        },
                        false,
                    ),
                };
                pieces.push(Piece {
                    src: p.start + src.start..p.start + src.end,
                    at: text.len(),
                    len: words.len(),
                    text: is_text,
                });
                text.push_str(words);
            }
        }
        (text, pieces)
    }

    /// The text a screen reader reads, with the selection's anchor and
    /// focus as byte offsets into it.
    pub fn accessible_text(&self) -> (String, usize, usize) {
        if self.doc.source {
            return (self.doc.src.clone(), self.anchor, self.focus);
        }
        let (text, pieces) = self.spoken();
        let map = |off: usize| {
            pieces
                .iter()
                .find(|p| p.src.start <= off && off <= p.src.end)
                .map_or(text.len(), |p| {
                    if p.text {
                        p.at + off - p.src.start
                    } else if off == p.src.end && off > p.src.start {
                        p.at + p.len
                    } else {
                        p.at
                    }
                })
        };
        let (a, f) = (map(self.anchor), map(self.focus));
        (text, a, f)
    }

    /// Selects from `anchor` to `focus`, byte offsets into
    /// [`Self::accessible_text`], as a screen reader asks.
    pub fn select_accessible(&mut self, anchor: usize, focus: usize) {
        if self.doc.source {
            self.set_selection(anchor, focus);
            return;
        }
        let (_, pieces) = self.spoken();
        let map = |at: usize| {
            pieces
                .iter()
                .filter(|p| p.text || p.len > 0)
                .find(|p| p.at <= at && at <= p.at + p.len)
                .map_or(self.doc.src.len(), |p| {
                    if p.text {
                        p.src.start + at - p.at
                    } else if at == p.at {
                        p.src.start
                    } else {
                        p.src.end
                    }
                })
        };
        self.set_selection(map(anchor), map(focus));
    }
}

struct Piece {
    src: Range<usize>,
    at: usize,
    len: usize,
    /// Text shown as written, so offsets inside it map one to one.
    text: bool,
}
