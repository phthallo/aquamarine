//! A scripted Wayland input method (zwp_input_method_v2). It stands in for
//! Fcitx5 or IBus: when a text field is focused it sends preedit and commit
//! strings, shows a popup (the candidate window) and logs where the compositor
//! places it. Screenshots are taken with grim after each step.
//!
//! usage: im-client <out-dir> "<x>,<y> <w>x<h>"

use std::io::Write;
use std::os::fd::AsFd;
use std::process::Command;
use std::time::{Duration, Instant};

use wayland_client::protocol::{wl_buffer, wl_compositor, wl_registry, wl_seat, wl_shm, wl_shm_pool, wl_surface};
use wayland_client::{Connection, Dispatch, QueueHandle};
use wayland_protocols_misc::zwp_input_method_v2::client::{
    zwp_input_method_manager_v2::ZwpInputMethodManagerV2,
    zwp_input_method_v2::{self, ZwpInputMethodV2},
    zwp_input_popup_surface_v2::{self, ZwpInputPopupSurfaceV2},
};

#[derive(Default)]
struct State {
    seat: Option<wl_seat::WlSeat>,
    manager: Option<ZwpInputMethodManagerV2>,
    compositor: Option<wl_compositor::WlCompositor>,
    shm: Option<wl_shm::WlShm>,
    active: bool,
    done_count: u32,
    unavailable: bool,
    start: Option<Instant>,
}

fn log(msg: &str) {
    println!("[im] {msg}");
    std::io::stdout().flush().ok();
}

impl Dispatch<wl_registry::WlRegistry, ()> for State {
    fn event(s: &mut Self, reg: &wl_registry::WlRegistry, ev: wl_registry::Event, _: &(), _: &Connection, qh: &QueueHandle<Self>) {
        if let wl_registry::Event::Global { name, interface, version } = ev {
            match interface.as_str() {
                "wl_seat" if s.seat.is_none() => s.seat = Some(reg.bind(name, version.min(5), qh, ())),
                "zwp_input_method_manager_v2" => s.manager = Some(reg.bind(name, 1, qh, ())),
                "wl_compositor" => s.compositor = Some(reg.bind(name, version.min(4), qh, ())),
                "wl_shm" => s.shm = Some(reg.bind(name, 1, qh, ())),
                _ => {}
            }
        }
    }
}

impl Dispatch<ZwpInputMethodV2, ()> for State {
    fn event(s: &mut Self, _: &ZwpInputMethodV2, ev: zwp_input_method_v2::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        match ev {
            zwp_input_method_v2::Event::Activate => {
                s.active = true;
                log("activate");
            }
            zwp_input_method_v2::Event::Deactivate => {
                s.active = false;
                log("deactivate");
            }
            zwp_input_method_v2::Event::SurroundingText { text, cursor, anchor } => {
                log(&format!("surrounding_text {text:?} cursor={cursor} anchor={anchor}"));
            }
            zwp_input_method_v2::Event::ContentType { hint, purpose } => {
                log(&format!("content_type hint={hint:?} purpose={purpose:?}"));
            }
            zwp_input_method_v2::Event::TextChangeCause { cause } => log(&format!("text_change_cause {cause:?}")),
            zwp_input_method_v2::Event::Done => {
                s.done_count += 1;
                if s.active && s.start.is_none() {
                    s.start = Some(Instant::now());
                }
                log(&format!("done (serial {})", s.done_count));
            }
            zwp_input_method_v2::Event::Unavailable => {
                s.unavailable = true;
                log("unavailable: another input method is bound");
            }
            _ => {}
        }
    }
}

impl Dispatch<ZwpInputPopupSurfaceV2, ()> for State {
    fn event(_: &mut Self, _: &ZwpInputPopupSurfaceV2, ev: zwp_input_popup_surface_v2::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let zwp_input_popup_surface_v2::Event::TextInputRectangle { x, y, width, height } = ev {
            log(&format!("popup text_input_rectangle x={x} y={y} w={width} h={height}"));
        }
    }
}

wayland_client::delegate_noop!(State: ignore wl_seat::WlSeat);
wayland_client::delegate_noop!(State: ignore wl_shm::WlShm);
wayland_client::delegate_noop!(State: ignore wl_surface::WlSurface);
wayland_client::delegate_noop!(State: ignore wl_buffer::WlBuffer);
wayland_client::delegate_noop!(State: wl_shm_pool::WlShmPool);
wayland_client::delegate_noop!(State: wl_compositor::WlCompositor);
wayland_client::delegate_noop!(State: ZwpInputMethodManagerV2);

fn shot(out: &str, geom: &str, name: &str) {
    let path = format!("{out}/{name}.png");
    let ok = Command::new("grim").args(["-g", geom, &path]).status().map(|s| s.success()).unwrap_or(false);
    log(&format!("screenshot {path} ok={ok}"));
}

/// Whether the Hyprland window with this address has keyboard focus. Text is
/// only ever sent while it does: the input method writes into whichever
/// client is focused, and with focus-follows-mouse that can change mid-run.
fn spike_focused(address: &str) -> bool {
    Command::new("hyprctl")
        .args(["activewindow", "-j"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains(&format!("\"address\": \"{address}\"")))
        .unwrap_or(false)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let usage = "usage: im-client <out-dir> <geometry> <window-address>";
    let out = args.get(1).expect(usage).clone();
    let geom = args.get(2).expect(usage).clone();
    let address = args.get(3).expect(usage).clone();

    let conn = Connection::connect_to_env().expect("wayland connection");
    let mut queue = conn.new_event_queue();
    let qh = queue.handle();
    conn.display().get_registry(&qh, ());
    let mut s = State::default();
    queue.roundtrip(&mut s).unwrap();
    let Some(manager) = s.manager.clone() else {
        log("compositor has no zwp_input_method_manager_v2");
        std::process::exit(2);
    };
    let im = manager.get_input_method(s.seat.as_ref().unwrap(), &qh, ());
    queue.roundtrip(&mut s).unwrap();
    if s.unavailable {
        std::process::exit(3);
    }

    // Candidate window: a 160x36 popup surface filled with a solid colour.
    let (w, h) = (160i32, 36i32);
    let path = format!("/dev/shm/aq-im-{}", std::process::id());
    let mut file = std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(true).open(&path).unwrap();
    std::fs::remove_file(&path).ok();
    let pixel = [0x30u8, 0x90, 0xe0, 0xff]; // BGRA: orange
    let bytes: Vec<u8> = (0..w * h).flat_map(|_| pixel).collect();
    file.write_all(&bytes).unwrap();
    let pool = s.shm.as_ref().unwrap().create_pool(file.as_fd(), w * h * 4, &qh, ());
    let buffer = pool.create_buffer(0, w, h, w * 4, wl_shm::Format::Argb8888, &qh, ());
    let surface = s.compositor.as_ref().unwrap().create_surface(&qh, ());
    let _popup = im.get_input_popup_surface(&surface, &qh, ());
    surface.attach(Some(&buffer), 0, 0);
    surface.damage(0, 0, w, h);
    surface.commit();

    log("waiting for a focused text field (activate)");
    let deadline = Instant::now() + Duration::from_secs(15);
    while s.start.is_none() {
        if Instant::now() > deadline {
            log("no activate within 15 s");
            std::process::exit(4);
        }
        queue.roundtrip(&mut s).unwrap();
        std::thread::sleep(Duration::from_millis(30));
    }

    #[derive(Clone, Copy)]
    enum Step {
        Preedit(&'static str, i32, i32),
        Commit(&'static str),
        Shot(&'static str),
    }
    let script: Vec<(u64, Vec<Step>)> = vec![
        (500, vec![Step::Shot("0-focused")]),
        (1000, vec![Step::Preedit("にほん", 9, 9)]),
        (1600, vec![Step::Shot("1-preedit")]),
        (2200, vec![Step::Commit("日本"), Step::Preedit("", 0, 0)]),
        (2800, vec![Step::Shot("2-commit")]),
        (3200, vec![Step::Preedit("ご", 3, 3)]),
        (3800, vec![Step::Shot("3-preedit-2")]),
        (4200, vec![Step::Commit("語"), Step::Preedit("", 0, 0)]),
        (4800, vec![Step::Shot("4-commit-2")]),
        // Preedit with the IME's cursor on the first syllable (bytes 0..3).
        (5200, vec![Step::Preedit("かんじ", 0, 3)]),
        (5800, vec![Step::Shot("5-preedit-cursor-start")]),
        // Composition cancelled: preedit cleared, nothing committed.
        (6200, vec![Step::Preedit("", 0, 0)]),
        (6800, vec![Step::Shot("6-cancelled")]),
    ];
    let start = s.start.unwrap();
    for (at, steps) in script {
        while start.elapsed() < Duration::from_millis(at) {
            queue.roundtrip(&mut s).unwrap();
            std::thread::sleep(Duration::from_millis(20));
        }
        let mut changed = false;
        let sends = steps.iter().any(|s| !matches!(s, Step::Shot(_)));
        if sends && (!s.active || !spike_focused(&address)) {
            log("ABORT: the spike window lost focus; nothing more is sent");
            im.destroy();
            queue.roundtrip(&mut s).ok();
            std::process::exit(5);
        }
        for step in steps {
            match step {
                Step::Preedit(t, b, e) => {
                    log(&format!("send preedit {t:?} cursor {b}..{e}"));
                    im.set_preedit_string(t.to_string(), b, e);
                    changed = true;
                }
                Step::Commit(t) => {
                    log(&format!("send commit {t:?}"));
                    im.commit_string(t.to_string());
                    changed = true;
                }
                Step::Shot(name) => shot(&out, &geom, name),
            }
        }
        if changed {
            im.commit(s.done_count);
        }
        queue.roundtrip(&mut s).unwrap();
    }
    queue.roundtrip(&mut s).unwrap();
    im.destroy();
    queue.roundtrip(&mut s).unwrap();
    log("finished");
}
