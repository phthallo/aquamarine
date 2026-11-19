//! Input spikes: `dnd <out-dir>` and `text <out-dir>` run headless on the
//! software renderer with synthetic window events; `ime` opens a window for
//! the input method client (`im-client`) to type into.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use slint::platform::software_renderer::{MinimalSoftwareWindow, RepaintBufferType};
use slint::platform::{Key, Platform, PointerEventButton, WindowAdapter, WindowEvent};
use slint::{ComponentHandle, LogicalPosition, ModelRc, PhysicalSize, Rgb8Pixel, SharedString, VecModel};
use unicode_segmentation::UnicodeSegmentation;

slint::include_modules!();

/// Installs a platform whose windows are software-rendered buffers; returns
/// the list the windows are appended to as components are created.
fn headless() -> Rc<RefCell<Vec<Rc<MinimalSoftwareWindow>>>> {
    struct Shared(Rc<RefCell<Vec<Rc<MinimalSoftwareWindow>>>>, std::time::Instant);
    impl Platform for Shared {
        fn create_window_adapter(&self) -> Result<Rc<dyn WindowAdapter>, slint::PlatformError> {
            let w = MinimalSoftwareWindow::new(RepaintBufferType::NewBuffer);
            self.0.borrow_mut().push(w.clone());
            Ok(w)
        }
        fn duration_since_start(&self) -> core::time::Duration {
            self.1.elapsed()
        }
    }
    let list = Rc::new(RefCell::new(Vec::new()));
    slint::platform::set_platform(Box::new(Shared(list.clone(), std::time::Instant::now()))).unwrap();
    list
}

struct Win {
    w: Rc<MinimalSoftwareWindow>,
    size: PhysicalSize,
}

impl Win {
    /// Runs timers and change handlers and redraws, like one event loop turn.
    fn pump(&self) {
        slint::platform::update_timers_and_animations();
        let mut buf = vec![Rgb8Pixel::default(); (self.size.width * self.size.height) as usize];
        self.w.request_redraw();
        self.w.draw_if_needed(|r| {
            r.render(&mut buf, self.size.width as usize);
        });
        slint::platform::update_timers_and_animations();
    }
    fn ev(&self, e: WindowEvent) {
        self.w.dispatch_event(e);
        self.pump();
    }
    fn press(&self, x: f32, y: f32) {
        self.ev(WindowEvent::PointerPressed { position: LogicalPosition::new(x, y), button: PointerEventButton::Left });
    }
    fn move_to(&self, x: f32, y: f32) {
        self.ev(WindowEvent::PointerMoved { position: LogicalPosition::new(x, y) });
    }
    fn release(&self, x: f32, y: f32) {
        self.ev(WindowEvent::PointerReleased { position: LogicalPosition::new(x, y), button: PointerEventButton::Left });
    }
    fn key(&self, text: impl Into<SharedString> + Clone) {
        self.ev(WindowEvent::KeyPressed { text: text.clone().into() });
        self.ev(WindowEvent::KeyReleased { text: text.into() });
    }
    fn key_down(&self, k: Key) {
        self.ev(WindowEvent::KeyPressed { text: k.into() });
    }
    fn key_up(&self, k: Key) {
        self.ev(WindowEvent::KeyReleased { text: k.into() });
    }
    /// Keeps the event loop turning for `ms` of real time (timers run).
    fn wait(&self, ms: u64) {
        let end = std::time::Instant::now() + std::time::Duration::from_millis(ms);
        while std::time::Instant::now() < end {
            self.pump();
            std::thread::sleep(std::time::Duration::from_millis(8));
        }
    }
    fn png(&self, path: &Path) {
        let (w, h) = (self.size.width, self.size.height);
        let mut buf = vec![Rgb8Pixel::default(); (w * h) as usize];
        self.w.request_redraw();
        self.w.draw_if_needed(|r| {
            r.render(&mut buf, w as usize);
        });
        let bytes: Vec<u8> = buf.iter().flat_map(|p| [p.r, p.g, p.b]).collect();
        image::save_buffer(path, &bytes, w, h, image::ExtendedColorType::Rgb8).unwrap();
        println!("wrote {}", path.display());
    }
}

fn last_window(list: &Rc<RefCell<Vec<Rc<MinimalSoftwareWindow>>>>, w: u32, h: u32, scale: f32) -> Win {
    let win = list.borrow().last().unwrap().clone();
    win.dispatch_event(WindowEvent::ScaleFactorChanged { scale_factor: scale });
    let size = PhysicalSize::new((w as f32 * scale) as u32, (h as f32 * scale) as u32);
    win.set_size(size);
    Win { w: win, size }
}

struct Checks {
    rows: Vec<(String, String, String, bool)>,
}

impl Checks {
    fn check(&mut self, name: &str, expected: impl ToString, observed: impl ToString) {
        let (e, o) = (expected.to_string(), observed.to_string());
        let ok = e == o;
        println!("{} | {name} | expected {e:?} | observed {o:?}", if ok { "PASS" } else { "FAIL" });
        self.rows.push((name.into(), e, o, ok));
    }
    fn note(&mut self, name: &str, observed: impl ToString) {
        let o = observed.to_string();
        println!("NOTE | {name} | {o}");
        self.rows.push((name.into(), "-".into(), o, true));
    }
    fn summary(&self) {
        let failed = self.rows.iter().filter(|r| !r.3).count();
        println!("{} checks, {failed} failed", self.rows.iter().filter(|r| r.1 != "-").count());
    }
}

// ---------------------------------------------------------------- drag and drop

#[derive(Clone, Debug)]
struct Task {
    id: i32,
    title: String,
    project: String,
    due_on: Option<String>,
    scheduled_at: Option<String>, // "YYYY-MM-DDTHH:MM"
    done: bool,
}

enum Dest<'a> {
    Day(&'a str),
    Project(&'a str),
}

/// Port of `moveTask` in clients/app/src/task_drop.ts (day and project).
fn move_task(tasks: &mut [Task], id: i32, to: Dest) -> &'static str {
    let Some(t) = tasks.iter_mut().find(|t| t.id == id) else { return "unknown task" };
    if t.done {
        return "ignored: task is done";
    }
    match to {
        Dest::Project(p) => {
            if t.project == p {
                return "no change: same project";
            }
            t.project = p.into();
            "project changed"
        }
        Dest::Day(date) => match &t.scheduled_at {
            None => {
                if t.due_on.as_deref() == Some(date) {
                    return "no change: same due day";
                }
                t.due_on = Some(date.into());
                "due day set"
            }
            Some(at) => {
                let next = format!("{date}{}", &at[10..]);
                if &next == at {
                    return "no change: same day";
                }
                t.scheduled_at = Some(next);
                "scheduled day moved, time kept"
            }
        },
    }
}

/// Port of the reorder drop in clients/app/src/screens/tasks.tsx.
fn reorder(tasks: &mut Vec<Task>, id: i32, gap: usize) {
    let Some(from) = tasks.iter().position(|t| t.id == id) else { return };
    let mut to = gap;
    let t = tasks.remove(from);
    if to > from {
        to -= 1;
    }
    tasks.insert(to.min(tasks.len()), t);
}

fn rows(tasks: &[Task]) -> ModelRc<TaskRow> {
    let v: Vec<TaskRow> = tasks
        .iter()
        .map(|t| {
            let when = match (&t.scheduled_at, &t.due_on) {
                (Some(at), _) => format!("at {at}"),
                (None, Some(d)) => format!("due {d}"),
                _ => String::new(),
            };
            TaskRow {
                id: t.id,
                title: t.title.clone().into(),
                detail: format!("{} {when}", t.project).into(),
                done: t.done,
            }
        })
        .collect();
    ModelRc::new(VecModel::from(v))
}

fn order(tasks: &[Task]) -> String {
    tasks.iter().map(|t| t.id.to_string()).collect::<Vec<_>>().join(",")
}

fn run_dnd(out: &Path) {
    let list = headless();
    let mut c = Checks { rows: Vec::new() };

    let mut init: Vec<Task> = (1..=12)
        .map(|i| Task {
            id: i,
            title: format!("Task {i}"),
            project: "home".into(),
            due_on: None,
            scheduled_at: None,
            done: false,
        })
        .collect();
    init[2].scheduled_at = Some("2026-11-12T09:30".into());
    init[3].done = true;
    let tasks = Rc::new(RefCell::new(init));

    let ui = DndView::new().unwrap();
    let chips = |v: &[(&str, &str)]| {
        ModelRc::new(VecModel::from(
            v.iter().map(|(k, l)| DropChip { key: (*k).into(), label: (*l).into() }).collect::<Vec<_>>(),
        ))
    };
    ui.set_days(chips(&[("2026-11-12", "Thu 12"), ("2026-11-13", "Fri 13"), ("2026-11-14", "Sat 14"), ("2026-11-15", "Sun 15")]));
    ui.set_projects(chips(&[("home", "Home"), ("work", "Work"), ("garden", "Garden")]));
    ui.set_tasks(rows(&tasks.borrow()));

    let events: Rc<RefCell<Vec<String>>> = Rc::default();
    {
        let (t, u, e) = (tasks.clone(), ui.as_weak(), events.clone());
        ui.on_reorder(move |id, gap| {
            reorder(&mut t.borrow_mut(), id, gap as usize);
            e.borrow_mut().push(format!("reorder {id} to gap {gap}"));
            u.unwrap().set_tasks(rows(&t.borrow()));
        });
    }
    {
        let (t, u, e) = (tasks.clone(), ui.as_weak(), events.clone());
        ui.on_drop_on(move |id, kind, key| {
            let r = match kind.as_str() {
                "day" => move_task(&mut t.borrow_mut(), id, Dest::Day(&key)),
                _ => move_task(&mut t.borrow_mut(), id, Dest::Project(&key)),
            };
            e.borrow_mut().push(format!("drop {id} on {kind} {key}: {r}"));
            u.unwrap().set_tasks(rows(&t.borrow()));
        });
    }
    {
        let e = events.clone();
        ui.on_open_task(move |id| e.borrow_mut().push(format!("open {id}")));
    }
    {
        let e = events.clone();
        ui.on_cancelled(move || e.borrow_mut().push("cancelled".into()));
    }
    ui.show().unwrap();
    let w = last_window(&list, 480, 440, 1.0);
    w.pump();
    let drag = ui.global::<Drag>();
    let take = |e: &Rc<RefCell<Vec<String>>>| std::mem::take(&mut *e.borrow_mut()).join("; ");

    // Layout: padding 8, day chips y 8..44, project chips 52..88, list frame 96..296, rows 40 high.
    let row_y = |i: usize| 96.0 + 20.0 + 40.0 * i as f32;
    let (day_x, day2_x, proj_work_x, chip_y, proj_y) = (60.0, 180.0, 240.0, 26.0, 70.0);

    // 1. Threshold: 5 px Euclidean, like THRESHOLD in dnd.ts.
    w.press(100.0, row_y(0));
    w.move_to(103.0, row_y(0) + 3.0); // 4.24 px
    c.check("4.24 px move does not start a drag", false, drag.get_active());
    w.move_to(103.0, row_y(0) + 4.0); // 5 px
    c.check("5 px move starts a drag", true, drag.get_active());
    c.check("dragged task", 1, drag.get_task());
    w.release(103.0, row_y(0) + 4.0);
    c.check("release over own slot: reorder to same place", "1,2,3,4,5,6,7,8,9,10,11,12", order(&tasks.borrow()));
    // 24 px into a 40 px row is past its middle, so the gap is 1, as in indexAt.
    c.check("release after a drag is not a click", "reorder 1 to gap 1", take(&events));

    // 2. A click without movement opens the task.
    w.press(100.0, row_y(1));
    w.move_to(102.0, row_y(1) + 2.0);
    w.release(102.0, row_y(1) + 2.0);
    c.check("press and release under threshold is a click", "open 2", take(&events));

    // 3. Reorder: task 1 to between task 3 and task 4 (gap 3).
    w.press(100.0, row_y(0));
    w.move_to(100.0, row_y(0) + 10.0);
    w.move_to(100.0, 96.0 + 40.0 * 3.0 + 4.0);
    c.check("list highlighted while over it", true, ui.get_list_hot());
    c.check("insertion gap under pointer", 3, ui.get_gap());
    w.png(&out.join("dnd-reorder-hover.png"));
    w.release(100.0, 96.0 + 40.0 * 3.0 + 4.0);
    c.check("reorder result", "2,3,1,4,5,6,7,8,9,10,11,12", order(&tasks.borrow()));
    take(&events);

    // 4. Unscheduled task (id 2, now row 0) onto Fri 13: due day set.
    w.press(100.0, row_y(0));
    w.move_to(100.0, row_y(0) - 10.0);
    w.move_to(day2_x, chip_y);
    c.check("day chip is the hovered target", "day 2026-11-13", format!("{} {}", drag.get_target_kind(), drag.get_target_key()));
    c.check("list not highlighted over a chip", false, ui.get_list_hot());
    w.png(&out.join("dnd-day-hover.png"));
    w.release(day2_x, chip_y);
    c.check("drop on day, unscheduled", "drop 2 on day 2026-11-13: due day set", take(&events));
    c.check("task 2 due_on", "Some(\"2026-11-13\")", format!("{:?}", tasks.borrow()[0].due_on));

    // 5. Scheduled task (id 3, row 1) onto Thu 12 is a no-op; onto Sat 14 keeps 09:30.
    w.press(100.0, row_y(1));
    w.move_to(100.0, row_y(1) - 10.0);
    w.move_to(day_x, chip_y);
    w.release(day_x, chip_y);
    c.check("drop scheduled task on its own day", "drop 3 on day 2026-11-12: no change: same day", take(&events));
    w.press(100.0, row_y(1));
    w.move_to(100.0, row_y(1) - 10.0);
    w.move_to(300.0, chip_y);
    w.release(300.0, chip_y);
    let ev = take(&events);
    c.check("drop scheduled task on another day", "drop 3 on day 2026-11-14: scheduled day moved, time kept", ev);
    c.check("task 3 scheduled_at", "Some(\"2026-11-14T09:30\")", format!("{:?}", tasks.borrow()[1].scheduled_at));

    // 6. Project: Work changes it, Home (same) does nothing.
    w.press(100.0, row_y(2));
    w.move_to(100.0, row_y(2) - 10.0);
    w.move_to(proj_work_x, proj_y);
    c.check("project chip is the hovered target", "project work", format!("{} {}", drag.get_target_kind(), drag.get_target_key()));
    w.png(&out.join("dnd-project-hover.png"));
    w.release(proj_work_x, proj_y);
    c.check("drop on other project", "drop 1 on project work: project changed", take(&events));
    w.press(100.0, row_y(3));
    w.move_to(100.0, row_y(3) - 10.0);
    w.move_to(80.0, proj_y);
    w.release(80.0, proj_y);
    c.check("drop on same project", "drop 4 on project home: ignored: task is done", take(&events));
    w.press(100.0, row_y(4));
    w.move_to(100.0, row_y(4) - 10.0);
    w.move_to(80.0, proj_y);
    w.release(80.0, proj_y);
    c.check("drop on same project", "drop 5 on project home: no change: same project", take(&events));

    // 7. Escape cancels: no drop, no click, highlight cleared.
    let before = order(&tasks.borrow());
    w.press(100.0, row_y(2));
    w.move_to(100.0, row_y(2) + 10.0);
    w.move_to(day2_x, chip_y);
    c.check("drag active before Escape", true, drag.get_active());
    w.key(Key::Escape);
    c.check("Escape ends the drag", false, drag.get_active());
    c.check("Escape clears the hovered target", "", drag.get_target_kind());
    w.move_to(day2_x + 20.0, chip_y);
    c.check("pointer moves after Escape do not restart the drag", false, drag.get_active());
    w.release(day2_x + 20.0, chip_y);
    c.check("Escape then release: no drop, no click", "cancelled", take(&events));
    c.check("order unchanged after Escape", before, order(&tasks.borrow()));

    // 8. Drop outside any target does nothing.
    w.press(100.0, row_y(0));
    w.move_to(100.0, row_y(0) + 10.0);
    w.move_to(100.0, 380.0);
    w.release(100.0, 380.0);
    c.check("drop outside targets", "", take(&events));

    // 9. Auto-scroll near the bottom edge, then drop on a row that was off screen.
    w.press(100.0, row_y(0));
    w.move_to(100.0, row_y(0) + 10.0);
    w.move_to(100.0, 296.0 - 10.0);
    let s0 = ui.get_scroll();
    w.wait(400);
    let s1 = ui.get_scroll();
    c.check("auto-scroll down near the bottom edge", true, s1 > s0);
    c.note("scroll after 400 ms near bottom edge (px)", format!("{s0} -> {s1}, viewport max {}", 12.0 * 40.0 - 200.0));
    w.png(&out.join("dnd-autoscroll.png"));
    // Back into the middle: scrolling stops.
    w.move_to(100.0, 200.0);
    let s2 = ui.get_scroll();
    w.wait(200);
    c.check("no auto-scroll away from the edges", s2, ui.get_scroll());
    let gap = ui.get_gap();
    c.note("gap at y=200 after scrolling", gap);
    w.release(100.0, 200.0);
    let moved_id = 2;
    let pos = tasks.borrow().iter().position(|t| t.id == moved_id).unwrap() as i32;
    c.check("dropped after scrolling: lands at the gap under the pointer", if gap > 0 { gap - 1 } else { 0 }, pos);
    take(&events);
    // Near the top edge: scrolls back up.
    w.press(100.0, 200.0);
    w.move_to(100.0, 210.0);
    w.move_to(100.0, 96.0 + 8.0);
    let s3 = ui.get_scroll();
    w.wait(300);
    c.check("auto-scroll up near the top edge", true, ui.get_scroll() < s3);
    w.key(Key::Escape);
    w.release(100.0, 104.0);
    take(&events);

    // 10. Slint's built-in DragArea / DropArea, for comparison.
    let b = BuiltinDndView::new().unwrap();
    b.on_make_data(|id| {
        let mut d = slint::DataTransfer::default();
        d.set_plain_text(id.to_string().into());
        d
    });
    let got: Rc<RefCell<String>> = Rc::default();
    {
        let g = got.clone();
        b.on_got_drop(move |d| *g.borrow_mut() = d.plain_text().map(|s| s.to_string()).unwrap_or_else(|e| e.to_string()));
    }
    b.show().unwrap();
    let bw = last_window(&list, 300, 200, 1.0);
    bw.pump();
    bw.press(70.0, 30.0);
    bw.move_to(75.0, 30.0);
    c.note("built-in: dragging after 5 px", b.get_dragging());
    bw.move_to(78.0, 30.0);
    c.note("built-in: dragging after 8 px", b.get_dragging());
    bw.move_to(79.0, 30.0);
    c.note("built-in: dragging after 9 px", b.get_dragging());
    bw.move_to(220.0, 70.0);
    c.note("built-in: DropArea has-drag while over it", b.get_target_hot());
    bw.png(&out.join("dnd-builtin-hover.png"));
    bw.key(Key::Escape);
    c.note("built-in: dragging after Escape", b.get_dragging());
    bw.release(220.0, 70.0);
    c.note("built-in: dropped payload, finished action", format!("{:?}, {}", got.borrow(), b.get_finished_action()));

    c.summary();
}

// ---------------------------------------------------------------- text

fn graphemes(s: &str) -> Vec<&str> {
    s.graphemes(true).collect()
}

/// Byte start of the grapheme cluster ending at `offset` when that cluster is
/// an emoji sequence of more than one code point; -1 otherwise, so Indic
/// clusters keep Slint's one-code-point Backspace.
fn emoji_cluster_start(text: &str, offset: usize) -> i32 {
    let Some((start, g)) = text.grapheme_indices(true).find(|(i, g)| i + g.len() == offset) else { return -1 };
    let emoji = g.chars().count() > 1
        && g.chars().any(|c| {
            matches!(c as u32, 0x200D | 0xFE0F | 0x1F1E6..=0x1F1FF | 0x1F3FB..=0x1F3FF | 0x2600..=0x27BF | 0x1F000..=0x1FAFF)
        });
    if emoji { start as i32 } else { -1 }
}

fn run_text(out: &Path) {
    let list = headless();
    let mut c = Checks { rows: Vec::new() };
    let samples: Vec<(&str, &str, bool)> = vec![
        ("Arabic", "مرحبا بالعالم", true),
        ("Hebrew", "שלום עולם", true),
        ("Latin+Arabic", "Hello مرحبا world", false),
        ("Arabic+Latin", "مرحبا Hello عالم", true),
        ("Latin+CJK", "Hello 世界 test", false),
        ("Devanagari", "नमस्ते क्षत्रिय", false),
        ("Emoji ZWJ", "a👩‍👩‍👧‍👦b", false),
        ("Skin tone", "a👍🏽b", false),
        ("Flags", "a🇳🇿🇯🇵b", false),
        ("Heart VS16", "a❤️b", false),
    ];
    let ui = TextView::new().unwrap();
    ui.set_samples(ModelRc::new(VecModel::from(
        samples
            .iter()
            .map(|(n, t, r)| Sample { name: (*n).into(), text: (*t).into(), rtl: *r })
            .collect::<Vec<_>>(),
    )));
    let caret: Rc<Cell<(f32, f32)>> = Rc::default();
    {
        let c2 = caret.clone();
        ui.on_caret(move |x, y| c2.set((x, y)));
    }
    ui.on_emoji_cluster_start(|t, o| emoji_cluster_start(&t, o as usize));
    ui.show().unwrap();
    let w = last_window(&list, 640, 470, 1.5);
    w.pump();
    w.png(&out.join("text-gallery@1.5x.png"));

    let set = |text: &str, rtl: bool| {
        ui.set_probe_rtl(rtl);
        ui.set_probe_text(text.into());
        ui.invoke_focus_probe();
        w.pump();
    };
    let shift = |k: Key, n: usize| {
        w.key_down(Key::Shift);
        for _ in 0..n {
            w.key(k);
        }
        w.key_up(Key::Shift);
    };

    for (name, text, rtl) in &samples {
        let g = graphemes(text);
        let n = g.len();

        // Right from Home: one cluster forward (logical order).
        set(text, *rtl);
        w.key(Key::Home);
        let x_home = caret.get().0;
        w.key(Key::RightArrow);
        let x_right = caret.get().0;
        w.key("|");
        let observed_right = ui.get_probe_text().to_string();
        let fwd = format!("{}|{}", g[0], g[1..].concat());
        let back = text.to_string(); // caret stayed at the start: marker lands at index 0
        let r_kind = if observed_right == fwd {
            "one cluster forward".to_string()
        } else if observed_right == format!("|{back}") {
            "did not move".to_string()
        } else {
            format!("other: {observed_right}")
        };
        c.note(&format!("{name}: Home, Right"), format!("{r_kind}; caret x {x_home:.1} -> {x_right:.1}"));
        if !*rtl {
            c.check(&format!("{name}: Right from Home skips one whole cluster"), "one cluster forward", r_kind);
        }

        // End then Left: one cluster back.
        set(text, *rtl);
        w.key(Key::End);
        let x_end = caret.get().0;
        w.key(Key::LeftArrow);
        w.key("|");
        let observed_left = ui.get_probe_text().to_string();
        let exp_left = format!("{}|{}", g[..n - 1].concat(), g[n - 1]);
        if !*rtl {
            c.check(&format!("{name}: Left from End skips one whole cluster"), &exp_left, &observed_left);
        } else {
            c.note(&format!("{name}: End, Left"), &observed_left);
        }
        c.note(&format!("{name}: caret x at Home / End"), format!("{x_home:.1} / {x_end:.1}"));
        if *rtl {
            c.check(&format!("{name}: Home caret is right of End caret (RTL)"), true, x_home > x_end);
        }

        // Backspace at the end deletes the last cluster.
        set(text, *rtl);
        w.key(Key::End);
        w.key(Key::Backspace);
        let after_bs = ui.get_probe_text().to_string();
        let exp_bs = g[..n - 1].concat();
        let last = g[n - 1];
        let last_chars: Vec<char> = last.chars().collect();
        let one_char = {
            let mut s: String = text.to_string();
            s.pop();
            s
        };
        if last_chars.len() > 1 && after_bs == one_char {
            c.note(&format!("{name}: Backspace at End"), format!("deleted one code point of {last:?}, left {after_bs:?}"));
        } else {
            c.check(&format!("{name}: Backspace at End deletes the last cluster"), &exp_bs, &after_bs);
        }

        // Backspace after the first emoji / cluster in the middle.
        if name.starts_with("Emoji") || name.starts_with("Skin") || name.starts_with("Flags") || name.starts_with("Heart") {
            set(text, *rtl);
            w.key(Key::Home);
            w.key(Key::RightArrow);
            w.key(Key::RightArrow);
            w.key(Key::Backspace);
            let exp = format!("{}{}", g[0], g[2..].concat());
            c.check(&format!("{name}: Backspace after the emoji removes it whole"), exp, ui.get_probe_text());
            // Delete key over the emoji.
            set(text, *rtl);
            w.key(Key::Home);
            w.key(Key::RightArrow);
            w.key(Key::Delete);
            let exp = format!("{}{}", g[0], g[2..].concat());
            c.check(&format!("{name}: Delete before the emoji removes it whole"), exp, ui.get_probe_text());
        }

        // Selection: Home, Shift+Right twice, type X replaces two clusters.
        set(text, *rtl);
        w.key(Key::Home);
        shift(Key::RightArrow, 2);
        w.key("X");
        let exp_sel = format!("X{}", g[2..].concat());
        if !*rtl {
            c.check(&format!("{name}: Shift+Right x2 then typing replaces two clusters"), exp_sel, ui.get_probe_text());
        } else {
            c.note(&format!("{name}: Home, Shift+Right x2, X"), ui.get_probe_text());
        }

        // Walk with Right from Home to End and record caret x (visual order check).
        set(text, *rtl);
        w.key(Key::Home);
        let mut xs = vec![caret.get().0];
        for _ in 0..n {
            w.key(Key::RightArrow);
            xs.push(caret.get().0);
        }
        c.note(
            &format!("{name}: caret x walking Right from Home"),
            xs.iter().map(|x| format!("{x:.0}")).collect::<Vec<_>>().join(" "),
        );
    }

    // RTL arrows from known logical offsets: Right moves forward in memory,
    // which on screen is leftwards in right-to-left text.
    for (name, text) in [("Arabic", "مرحبا بالعالم"), ("Hebrew", "שלום עולם")] {
        set(text, true);
        ui.invoke_set_caret(0);
        w.pump();
        let x0 = caret.get().0;
        w.key(Key::RightArrow);
        let (o1, x1) = (ui.get_caret_offset(), caret.get().0);
        w.key(Key::LeftArrow);
        let (o2, x2) = (ui.get_caret_offset(), caret.get().0);
        c.note(
            &format!("{name}: from offset 0, Right then Left"),
            format!("offset 0 -> {o1} -> {o2}; caret x {x0:.1} -> {x1:.1} -> {x2:.1}"),
        );
        c.check(&format!("{name}: Right arrow moves the caret right on screen"), true, x1 > x0);
        w.key(Key::Home);
        let home = ui.get_caret_offset();
        w.key(Key::End);
        let end = ui.get_caret_offset();
        c.check(&format!("{name}: Home goes to the logical start (offset 0)"), 0, home);
        c.note(&format!("{name}: offsets after Home / End"), format!("{home} / {end} (text is {} bytes)", text.len()));
    }

    // Kit workaround: Backspace selects a whole emoji cluster first.
    ui.set_kit_backspace(true);
    for (name, text) in [("Emoji ZWJ", "a👩‍👩‍👧‍👦b"), ("Skin tone", "a👍🏽b"), ("Flags", "a🇳🇿🇯🇵b"), ("Heart VS16", "a❤️b")] {
        let g = graphemes(text);
        set(text, false);
        w.key(Key::Home);
        w.key(Key::RightArrow);
        w.key(Key::RightArrow);
        w.key(Key::Backspace);
        c.check(&format!("kit Backspace: {name} removed whole"), format!("{}{}", g[0], g[2..].concat()), ui.get_probe_text());
    }
    set("नमस्ते", false);
    w.key(Key::End);
    w.key(Key::Backspace);
    c.check("kit Backspace: Devanagari still deletes one code point (vowel sign)", "नमस्त", ui.get_probe_text());
    ui.set_kit_backspace(false);

    // Selection rendering in RTL and mixed text.
    for (file, text, rtl) in [("text-select-arabic@1.5x.png", "مرحبا بالعالم", true), ("text-select-mixed@1.5x.png", "Hello مرحبا world", false)] {
        set(text, rtl);
        ui.invoke_set_caret(0);
        w.pump();
        for _ in 0..4 {
            w.key(Key::RightArrow);
        }
        shift(Key::RightArrow, 4);
        w.png(&out.join(file));
    }
    c.summary();
}

// ---------------------------------------------------------------- IME window

fn run_ime() {
    let ui = ImeWindow::new().unwrap();
    let t0 = std::time::Instant::now();
    {
        let u = ui.as_weak();
        ui.on_caret(move |x, y| {
            let u = u.unwrap();
            let s = u.window().scale_factor();
            eprintln!("[app {:>5} ms] caret logical ({x:.1}, {y:.1}) physical ({:.0}, {:.0}) scale {s}", t0.elapsed().as_millis(), x * s, y * s);
            u.set_info(format!("caret at ({x:.0}, {y:.0}) logical").into());
        });
    }
    ui.on_edited(move |t| eprintln!("[app {:>5} ms] edited {:?}", t0.elapsed().as_millis(), t.as_str()));
    ui.on_preedit(move |t, cursor| {
        eprintln!("[app {:>5} ms] preedit {:?}, caret byte offset {cursor}", t0.elapsed().as_millis(), t.as_str())
    });
    // IME_FOCUS=init focuses the field from `init`, before the window exists;
    // otherwise it is focused 300 ms after the window is shown.
    let in_init = std::env::var("IME_FOCUS").as_deref() == Ok("init");
    ui.set_focus_in_init(in_init);
    let focus_timer = slint::Timer::default();
    if !in_init {
        let u = ui.as_weak();
        focus_timer.start(slint::TimerMode::SingleShot, std::time::Duration::from_millis(300), move || {
            eprintln!("[app] focusing the field");
            u.unwrap().invoke_focus_field();
        });
    }
    let timer = slint::Timer::default();
    timer.start(slint::TimerMode::SingleShot, std::time::Duration::from_secs(20), || {
        eprintln!("[app] closing after 20 s");
        slint::quit_event_loop().ok();
    });
    ui.run().unwrap();
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let out = || {
        let p = PathBuf::from(args.get(2).expect("output directory"));
        std::fs::create_dir_all(&p).unwrap();
        p
    };
    match args.get(1).map(String::as_str) {
        Some("dnd") => run_dnd(&out()),
        Some("text") => run_text(&out()),
        Some("ime") => run_ime(),
        _ => eprintln!("usage: input-spike dnd|text <out-dir> | ime"),
    }
}
