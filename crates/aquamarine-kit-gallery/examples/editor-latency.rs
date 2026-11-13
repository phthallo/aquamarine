//! Keystroke latency of the kit note editor on a 2,000-word, 200-paragraph
//! note, headless and in-process, as `spikes/editor-surface` measured it.
//! One sample is the time from dispatching the key to the software renderer
//! finishing the frame. Run with
//! `cargo run --release -p aquamarine-kit-gallery --example editor-latency`.

use std::cell::RefCell;
use std::rc::Rc;
use std::time::{Duration, Instant};

use aquamarine_kit::editor::{EditorFonts, EditorHost, History, NoteEditor};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit::theme;
use aquamarine_kit_gallery::NoteEditorStage;
use aquamarine_kit_gallery::render::default_look;
use slint::platform::software_renderer::{MinimalSoftwareWindow, RepaintBufferType};
use slint::platform::{Key, Platform, PointerEventButton, WindowAdapter, WindowEvent};
use slint::{ComponentHandle, LogicalPosition, PhysicalSize, Rgb8Pixel, SharedString};

const W: f32 = 1100.0;
const H: f32 = 740.0;
const SCALE: f32 = 1.33;
const NOTE: i32 = 0;

struct Plat(Rc<MinimalSoftwareWindow>, Instant);

impl Platform for Plat {
    fn create_window_adapter(&self) -> Result<Rc<dyn WindowAdapter>, slint::PlatformError> {
        Ok(self.0.clone())
    }
    fn duration_since_start(&self) -> Duration {
        self.1.elapsed()
    }
}

/// The spike's note: headings every 20 paragraphs, task items, `[[Topic]]`
/// pills and some paragraphs long enough to wrap.
fn sample_note(paras: usize, words: usize) -> String {
    const WORDS: &[&str] = &[
        "the",
        "garden",
        "notes",
        "river",
        "quietly",
        "measured",
        "against",
        "a",
        "list",
        "of",
        "small",
        "changes",
        "that",
        "kept",
        "everything",
        "moving",
        "between",
        "meetings",
        "and",
        "drafts",
        "while",
        "someone",
        "wrote",
        "down",
        "what",
        "mattered",
        "most",
        "today",
    ];
    let mut out = String::new();
    let mut seed: u64 = 0x2545_f491_4f6c_dd1d;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let mut left = words;
    for p in 0..paras {
        if p > 0 {
            out.push_str("\n\n");
        }
        if p % 20 == 0 {
            out.push_str(&format!("## Section {}", p / 20 + 1));
            continue;
        }
        let avg = (left / (paras - p)).max(3);
        let mut n = avg / 2 + (next() as usize % (avg + 1));
        if p % 9 == 4 {
            n *= 4;
        }
        let n = n.max(3).min(left.max(3));
        left = left.saturating_sub(n);
        if p % 15 == 7 {
            out.push_str(if p % 2 == 0 { "- [ ] " } else { "- [x] " });
        }
        for w in 0..n {
            if w > 0 {
                out.push(' ');
            }
            if w == n / 2 && p % 7 == 3 {
                out.push_str(&format!("[[Topic {p}]]"));
                continue;
            }
            let word = WORDS[next() as usize % WORDS.len()];
            if w == 0 {
                let mut c = word.chars();
                out.extend(c.next().map(|f| f.to_ascii_uppercase()));
                out.push_str(c.as_str());
            } else {
                out.push_str(word);
            }
        }
        out.push('.');
    }
    out
}

struct Bench {
    _stage: NoteEditorStage,
    host: EditorHost,
    win: Rc<MinimalSoftwareWindow>,
    buf: Vec<Rgb8Pixel>,
    width: usize,
}

impl Bench {
    fn frame(&mut self) {
        slint::platform::update_timers_and_animations();
        self.draw();
    }

    fn draw(&mut self) {
        let (buf, width) = (&mut self.buf, self.width);
        self.win.draw_if_needed(|r| {
            r.render(buf, width);
        });
    }

    fn key(&self, text: SharedString) {
        self.win
            .dispatch_event(WindowEvent::KeyPressed { text: text.clone() });
        self.win.dispatch_event(WindowEvent::KeyReleased { text });
    }

    fn source_len(&self) -> usize {
        self.host.update(NOTE, |e| e.source().len()).unwrap()
    }

    /// Puts the caret at source offset `at`, scrolled into view.
    fn caret_at(&mut self, at: usize) {
        self.host.update(NOTE, |e| {
            e.set_selection(at, at);
            e.reveal_caret();
        });
        self.frame();
    }

    /// `key` with `modifier` held.
    fn chord(&self, modifier: Key, text: SharedString) {
        let modifier: SharedString = modifier.into();
        self.win.dispatch_event(WindowEvent::KeyPressed {
            text: modifier.clone(),
        });
        self.key(text);
        self.win
            .dispatch_event(WindowEvent::KeyReleased { text: modifier });
    }

    /// Alternates `keys`, checking each press edits the note.
    fn typing(&mut self, name: &str, presses: usize, keys: [SharedString; 2]) -> String {
        let len0 = self.source_len();
        self.measure(name, presses, |b, i| {
            b.key(keys[i % 2].clone());
            let want = if i % 2 == 0 { len0 + 1 } else { len0 };
            (b.source_len() == want).then_some(()).ok_or(i)
        })
    }

    /// Times `presses` calls of `press`, after 20 not timed. Each sample is
    /// split into the key dispatch, the deferred `changed` handlers and the
    /// render.
    fn measure(
        &mut self,
        name: &str,
        presses: usize,
        mut press: impl FnMut(&Self, usize) -> Result<(), usize>,
    ) -> String {
        let mut samples: [Vec<Duration>; 4] = Default::default();
        for i in 0..presses + 20 {
            let t = Instant::now();
            let pressed = press(self, i);
            let dispatched = t.elapsed();
            slint::platform::update_timers_and_animations();
            let changed = t.elapsed();
            self.draw();
            let total = t.elapsed();
            if let Err(i) = pressed {
                panic!("{name}: key {i} did not edit");
            }
            if i >= 20 {
                for (s, d) in samples.iter_mut().zip([
                    total,
                    dispatched,
                    changed - dispatched,
                    total - changed,
                ]) {
                    s.push(d);
                }
            }
        }
        let pct = |s: &mut Vec<Duration>, p: usize| {
            s.sort();
            let i = (s.len() * p / 100).min(s.len() - 1);
            s[i].as_secs_f64() * 1000.0
        };
        let [total, dispatch, changed, render] = &mut samples;
        format!(
            "| {name} | {} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} |",
            total.len(),
            pct(total, 50),
            pct(total, 95),
            pct(total, 100),
            pct(dispatch, 50),
            pct(changed, 50),
            pct(render, 50),
        )
    }
}

fn main() {
    let win = MinimalSoftwareWindow::new(RepaintBufferType::ReusedBuffer);
    slint::platform::set_platform(Box::new(Plat(win.clone(), Instant::now()))).unwrap();

    let note = sample_note(200, 2000);
    let stage = NoteEditorStage::new().unwrap();
    theme::apply(&stage, &default_look());
    aquamarine_kit::text::install(&stage);
    let host = EditorHost::install(&stage);
    let history = || Rc::new(RefCell::new(History::new()));
    host.add(NoteEditor::new(&note, EditorFonts::default(), history()));
    host.add(NoteEditor::new("", EditorFonts::default(), history()));
    host.apply_theme(&stage);
    host.set_os(Os::Linux);
    stage.show().unwrap();
    win.dispatch_event(WindowEvent::ScaleFactorChanged {
        scale_factor: SCALE,
    });
    let size = PhysicalSize::new((W * SCALE) as u32, (H * SCALE) as u32);
    win.set_size(size);
    let mut b = Bench {
        _stage: stage,
        host,
        win,
        buf: vec![Rgb8Pixel::default(); (size.width * size.height) as usize],
        width: size.width as usize,
    };
    b.frame();

    // A click focuses the editor's hidden input.
    let position = LogicalPosition::new(60.0, 60.0);
    let button = PointerEventButton::Left;
    b.win
        .dispatch_event(WindowEvent::PointerPressed { position, button });
    b.win
        .dispatch_event(WindowEvent::PointerReleased { position, button });
    b.frame();

    let m: SharedString = "m".into();
    let bs: SharedString = Key::Backspace.into();
    let ret: SharedString = Key::Return.into();
    let mut out = Vec::new();

    // End of the first body paragraph.
    let first_body = note.find("\n\n").unwrap() + 2;
    let first_end = first_body + note[first_body..].find("\n\n").unwrap();
    b.caret_at(first_end);
    out.push(b.typing("Start", 200, [m.clone(), bs.clone()]));

    // Middle of the first paragraph that wraps (every ninth from the
    // fifth is four times longer).
    let mut offsets = note.match_indices("\n\n").map(|(i, _)| i + 2);
    let long = offsets.nth(3).unwrap();
    let long_end = long + note[long..].find("\n\n").unwrap();
    // The sample note is ASCII.
    let mid = long + note[long..(long + long_end) / 2].rfind(' ').unwrap();
    b.caret_at(mid);
    out.push(b.typing("Wrapping paragraph", 200, [m.clone(), bs.clone()]));
    out.push(b.typing("Enter / Backspace", 60, [ret, bs.clone()]));

    let len = b.source_len();
    b.caret_at(len);
    out.push(b.typing("End", 200, [m.clone(), bs.clone()]));

    // Select all puts the focus at the end, where Shift+Down does nothing,
    // so the selection shrinks a line instead.
    let a: SharedString = "a".into();
    let up: SharedString = Key::UpArrow.into();
    out.push(b.measure("Ctrl+A / Shift+Up", 200, |b, i| {
        if i % 2 == 0 {
            b.chord(Key::Control, a.clone());
        } else {
            b.chord(Key::Shift, up.clone());
        }
        Ok(())
    }));

    // One 13 KB paragraph, typed into half way.
    let para = note
        .replace("\n\n", " ")
        .replace("## ", "")
        .replace("- [ ] ", "")
        .replace("- [x] ", "");
    b.host
        .update(NOTE, |e| e.replace(0..e.source().len(), &para));
    let mid = para[..para.len() / 2].rfind(' ').unwrap() + 1;
    b.caret_at(mid);
    out.push(b.typing("One 13 KB paragraph", 200, [m, bs]));

    let words = note.split_whitespace().count();
    println!(
        "note: {words} words, {} bytes; window {W}x{H} at scale {SCALE}",
        note.len()
    );
    println!(
        "| Case | n | p50 ms | p95 ms | max ms | p50 dispatch | p50 changed handlers | p50 render |"
    );
    println!("|---|---|---|---|---|---|---|---|");
    for l in out {
        println!("{l}");
    }
}
