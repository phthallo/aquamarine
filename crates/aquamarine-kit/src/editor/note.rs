//! `NoteEditor`: the Markdown source, its paragraph layouts, the caret and
//! selection as source byte offsets, and every edit and caret movement.
//! Nothing here needs a Slint window; `view` connects it to one.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ops::Range;
use std::rc::Rc;

use parley::{Affinity, Cursor, FontContext, LayoutContext, Selection};
use unicode_bidi::Direction;
use unicode_segmentation::UnicodeSegmentation;

use super::doc::{Doc, ItemKind, Seg, Splice, list_prefix};
use super::history::{Edit, EditKind, History};
use super::layout::{self, ParaLayout, Run, Shaper};
use super::style::{Block, EditorFonts, TextStyle, brush, flag};

mod hidden;

type EditListener = Box<dyn FnMut(&Edit)>;
type LinkListener = Box<dyn FnMut(&str)>;
use crate::shortcuts::{Key, KeyEvent, Os};
use crate::text;

/// The undo history an app gives its editors; see [`History`].
pub type SharedHistory = Rc<RefCell<History>>;

/// A rectangle in content coordinates: x from the editor's left edge, y
/// from the top of the note.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// An inline item to draw over the box the layout reserved for it.
#[derive(Clone, Debug, PartialEq)]
pub struct ItemView {
    pub rect: Rect,
    pub kind: ItemKind,
    pub label: String,
    /// Source offset where the item's Markdown starts.
    pub at: usize,
    /// A pill label's top inside the pill, and its style.
    pub text_y: f32,
    pub text_style: TextStyle,
}

/// Where an image the note shows is, as the app reported it with
/// [`NoteEditor::set_image_status`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ImageStatus {
    Loading,
    /// Loaded, with its size in pixels.
    Ready {
        width: f32,
        height: f32,
    },
    Failed,
}

/// An image line drawn as its image, or as a placeholder with its alt text
/// while the image is loading or failed to load.
#[derive(Clone, Debug, PartialEq)]
pub struct ImageView {
    pub rect: Rect,
    pub src: String,
    pub alt: String,
    pub status: ImageStatus,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motion {
    /// Visual left and right: in a right-to-left paragraph Left moves forward.
    Left,
    Right,
    WordLeft,
    WordRight,
    Up,
    Down,
    LineStart,
    LineEnd,
    ParagraphStart,
    ParagraphEnd,
    DocumentStart,
    DocumentEnd,
    PageUp,
    PageDown,
}

/// What became of a key press.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyOutcome {
    /// The editor acted on it.
    Handled,
    /// The hidden text input should take it: typed text, paste.
    Input,
    /// Copy or cut the selection through the hidden text input.
    Copy,
    Cut,
    /// Not an editing key; it goes to the shortcut registry.
    Unhandled,
}

enum Drag {
    Caret,
    Words(Range<usize>),
    Paragraphs(Range<usize>),
}

const TOP: f32 = 24.0;
const BOTTOM: f32 = 48.0;
const CARET_WIDTH: f32 = 1.5;

pub struct NoteEditor {
    doc: Doc,
    fonts: EditorFonts,
    shaper: Shaper,
    layouts: Vec<ParaLayout>,
    stamp: u64,
    width: f32,
    height: f32,
    scroll: f32,
    anchor: usize,
    focus: usize,
    /// The caret sits at the end of a wrapped line rather than the start of
    /// the next one.
    upstream: bool,
    /// Layout x that Up and Down keep to.
    goal_x: Option<f32>,
    preedit: String,
    history: SharedHistory,
    listener: Option<EditListener>,
    os: Os,
    right_to_left: bool,
    drag: Option<Drag>,
    pending: Option<hidden::Pending>,
    link_listener: Option<LinkListener>,
    images: HashMap<String, ImageStatus>,
    /// Image sources shown but not yet asked of the app.
    image_requests: Vec<String>,
}

impl NoteEditor {
    /// An editor that shapes text with Slint's font collection, so its
    /// layout matches what Slint draws. Needs the Slint platform to be set
    /// up, as it is once a window exists.
    pub fn new(source: &str, fonts: EditorFonts, history: SharedHistory) -> NoteEditor {
        let fcx = FontContext {
            collection: slint::fontique_011::shared_collection(),
            source_cache: Default::default(),
        };
        NoteEditor::with_font_context(source, fonts, history, fcx)
    }

    /// An editor that shapes with the fonts in `fcx`; `FontContext::new()`
    /// reads the system's fonts, for use without Slint.
    pub fn with_font_context(
        source: &str,
        fonts: EditorFonts,
        history: SharedHistory,
        fcx: FontContext,
    ) -> NoteEditor {
        let mut editor = NoteEditor {
            doc: Doc::new(source, false),
            fonts,
            shaper: Shaper {
                fcx,
                lcx: LayoutContext::new(),
            },
            layouts: Vec::new(),
            stamp: 0,
            width: 640.0,
            height: 480.0,
            scroll: 0.0,
            anchor: 0,
            focus: 0,
            upstream: false,
            goal_x: None,
            preedit: String::new(),
            history,
            listener: None,
            os: Os::current(),
            right_to_left: false,
            drag: None,
            pending: None,
            link_listener: None,
            images: HashMap::new(),
            image_requests: Vec::new(),
        };
        let first = editor.doc.paras[0].first_stop();
        editor.anchor = first;
        editor.focus = first;
        editor.relayout_all();
        editor
    }

    // ---- state ----

    pub fn source(&self) -> &str {
        &self.doc.src
    }

    /// The selection as an ordered source range; empty for a caret.
    pub fn selection(&self) -> Range<usize> {
        self.anchor.min(self.focus)..self.anchor.max(self.focus)
    }

    pub fn anchor(&self) -> usize {
        self.anchor
    }

    pub fn focus(&self) -> usize {
        self.focus
    }

    /// The selection as Markdown, for the clipboard. In normal mode it
    /// carries the markers of the spans it shows text from.
    pub fn selected_text(&self) -> String {
        if self.doc.source {
            self.doc.src[self.selection()].to_string()
        } else {
            self.copy_text()
        }
    }

    /// Whether the note shows its Markdown as written, markers and all.
    pub fn source_mode(&self) -> bool {
        self.doc.source
    }

    /// Shows the Markdown as written, or hides its syntax again. The caret
    /// and selection stay on the same source bytes.
    pub fn set_source_mode(&mut self, on: bool) {
        if on == self.doc.source {
            return;
        }
        self.clear_preedit();
        self.pending = None;
        self.doc.set_source(on);
        self.relayout_all();
        self.anchor = self.snap(self.anchor, false);
        self.focus = self.snap(self.focus, true);
        self.goal_x = None;
        self.reveal_caret();
    }

    /// Called with a link's URL when it is opened: Ctrl-clicked, or
    /// Cmd-clicked on macOS, or by `editor.open-link`. Like `on_edit`, it
    /// must not call back into the editor.
    pub fn on_open_link(&mut self, listener: impl FnMut(&str) + 'static) {
        self.link_listener = Some(Box::new(listener));
    }

    /// The URL of the link whose text holds source offset `off`, in normal
    /// mode.
    pub fn link_at(&self, off: usize) -> Option<String> {
        if self.doc.source {
            return None;
        }
        let p = &self.doc.paras[self.doc.para_of(off)];
        let mut rel = off - p.start;
        if let Some(url) = p.link_at(rel) {
            return Some(url.to_string());
        }
        while let Some(run) = p.hidden_at(rel).filter(|h| h.start == rel && h.end > rel) {
            rel = run.end;
        }
        p.link_at(rel).map(str::to_string)
    }

    fn open_link(&mut self, off: usize) -> bool {
        let Some(url) = self.link_at(off) else {
            return false;
        };
        if let Some(listener) = &mut self.link_listener {
            listener(&url);
        }
        true
    }

    /// Opens the link at viewport point (x, y), if there is one.
    pub fn open_link_at(&mut self, x: f32, y: f32) -> bool {
        let (off, _) = self.hit(x, y + self.scroll);
        self.open_link(off)
    }

    pub fn preedit(&self) -> &str {
        &self.preedit
    }

    pub fn history(&self) -> &SharedHistory {
        &self.history
    }

    pub fn fonts(&self) -> &EditorFonts {
        &self.fonts
    }

    pub fn scroll(&self) -> f32 {
        self.scroll
    }

    pub fn content_height(&self) -> f32 {
        self.layouts.last().map_or(0.0, |l| l.y + l.h) + BOTTOM
    }

    /// Sets which keys and clipboard chords the editor follows.
    pub fn set_os(&mut self, os: Os) {
        self.os = os;
    }

    /// The interface direction, used for paragraphs with no strong
    /// direction of their own.
    pub fn set_right_to_left(&mut self, right_to_left: bool) {
        self.right_to_left = right_to_left;
    }

    /// Called after every change to the source with the replacement made,
    /// for the app to apply to aquamarine-core. It must not call back into
    /// the editor.
    pub fn on_edit(&mut self, listener: impl FnMut(&Edit) + 'static) {
        self.listener = Some(Box::new(listener));
    }

    pub fn set_fonts(&mut self, fonts: EditorFonts) {
        if fonts != self.fonts {
            self.fonts = fonts;
            self.relayout_all();
        }
    }

    /// The viewport size in logical pixels.
    pub fn resize(&mut self, width: f32, height: f32) {
        let relayout = width != self.width;
        self.width = width;
        self.height = height;
        if relayout {
            self.relayout_all();
        }
        self.scroll_by(0.0);
    }

    pub fn set_selection(&mut self, anchor: usize, focus: usize) {
        self.pending = None;
        self.anchor = self.snap(anchor, false);
        self.focus = self.snap(focus, true);
        self.upstream = false;
        self.goal_x = None;
        self.history.borrow_mut().seal();
        self.reveal_images();
    }

    pub fn select_all(&mut self) {
        let end = self.doc.src.len();
        self.set_selection(0, end);
        // All of it, hidden syntax at either end included.
        (self.anchor, self.focus) = (0, end);
        self.reveal_images();
    }

    // ---- layout ----

    fn padding(&self) -> f32 {
        (self.width * 0.05).clamp(16.0, 48.0)
    }

    fn text_width(&self) -> f32 {
        (self.width - 2.0 * self.padding()).max(40.0)
    }

    fn build(&mut self, i: usize) -> ParaLayout {
        self.stamp += 1;
        let width = self.text_width();
        let p = &self.doc.paras[i];
        if let Some(image) = &p.image
            && i != self.doc.para_of(self.focus)
        {
            let requests = &mut self.image_requests;
            let status = *self.images.entry(image.src.clone()).or_insert_with(|| {
                requests.push(image.src.clone());
                ImageStatus::Loading
            });
            let (w, h) = match status {
                ImageStatus::Ready {
                    width: iw,
                    height: ih,
                } if iw > 0.0 && ih > 0.0 => {
                    let w = iw.min(width);
                    (w, (w * ih / iw).round())
                }
                _ => (
                    width,
                    (self.fonts.line_height(Block::Body) * layout::IMAGE_PLACEHOLDER_LINES).round(),
                ),
            };
            return self.shaper.image_block(w, h, self.stamp);
        }
        let has_preedit = !self.preedit.is_empty() && i == self.doc.para_of(self.focus);
        let preedit = has_preedit.then(|| {
            let (d, after) = p.to_disp(self.focus - p.start);
            (d, after, self.preedit.as_str())
        });
        self.shaper
            .build(&self.fonts, p, width, preedit, i == 0, self.stamp)
    }

    fn relayout_all(&mut self) {
        self.layouts = (0..self.doc.paras.len()).map(|i| self.build(i)).collect();
        self.restack(0);
    }

    fn relayout(&mut self, i: usize) {
        self.layouts[i] = self.build(i);
        self.restack(i);
    }

    fn restack(&mut self, from: usize) {
        let mut y = if from == 0 {
            TOP
        } else {
            self.layouts[from - 1].y + self.layouts[from - 1].h
        };
        for l in &mut self.layouts[from..] {
            l.y = y;
            y += l.h;
        }
    }

    /// Lays out the image line under the caret as its Markdown, and every
    /// other image line as its image.
    fn reveal_images(&mut self) {
        let f = self.doc.para_of(self.focus);
        let stale: Vec<usize> = (0..self.layouts.len())
            .filter(|&i| {
                self.doc.paras[i].image.is_some() && self.layouts[i].image.is_some() == (i == f)
            })
            .collect();
        for &i in &stale {
            self.layouts[i] = self.build(i);
        }
        if let Some(&first) = stale.first() {
            self.restack(first);
        }
    }

    /// Image sources the note shows that the app has not been asked for;
    /// each is returned once. The app loads them, from the workspace or
    /// the network and decrypting as needed, and answers with
    /// [`Self::set_image_status`]. The editor never reads them itself.
    pub fn take_image_requests(&mut self) -> Vec<String> {
        std::mem::take(&mut self.image_requests)
    }

    /// Sets the state of the image at `src`; a loaded image's height comes
    /// from its aspect ratio at up to its own width.
    pub fn set_image_status(&mut self, src: &str, status: ImageStatus) {
        if self.images.get(src) == Some(&status) {
            return;
        }
        self.images.insert(src.to_string(), status);
        let shown: Vec<usize> = (0..self.layouts.len())
            .filter(|&i| {
                self.layouts[i].image.is_some()
                    && self.doc.paras[i]
                        .image
                        .as_ref()
                        .is_some_and(|m| m.src == src)
            })
            .collect();
        for &i in &shown {
            self.layouts[i] = self.build(i);
        }
        if let Some(&first) = shown.first() {
            self.restack(first);
        }
    }

    /// Where an image of width `w` starts, from the text's start edge.
    fn image_x(&self, w: f32) -> f32 {
        if self.right_to_left {
            self.text_width() - w
        } else {
            0.0
        }
    }

    fn apply_splice(&mut self, s: Splice) {
        let fresh: Vec<ParaLayout> = (s.first..s.first + s.inserted)
            .map(|i| self.build(i))
            .collect();
        self.layouts.splice(s.first..s.first + s.removed, fresh);
        for i in s.first + s.inserted..s.first + s.rebuilt {
            self.layouts[i] = self.build(i);
        }
        // The first paragraph has no heading margin; a new first one may.
        if s.first == 0 && self.layouts.len() > 1 && s.rebuilt < 2 {
            self.layouts[1] = self.build(1);
        }
        self.restack(s.first);
    }

    // ---- editing ----

    fn snap(&self, off: usize, forward: bool) -> usize {
        let off = off.min(self.doc.src.len());
        let mut off = off;
        while !self.doc.src.is_char_boundary(off) {
            off -= 1;
        }
        let i = self.doc.para_of(off);
        let p = &self.doc.paras[i];
        p.start + p.snap(off - p.start, forward)
    }

    /// Replaces `range` with `text` and puts the selection at `after`.
    fn splice(
        &mut self,
        range: Range<usize>,
        text: &str,
        kind: Option<EditKind>,
        after: (usize, usize),
    ) {
        self.pending = None;
        let before = (self.anchor, self.focus);
        let removed = self.doc.src[range.clone()].to_string();
        let s = self.doc.replace(range.clone(), text);
        self.anchor = after.0;
        self.focus = after.1;
        self.apply_splice(s);
        self.anchor = self.snap(self.anchor, false);
        self.focus = self.snap(self.focus, true);
        if let Some(kind) = kind {
            self.history.borrow_mut().record(
                kind,
                range.start,
                &removed,
                text,
                before,
                (self.anchor, self.focus),
            );
        }
        if let Some(listener) = &mut self.listener {
            listener(&Edit {
                range,
                replacement: text.to_string(),
            });
        }
        self.upstream = false;
        self.goal_x = None;
        self.reveal_images();
    }

    /// Applies an edit made elsewhere, such as by the app, as one undo step.
    /// The selection moves with the text around it.
    pub fn replace(&mut self, range: Range<usize>, text: &str) {
        let map = |off: usize| {
            if off <= range.start {
                off
            } else if off >= range.end {
                off + text.len() - range.len()
            } else {
                range.start + text.len()
            }
        };
        let after = (map(self.anchor), map(self.focus));
        self.clear_preedit();
        self.splice(range, text, Some(EditKind::Other), after);
    }

    fn replace_selection(&mut self, text: &str, kind: EditKind) {
        let r = self.selection();
        let end = r.start + text.len();
        self.splice(r, text, Some(kind), (end, end));
    }

    /// Inserts typed or pasted text over the selection.
    pub fn insert(&mut self, text: &str) {
        self.clear_preedit();
        if text.is_empty() && self.selection().is_empty() {
            return;
        }
        let kind = if text.contains('\n') || !self.selection().is_empty() {
            EditKind::Other
        } else {
            EditKind::Typing
        };
        self.put(text, kind);
        self.reveal_caret();
    }

    /// Puts `text` over the selection; in normal mode, with the rules in
    /// `hidden` for markers.
    fn put(&mut self, text: &str, kind: EditKind) {
        if self.doc.source {
            self.replace_selection(text, kind);
        } else if self.selection().is_empty() {
            self.insert_shown(text, kind);
        } else {
            let r = self.selection();
            self.replace_shown(r, text, kind);
        }
    }

    /// Deletes `r`; in normal mode a span loses its markers only when all
    /// of its text goes.
    fn remove(&mut self, r: Range<usize>) {
        if self.doc.source {
            self.splice(r.clone(), "", Some(EditKind::Other), (r.start, r.start));
        } else {
            (self.anchor, self.focus) = (r.start, r.start);
            self.replace_shown(r, "", EditKind::Other);
        }
    }

    /// Splits the paragraph at the caret. In a list, the new line starts
    /// with the same marker; Enter on an empty list item ends the list.
    pub fn enter(&mut self) {
        self.clear_preedit();
        let start = self.selection().start;
        let i = self.doc.para_of(start);
        let p = &self.doc.paras[i];
        let rel = start - p.start;
        if p.block == Block::Body
            && let Some((len, next)) = list_prefix(self.doc.line(i))
        {
            if rel >= len && self.selection().is_empty() && p.len == len {
                let (a, b) = (p.start, p.end());
                self.splice(a..b, "", Some(EditKind::Other), (a, a));
                self.reveal_caret();
                return;
            }
            if rel >= len {
                self.put(&format!("\n{next}"), EditKind::Other);
                self.reveal_caret();
                return;
            }
        }
        self.put("\n", EditKind::Other);
        self.reveal_caret();
    }

    pub fn backspace(&mut self) {
        self.clear_preedit();
        let r = self.selection();
        if !r.is_empty() {
            self.remove(r);
            self.reveal_caret();
            return;
        }
        if !self.doc.source {
            self.backspace_shown();
            self.reveal_caret();
            return;
        }
        let i = self.doc.para_of(r.start);
        let p = &self.doc.paras[i];
        let rel = r.start - p.start;
        let (from, kind) = if rel <= p.first_stop() {
            if p.first_stop() > 0 {
                (p.start, EditKind::Other)
            } else if i == 0 {
                return;
            } else {
                (p.start - 1, EditKind::Deleting)
            }
        } else if let Some(item) = p.item_ending_at(rel) {
            (p.start + item.start, EditKind::Other)
        } else {
            let line = self.doc.line(i);
            let emoji = text::emoji_before(line, rel);
            let len = if emoji > 0 {
                emoji
            } else {
                line[..rel].chars().next_back().map_or(1, char::len_utf8)
            };
            (r.start - len, EditKind::Deleting)
        };
        self.splice(from..r.start, "", Some(kind), (from, from));
        self.reveal_caret();
    }

    pub fn delete(&mut self) {
        self.clear_preedit();
        let r = self.selection();
        if !r.is_empty() {
            self.remove(r);
            self.reveal_caret();
            return;
        }
        if !self.doc.source {
            self.delete_shown();
            self.reveal_caret();
            return;
        }
        let i = self.doc.para_of(r.start);
        let p = &self.doc.paras[i];
        let rel = r.start - p.start;
        let (to, kind) = if rel >= p.len {
            if i + 1 == self.doc.paras.len() {
                return;
            }
            (p.end() + 1, EditKind::Deleting)
        } else if let Some(item) = p.item_starting_at(rel) {
            (p.start + item.end, EditKind::Other)
        } else {
            (
                p.start + text::step(self.doc.line(i), rel, true),
                EditKind::Deleting,
            )
        };
        self.splice(r.start..to, "", Some(kind), (r.start, r.start));
        self.reveal_caret();
    }

    /// Deletes from the caret to the next word boundary, or the selection.
    pub fn delete_word(&mut self, forward: bool) {
        if self.selection().is_empty() {
            self.focus = self.word_step(self.focus, forward);
        }
        let r = self.selection();
        self.clear_preedit();
        self.remove(r);
        self.reveal_caret();
    }

    /// Checks or unchecks the task whose marker starts at source offset `at`.
    pub fn toggle_task(&mut self, at: usize) {
        let i = self.doc.para_of(at);
        let p = &self.doc.paras[i];
        let task = p.segs.iter().any(|s| {
            matches!(s, Seg::Item { src, kind: ItemKind::Task { .. }, .. } if p.start + src.start == at)
        });
        if !task {
            return;
        }
        let mark = if self.doc.src.as_bytes()[at + 3] == b' ' {
            "x"
        } else {
            " "
        };
        let sel = (self.anchor, self.focus);
        self.clear_preedit();
        self.splice(at + 3..at + 4, mark, Some(EditKind::Other), sel);
    }

    /// Wraps the selection in `marker` (`**` for bold), or removes the
    /// marker when the selection already has it on both sides.
    pub fn toggle_wrap(&mut self, marker: &str) {
        self.clear_preedit();
        let r = self.selection();
        let n = marker.len();
        let src = &self.doc.src;
        let inside = r.len() >= 2 * n
            && src[r.clone()].starts_with(marker)
            && src[r.clone()].ends_with(marker);
        let around =
            r.start >= n && src[..r.start].ends_with(marker) && src[r.end..].starts_with(marker);
        if inside {
            let inner = src[r.start + n..r.end - n].to_string();
            let end = r.start + inner.len();
            self.splice(r.clone(), &inner, Some(EditKind::Other), (r.start, end));
        } else if around && !r.is_empty() {
            let inner = src[r.clone()].to_string();
            let start = r.start - n;
            self.splice(
                start..r.end + n,
                &inner,
                Some(EditKind::Other),
                (start, start + inner.len()),
            );
        } else {
            let wrapped = format!("{marker}{}{marker}", &src[r.clone()]);
            let sel = (r.start + n, r.end + n);
            self.splice(r, &wrapped, Some(EditKind::Other), sel);
        }
        self.reveal_caret();
    }

    /// Makes the caret's paragraph a heading of `level`, or body text for 0.
    pub fn set_heading(&mut self, level: u8) {
        self.clear_preedit();
        let i = self.doc.para_of(self.focus);
        let p = &self.doc.paras[i];
        let old = p.first_stop();
        let marker = if level == 0 {
            String::new()
        } else {
            format!("{} ", "#".repeat(usize::from(level.min(6))))
        };
        let shift = marker.len() as isize - old as isize;
        let moved = |off: usize| ((off as isize + shift).max(p.start as isize)) as usize;
        let sel = (moved(self.anchor), moved(self.focus));
        let start = p.start;
        self.splice(start..start + old, &marker, Some(EditKind::Other), sel);
        self.reveal_caret();
    }

    /// Runs one of the default `editor.*` shortcut actions.
    pub fn run_action(&mut self, action: &str) -> bool {
        let style = match action {
            "editor.bold" => Some(flag::STRONG),
            "editor.italic" => Some(flag::EMPHASIS),
            "editor.strike" => Some(flag::STRIKE),
            "editor.code" => Some(flag::CODE),
            _ => None,
        };
        if let Some(kind) = style {
            self.clear_preedit();
            if self.doc.source {
                self.toggle_wrap(hidden::marker(kind));
            } else {
                self.format(kind);
                self.reveal_caret();
            }
            return true;
        }
        match action {
            "editor.toggle-source" => self.set_source_mode(!self.doc.source),
            "editor.open-link" => {
                return self.open_link(self.focus);
            }
            "editor.paragraph" => self.set_heading(0),
            "editor.heading-1" => self.set_heading(1),
            "editor.heading-2" => self.set_heading(2),
            "editor.heading-3" => self.set_heading(3),
            _ => return false,
        }
        true
    }

    pub fn undo(&mut self) -> bool {
        self.clear_preedit();
        let step = self.history.borrow_mut().undo();
        self.apply_step(step)
    }

    pub fn redo(&mut self) -> bool {
        self.clear_preedit();
        let step = self.history.borrow_mut().redo();
        self.apply_step(step)
    }

    fn apply_step(&mut self, step: Option<super::history::Step>) -> bool {
        let Some(step) = step else { return false };
        for edit in &step.edits {
            if edit.range.end > self.doc.src.len() {
                return false;
            }
            self.splice(edit.range.clone(), &edit.replacement, None, step.selection);
        }
        self.anchor = self.snap(step.selection.0, false);
        self.focus = self.snap(step.selection.1, true);
        self.reveal_caret();
        true
    }

    // ---- input method ----

    /// Shows `text` as the input method's composition at the caret. The
    /// selection is deleted when a composition starts.
    pub fn set_preedit(&mut self, text: &str) {
        if self.preedit == text {
            return;
        }
        if self.preedit.is_empty() && !text.is_empty() && !self.selection().is_empty() {
            let r = self.selection();
            self.splice(r.clone(), "", Some(EditKind::Other), (r.start, r.start));
        }
        self.preedit = text.to_string();
        let i = self.doc.para_of(self.focus);
        self.relayout(i);
        self.reveal_caret();
    }

    fn clear_preedit(&mut self) {
        if !self.preedit.is_empty() {
            self.preedit.clear();
            let i = self.doc.para_of(self.focus);
            self.relayout(i);
        }
    }

    // ---- keys ----

    /// Acts on a key press, or says where it goes instead.
    pub fn key(&mut self, event: &KeyEvent) -> KeyOutcome {
        if event.composing {
            return KeyOutcome::Input;
        }
        let m = event.chord.mods;
        let mac = self.os == Os::Mac;
        // Command on macOS, Control elsewhere.
        let primary = if mac { m.meta } else { m.ctrl };
        let word = if mac { m.alt } else { m.ctrl };
        let extend = m.shift;
        let plain = !m.ctrl && !m.alt && !m.meta;
        let motion = match event.chord.key {
            Key::Left | Key::Right => {
                let right = event.chord.key == Key::Right;
                if mac && m.meta {
                    Some(if right {
                        Motion::LineEnd
                    } else {
                        Motion::LineStart
                    })
                } else if word && !(mac && m.ctrl) {
                    Some(if right {
                        Motion::WordRight
                    } else {
                        Motion::WordLeft
                    })
                } else if plain {
                    Some(if right { Motion::Right } else { Motion::Left })
                } else {
                    None
                }
            }
            Key::Up | Key::Down => {
                let down = event.chord.key == Key::Down;
                if mac && m.meta {
                    Some(if down {
                        Motion::DocumentEnd
                    } else {
                        Motion::DocumentStart
                    })
                } else if word && !(mac && m.ctrl) {
                    Some(if down {
                        Motion::ParagraphEnd
                    } else {
                        Motion::ParagraphStart
                    })
                } else if plain {
                    Some(if down { Motion::Down } else { Motion::Up })
                } else {
                    None
                }
            }
            Key::Home | Key::End => {
                let end = event.chord.key == Key::End;
                if primary || (mac && plain) {
                    Some(if end {
                        Motion::DocumentEnd
                    } else {
                        Motion::DocumentStart
                    })
                } else if plain {
                    Some(if end {
                        Motion::LineEnd
                    } else {
                        Motion::LineStart
                    })
                } else {
                    None
                }
            }
            Key::PageUp if plain => Some(Motion::PageUp),
            Key::PageDown if plain => Some(Motion::PageDown),
            // The text editing keys every macOS text field has.
            Key::Char(c) if mac && m.ctrl && !m.meta && !m.alt && !m.shift => match c {
                'a' => Some(Motion::LineStart),
                'e' => Some(Motion::LineEnd),
                'b' => Some(Motion::Left),
                'f' => Some(Motion::Right),
                'p' => Some(Motion::Up),
                'n' => Some(Motion::Down),
                'd' => {
                    self.delete();
                    return KeyOutcome::Handled;
                }
                'h' => {
                    self.backspace();
                    return KeyOutcome::Handled;
                }
                'k' => {
                    if self.selection().is_empty() {
                        let (end, _) = self.line_edge(true);
                        self.focus = end;
                    }
                    let r = self.selection();
                    self.remove(r);
                    return KeyOutcome::Handled;
                }
                _ => None,
            },
            _ => None,
        };
        if let Some(motion) = motion {
            self.move_caret(motion, extend);
            return KeyOutcome::Handled;
        }
        match event.chord.key {
            Key::Backspace if word || (mac && m.meta) => self.delete_word(false),
            Key::Backspace if !m.ctrl && !m.meta => self.backspace(),
            Key::Delete if word => self.delete_word(true),
            Key::Delete if plain => self.delete(),
            Key::Enter if plain && !extend => self.enter(),
            Key::Enter if plain => self.insert("\n"),
            Key::Char(c) if primary && !m.alt => match c {
                'a' if !extend => self.select_all(),
                'z' if extend => {
                    self.redo();
                }
                'z' => {
                    self.undo();
                }
                'y' if !mac && !extend => {
                    self.redo();
                }
                'c' if !extend => {
                    return if self.selection().is_empty() {
                        KeyOutcome::Handled
                    } else {
                        KeyOutcome::Copy
                    };
                }
                'x' if !extend => {
                    return if self.selection().is_empty() {
                        KeyOutcome::Handled
                    } else {
                        KeyOutcome::Cut
                    };
                }
                'v' => return KeyOutcome::Input,
                _ => return KeyOutcome::Unhandled,
            },
            Key::Char(_) | Key::Space if !m.ctrl && !m.meta && (mac || !m.alt) => {
                return KeyOutcome::Input;
            }
            _ => return KeyOutcome::Unhandled,
        }
        KeyOutcome::Handled
    }

    // ---- caret movement ----

    fn para_rtl(&self, i: usize) -> bool {
        match unicode_bidi::get_base_direction(self.doc.paras[i].disp.as_str()) {
            Direction::Rtl => true,
            Direction::Ltr => false,
            Direction::Mixed => self.right_to_left,
        }
    }

    pub fn move_caret(&mut self, motion: Motion, extend: bool) {
        self.history.borrow_mut().seal();
        let r = self.selection();
        let rtl = self.para_rtl(self.doc.para_of(self.focus));
        let mut upstream = false;
        let mut keep_goal = false;
        let target = match motion {
            Motion::Left | Motion::Right => {
                let forward = (motion == Motion::Right) != rtl;
                if !extend && !r.is_empty() {
                    if forward { r.end } else { r.start }
                } else {
                    self.step(self.focus, forward)
                }
            }
            Motion::WordLeft | Motion::WordRight => {
                self.word_step(self.focus, (motion == Motion::WordRight) != rtl)
            }
            Motion::Up | Motion::Down => {
                keep_goal = true;
                let (off, up) = self.vertical(motion == Motion::Down);
                upstream = up;
                off
            }
            Motion::LineStart | Motion::LineEnd => {
                let (off, up) = self.line_edge(motion == Motion::LineEnd);
                upstream = up;
                off
            }
            Motion::ParagraphStart => {
                let i = self.doc.para_of(self.focus);
                let p = &self.doc.paras[i];
                let start = p.start + p.content_start();
                if self.focus > start || i == 0 {
                    start
                } else {
                    let q = &self.doc.paras[i - 1];
                    q.start + q.content_start()
                }
            }
            Motion::ParagraphEnd => {
                let i = self.doc.para_of(self.focus);
                let end = self.doc.paras[i].end();
                if self.focus < end || i + 1 == self.doc.paras.len() {
                    end
                } else {
                    self.doc.paras[i + 1].end()
                }
            }
            Motion::DocumentStart => self.doc.paras[0].first_stop(),
            Motion::DocumentEnd => self.doc.src.len(),
            Motion::PageUp | Motion::PageDown => {
                keep_goal = true;
                let down = motion == Motion::PageDown;
                let caret = self.caret();
                let goal = *self.goal_x.get_or_insert(caret.x - self.padding());
                let dy = if down { self.height } else { -self.height };
                self.scroll_by(dy);
                let (off, up) = self.hit(goal + self.padding(), caret.y + caret.h / 2.0 + dy);
                upstream = up;
                off
            }
        };
        self.pending = None;
        let target = self.snap(target, true);
        self.focus = target;
        if !extend {
            self.anchor = target;
        }
        self.upstream = upstream;
        if !keep_goal {
            self.goal_x = None;
        }
        self.reveal_caret();
    }

    /// One caret stop forward or back in logical order: a grapheme, a whole
    /// inline item, or the break between paragraphs. Hidden syntax takes
    /// no stop of its own.
    fn step(&self, off: usize, forward: bool) -> usize {
        let i = self.doc.para_of(off);
        let p = &self.doc.paras[i];
        let mut rel = off - p.start;
        if forward {
            while let Some(run) = p.hidden_at(rel).filter(|h| h.start == rel && h.end > rel) {
                rel = run.end;
            }
            if rel >= p.len {
                return match self.doc.paras.get(i + 1) {
                    Some(next) => next.start + next.first_stop(),
                    None => off,
                };
            }
            if let Some(item) = p.item_starting_at(rel) {
                return p.start + p.snap(item.end, true);
            }
            p.start + p.snap(text::step(self.doc.line(i), rel, true), true)
        } else {
            while let Some(run) = p.hidden_at(rel).filter(|h| h.end == rel && h.start < rel) {
                rel = run.start;
            }
            if rel == 0 || off - p.start <= p.first_stop() {
                return if i == 0 {
                    off
                } else {
                    let q = &self.doc.paras[i - 1];
                    q.start + q.snap(q.len, false)
                };
            }
            if let Some(item) = p.item_ending_at(rel) {
                return p.start + p.snap(item.start, false);
            }
            p.start + p.snap(text::step(self.doc.line(i), rel, false), false)
        }
    }

    fn word_step(&self, off: usize, forward: bool) -> usize {
        let i = self.doc.para_of(off);
        let p = &self.doc.paras[i];
        let rel = off - p.start;
        let line = self.doc.line(i);
        let first = p.first_stop();
        let is_word = |w: &str| w.chars().any(char::is_alphanumeric);
        if forward {
            if rel >= p.len {
                return self.step(off, true);
            }
            let end = line
                .split_word_bound_indices()
                .find(|(start, w)| start + w.len() > rel && *start >= first && is_word(w))
                .map_or(p.len, |(start, w)| start + w.len());
            p.start + p.snap(end, true)
        } else {
            if rel <= first {
                return self.step(off, false);
            }
            let start = line
                .split_word_bound_indices()
                .rfind(|(start, w)| *start < rel && *start >= first && is_word(w))
                .map_or(first, |(start, _)| start);
            p.start + p.snap(start, false)
        }
    }

    /// The caret's layout x and line in paragraph `i`, which holds the focus.
    fn caret_in(&self, i: usize) -> (f32, usize) {
        let p = &self.doc.paras[i];
        let l = &self.layouts[i];
        let rel = self.focus - p.start;
        if let Some((w, _)) = l.image {
            let x = self.image_x(w);
            return (if rel > 0 { x + w } else { x }, 0);
        }
        let (mut d, after) = p.to_disp(rel);
        if let Some(r) = &l.preedit {
            d = r.end;
        } else {
            let item_at = |want_end: bool| {
                l.placed.iter().find(|pl| match &p.segs[pl.seg] {
                    Seg::Item { src, .. } => {
                        if want_end {
                            src.end == rel
                        } else {
                            src.start == rel
                        }
                    }
                    _ => false,
                })
            };
            if after && let Some(pl) = item_at(true) {
                return (pl.x + pl.w, pl.line);
            }
            if let Some(pl) = item_at(false) {
                return (pl.x, pl.line);
            }
        }
        let affinity = if self.upstream {
            Affinity::Upstream
        } else {
            Affinity::Downstream
        };
        let g = Cursor::from_byte_index(&l.layout, d, affinity).geometry(&l.layout, CARET_WIDTH);
        (g.x0 as f32, l.line_at(((g.y0 + g.y1) / 2.0) as f32))
    }

    /// The source offset at layout point (x, y) in paragraph `i`, and whether
    /// it is the end of a wrapped line.
    fn hit_para(&self, i: usize, x: f32, y: f32) -> (usize, bool) {
        let p = &self.doc.paras[i];
        let l = &self.layouts[i];
        if let Some((w, _)) = l.image {
            let after = x > self.image_x(w) + w / 2.0;
            return (p.start + if after { p.len } else { 0 }, false);
        }
        let line = l.line_at(y);
        for pl in l.placed.iter().filter(|pl| pl.line == line) {
            if x >= pl.x
                && x <= pl.x + pl.w
                && let Seg::Item { src, .. } = &p.segs[pl.seg]
            {
                let after = x > pl.x + pl.w / 2.0;
                return (p.start + if after { src.end } else { src.start }, false);
            }
        }
        let c = Cursor::from_point(&l.layout, x, y);
        let mut d = c.index();
        if let Some(r) = &l.preedit {
            if d >= r.end {
                d -= r.len();
            } else if d > r.start {
                d = r.start;
            }
        }
        let after = l.placed.iter().any(|pl| {
            pl.line == line
                && x >= pl.x + pl.w / 2.0
                && matches!(&p.segs[pl.seg], Seg::Item { disp, .. } if *disp == d)
        });
        let rel = p.snap(p.to_src(d, after), true);
        (p.start + rel, c.affinity() == Affinity::Upstream)
    }

    /// The source offset at content point (x, y).
    pub fn hit(&self, x: f32, y: f32) -> (usize, bool) {
        let i = self.layouts.partition_point(|l| l.y <= y).saturating_sub(1);
        let l = &self.layouts[i];
        let text_h = l.lines.last().map_or(l.h - l.top, |b| b.bottom);
        let ly = (y - l.y - l.top).clamp(0.0, (text_h - 0.01).max(0.0));
        self.hit_para(i, x - self.padding(), ly)
    }

    fn vertical(&mut self, down: bool) -> (usize, bool) {
        let i = self.doc.para_of(self.focus);
        let (x, line) = self.caret_in(i);
        let goal = *self.goal_x.get_or_insert(x);
        let (ti, tl) = if down {
            if line + 1 < self.layouts[i].lines.len() {
                (i, line + 1)
            } else if i + 1 < self.layouts.len() {
                (i + 1, 0)
            } else {
                return (self.doc.src.len(), false);
            }
        } else if line > 0 {
            (i, line - 1)
        } else if i > 0 {
            (i - 1, self.layouts[i - 1].lines.len() - 1)
        } else {
            return (self.doc.paras[0].first_stop(), false);
        };
        let b = self.layouts[ti].lines[tl];
        self.hit_para(ti, goal, (b.top + b.bottom) / 2.0)
    }

    /// The start or end of the caret's visual line.
    fn line_edge(&self, end: bool) -> (usize, bool) {
        let i = self.doc.para_of(self.focus);
        let p = &self.doc.paras[i];
        let l = &self.layouts[i];
        let (_, li) = self.caret_in(i);
        let Some(line) = l.layout.get(li) else {
            return (
                if end {
                    p.end()
                } else {
                    p.start + p.content_start()
                },
                false,
            );
        };
        let r = line.text_range();
        if end {
            if li + 1 >= l.lines.len() {
                return (p.end(), false);
            }
            (p.start + p.snap(p.to_src(r.end, true), false), true)
        } else {
            if li == 0 {
                return (p.start + p.content_start(), false);
            }
            (p.start + p.snap(p.to_src(r.start, false), true), false)
        }
    }

    fn word_range(&self, off: usize) -> Range<usize> {
        let i = self.doc.para_of(off);
        let p = &self.doc.paras[i];
        let rel = off - p.start;
        if let Some(item) = p.item_starting_at(rel) {
            return p.start + item.start..p.start + item.end;
        }
        let first = p.first_stop();
        let line = self.doc.line(i);
        let found = line
            .split_word_bound_indices()
            .map(|(s, w)| s..s + w.len())
            .find(|r| r.start >= first && (r.contains(&rel) || (rel == p.len && r.end == rel)));
        match found {
            Some(r) => self.snap(p.start + r.start, false)..self.snap(p.start + r.end, true),
            None => off..off,
        }
    }

    fn paragraph_range(&self, off: usize) -> Range<usize> {
        let p = &self.doc.paras[self.doc.para_of(off)];
        p.start + p.content_start()..p.end()
    }

    // ---- pointer ----

    /// A press at viewport point (x, y); `clicks` is 2 for a double click
    /// and 3 for a triple click.
    pub fn pointer_down(&mut self, x: f32, y: f32, clicks: u32, extend: bool) {
        self.history.borrow_mut().seal();
        self.clear_preedit();
        self.goal_x = None;
        self.pending = None;
        let (off, up) = self.hit(x, y + self.scroll);
        match clicks {
            0 | 1 => {
                self.focus = off;
                if !extend {
                    self.anchor = off;
                }
                self.upstream = up;
                self.drag = Some(Drag::Caret);
            }
            2 => {
                let r = self.word_range(off);
                (self.anchor, self.focus) = (r.start, r.end);
                self.drag = Some(Drag::Words(r));
            }
            _ => {
                let r = self.paragraph_range(off);
                (self.anchor, self.focus) = (r.start, r.end);
                self.drag = Some(Drag::Paragraphs(r));
            }
        }
        self.reveal_images();
    }

    /// The pointer moved with the button held. Outside the viewport it
    /// scrolls toward the pointer; call it repeatedly to keep scrolling.
    pub fn pointer_drag(&mut self, x: f32, y: f32) {
        if self.drag.is_none() {
            return;
        }
        if y < 0.0 {
            self.scroll_by(y.max(-40.0) / 2.0);
        } else if y > self.height {
            self.scroll_by((y - self.height).min(40.0) / 2.0);
        }
        let (off, up) = self.hit(x, y + self.scroll);
        let unit = match &self.drag {
            Some(Drag::Words(r)) => Some((r.clone(), self.word_range(off))),
            Some(Drag::Paragraphs(r)) => Some((r.clone(), self.paragraph_range(off))),
            _ => None,
        };
        match unit {
            Some((a, b)) if b.start < a.start => (self.anchor, self.focus) = (a.end, b.start),
            Some((a, b)) => (self.anchor, self.focus) = (a.start, b.end.max(a.end)),
            None => {
                self.focus = off;
                self.upstream = up;
            }
        }
        self.reveal_images();
    }

    pub fn pointer_up(&mut self) {
        self.drag = None;
    }

    pub fn dragging(&self) -> bool {
        self.drag.is_some()
    }

    // ---- scrolling ----

    pub fn scroll_by(&mut self, dy: f32) {
        let max = (self.content_height() - self.height).max(0.0);
        self.scroll = (self.scroll + dy).clamp(0.0, max);
    }

    /// Scrolls so the caret is in view.
    pub fn reveal_caret(&mut self) {
        self.reveal_images();
        let c = self.caret();
        let margin = (self.height / 8.0).min(c.h * 2.0);
        if c.y - margin < self.scroll {
            self.scroll = c.y - margin;
        } else if c.y + c.h + margin > self.scroll + self.height {
            self.scroll = c.y + c.h + margin - self.height;
        }
        self.scroll_by(0.0);
    }

    // ---- geometry for drawing ----

    /// How many paragraphs there are; each is one row of the view.
    pub fn paragraph_count(&self) -> usize {
        self.layouts.len()
    }

    /// Paragraph `i`'s top and height in content coordinates, and a stamp
    /// that changes whenever its layout does.
    pub fn paragraph_box(&self, i: usize) -> (f32, f32, u64) {
        let l = &self.layouts[i];
        (l.y, l.h, l.stamp)
    }

    /// Whether paragraph `i` is near enough to the viewport to draw: a
    /// screen above and two below, so scrolling shows text at once.
    pub fn near_viewport(&self, i: usize) -> bool {
        let l = &self.layouts[i];
        l.y + l.h >= self.scroll - self.height && l.y <= self.scroll + 2.0 * self.height
    }

    /// The lines of paragraph `i` near enough to the viewport to draw, by
    /// the same measure as [`Self::near_viewport`].
    pub fn lines_near_viewport(&self, i: usize) -> Range<usize> {
        let l = &self.layouts[i];
        let (lo, hi) = (self.scroll - self.height, self.scroll + 2.0 * self.height);
        let top = l.y + l.top;
        let first = l.lines.partition_point(|b| top + b.bottom < lo);
        let end = l.lines.partition_point(|b| top + b.top <= hi);
        first..end.max(first)
    }

    /// The runs of paragraph `i` on [`Self::lines_near_viewport`], so a
    /// paragraph many screens long does not send Slint all of its text.
    pub fn runs_near_viewport(&self, i: usize) -> Vec<Run> {
        let lines = self.lines_near_viewport(i);
        let l = &self.layouts[i];
        let (Some(first), Some(last)) = (
            l.lines.get(lines.start),
            lines.end.checked_sub(1).and_then(|e| l.lines.get(e)),
        ) else {
            return Vec::new();
        };
        let (top, bottom) = (l.top + first.top, l.top + last.bottom);
        let mut runs = self.runs(i);
        runs.retain(|r| (top..=bottom).contains(&(r.y + r.h / 2.0)));
        runs
    }

    /// Paragraph `i`'s text runs, relative to the paragraph's top and the
    /// editor's left edge.
    pub fn runs(&self, i: usize) -> Vec<Run> {
        let pad = self.padding();
        let mut runs = self.layouts[i].runs(&self.fonts);
        for r in &mut runs {
            r.x += pad;
        }
        runs
    }

    pub fn caret(&self) -> Rect {
        let i = self.doc.para_of(self.focus);
        let (x, line) = self.caret_in(i);
        let l = &self.layouts[i];
        let b = l.lines[line];
        Rect {
            x: self.padding() + x,
            y: l.y + l.top + b.baseline - b.ascent,
            w: CARET_WIDTH,
            h: b.ascent + b.descent,
        }
    }

    pub fn selection_rects(&self) -> Vec<Rect> {
        let r = self.selection();
        let mut out = Vec::new();
        if r.is_empty() {
            return out;
        }
        let pad = self.padding();
        let width = self.text_width();
        let (i0, i1) = (self.doc.para_of(r.start), self.doc.para_of(r.end));
        for i in i0..=i1 {
            if !self.near_viewport(i) {
                continue;
            }
            let p = &self.doc.paras[i];
            let l = &self.layouts[i];
            let oy = l.y + l.top;
            if let Some((w, h)) = l.image {
                if r.start < p.end() && r.end > p.start {
                    out.push(Rect {
                        x: pad + self.image_x(w),
                        y: oy + layout::IMAGE_GAP,
                        w,
                        h,
                    });
                }
                continue;
            }
            let a = if i == i0 {
                p.to_disp(r.start - p.start).0
            } else {
                0
            };
            let b = if i == i1 {
                p.to_disp(r.end - p.start).0
            } else {
                p.disp.len()
            };
            let from = out.len();
            if a < b {
                let sel = Selection::new(
                    Cursor::from_byte_index(&l.layout, a, Affinity::Downstream),
                    Cursor::from_byte_index(&l.layout, b, Affinity::Upstream),
                );
                for (bb, _) in sel.geometry(&l.layout) {
                    out.push(Rect {
                        x: pad + bb.x0 as f32,
                        y: oy + bb.y0 as f32,
                        w: (bb.x1 - bb.x0) as f32,
                        h: (bb.y1 - bb.y0) as f32,
                    });
                }
            }
            for pl in &l.placed {
                if let Seg::Item { src, .. } = &p.segs[pl.seg]
                    && p.start + src.start >= r.start
                    && p.start + src.end <= r.end
                {
                    let b = l.lines[pl.line];
                    out.push(Rect {
                        x: pad + pl.x,
                        y: oy + b.top,
                        w: pl.w,
                        h: b.bottom - b.top,
                    });
                }
            }
            if i < i1 {
                // The paragraph break is selected: fill the rest of the last
                // line, then any gap down to the next paragraph's text.
                let last = *l.lines.last().expect("a layout has a line");
                let on_last: Vec<&Rect> = out[from..]
                    .iter()
                    .filter(|m| {
                        m.y + m.h / 2.0 >= oy + last.top && m.y + m.h / 2.0 <= oy + last.bottom
                    })
                    .collect();
                let rtl = self.para_rtl(i);
                let start_x = || {
                    if i == i0 {
                        let g = Cursor::from_byte_index(&l.layout, a, Affinity::Downstream)
                            .geometry(&l.layout, 0.0);
                        pad + g.x0 as f32
                    } else if rtl {
                        pad + width
                    } else {
                        pad
                    }
                };
                let (x0, x1) = if rtl {
                    let edge = on_last.iter().map(|m| m.x).fold(f32::INFINITY, f32::min);
                    (pad, if edge.is_finite() { edge } else { start_x() })
                } else {
                    let edge = on_last
                        .iter()
                        .map(|m| m.x + m.w)
                        .fold(f32::NEG_INFINITY, f32::max);
                    (if edge.is_finite() { edge } else { start_x() }, pad + width)
                };
                if x1 > x0 {
                    out.push(Rect {
                        x: x0,
                        y: oy + last.top,
                        w: x1 - x0,
                        h: last.bottom - last.top,
                    });
                }
                let next = &self.layouts[i + 1];
                let gap = next.top + (oy + last.bottom).max(next.y) - (oy + last.bottom);
                if gap > 0.0 {
                    out.push(Rect {
                        x: pad,
                        y: oy + last.bottom,
                        w: width,
                        h: gap,
                    });
                }
            }
        }
        out
    }

    /// The underline under the input method's composition.
    pub fn preedit_rects(&self) -> Vec<Rect> {
        let mut out = Vec::new();
        if self.preedit.is_empty() {
            return out;
        }
        let i = self.doc.para_of(self.focus);
        let l = &self.layouts[i];
        let Some(r) = &l.preedit else { return out };
        let sel = Selection::new(
            Cursor::from_byte_index(&l.layout, r.start, Affinity::Downstream),
            Cursor::from_byte_index(&l.layout, r.end, Affinity::Upstream),
        );
        for (bb, _) in sel.geometry(&l.layout) {
            let line = l.lines[l.line_at(((bb.y0 + bb.y1) / 2.0) as f32)];
            out.push(Rect {
                x: self.padding() + bb.x0 as f32,
                y: l.y + l.top + line.baseline + line.descent * 0.5,
                w: (bb.x1 - bb.x0) as f32,
                h: 1.5,
            });
        }
        out
    }

    /// The inline items of the paragraphs near the viewport.
    pub fn items(&self) -> Vec<ItemView> {
        let pad = self.padding();
        let mut out = Vec::new();
        for (i, l) in self.layouts.iter().enumerate() {
            if !self.near_viewport(i) {
                continue;
            }
            let p = &self.doc.paras[i];
            let size = self.fonts.resolve(brush(p.block, 0)).size;
            for pl in &l.placed {
                let Seg::Item {
                    src, kind, label, ..
                } = &p.segs[pl.seg]
                else {
                    continue;
                };
                let baseline = l.y + l.top + l.lines[pl.line].baseline;
                let text_style = layout::pill_style(&self.fonts);
                let (rect, text_y) = match kind {
                    ItemKind::Reference => {
                        let h = (self.fonts.size * layout::PILL_HEIGHT).round();
                        let text_y = (h - pl.label_height) / 2.0;
                        let rect = Rect {
                            x: pad + pl.x + layout::PILL_GAP,
                            y: baseline - text_y - pl.label_ascent,
                            w: pl.w - 2.0 * layout::PILL_GAP,
                            h,
                        };
                        (rect, text_y)
                    }
                    ItemKind::Task { .. } => {
                        let s = (size * 0.95).round();
                        let centre = baseline - size * 0.35;
                        (
                            Rect {
                                x: pad + pl.x,
                                y: centre - s / 2.0,
                                w: s,
                                h: s,
                            },
                            0.0,
                        )
                    }
                };
                out.push(ItemView {
                    rect,
                    kind: kind.clone(),
                    label: label.clone(),
                    at: p.start + src.start,
                    text_y,
                    text_style,
                });
            }
        }
        out
    }

    /// The image lines near the viewport drawn as their images.
    pub fn images(&self) -> Vec<ImageView> {
        let pad = self.padding();
        let mut out = Vec::new();
        for (i, l) in self.layouts.iter().enumerate() {
            let (Some((w, h)), Some(image)) = (l.image, &self.doc.paras[i].image) else {
                continue;
            };
            if !self.near_viewport(i) {
                continue;
            }
            out.push(ImageView {
                rect: Rect {
                    x: pad + self.image_x(w),
                    y: l.y + l.top + layout::IMAGE_GAP,
                    w,
                    h,
                },
                src: image.src.clone(),
                alt: image.alt.clone(),
                status: self
                    .images
                    .get(&image.src)
                    .copied()
                    .unwrap_or(ImageStatus::Loading),
            });
        }
        out
    }
}

#[cfg(test)]
mod tests;
