//! Drives the real Slint window headlessly: keys and pointer events go
//! through `dispatch_event`, frames are drawn by the software renderer and
//! written to `shots/`. One test, since a process gets one platform.

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;

use slint::platform::software_renderer::{MinimalSoftwareWindow, PremultipliedRgbaColor, RepaintBufferType};
use slint::platform::{Clipboard, Key, Platform, PointerEventButton, WindowAdapter, WindowEvent};
use slint::{ComponentHandle, LogicalPosition, PhysicalSize, PlatformError};

use note_editor_spike::ui::Ui;

#[derive(Default)]
struct Headless {
    window: RefCell<Option<Rc<MinimalSoftwareWindow>>>,
    clipboard: RefCell<String>,
}

impl Platform for Headless {
    fn create_window_adapter(&self) -> Result<Rc<dyn WindowAdapter>, PlatformError> {
        let w = MinimalSoftwareWindow::new(RepaintBufferType::NewBuffer);
        *self.window.borrow_mut() = Some(w.clone());
        Ok(w)
    }
    fn set_clipboard_text(&self, text: &str, clipboard: Clipboard) {
        if clipboard == Clipboard::DefaultClipboard {
            *self.clipboard.borrow_mut() = text.into();
        }
    }
    fn clipboard_text(&self, clipboard: Clipboard) -> Option<String> {
        (clipboard == Clipboard::DefaultClipboard).then(|| self.clipboard.borrow().clone())
    }
}

struct Harness {
    ui: Ui,
    window: Rc<MinimalSoftwareWindow>,
    platform: Rc<Headless>,
}

impl Harness {
    fn new(platform: &Rc<Headless>, text: &str, height: u32) -> Self {
        let ui = Ui::new(text).unwrap();
        let window = platform.window.borrow().clone().unwrap();
        window.set_size(PhysicalSize::new(760, height));
        ui.window.show().unwrap();
        window.dispatch_event(WindowEvent::WindowActiveChanged(true));
        let h = Harness { ui, window, platform: platform.clone() };
        h.settle();
        h
    }

    /// Runs pending change handlers and draws, until nothing is left.
    fn settle(&self) {
        for _ in 0..4 {
            slint::platform::update_timers_and_animations();
            self.draw(None);
        }
    }

    fn draw(&self, save: Option<&str>) {
        let size = self.window.size();
        let (w, h) = (size.width as usize, size.height as usize);
        let mut buf = vec![PremultipliedRgbaColor::default(); w * h];
        self.window.request_redraw();
        self.window.draw_if_needed(|r| {
            r.render(&mut buf, w);
        });
        if let Some(name) = save {
            let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("shots");
            std::fs::create_dir_all(&dir).unwrap();
            let bytes: Vec<u8> = buf.iter().flat_map(|p| [p.red, p.green, p.blue]).collect();
            image::RgbImage::from_raw(w as u32, h as u32, bytes).unwrap().save(dir.join(name)).unwrap();
        }
    }

    fn shot(&self, name: &str) {
        self.settle();
        self.draw(Some(name));
    }

    fn key(&self, k: impl Into<slint::SharedString>) {
        let text = k.into();
        self.window.dispatch_event(WindowEvent::KeyPressed { text: text.clone() });
        self.window.dispatch_event(WindowEvent::KeyReleased { text });
        self.settle();
    }

    fn with(&self, modifier: Key, k: impl Into<slint::SharedString>) {
        self.window.dispatch_event(WindowEvent::KeyPressed { text: modifier.into() });
        self.key(k);
        self.window.dispatch_event(WindowEvent::KeyReleased { text: modifier.into() });
        self.settle();
    }

    fn type_text(&self, s: &str) {
        for c in s.chars() {
            self.key(c.to_string());
        }
    }

    fn press(&self, x: f32, y: f32) {
        let position = LogicalPosition::new(x, y);
        self.window.dispatch_event(WindowEvent::PointerMoved { position });
        self.window.dispatch_event(WindowEvent::PointerPressed { position, button: PointerEventButton::Left });
    }

    fn release(&self, x: f32, y: f32) {
        self.window.dispatch_event(WindowEvent::PointerReleased { position: LogicalPosition::new(x, y), button: PointerEventButton::Left });
        self.settle();
    }

    fn click(&self, x: f32, y: f32) {
        self.press(x, y);
        self.release(x, y);
    }

    fn text(&self) -> String {
        self.ui.state.borrow().text().to_string()
    }

    fn focus(&self) -> (usize, usize) {
        let e = self.ui.state.borrow();
        (e.focus, e.caret)
    }
}

const SMALL: &str = "Hello world\n\n- item one\n- item two\n\nlast para\n";

#[test]
fn editor_in_a_headless_window() {
    let platform = Rc::new(Headless::default());
    slint::platform::set_platform(Box::new(PlatformRef(platform.clone()))).unwrap();

    // Rendered note, first heading focused and shown as source.
    let corpus = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/corpus/obsidian.md")).unwrap();
    let h = Harness::new(&platform, &corpus, 1900);
    h.shot("01-corpus.png");
    assert_eq!(h.focus().0, 1);
    drop(h);

    // Typing goes to the focused row's input and into the note text.
    let h = Harness::new(&platform, SMALL, 420);
    assert_eq!(h.focus(), (0, 0));
    h.type_text("Hey ");
    assert_eq!(h.text(), "Hey Hello world\n\n- item one\n- item two\n\nlast para\n");

    // Enter splits; the new row's input takes focus and the caret.
    h.key(Key::Return);
    assert_eq!(h.focus(), (1, 0));
    h.type_text("X");
    assert_eq!(h.text(), "Hey \n\nXHello world\n\n- item one\n- item two\n\nlast para\n");
    h.shot("02-after-split.png");

    // Backspace at the start of a row merges it into the row above.
    h.key(Key::LeftArrow);
    h.key(Key::Backspace);
    assert_eq!(h.text(), "Hey XHello world\n\n- item one\n- item two\n\nlast para\n");
    assert_eq!(h.focus(), (0, 4));
    h.type_text("Y");
    assert_eq!(h.text(), "Hey YXHello world\n\n- item one\n- item two\n\nlast para\n");

    // Down at the last line moves to the next row; Enter continues the list.
    h.key(Key::DownArrow);
    assert_eq!(h.focus(), (1, 0));
    h.key(Key::End);
    h.key(Key::Return);
    h.type_text("new");
    assert_eq!(h.text(), "Hey YXHello world\n\n- item one\n- new\n- item two\n\nlast para\n");
    h.key(Key::UpArrow);
    assert_eq!(h.focus().0, 1);
    h.shot("03-list-continued.png");

    // Undo walks back across rows to the starting text.
    for _ in 0..12 {
        h.with(Key::Control, "z");
    }
    assert_eq!(h.text(), SMALL);
    h.with(Key::Control, "y");
    assert_ne!(h.text(), SMALL);
    drop(h);

    // A click on a rendered row puts the caret near the clicked word.
    let h = Harness::new(&platform, "First paragraph here\n\nSecond paragraph with several words in it\n", 300);
    let before = h.focus();
    h.click(236.0, 92.0);
    let (row, caret) = h.focus();
    println!("click at x=236 on row 1 -> row {row} caret {caret} (was {before:?})");
    assert_eq!(row, 1);
    assert!(caret > 5 && caret < 40, "caret {caret}");
    drop(h);

    // `[[` opens the list under the caret; Enter inserts the link.
    let h = Harness::new(&platform, "See \n\nmore text\n", 360);
    h.key(Key::End);
    h.type_text("[[pro");
    assert!(h.ui.window.get_suggest_open());
    let (x, y) = (h.ui.window.get_caret_x(), h.ui.window.get_caret_y());
    println!("caret at {x},{y} for the popup");
    assert!(x > 36.0 && y >= 36.0 && y < 80.0, "caret position {x},{y}");
    h.shot("04-wikilink-popup.png");
    h.key(Key::Return);
    assert_eq!(h.text(), "See [[Project plan]] \n\nmore text\n");
    h.type_text("and @gr");
    assert!(h.ui.window.get_suggest_open());
    h.shot("05-mention-popup.png");
    h.key(Key::Return);
    assert_eq!(h.text(), "See [[Project plan]] and [Grace Hopper](aquamarine:people/grace) \n\nmore text\n");
    h.key(Key::DownArrow);
    h.shot("06-links-rendered.png");

    // Ctrl+click on a rendered link opens it; a plain click edits.
    h.window.dispatch_event(WindowEvent::KeyPressed { text: Key::Control.into() });
    h.settle();
    h.click(100.0, 60.0);
    h.window.dispatch_event(WindowEvent::KeyReleased { text: Key::Control.into() });
    h.settle();
    assert_eq!(h.ui.state.borrow().opened, ["wiki:Project plan"]);
    h.click(100.0, 60.0);
    assert_eq!(h.focus().0, 0);
    assert_eq!(h.ui.state.borrow().opened.len(), 1);
    drop(h);

    // Paste of several paragraphs re-blocks the row.
    let h = Harness::new(&platform, "start\n", 300);
    h.key(Key::End);
    *h.platform.clipboard.borrow_mut() = " pasted\n\n- a\n- b\n\n## Head".into();
    h.with(Key::Control, "v");
    assert_eq!(h.text(), "start pasted\n\n- a\n- b\n\n## Head\n");
    assert_eq!(h.ui.state.borrow().row_count(), 4);
    assert_eq!(h.focus(), (3, 7));
    h.shot("07-after-paste.png");
    drop(h);

    // Selection by mouse drag stops at the row it started in.
    let h = Harness::new(&platform, "alpha beta gamma\n\ndelta epsilon\n\nzeta eta\n", 300);
    h.press(40.0, 60.0);
    h.window.dispatch_event(WindowEvent::PointerMoved { position: LogicalPosition::new(120.0, 124.0) });
    h.release(120.0, 124.0);
    h.with(Key::Control, "c");
    let dragged = h.platform.clipboard.borrow().clone();
    println!("drag from row 0 to row 2 copied {dragged:?}");
    assert!(!dragged.contains('\n'), "drag selection crossed rows: {dragged:?}");
    h.shot("08-drag-selection.png");

    // Shift+Down at a row's last line selects whole rows instead.
    h.click(40.0, 60.0);
    h.key(Key::End);
    h.with(Key::Shift, Key::DownArrow);
    h.with(Key::Shift, Key::DownArrow);
    assert_eq!(h.ui.state.borrow().selected_rows(), Some((0, 2)));
    h.shot("09-block-selection.png");
    h.with(Key::Control, "c");
    assert_eq!(h.ui.state.borrow().clipboard, "alpha beta gamma\n\ndelta epsilon\n\nzeta eta");
    h.key(Key::Escape);
    drop(h);

    // A task's box ticks with a click.
    let h = Harness::new(&platform, "intro\n\n- [ ] open task\n", 300);
    h.click(44.0, 92.0);
    assert_eq!(h.text(), "intro\n\n- [x] open task\n");
    h.shot("10-task-ticked.png");
}

/// `set_platform` takes ownership; the test keeps a handle for the window.
struct PlatformRef(Rc<Headless>);

impl Platform for PlatformRef {
    fn create_window_adapter(&self) -> Result<Rc<dyn WindowAdapter>, PlatformError> {
        self.0.create_window_adapter()
    }
    fn set_clipboard_text(&self, text: &str, clipboard: Clipboard) {
        self.0.set_clipboard_text(text, clipboard)
    }
    fn clipboard_text(&self, clipboard: Clipboard) -> Option<String> {
        self.0.clipboard_text(clipboard)
    }
}
