//! The editor surface: parley layouts per paragraph, editing on the Markdown
//! source, and the Slint models for both drawing approaches.

use std::cell::{Cell, RefCell};
use std::ops::Range;
use std::rc::Rc;
use std::time::{Duration, Instant};

use parley::{
    Affinity, Alignment, AlignmentOptions, Cursor, FontContext, FontWeight, InlineBox, InlineBoxKind, Layout,
    LayoutContext, LineHeight, PositionedLayoutItem, Selection, StyleProperty,
};
use slint::platform::Key;
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use crate::doc::{Doc, ItemKind, Line, Seg};
use crate::raster::Rasterizer;
use crate::{Editor, Item, Mark, Para, Run};

pub type Brush = [u8; 4];

pub const BODY: f32 = 15.0;
pub const PAD: f32 = 48.0;
const PILL_H: f32 = 20.0;
const TASK_W: f32 = 22.0;

pub struct ParaLayout {
    pub layout: Layout<Brush>,
    pub y: f32,
    pub h: f32,
}

pub struct Surface {
    pub doc: Doc,
    fcx: FontContext,
    lcx: LayoutContext<Brush>,
    pub paras: Vec<ParaLayout>,
    pub width: f32,
    pub view_h: f32,
    pub scale: f32,
    pub scroll: f32,
    pub raster: bool,
    /// Source offsets.
    pub anchor: usize,
    pub focus: usize,
    preedit: String,
    rows: Vec<Para>,
    /// Whether each row currently carries content (near the viewport).
    shown: Vec<bool>,
    para_model: Rc<VecModel<Para>>,
    mark_model: Rc<VecModel<Mark>>,
    item_model: Rc<VecModel<Item>>,
    rasterizer: Rasterizer,
    pub caret: Mark,
    pub copy_staged: bool,
    /// Time spent in layout and model updates since the last `take_work`.
    work: Cell<Duration>,
}

fn sync<T: Clone + PartialEq + 'static>(model: &VecModel<T>, new: Vec<T>) {
    if model.row_count() == new.len() {
        for (i, v) in new.into_iter().enumerate() {
            if model.row_data(i).as_ref() != Some(&v) {
                model.set_row_data(i, v);
            }
        }
    } else {
        model.set_vec(new);
    }
}

impl Surface {
    pub fn new(src: String, width: f32, view_h: f32, scale: f32, raster: bool) -> Surface {
        let mut s = Surface {
            doc: Doc::new(src),
            fcx: FontContext::new(),
            lcx: LayoutContext::new(),
            paras: Vec::new(),
            width,
            view_h,
            scale,
            scroll: 0.0,
            raster,
            anchor: 0,
            focus: 0,
            preedit: String::new(),
            rows: Vec::new(),
            shown: Vec::new(),
            para_model: Rc::new(VecModel::default()),
            mark_model: Rc::new(VecModel::default()),
            item_model: Rc::new(VecModel::default()),
            rasterizer: Rasterizer::default(),
            caret: Mark::default(),
            copy_staged: false,
            work: Cell::new(Duration::ZERO),
        };
        let lines: Vec<Line> = s.doc.lines.clone();
        s.paras = lines.iter().map(|l| s.build(l, None)).collect();
        s.restack(0);
        s.rows = (0..s.paras.len()).map(|i| s.row(i)).collect();
        s.shown = (0..s.paras.len()).map(|i| s.visible(i)).collect();
        s.para_model.set_vec(s.rows.clone());
        s
    }

    fn text_w(&self) -> f32 {
        self.width - 2.0 * PAD
    }

    fn label_width(&mut self, label: &str) -> f32 {
        let mut b = self.lcx.ranged_builder(&mut self.fcx, label, 1.0, true);
        b.push_default(StyleProperty::FontSize(13.0));
        let mut l: Layout<Brush> = b.build(label);
        l.break_all_lines(None);
        l.width() + 16.0
    }

    /// Lays out one paragraph; `preedit` is inserted at a display offset.
    fn build(&mut self, line: &Line, preedit: Option<(usize, &str)>) -> ParaLayout {
        let mut text = line.disp.clone();
        let mut shift_from = usize::MAX;
        let mut shift = 0;
        if let Some((at, p)) = preedit {
            text.insert_str(at, p);
            shift_from = at;
            shift = p.len();
        }
        let mut boxes = Vec::new();
        for (i, s) in line.segs.iter().enumerate() {
            if let Seg::Item { disp, kind, label, .. } = s {
                let w = match kind {
                    ItemKind::Pill => self.label_width(label),
                    ItemKind::Task { .. } => TASK_W,
                };
                let index = if *disp > shift_from { disp + shift } else { *disp };
                boxes.push(InlineBox { id: i as u64, kind: InlineBoxKind::InFlow, index, width: w, height: PILL_H });
            }
        }
        let size = if line.heading > 0 { BODY * (1.7 - 0.15 * line.heading as f32) } else { BODY };
        let mut b = self.lcx.ranged_builder(&mut self.fcx, &text, 1.0, true);
        b.push_default(StyleProperty::FontSize(size));
        b.push_default(StyleProperty::LineHeight(LineHeight::FontSizeRelative(1.5)));
        if line.heading > 0 {
            b.push_default(StyleProperty::FontWeight(FontWeight::BOLD));
        }
        for bx in boxes {
            b.push_inline_box(bx);
        }
        let mut layout = b.build(&text);
        layout.break_all_lines(Some(self.width - 2.0 * PAD));
        layout.align(Alignment::Start, AlignmentOptions::default());
        let h = layout.height().max(size * 1.5);
        ParaLayout { layout, y: 0.0, h }
    }

    fn restack(&mut self, from: usize) {
        let mut y = if from == 0 { PAD } else { self.paras[from - 1].y + self.paras[from - 1].h };
        for p in &mut self.paras[from..] {
            p.y = y;
            y += p.h;
        }
    }

    pub fn content_height(&self) -> f32 {
        self.paras.last().map_or(0.0, |p| p.y + p.h) + PAD
    }

    fn visible(&self, i: usize) -> bool {
        let p = &self.paras[i];
        p.y + p.h >= self.scroll - self.view_h && p.y <= self.scroll + 2.0 * self.view_h
    }

    /// The model row for paragraph `i`; content only while near the viewport.
    fn row(&mut self, i: usize) -> Para {
        let (y, h) = (self.paras[i].y, self.paras[i].h);
        let mut row = Para { y, h, ..Default::default() };
        if !self.visible(i) {
            return row;
        }
        let weight = if self.doc.lines[i].heading > 0 { 700 } else { 400 };
        if self.raster {
            let w = self.text_w();
            let buf = self.rasterizer.paint(&self.paras[i].layout, w, h, self.scale);
            row.img = slint::Image::from_rgba8_premultiplied(buf);
            row.img_w = w;
        } else {
            let disp = self.display_text(i);
            let mut runs = Vec::new();
            for line in self.paras[i].layout.lines() {
                for item in line.items() {
                    let PositionedLayoutItem::GlyphRun(gr) = item else { continue };
                    let run = gr.run();
                    let text = disp[run.text_range()].trim_end_matches('\n');
                    if text.trim().is_empty() {
                        continue;
                    }
                    runs.push(Run {
                        x: (gr.offset() + PAD).into(),
                        y: (gr.baseline() - run.metrics().ascent).into(),
                        text: text.into(),
                        size: run.font_size().into(),
                        weight,
                    });
                }
            }
            row.runs = ModelRc::new(VecModel::from(runs));
        }
        row
    }

    fn display_text(&self, i: usize) -> String {
        let line = &self.doc.lines[i];
        if !self.preedit.is_empty() && i == self.doc.line_of(self.focus) {
            let (d, _) = line.to_disp(self.focus - line.start);
            let mut t = line.disp.clone();
            t.insert_str(d, &self.preedit);
            t
        } else {
            line.disp.clone()
        }
    }

    pub fn models(&self) -> (ModelRc<Para>, ModelRc<Mark>, ModelRc<Item>) {
        (self.para_model.clone().into(), self.mark_model.clone().into(), self.item_model.clone().into())
    }

    // ---- geometry ----

    /// Caret rectangle in content coordinates for a source offset.
    fn caret_rect(&self, off: usize) -> Mark {
        let li = self.doc.line_of(off);
        let line = &self.doc.lines[li];
        let p = &self.paras[li];
        let (mut d, after) = line.to_disp(off - line.start);
        if !self.preedit.is_empty() && off == self.focus {
            d += self.preedit.len();
        }
        let item_box = |id: usize| {
            p.layout.lines().flat_map(|l| l.items().collect::<Vec<_>>()).find_map(|it| match it {
                PositionedLayoutItem::InlineBox(b) if b.id == id as u64 => Some(b),
                _ => None,
            })
        };
        let item_idx = line.segs.iter().position(|s| match s {
            Seg::Item { src, .. } => if after { src.end == off - line.start } else { src.start == off - line.start },
            _ => false,
        });
        let h = BODY * 1.4;
        if let Some(b) = item_idx.and_then(item_box) {
            let x = if after { b.x + b.width } else { b.x };
            return Mark { x: x + PAD, y: p.y + b.y + b.height - h + 2.0, w: 1.5, h, kind: 0 };
        }
        let g = Cursor::from_byte_index(&p.layout, d, Affinity::Downstream).geometry(&p.layout, 1.5);
        Mark { x: g.x0 as f32 + PAD, y: p.y + g.y0 as f32, w: 1.5, h: (g.y1 - g.y0) as f32, kind: 0 }
    }

    /// Source offset under a content-space point.
    pub fn hit(&self, x: f32, y: f32) -> usize {
        let li = self.paras.partition_point(|p| p.y <= y).saturating_sub(1);
        let p = &self.paras[li];
        let line = &self.doc.lines[li];
        let (lx, ly) = (x - PAD, (y - p.y).clamp(0.0, p.h - 0.5));
        for l in p.layout.lines() {
            for it in l.items() {
                if let PositionedLayoutItem::InlineBox(b) = it {
                    if lx >= b.x && lx <= b.x + b.width && ly >= l.metrics().block_min_coord && ly <= l.metrics().block_min_coord + l.metrics().line_height {
                        if let Some(Seg::Item { src, .. }) = line.segs.get(b.id as usize) {
                            let after = lx > b.x + b.width / 2.0;
                            return line.start + if after { src.end } else { src.start };
                        }
                    }
                }
            }
        }
        let c = Cursor::from_point(&p.layout, lx, ly);
        line.start + line.to_src(c.index(), false)
    }

    fn selection_marks(&self) -> Vec<Mark> {
        let (s, e) = (self.anchor.min(self.focus), self.anchor.max(self.focus));
        let mut out = Vec::new();
        if s != e {
            let (l0, l1) = (self.doc.line_of(s), self.doc.line_of(e));
            for li in l0..=l1 {
                if !self.visible(li) {
                    continue;
                }
                let line = &self.doc.lines[li];
                let p = &self.paras[li];
                let a = if li == l0 { line.to_disp(s - line.start).0 } else { 0 };
                let b = if li == l1 { line.to_disp(e - line.start).0 } else { line.disp.len() };
                let sel = Selection::new(
                    Cursor::from_byte_index(&p.layout, a, Affinity::Downstream),
                    Cursor::from_byte_index(&p.layout, b, Affinity::Upstream),
                );
                let before = out.len();
                for (r, _) in sel.geometry(&p.layout) {
                    out.push(Mark {
                        x: (r.x0 as f32 + PAD).into(),
                        y: (p.y + r.y0 as f32).into(),
                        w: ((r.x1 - r.x0) as f32).into(),
                        h: ((r.y1 - r.y0) as f32).into(),
                        kind: 0,
                    });
                }
                if li < l1 {
                    // The line break itself, so empty paragraphs show as selected.
                    let (x, y, h) = match out[before..].last() {
                        Some(m) => (m.x + m.w, m.y, m.h),
                        None => (PAD, p.y, p.h),
                    };
                    out.push(Mark { x, y, w: 6.0, h, kind: 0 });
                }
            }
        }
        if !self.preedit.is_empty() {
            let li = self.doc.line_of(self.focus);
            let line = &self.doc.lines[li];
            let p = &self.paras[li];
            let d = line.to_disp(self.focus - line.start).0;
            let sel = Selection::new(
                Cursor::from_byte_index(&p.layout, d, Affinity::Downstream),
                Cursor::from_byte_index(&p.layout, d + self.preedit.len(), Affinity::Upstream),
            );
            for (r, _) in sel.geometry(&p.layout) {
                out.push(Mark {
                    x: (r.x0 as f32 + PAD).into(),
                    y: p.y + r.y1 as f32 - 2.0,
                    w: (r.x1 - r.x0) as f32,
                    h: 1.5,
                    kind: 1,
                });
            }
        }
        out
    }

    fn items(&self) -> Vec<Item> {
        let mut out = Vec::new();
        for (li, p) in self.paras.iter().enumerate() {
            if !self.visible(li) {
                continue;
            }
            let line = &self.doc.lines[li];
            for l in p.layout.lines() {
                for it in l.items() {
                    let PositionedLayoutItem::InlineBox(b) = it else { continue };
                    let Some(Seg::Item { src, kind, label, .. }) = line.segs.get(b.id as usize) else { continue };
                    let (k, checked) = match kind {
                        ItemKind::Pill => (0, false),
                        ItemKind::Task { checked } => (1, *checked),
                    };
                    out.push(Item {
                        x: (b.x + PAD).into(),
                        y: (p.y + b.y).into(),
                        w: b.width.into(),
                        h: b.height.into(),
                        kind: k,
                        label: label.as_str().into(),
                        checked,
                        src: (line.start + src.start) as i32,
                    });
                }
            }
        }
        out
    }

    // ---- editing ----

    fn refresh_lines(&mut self, first: usize, old_count: usize, new_count: usize) {
        let lines: Vec<Line> = self.doc.lines[first..first + new_count].to_vec();
        let focus_line = self.doc.line_of(self.focus);
        let fresh: Vec<ParaLayout> = lines
            .iter()
            .enumerate()
            .map(|(k, l)| {
                let pre = (!self.preedit.is_empty() && first + k == focus_line)
                    .then(|| (l.to_disp(self.focus - l.start).0, self.preedit.clone()));
                self.build(l, pre.as_ref().map(|(d, s)| (*d, s.as_str())))
            })
            .collect();
        let heights_same =
            old_count == new_count && fresh.iter().zip(&self.paras[first..]).all(|(a, b)| a.h == b.h);
        self.paras.splice(first..first + old_count, fresh);
        self.restack(first);
        // Model rows: rebuild the edited ones, then move the rest if needed.
        if old_count == new_count {
            for k in 0..new_count {
                let r = self.row(first + k);
                self.para_model.set_row_data(first + k, r.clone());
                self.rows[first + k] = r;
                self.shown[first + k] = self.visible(first + k);
            }
        } else {
            for _ in 0..old_count {
                self.para_model.remove(first);
                self.rows.remove(first);
                self.shown.remove(first);
            }
            for k in 0..new_count {
                let r = self.row(first + k);
                self.para_model.insert(first + k, r.clone());
                self.rows.insert(first + k, r);
                self.shown.insert(first + k, self.visible(first + k));
            }
        }
        if !heights_same {
            self.reflow_rows(first + new_count);
        }
    }

    /// Moves rows after a height change; builds or drops content for rows
    /// that entered or left the area near the viewport.
    fn reflow_rows(&mut self, from: usize) {
        for i in from..self.paras.len() {
            let y = self.paras[i].y;
            let vis = self.visible(i);
            if vis != self.shown[i] {
                let r = self.row(i);
                self.para_model.set_row_data(i, r.clone());
                self.rows[i] = r;
                self.shown[i] = vis;
            } else if self.rows[i].y != y {
                self.rows[i].y = y;
                self.para_model.set_row_data(i, self.rows[i].clone());
            }
        }
    }

    pub fn set_scroll(&mut self, scroll: f32) {
        self.scroll = scroll.clamp(0.0, (self.content_height() - self.view_h).max(0.0));
        self.reflow_rows(0);
    }

    fn replace(&mut self, range: Range<usize>, text: &str) {
        let sp = self.doc.replace(range.clone(), text);
        self.anchor = range.start + text.len();
        self.focus = self.anchor;
        self.refresh_lines(sp.first, sp.old_count, sp.new_count);
    }

    fn selection(&self) -> Range<usize> {
        self.anchor.min(self.focus)..self.anchor.max(self.focus)
    }

    pub fn insert(&mut self, text: &str) {
        self.replace(self.selection(), text);
    }

    pub fn backspace(&mut self) {
        let r = self.selection();
        if !r.is_empty() {
            return self.replace(r, "");
        }
        if r.start == 0 {
            return;
        }
        let line = &self.doc.lines[self.doc.line_of(r.start)];
        let rel = r.start - line.start;
        let from = match line.item_ending_at(rel) {
            Some(item) => line.start + item.start,
            None => r.start - self.doc.src[..r.start].chars().next_back().map_or(1, char::len_utf8),
        };
        self.replace(from..r.start, "");
    }

    fn step(&self, off: usize, forward: bool) -> usize {
        let line = &self.doc.lines[self.doc.line_of(off)];
        let rel = off - line.start;
        if forward {
            if rel >= line.len {
                return (off + 1).min(self.doc.src.len());
            }
            if let Some(item) = line.item_starting_at(rel) {
                return line.start + item.end;
            }
            off + self.doc.src[off..].chars().next().map_or(1, char::len_utf8)
        } else {
            if rel == 0 {
                return off.saturating_sub(1);
            }
            if let Some(item) = line.item_ending_at(rel) {
                return line.start + item.start;
            }
            off - self.doc.src[..off].chars().next_back().map_or(1, char::len_utf8)
        }
    }

    pub fn selected_text(&self) -> &str {
        &self.doc.src[self.selection()]
    }

    pub fn toggle_task(&mut self, src: usize) {
        let li = self.doc.line_of(src);
        let start = self.doc.lines[li].start;
        let mark = if self.doc.src.as_bytes()[start + 3] == b'x' { " " } else { "x" };
        let (a, f) = (self.anchor, self.focus);
        self.replace(start + 3..start + 4, mark);
        self.anchor = a;
        self.focus = f;
    }

    pub fn set_preedit(&mut self, text: &str) {
        if self.preedit == text {
            return;
        }
        self.preedit = text.to_string();
        let li = self.doc.line_of(self.focus);
        self.refresh_lines(li, 1, 1);
    }

    pub fn preedit(&self) -> &str {
        &self.preedit
    }

    pub fn take_work(&self) -> Duration {
        self.work.replace(Duration::ZERO)
    }

    /// Recomputes caret, selection and inline items and pushes them to the UI.
    pub fn publish(&mut self, ui: &Editor) {
        self.caret = self.caret_rect(self.focus);
        ui.set_caret(self.caret.clone());
        ui.set_scroll(self.scroll.into());
        sync(&self.mark_model, self.selection_marks());
        sync(&self.item_model, self.items());
        ui.set_plain(SharedString::from(self.doc.src.as_str()));
    }

    pub fn glyph_cache(&self) -> usize {
        self.rasterizer.cached_glyphs()
    }
}

/// Wires the Slint callbacks to the surface.
pub fn attach(ui: &Editor, s: Rc<RefCell<Surface>>) {
    {
        let st = s.borrow();
        let (p, m, i) = st.models();
        ui.set_paras(p);
        ui.set_marks(m);
        ui.set_items(i);
        ui.set_raster(st.raster);
    }
    s.borrow_mut().publish(ui);

    let timed = |s: &Rc<RefCell<Surface>>, ui: &Editor, f: &dyn Fn(&mut Surface)| {
        let t = Instant::now();
        let mut st = s.borrow_mut();
        f(&mut st);
        st.publish(ui);
        st.work.set(st.work.get() + t.elapsed());
    };

    let (w, st) = (ui.as_weak(), s.clone());
    ui.on_typed(move |text| {
        let ui = w.unwrap();
        timed(&st, &ui, &|s| {
            s.copy_staged = false;
            s.insert(&text)
        });
    });

    let (w, st) = (ui.as_weak(), s.clone());
    ui.on_preedit_changed(move |text| {
        let ui = w.unwrap();
        timed(&st, &ui, &|s| s.set_preedit(&text));
    });

    let (w, st) = (ui.as_weak(), s.clone());
    ui.on_key(move |text, shift, ctrl| {
        let ui = w.unwrap();
        if st.borrow().copy_staged {
            st.borrow_mut().copy_staged = false;
            ui.invoke_clear_stage();
        }
        let k = |key: Key| text == SharedString::from(key);
        if ctrl {
            if text == "c" && !st.borrow().selected_text().is_empty() {
                let sel = st.borrow().selected_text().to_string();
                ui.invoke_stage_copy(sel.into());
                st.borrow_mut().copy_staged = true;
                return false; // the hidden input copies it
            }
            if text == "v" {
                return false; // the hidden input pastes, `typed` inserts
            }
            if text == "a" {
                timed(&st, &ui, &|s| {
                    s.anchor = 0;
                    s.focus = s.doc.src.len();
                });
                return true;
            }
            return true;
        }
        let handled = if k(Key::Backspace) {
            timed(&st, &ui, &|s| s.backspace());
            true
        } else if k(Key::Return) {
            timed(&st, &ui, &|s| s.insert("\n"));
            true
        } else if k(Key::LeftArrow) || k(Key::RightArrow) {
            let fwd = k(Key::RightArrow);
            timed(&st, &ui, &|s| {
                let r = s.selection();
                s.focus = if !shift && !r.is_empty() {
                    if fwd { r.end } else { r.start }
                } else {
                    s.step(s.focus, fwd)
                };
                if !shift {
                    s.anchor = s.focus;
                }
            });
            true
        } else {
            // Up/Down, Home/End, Delete, Tab are not part of the spike.
            text.chars().next().is_some_and(|c| ('\u{F700}'..='\u{F8FF}').contains(&c))
        };
        handled
    });

    let (w, st) = (ui.as_weak(), s.clone());
    ui.on_press(move |x, y, shift| {
        let ui = w.unwrap();
        timed(&st, &ui, &|s| {
            let off = s.hit(x, y);
            s.focus = off;
            if !shift {
                s.anchor = off;
            }
        });
    });

    let (w, st) = (ui.as_weak(), s.clone());
    ui.on_drag(move |x, y| {
        let ui = w.unwrap();
        timed(&st, &ui, &|s| s.focus = s.hit(x, y));
    });

    let (w, st) = (ui.as_weak(), s.clone());
    ui.on_toggle(move |src| {
        let ui = w.unwrap();
        timed(&st, &ui, &|s| s.toggle_task(src as usize));
    });
}
