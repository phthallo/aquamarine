//! Connects `NoteEditor`s to the `KitEditor` global of one window.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ops::Range;
use std::rc::Rc;

use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use super::doc::ItemKind;
use super::note::{ImageStatus, KeyOutcome, NoteEditor, Rect};
use super::style::{EditorFonts, TextStyle};
use crate::shortcuts::{KeyEvent, Registry, ScopeId, SlintModifiers};
use crate::{
    Device, EditorImage, EditorItem, EditorKey, EditorMark, EditorPara, EditorRun, EditorView,
    KitEditor, Theme, Typeface,
};

type ImageResolver = Box<dyn FnMut(i32, &str)>;

/// Presses closer than this in time and distance count as one multi-click.
const CLICK_TIME_MS: u64 = 400;
const CLICK_DISTANCE: f32 = 4.0;

/// The hidden input holds only the text around the caret, since changing
/// its text lays all of it out again: up to this many lines either side,
/// while it stays under `WINDOW_BYTES`. A longer line is cut around the
/// caret.
const WINDOW_LINES: usize = 10;
const WINDOW_BYTES: usize = 2000;
/// The window moves once the caret comes this many lines, or bytes inside
/// a cut line, from its edge, so most caret moves leave the input's text
/// alone.
const WINDOW_MARGIN: usize = 3;
const WINDOW_MARGIN_BYTES: usize = 300;
/// How far a cut looks for a space to end on.
const WORD_SEARCH: usize = 100;

/// The part of the accessible text the hidden input holds.
#[derive(Clone)]
struct Window {
    lines: Range<usize>,
    /// Within a single line longer than `WINDOW_BYTES`, the bytes kept,
    /// from the line's start.
    cut: Option<Range<usize>>,
}

struct Slot {
    editor: NoteEditor,
    paras: Rc<VecModel<EditorPara>>,
    /// The runs model of each row of `paras`.
    runs: Vec<Rc<VecModel<EditorRun>>>,
    /// Per paragraph: layout stamp, top, and the lines whose runs were sent.
    sent: Vec<(u64, f32, (usize, usize))>,
    marks: Rc<VecModel<EditorMark>>,
    items: Rc<VecModel<EditorItem>>,
    images: Rc<VecModel<EditorImage>>,
    /// The images the app supplied, by `src`.
    pictures: HashMap<String, slint::Image>,
    shortcuts: Option<(Registry, ScopeId)>,
    last_click: Option<(u64, f32, f32, u32)>,
    /// The part of the accessible text sent as the view's `text`, and the
    /// byte offset where it starts.
    window: Option<Window>,
    window_at: usize,
}

struct Host {
    slots: Vec<Option<Slot>>,
    views: Rc<VecModel<EditorView>>,
    os: crate::shortcuts::Os,
    resolver: Option<ImageResolver>,
}

/// The note editors of one window. Clones share the same editors.
#[derive(Clone)]
pub struct EditorHost {
    host: Rc<RefCell<Host>>,
}

impl EditorHost {
    /// Sets the `KitEditor` callbacks on `component`. Every window that
    /// shows a `NoteEditor` needs one host.
    pub fn install<C>(component: &C) -> EditorHost
    where
        C: ComponentHandle,
        for<'a> KitEditor<'a>: slint::Global<'a, C>,
    {
        let views = Rc::new(VecModel::default());
        let host = EditorHost {
            host: Rc::new(RefCell::new(Host {
                slots: Vec::new(),
                views: views.clone(),
                os: crate::shortcuts::Os::current(),
                resolver: None,
            })),
        };
        let global = component.global::<KitEditor>();
        global.set_views(ModelRc::from(views));

        let h = host.clone();
        global.on_key(move |id, key| h.key(id, &key));
        let h = host.clone();
        global.on_selected_text(move |id| {
            h.with(id, |slot| SharedString::from(slot.editor.selected_text()))
                .unwrap_or_default()
        });
        let h = host.clone();
        global.on_typed(move |id, text, from, to| {
            let typed = usize::try_from(from)
                .ok()
                .zip(usize::try_from(to).ok())
                .and_then(|(from, to)| text.get(from..to))
                .unwrap_or_default();
            h.update(id, |e| e.insert(typed));
        });
        let h = host.clone();
        global.on_preedit(move |id, text| {
            h.update(id, |e| e.set_preedit(&text));
        });
        let h = host.clone();
        global.on_select(move |id, anchor, focus| {
            let (Ok(anchor), Ok(focus)) = (usize::try_from(anchor), usize::try_from(focus)) else {
                return;
            };
            let Some(at) = h.with(id, |slot| slot.window_at) else {
                return;
            };
            h.update(id, |e| e.select_accessible(at + anchor, at + focus));
        });
        let h = host.clone();
        global.on_set_source_mode(move |id, on| {
            h.update(id, |e| e.set_source_mode(on));
        });
        let h = host.clone();
        global.on_pointer(move |id, kind, x, y, shift, control, meta, time| {
            let time = u64::try_from(time).unwrap_or(0);
            // Control-click, or Command-click on macOS, opens a link.
            let mac = h.host.borrow().os == crate::shortcuts::Os::Mac;
            let primary = if mac { meta } else { control };
            if kind == 0 && primary && h.with(id, |s| s.editor.open_link_at(x, y)) == Some(true) {
                return;
            }
            h.pointer(id, kind, x, y, shift, time)
        });
        let h = host.clone();
        global.on_toggle(move |id, at| {
            h.update(id, |e| e.toggle_task(usize::try_from(at).unwrap_or(0)));
        });
        let h = host.clone();
        global.on_resized(move |id, w, height| {
            h.update(id, |e| e.resize(w, height));
        });
        let h = host.clone();
        global.on_scrolled(move |id, delta| {
            h.update(id, |e| e.scroll_by(delta));
        });
        host
    }

    /// Adds `editor`; the returned number goes in the Slint `NoteEditor`'s
    /// `editor` property.
    pub fn add(&self, mut editor: NoteEditor) -> i32 {
        let mut host = self.host.borrow_mut();
        editor.set_os(host.os);
        let slot = Slot {
            editor,
            paras: Rc::new(VecModel::default()),
            runs: Vec::new(),
            sent: Vec::new(),
            marks: Rc::new(VecModel::default()),
            items: Rc::new(VecModel::default()),
            images: Rc::new(VecModel::default()),
            pictures: HashMap::new(),
            shortcuts: None,
            last_click: None,
            window: None,
            window_at: 0,
        };
        let id = match host.slots.iter().position(Option::is_none) {
            Some(free) => free,
            None => {
                host.slots.push(None);
                host.views.push(EditorView::default());
                host.slots.len() - 1
            }
        };
        host.slots[id] = Some(slot);
        drop(host);
        self.sync(id as i32);
        id as i32
    }

    /// Removes an editor and returns it, with its source and history.
    pub fn remove(&self, id: i32) -> Option<NoteEditor> {
        let mut host = self.host.borrow_mut();
        let i = usize::try_from(id).ok()?;
        let slot = host.slots.get_mut(i)?.take()?;
        host.views.set_row_data(i, EditorView::default());
        Some(slot.editor)
    }

    /// Sets which keys and clipboard chords editors follow; the current
    /// platform's by default.
    pub fn set_os(&self, os: crate::shortcuts::Os) {
        let mut host = self.host.borrow_mut();
        host.os = os;
        for slot in host.slots.iter_mut().flatten() {
            slot.editor.set_os(os);
        }
    }

    /// Key presses the editor does not act on go to `registry` in `scope`,
    /// which should be a text input scope named `editor` so the default
    /// `editor.*` bindings apply.
    pub fn set_shortcuts(&self, id: i32, registry: Registry, scope: ScopeId) {
        self.with(id, |slot| slot.shortcuts = Some((registry, scope)));
    }

    /// Called with an editor's id and an image line's `src` the first time
    /// that editor shows it. The app loads the image, from the workspace or
    /// the network and decrypting as needed, and answers with
    /// [`Self::set_image`], at once or later. The editor never reads files
    /// or URLs itself; until the answer it shows a placeholder.
    pub fn on_image_request(&self, resolver: impl FnMut(i32, &str) + 'static) {
        self.host.borrow_mut().resolver = Some(Box::new(resolver));
        let ids: Vec<i32> = (0..self.host.borrow().slots.len() as i32).collect();
        for id in ids {
            self.resolve(id);
        }
    }

    /// Shows `image` for `src` in editor `id`, or the failed placeholder
    /// for `None`.
    pub fn set_image(&self, id: i32, src: &str, image: Option<slint::Image>) {
        let status = match &image {
            Some(picture) if picture.size().width > 0 && picture.size().height > 0 => {
                ImageStatus::Ready {
                    width: picture.size().width as f32,
                    height: picture.size().height as f32,
                }
            }
            _ => ImageStatus::Failed,
        };
        self.with(id, |slot| match image {
            Some(picture) if status != ImageStatus::Failed => {
                slot.pictures.insert(src.to_string(), picture);
            }
            _ => {
                slot.pictures.remove(src);
            }
        });
        self.update(id, |e| e.set_image_status(src, status));
    }

    /// Passes editor `id`'s new image requests to the resolver.
    fn resolve(&self, id: i32) {
        let Some(mut resolver) = self.host.borrow_mut().resolver.take() else {
            return;
        };
        loop {
            let requests = usize::try_from(id)
                .ok()
                .and_then(|i| {
                    self.host
                        .borrow_mut()
                        .slots
                        .get_mut(i)?
                        .as_mut()
                        .map(|slot| slot.editor.take_image_requests())
                })
                .unwrap_or_default();
            if requests.is_empty() {
                break;
            }
            // The resolver may answer at once, which redraws the editor and
            // can queue more requests.
            for src in &requests {
                resolver(id, src);
            }
        }
        let mut host = self.host.borrow_mut();
        if host.resolver.is_none() {
            host.resolver = Some(resolver);
        }
    }

    /// Runs `f` on editor `id` and redraws it.
    pub fn update<R>(&self, id: i32, f: impl FnOnce(&mut NoteEditor) -> R) -> Option<R> {
        let r = self.with(id, |slot| f(&mut slot.editor))?;
        self.sync(id);
        Some(r)
    }

    /// Takes the fonts, sizes and direction of the window's theme for every
    /// editor. Call it after `theme::apply`.
    pub fn apply_theme<C>(&self, component: &C)
    where
        C: ComponentHandle,
        for<'a> Theme<'a>: slint::Global<'a, C>,
        for<'a> Device<'a>: slint::Global<'a, C>,
    {
        let theme = component.global::<Theme>();
        let prose = theme.get_main().prose;
        let body = match prose.face {
            Typeface::Sans => theme.get_sans_font_family(),
            Typeface::Serif => theme.get_serif_font_family(),
            Typeface::Mono => theme.get_mono_font_family(),
        };
        let fonts = EditorFonts {
            body: body.to_string(),
            heading: theme.get_heading_font_family().to_string(),
            mono: theme.get_mono_font_family().to_string(),
            size: prose.size,
            line_height: prose.line_height,
        };
        let rtl = component.global::<Device>().get_right_to_left();
        let ids: Vec<i32> = (0..self.host.borrow().slots.len() as i32).collect();
        for id in ids {
            self.update(id, |e| {
                e.set_right_to_left(rtl);
                e.set_fonts(fonts.clone());
            });
        }
    }

    fn with<R>(&self, id: i32, f: impl FnOnce(&mut Slot) -> R) -> Option<R> {
        let mut host = self.host.borrow_mut();
        let slot = host.slots.get_mut(usize::try_from(id).ok()?)?.as_mut()?;
        Some(f(slot))
    }

    fn key(&self, id: i32, key: &EditorKey) -> i32 {
        let mods = SlintModifiers {
            control: key.control,
            alt: key.alt,
            shift: key.shift,
            meta: key.meta,
        };
        let os = self.host.borrow().os;
        let Some(event) = KeyEvent::from_slint(&key.text, mods, false, os) else {
            return 0;
        };
        let Some((outcome, shortcuts)) =
            self.with(id, |slot| (slot.editor.key(&event), slot.shortcuts.clone()))
        else {
            return 0;
        };
        match outcome {
            KeyOutcome::Handled => {
                self.sync(id);
                1
            }
            KeyOutcome::Input => 2,
            KeyOutcome::Copy => 3,
            KeyOutcome::Cut => 4,
            KeyOutcome::Unhandled => {
                // The registry runs bindings that may update this editor, so
                // no editor is borrowed here.
                let handled =
                    shortcuts.is_some_and(|(registry, scope)| registry.key_pressed(&event, scope));
                i32::from(handled)
            }
        }
    }

    fn pointer(&self, id: i32, kind: i32, x: f32, y: f32, shift: bool, time: u64) {
        self.with(id, |slot| match kind {
            0 => {
                let clicks = match slot.last_click {
                    Some((t, lx, ly, n))
                        if time.saturating_sub(t) <= CLICK_TIME_MS
                            && (x - lx).abs() <= CLICK_DISTANCE
                            && (y - ly).abs() <= CLICK_DISTANCE =>
                    {
                        n % 3 + 1
                    }
                    _ => 1,
                };
                slot.last_click = Some((time, x, y, clicks));
                slot.editor
                    .pointer_down(x, y, if shift { 1 } else { clicks }, shift);
            }
            1 => slot.editor.pointer_drag(x, y),
            _ => slot.editor.pointer_up(),
        });
        self.sync(id);
    }

    /// Sends editor `id`'s current state to its row of `KitEditor.views`.
    fn sync(&self, id: i32) {
        let mut host = self.host.borrow_mut();
        let Ok(i) = usize::try_from(id) else { return };
        let views = host.views.clone();
        let Some(Some(slot)) = host.slots.get_mut(i) else {
            return;
        };
        let ed = &slot.editor;

        let n = ed.paragraph_count();
        let want: Vec<(u64, f32, (usize, usize))> = (0..n)
            .map(|p| {
                let (y, _, stamp) = ed.paragraph_box(p);
                let lines = if ed.near_viewport(p) {
                    let l = ed.lines_near_viewport(p);
                    (l.start, l.end)
                } else {
                    (0, 0)
                };
                (stamp, y, lines)
            })
            .collect();
        // A Slint `for` keeps its elements when a row is replaced by one
        // holding a different model of the same length, and they keep
        // showing the old data. So each row keeps one runs model, refilled
        // in place.
        let fill = |p: usize, runs: &VecModel<EditorRun>| {
            let list: Vec<EditorRun> = if ed.near_viewport(p) {
                ed.runs_near_viewport(p).iter().map(run).collect()
            } else {
                Vec::new()
            };
            // Only the rows that changed, so Slint keeps the shaped text of
            // the rest of a long paragraph.
            for (k, r) in list.iter().enumerate() {
                match runs.row_data(k) {
                    Some(old) if old == *r => {}
                    Some(_) => runs.set_row_data(k, r.clone()),
                    None => runs.push(r.clone()),
                }
            }
            for k in (list.len()..runs.row_count()).rev() {
                runs.remove(k);
            }
        };
        let row = |p: usize, runs: &Rc<VecModel<EditorRun>>| {
            let (y, h, _) = ed.paragraph_box(p);
            EditorPara {
                y,
                h,
                runs: ModelRc::from(runs.clone()),
            }
        };
        // Paragraphs keep their stamp until laid out again, so the rows an
        // edit left alone are found from both ends.
        let old = &slot.sent;
        let prefix = old
            .iter()
            .zip(&want)
            .take_while(|(a, b)| a.0 == b.0)
            .count();
        let suffix = old[prefix..]
            .iter()
            .rev()
            .zip(want[prefix..].iter().rev())
            .take_while(|(a, b)| a.0 == b.0)
            .count();
        let (old_mid, new_mid) = (old.len() - prefix - suffix, n - prefix - suffix);
        for k in (new_mid..old_mid).rev() {
            slot.paras.remove(prefix + k);
            slot.runs.remove(prefix + k);
        }
        for k in 0..new_mid {
            let p = prefix + k;
            if k < old_mid {
                fill(p, &slot.runs[p]);
                slot.paras.set_row_data(p, row(p, &slot.runs[p]));
            } else {
                let runs = Rc::new(VecModel::default());
                fill(p, &runs);
                slot.paras.insert(p, row(p, &runs));
                slot.runs.insert(p, runs);
            }
        }
        for p in (0..prefix).chain(n - suffix..n) {
            let o = slot.sent[if p < prefix { p } else { p + old_mid - new_mid }];
            if o.2 != want[p].2 {
                fill(p, &slot.runs[p]);
            }
            if o.1 != want[p].1 {
                slot.paras.set_row_data(p, row(p, &slot.runs[p]));
            }
        }
        slot.sent = want;

        let marks: Vec<EditorMark> = ed
            .selection_rects()
            .into_iter()
            .map(|r| mark(r, 0))
            .chain(ed.preedit_rects().into_iter().map(|r| mark(r, 1)))
            .collect();
        slot.marks.set_vec(marks);
        let items: Vec<EditorItem> = ed
            .items()
            .into_iter()
            .map(|it| EditorItem {
                x: it.rect.x,
                y: it.rect.y,
                w: it.rect.w,
                h: it.rect.h,
                kind: match it.kind {
                    ItemKind::Reference => 0,
                    ItemKind::Task { .. } => 1,
                },
                label: it.label.into(),
                checked: matches!(it.kind, ItemKind::Task { checked: true }),
                at: it.at as i32,
                text_y: it.text_y,
                text_size: it.text_style.size,
                family: it.text_style.family.into(),
            })
            .collect();
        if slot.items.iter().ne(items.iter().cloned()) {
            slot.items.set_vec(items);
        }
        let images: Vec<EditorImage> = ed
            .images()
            .into_iter()
            .map(|im| EditorImage {
                x: im.rect.x,
                y: im.rect.y,
                w: im.rect.w,
                h: im.rect.h,
                source: slot.pictures.get(&im.src).cloned().unwrap_or_default(),
                alt: im.alt.into(),
                state: match im.status {
                    ImageStatus::Loading => 0,
                    ImageStatus::Ready { .. } => 1,
                    ImageStatus::Failed => 2,
                },
            })
            .collect();
        if slot.images.iter().ne(images.iter().cloned()) {
            slot.images.set_vec(images);
        }
        let (text, anchor, focus) = ed.accessible_text();
        let (kept, bytes) = window(&text, focus, slot.window.take());
        slot.window = Some(kept);
        slot.window_at = bytes.start;
        // The selection may reach past the window; a copy or cut stages all
        // of it in the input instead.
        let anchor = anchor.clamp(bytes.start, bytes.end);
        let view = EditorView {
            paras: ModelRc::from(slot.paras.clone()),
            marks: ModelRc::from(slot.marks.clone()),
            items: ModelRc::from(slot.items.clone()),
            images: ModelRc::from(slot.images.clone()),
            caret: mark(ed.caret(), 0),
            scroll: ed.scroll(),
            content_height: ed.content_height(),
            text: text[bytes.clone()].into(),
            anchor: (anchor - bytes.start) as i32,
            focus: (focus - bytes.start) as i32,
            source_mode: ed.source_mode(),
        };
        drop(host);
        views.set_row_data(i, view);
        self.resolve(id);
    }
}

fn run(r: &super::layout::Run) -> EditorRun {
    let TextStyle {
        family,
        size,
        weight,
        italic,
        tone,
        highlight,
    } = &r.style;
    EditorRun {
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        highlight: *highlight,
        text: r.text.as_str().into(),
        family: family.as_str().into(),
        size: *size,
        weight: i32::from(*weight),
        italic: *italic,
        tone: *tone as i32,
    }
}

/// The part of `text` the hidden input holds around the caret at `focus`,
/// and its bytes. `prev`, the part it held before, is kept while the caret
/// stays in its middle.
fn window(text: &str, focus: usize, prev: Option<Window>) -> (Window, Range<usize>) {
    let starts: Vec<usize> = std::iter::once(0)
        .chain(text.match_indices('\n').map(|(i, _)| i + 1))
        .collect();
    let n = starts.len();
    let bytes = |l: &Range<usize>| starts[l.start]..starts.get(l.end).map_or(text.len(), |s| s - 1);
    let caret = starts.partition_point(|&s| s <= focus) - 1;
    let line = bytes(&(caret..caret + 1));

    if line.len() > WINDOW_BYTES {
        let at = focus - line.start;
        let kept = prev
            .and_then(|p| p.cut.filter(|_| p.lines == (caret..caret + 1)))
            .filter(|c| {
                let top = if c.start == 0 {
                    0
                } else {
                    c.start + WINDOW_MARGIN_BYTES
                };
                let bottom = if c.end == line.len() {
                    line.len()
                } else {
                    c.end.saturating_sub(WINDOW_MARGIN_BYTES)
                };
                c.end <= line.len()
                    && (top..=bottom).contains(&at)
                    && grapheme_boundary(text, line.start + c.start)
                    && grapheme_boundary(text, line.start + c.end)
            })
            .unwrap_or_else(|| {
                let half = WINDOW_BYTES / 2;
                let start = if at <= half {
                    line.start
                } else {
                    cut_start(text, focus - half).min(focus)
                };
                let end = if line.len() - at <= half {
                    line.end
                } else {
                    cut_end(text, focus + half).max(focus)
                };
                start - line.start..end - line.start
            });
        let b = line.start + kept.start..line.start + kept.end;
        let w = Window {
            lines: caret..caret + 1,
            cut: Some(kept),
        };
        return (w, b);
    }

    if let Some(p) = prev.filter(|p| p.cut.is_none() && p.lines.end <= n) {
        let p = p.lines;
        let top = if p.start == 0 {
            0
        } else {
            p.start + WINDOW_MARGIN
        };
        let bottom = if p.end == n {
            n
        } else {
            p.end.saturating_sub(WINDOW_MARGIN)
        };
        if (top..bottom).contains(&caret) && bytes(&p).len() <= WINDOW_BYTES {
            let b = bytes(&p);
            return (
                Window {
                    lines: p,
                    cut: None,
                },
                b,
            );
        }
    }
    let mut w = caret..caret + 1;
    for _ in 0..WINDOW_LINES {
        if w.start > 0 && bytes(&(w.start - 1..w.end)).len() <= WINDOW_BYTES {
            w.start -= 1;
        }
        if w.end < n && bytes(&(w.start..w.end + 1)).len() <= WINDOW_BYTES {
            w.end += 1;
        }
    }
    let b = bytes(&w);
    (
        Window {
            lines: w,
            cut: None,
        },
        b,
    )
}

fn grapheme_boundary(text: &str, at: usize) -> bool {
    text.is_char_boundary(at)
        && unicode_segmentation::GraphemeCursor::new(at, text.len(), true)
            .is_boundary(text, 0)
            .unwrap_or(false)
}

/// The start of a word just after `at`, or else a grapheme boundary there.
fn cut_start(text: &str, at: usize) -> usize {
    let at = crate::text::step(text, at, true);
    text[at..]
        .char_indices()
        .take_while(|(i, _)| *i < WORD_SEARCH)
        .find(|(_, c)| c.is_whitespace())
        .map(|(i, c)| at + i + c.len_utf8())
        .filter(|&p| grapheme_boundary(text, p))
        .unwrap_or(at)
}

/// The end of a word just before `at`, or else a grapheme boundary there.
fn cut_end(text: &str, at: usize) -> usize {
    let at = crate::text::step(text, at, false);
    let from = at.saturating_sub(WORD_SEARCH);
    text[..at]
        .char_indices()
        .rev()
        .take_while(|(i, _)| *i >= from)
        .find(|(_, c)| c.is_whitespace())
        .map(|(i, _)| i)
        .filter(|&p| grapheme_boundary(text, p))
        .unwrap_or(at)
}

fn mark(r: Rect, kind: i32) -> EditorMark {
    EditorMark {
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        kind,
    }
}
