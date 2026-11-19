//! Editor surface spike.
//!
//! `editor-surface bench a|b [shot.png]` measures typing and selection drags on
//! the headless software renderer, approach A (`Text` runs) or B (rasterised
//! paragraphs). `editor-surface ime <out-dir>` checks IME composition, the
//! cursor rectangle sent to the input method, and copy/paste through the
//! testing backend. Nothing opens a window or sends input outside the process.

mod doc;
mod raster;
mod surface;

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;
use std::time::{Duration, Instant};

use slint::platform::software_renderer::{MinimalSoftwareWindow, RepaintBufferType};
use slint::platform::{Key, Platform, PointerEventButton, WindowAdapter, WindowEvent};
use slint::{ComponentHandle, LogicalPosition, PhysicalSize, Rgb8Pixel, SharedString};

use surface::{attach, Surface, PAD};

slint::include_modules!();

const W: f32 = 1100.0;
const H: f32 = 740.0;
const SCALE: f32 = 1.33;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("bench") => bench(args.get(2).map(String::as_str) == Some("b"), args.get(3).map(Path::new)),
        Some("ime") => ime(Path::new(args.get(2).expect("out dir"))),
        _ => eprintln!("usage: editor-surface bench a|b [shot.png] | ime <out-dir>"),
    }
}

fn rss() -> (u64, u64) {
    let s = std::fs::read_to_string("/proc/self/status").unwrap();
    let kb = |k: &str| {
        s.lines().find(|l| l.starts_with(k)).and_then(|l| l.split_whitespace().nth(1)).unwrap().parse::<u64>().unwrap()
    };
    (kb("VmRSS:"), kb("VmHWM:"))
}

struct Stats(Vec<Duration>);

impl Stats {
    fn pct(&self, p: usize) -> f64 {
        let mut v = self.0.clone();
        v.sort();
        let i = ((v.len() * p) / 100).min(v.len() - 1);
        v[i].as_secs_f64() * 1000.0
    }
    fn line(&self, name: &str) -> String {
        format!(
            "| {name} | {} | {:.2} | {:.2} | {:.2} |",
            self.0.len(),
            self.pct(50),
            self.pct(95),
            self.pct(100)
        )
    }
}

struct Bench {
    ui: Editor,
    win: Rc<MinimalSoftwareWindow>,
    surf: Rc<RefCell<Surface>>,
    buf: Vec<Rgb8Pixel>,
    size: PhysicalSize,
}

impl Bench {
    fn frame(&mut self) {
        slint::platform::update_timers_and_animations();
        let stride = self.size.width as usize;
        let buf = &mut self.buf;
        self.win.draw_if_needed(|r| {
            r.render(buf, stride);
        });
    }
    fn ev(&self, e: WindowEvent) {
        self.win.dispatch_event(e);
    }
    fn key(&self, text: SharedString) {
        self.ev(WindowEvent::KeyPressed { text: text.clone() });
        self.ev(WindowEvent::KeyReleased { text });
    }
    fn click(&mut self, x: f32, y: f32) {
        let position = LogicalPosition::new(x, y);
        self.ev(WindowEvent::PointerPressed { position, button: PointerEventButton::Left });
        self.ev(WindowEvent::PointerReleased { position, button: PointerEventButton::Left });
        self.frame();
    }
    /// One measured step: input dispatch, then the frame. Returns
    /// (total, our layout and model work, render).
    fn measure(&mut self, f: impl FnOnce(&mut Self)) -> (Duration, Duration, Duration) {
        self.surf.borrow().take_work();
        let t = Instant::now();
        f(self);
        let t_ev = t.elapsed();
        self.frame();
        let total = t.elapsed();
        (total, self.surf.borrow().take_work(), total - t_ev)
    }
    /// Window y of a paragraph's first line.
    fn line_y(&self, li: usize) -> f32 {
        let s = self.surf.borrow();
        s.paras[li].y - s.scroll + 6.0
    }
    fn png(&self, path: &Path) {
        let bytes: Vec<u8> = self.buf.iter().flat_map(|p| [p.r, p.g, p.b]).collect();
        image::save_buffer(path, &bytes, self.size.width, self.size.height, image::ExtendedColorType::Rgb8).unwrap();
        println!("wrote {}", path.display());
    }
}

fn typing(b: &mut Bench, name: &str, presses: usize, keys: [SharedString; 2], out: &mut Vec<String>) {
    let (mut tot, mut work, mut ren) = (Vec::new(), Vec::new(), Vec::new());
    let len0 = b.surf.borrow().doc.src.len();
    for i in 0..presses + 20 {
        let k = keys[i % 2].clone();
        let (t, w, r) = b.measure(|b| b.key(k));
        let len = b.surf.borrow().doc.src.len();
        assert_eq!(len, if i % 2 == 0 { len0 + 1 } else { len0 }, "{name}: key {i} did not edit the note");
        if i >= 20 {
            tot.push(t);
            work.push(w);
            ren.push(r);
        }
    }
    out.push(Stats(tot).line(&format!("{name}: key to frame")));
    out.push(Stats(work).line(&format!("{name}: layout and models")));
    out.push(Stats(ren).line(&format!("{name}: Slint render")));
}

fn bench(raster: bool, shot: Option<&Path>) {
    struct Plat(Rc<MinimalSoftwareWindow>, Instant);
    impl Platform for Plat {
        fn create_window_adapter(&self) -> Result<Rc<dyn WindowAdapter>, slint::PlatformError> {
            Ok(self.0.clone())
        }
        fn duration_since_start(&self) -> Duration {
            self.1.elapsed()
        }
    }
    let win = MinimalSoftwareWindow::new(RepaintBufferType::ReusedBuffer);
    slint::platform::set_platform(Box::new(Plat(win.clone(), Instant::now()))).unwrap();
    let (rss0, _) = rss();

    let note = doc::sample_note(200, 2000);
    let words = note.split_whitespace().filter(|w| w.chars().any(char::is_alphabetic)).count();
    let t_open = Instant::now();
    let ui = Editor::new().unwrap();
    win.dispatch_event(WindowEvent::ScaleFactorChanged { scale_factor: SCALE });
    let size = PhysicalSize::new((W * SCALE) as u32, (H * SCALE) as u32);
    win.set_size(size);
    let surf = Rc::new(RefCell::new(Surface::new(note, W, H, SCALE, raster)));
    attach(&ui, surf.clone());
    ui.invoke_focus_editor();
    let mut b = Bench { ui, win, surf, buf: vec![Rgb8Pixel::default(); (size.width * size.height) as usize], size };
    b.frame();
    let open = t_open.elapsed();
    let (lines, bytes, height) = {
        let s = b.surf.borrow();
        (s.doc.lines.len(), s.doc.src.len(), s.content_height())
    };

    let mut out = Vec::new();
    let m: SharedString = "m".into();
    let bs: SharedString = Key::Backspace.into();
    let ret: SharedString = Key::Return.into();

    // Start of the note: end of the first body paragraph (line 2).
    let y = b.line_y(2);
    b.click(W - PAD - 2.0, y);
    typing(&mut b, "Start", 200, [m.clone(), bs.clone()], &mut out);

    // Middle of a paragraph that wraps, so each key reflows the line.
    let li = {
        let s = b.surf.borrow();
        (0..s.paras.len()).find(|&i| s.paras[i].layout.len() > 1 && s.paras[i].y < H - 40.0).unwrap_or(4)
    };
    let y = b.line_y(li);
    b.click(PAD + 200.0, y);
    typing(&mut b, "Wrapping paragraph", 200, [m.clone(), bs.clone()], &mut out);

    // Enter splits the paragraph, Backspace joins it again.
    typing(&mut b, "Enter / Backspace", 60, [ret, bs.clone()], &mut out);

    // Selection drag in view: from line 2 down to the bottom of the window.
    let start_y = b.line_y(2);
    let (mut tot, mut work) = (Vec::new(), Vec::new());
    b.ev(WindowEvent::PointerPressed { position: LogicalPosition::new(PAD + 30.0, start_y), button: PointerEventButton::Left });
    b.frame();
    for step in 1..=60 {
        let y = start_y + (H - 30.0 - start_y) * step as f32 / 60.0;
        let x = PAD + 30.0 + (step % 7) as f32 * 40.0;
        let (t, w, _) = b.measure(|b| b.ev(WindowEvent::PointerMoved { position: LogicalPosition::new(x, y) }));
        tot.push(t);
        work.push(w);
    }
    let (sel_paras_view, sel_bytes) = {
        let s = b.surf.borrow();
        let (a, f) = (s.anchor.min(s.focus), s.anchor.max(s.focus));
        (s.doc.src[a..f].matches("\n\n").count(), f - a)
    };
    b.ev(WindowEvent::PointerReleased { position: LogicalPosition::new(PAD + 30.0, H - 30.0), button: PointerEventButton::Left });
    b.frame();
    out.push(Stats(tot).line(&format!("Drag in view ({sel_paras_view} paragraphs): move to frame")));
    out.push(Stats(work).line("Drag in view: layout and models"));
    if let Some(p) = shot {
        b.png(p);
    }

    // Drag with autoscroll across about 50 paragraphs: the pointer rests at
    // the bottom edge and every step scrolls one line and extends the selection.
    let start_line = 10;
    {
        let s0 = b.surf.borrow().paras[start_line].y - 100.0;
        b.surf.borrow_mut().set_scroll(s0);
        let ui = &b.ui;
        b.surf.borrow_mut().publish(ui);
    }
    b.frame();
    let y = b.line_y(start_line);
    b.ev(WindowEvent::PointerPressed { position: LogicalPosition::new(PAD + 30.0, y), button: PointerEventButton::Left });
    b.frame();
    let (mut tot, mut work) = (Vec::new(), Vec::new());
    let mut steps = 0;
    loop {
        let paras_sel = {
            let s = b.surf.borrow();
            s.doc.src[s.anchor.min(s.focus)..s.anchor.max(s.focus)].matches("\n\n").count()
        };
        if paras_sel >= 50 || steps > 400 {
            break;
        }
        steps += 1;
        let x = PAD + 100.0 + (steps % 2) as f32;
        let (t, w, _) = b.measure(|b| {
            let s = b.surf.borrow().scroll + 22.5;
            b.surf.borrow_mut().set_scroll(s);
            b.ev(WindowEvent::PointerMoved { position: LogicalPosition::new(x, H - 10.0) });
        });
        tot.push(t);
        work.push(w);
    }
    b.ev(WindowEvent::PointerReleased { position: LogicalPosition::new(PAD + 100.0, H - 10.0), button: PointerEventButton::Left });
    b.frame();
    out.push(Stats(tot).line("Drag with autoscroll across 50 paragraphs: step to frame"));
    out.push(Stats(work).line("Drag with autoscroll: layout and models"));

    // End of the note.
    {
        let h = b.surf.borrow().content_height();
        b.surf.borrow_mut().set_scroll(h);
        let ui = &b.ui;
        b.surf.borrow_mut().publish(ui);
    }
    b.frame();
    let last = b.surf.borrow().paras.len() - 1;
    let y = b.line_y(last);
    b.click(W - PAD - 2.0, y);
    typing(&mut b, "End", 200, [m, bs], &mut out);

    // Scrolling one line up and down repaints the whole window.
    let mut full = Vec::new();
    for i in 0..60 {
        let (t, _, _) = b.measure(|b| {
            let s = b.surf.borrow().scroll + if i % 2 == 0 { -22.5 } else { 22.5 };
            b.surf.borrow_mut().set_scroll(s);
            let ui = &b.ui;
            b.surf.borrow_mut().publish(ui);
        });
        full.push(t);
    }
    out.push(Stats(full).line("Scroll one line (whole window repaints)"));

    let (rss_now, hwm) = rss();
    println!("approach {}", if raster { "B (rasterised paragraphs)" } else { "A (Text runs)" });
    println!(
        "note: {words} words, {lines} source lines, {bytes} bytes, content height {height:.0} px; window {W}x{H} at scale {SCALE}"
    );
    println!("open (layout + first frame): {:.1} ms", open.as_secs_f64() * 1000.0);
    println!("autoscroll drag: {steps} steps; in-view drag selected {sel_bytes} bytes");
    if raster {
        println!("glyph masks cached: {}", b.surf.borrow().glyph_cache());
    }
    println!("RSS before UI {} MB, now {} MB, peak {} MB", rss0 / 1024, rss_now / 1024, hwm / 1024);
    println!("| Case | n | p50 ms | p95 ms | max ms |");
    println!("|---|---|---|---|---|");
    for l in out {
        println!("{l}");
    }
}

fn ime(out: &Path) {
    use i_slint_backend_testing::testing_backend::TestingWindow;
    use i_slint_backend_testing::{TestingBackend, TestingBackendOptions};
    use i_slint_core::input::{InternalKeyEvent, KeyEvent, KeyEventType};
    use i_slint_core::window::{InputMethodRequest, WindowInner};

    // The crate's own helper sits behind its `internal` feature, which does
    // not build from crates.io (it embeds fonts from the Slint repository).
    fn access_testing_window<R>(w: &slint::Window, f: impl FnOnce(&TestingWindow) -> R) -> R {
        WindowInner::from_pub(w)
            .window_adapter()
            .internal(i_slint_core::InternalToken)
            .and_then(|wa| (wa as &dyn std::any::Any).downcast_ref::<TestingWindow>())
            .map(f)
            .expect("testing backend")
    }

    std::fs::create_dir_all(out).unwrap();
    slint::platform::set_platform(Box::new(TestingBackend::new(TestingBackendOptions {
        renderer_name: Some("software".into()),
        ..Default::default()
    })))
    .unwrap();

    let ui = Editor::new().unwrap();
    ui.window().set_size(slint::LogicalSize::new(W, H));
    let surf = Rc::new(RefCell::new(Surface::new(doc::sample_note(200, 2000), W, H, 1.0, false)));
    attach(&ui, surf.clone());
    ui.show().unwrap();
    ui.invoke_focus_editor();

    let mut fails = 0;
    let mut check = |name: &str, ok: bool, detail: String| {
        println!("{} {name}: {detail}", if ok { "PASS" } else { "FAIL" });
        if !ok {
            fails += 1;
        }
    };
    let dispatch = |e: WindowEvent| ui.window().dispatch_event(e);
    let click = |x: f32, y: f32| {
        let position = LogicalPosition::new(x, y);
        dispatch(WindowEvent::PointerPressed { position, button: PointerEventButton::Left });
        dispatch(WindowEvent::PointerReleased { position, button: PointerEventButton::Left });
    };
    let last_rect = || {
        access_testing_window(ui.window(), |w| w.ime_requests()).iter().rev().find_map(|r| match r {
            InputMethodRequest::Enable(p) | InputMethodRequest::Update(p) => Some((
                p.cursor_rect_origin,
                p.cursor_rect_size,
                p.text.to_string(),
                p.preedit_text.to_string(),
            )),
            _ => None,
        })
    };
    let compose = |text: &str| {
        dispatch(WindowEvent::internal(InternalKeyEvent {
            event_type: KeyEventType::UpdateComposition,
            preedit_text: text.into(),
            ..Default::default()
        }));
    };
    let commit = |text: &str| {
        let mut key_event = KeyEvent::default();
        key_event.text = text.into();
        dispatch(WindowEvent::internal(InternalKeyEvent {
            event_type: KeyEventType::CommitComposition,
            key_event,
            ..Default::default()
        }));
    };

    // Caret into the middle of line 4.
    let y = surf.borrow().paras[4].y + 6.0;
    click(PAD + 120.0, y);
    let caret = surf.borrow().caret.clone();
    let off = surf.borrow().focus;
    let before = surf.borrow().doc.src.clone();
    let r = last_rect();
    check(
        "focus enables the input method",
        r.is_some(),
        format!("{} requests", access_testing_window(ui.window(), |w| w.ime_requests()).len()),
    );
    if let Some((o, s, text, _)) = &r {
        check(
            "cursor rectangle at the surface caret",
            (o.x - caret.x).abs() < 1.0 && (o.y - caret.y).abs() < 4.0,
            format!("IME rect ({:.1}, {:.1}) {:.1}x{:.1}, caret ({:.1}, {:.1}) h {:.1}", o.x, o.y, s.width, s.height, caret.x, caret.y, caret.h),
        );
        // Known gap: the hidden input holds no text, so none surrounds the caret.
        println!("INFO surrounding text sent to the input method: {text:?}");
    }

    compose("にほん");
    let s = surf.borrow();
    let caret2 = s.caret.clone();
    check("preedit reaches the surface", s.preedit() == "にほん", format!("preedit {:?}", s.preedit()));
    check("preedit not committed", s.doc.src == before, "source unchanged".into());
    check("caret after preedit", caret2.x > caret.x + 20.0, format!("caret x {:.1} -> {:.1}", caret.x, caret2.x));
    drop(s);
    if let Some((o, _, _, pre)) = last_rect() {
        check(
            "cursor rectangle follows the preedit",
            (o.x - caret2.x).abs() < 3.0,
            format!("IME rect x {:.1}, surface caret x {:.1}, preedit {pre:?}", o.x, caret2.x),
        );
    }
    let snap = ui.window().take_snapshot().unwrap();
    let crop_h = 200.min(snap.height());
    let bytes: Vec<u8> = snap.as_bytes()[..(snap.width() * crop_h * 4) as usize].to_vec();
    let p = out.join("ime-preedit.png");
    image::save_buffer(&p, &bytes, snap.width(), crop_h, image::ExtendedColorType::Rgba8).unwrap();
    println!("wrote {}", p.display());

    commit("日本");
    {
        let s = surf.borrow();
        check(
            "commit inserts once at the caret",
            s.doc.src.get(off..off + 6) == Some("日本") && s.doc.src.len() == before.len() + 6,
            format!("{:?}", s.doc.src.get(off.saturating_sub(4)..off + 10)),
        );
        check("preedit cleared after commit", s.preedit().is_empty(), format!("preedit {:?}", s.preedit()));
        check("caret after commit", s.focus == off + 6, format!("focus {} (expected {})", s.focus, off + 6));
    }

    let mid = surf.borrow().doc.src.clone();
    compose("かんじ");
    compose("");
    check("cancelled composition leaves the source", surf.borrow().doc.src == mid, String::new());

    // Copy a selection across paragraphs and paste it at the end of the note.
    let (y2, y6) = { let s = surf.borrow(); (s.paras[2].y + 6.0, s.paras[6].y + 6.0) };
    dispatch(WindowEvent::PointerPressed { position: LogicalPosition::new(PAD + 40.0, y2), button: PointerEventButton::Left });
    dispatch(WindowEvent::PointerMoved { position: LogicalPosition::new(PAD + 80.0, y6) });
    dispatch(WindowEvent::PointerReleased { position: LogicalPosition::new(PAD + 80.0, y6), button: PointerEventButton::Left });
    let sel = surf.borrow().selected_text().to_string();
    check("mouse selection crosses paragraphs", sel.matches('\n').count() >= 4, format!("{} bytes, {} line breaks", sel.len(), sel.matches('\n').count()));
    let ctrl = |k: &str| {
        dispatch(WindowEvent::KeyPressed { text: Key::Control.into() });
        dispatch(WindowEvent::KeyPressed { text: k.into() });
        dispatch(WindowEvent::KeyReleased { text: k.into() });
        dispatch(WindowEvent::KeyReleased { text: Key::Control.into() });
    };
    ctrl("c");
    let len0 = surf.borrow().doc.src.len();
    // Collapse to the selection end with Right, then paste.
    dispatch(WindowEvent::KeyPressed { text: Key::RightArrow.into() });
    dispatch(WindowEvent::KeyReleased { text: Key::RightArrow.into() });
    ctrl("v");
    let s = surf.borrow();
    check(
        "copy and paste through the hidden input",
        s.doc.src.len() == len0 + sel.len(),
        format!("source {} -> {} bytes, selection {} bytes", len0, s.doc.src.len(), sel.len()),
    );
    drop(s);

    println!("{fails} failed");
}
