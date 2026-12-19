// The activity log: which app had the active window, sampled on this
// computer while the person has it on. It is kept in the app's data folder
// and never sent anywhere; the webview reads it to show time per app on
// Today and on a finished focus session. Window titles can name private
// documents, so they are kept only in the "titles" mode and dropped from
// the file when the mode goes down to "apps".
//
// The switch lives here, not in the synced preferences, so turning it on
// on one computer never starts sampling on another.
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime};

const SAMPLE_EVERY: Duration = Duration::from_secs(15);
// A sample later than this after the last one (a suspend, a stopped
// sampler) ends the span at the last sample instead of stretching it.
const GAP_MS: i64 = 45_000;
const KEEP_DAYS: i64 = 30;
const DAY_MS: i64 = 86_400_000;
// The open span is written down this often, so a crash loses at most this.
const CHECKPOINT_MS: i64 = 60_000;
const TEXT_MAX: usize = 200;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Off,
    Apps,
    Titles,
}

#[derive(Serialize, Deserialize, Default)]
struct Settings {
    mode: Mode,
    // The user id that turned the log on; reads by anyone else get nothing.
    owner: String,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Span {
    pub start: i64,
    pub end: i64,
    pub app: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Clone, PartialEq, Debug)]
pub struct Window {
    pub app: String,
    pub title: String,
}

struct Log {
    dir: PathBuf,
    settings: Settings,
    open: Option<Span>,
    last_sample: i64,
    last_checkpoint: i64,
}

struct State(Mutex<Log>);

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn clip(text: &str) -> String {
    text.trim().chars().take(TEXT_MAX).collect()
}

// Only this user may read the files: window titles are private.
fn private_file(path: &Path, append: bool) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.create(true).write(true);
    if append {
        options.append(true);
    } else {
        options.truncate(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

fn write_all(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    private_file(&tmp, false)?.write_all(bytes)?;
    fs::rename(tmp, path)
}

impl Log {
    fn log_path(&self) -> PathBuf {
        self.dir.join("log.jsonl")
    }
    fn open_path(&self) -> PathBuf {
        self.dir.join("open.json")
    }

    fn save_settings(&self) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        write_all(&self.dir.join("settings.json"), &serde_json::to_vec(&self.settings).unwrap_or_default())
    }

    fn read_spans(&self) -> Vec<Span> {
        fs::read_to_string(self.log_path())
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect()
    }

    fn write_spans(&self, spans: &[Span]) -> std::io::Result<()> {
        let mut out = String::new();
        for span in spans {
            out.push_str(&serde_json::to_string(span).unwrap_or_default());
            out.push('\n');
        }
        write_all(&self.log_path(), out.as_bytes())
    }

    fn append(&self, span: &Span) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        let mut file = private_file(&self.log_path(), true)?;
        writeln!(file, "{}", serde_json::to_string(span).unwrap_or_default())
    }

    // Moves the open span into the log.
    fn close(&mut self) {
        if let Some(span) = self.open.take() {
            if span.end > span.start {
                let _ = self.append(&span);
            }
        }
        let _ = fs::remove_file(self.open_path());
    }

    fn checkpoint(&mut self, now: i64) {
        if now - self.last_checkpoint < CHECKPOINT_MS {
            return;
        }
        self.last_checkpoint = now;
        if let Some(span) = &self.open {
            let _ = fs::create_dir_all(&self.dir);
            let _ = write_all(&self.open_path(), &serde_json::to_vec(span).unwrap_or_default());
        }
    }

    fn record(&mut self, now: i64, window: Option<Window>) {
        let window = window.map(|w| Window { app: clip(&w.app), title: clip(&w.title) });
        let title = |w: &Window| (self.settings.mode == Mode::Titles && !w.title.is_empty()).then(|| w.title.clone());
        let next = merge(self.open.take(), self.last_sample, now, window.as_ref().map(|w| (w.app.clone(), title(w))));
        if let Some(done) = next.0 {
            if done.end > done.start {
                let _ = self.append(&done);
            }
            // open.json still holds the span just logged; replace it now so
            // a quit before the next checkpoint doesn't log it twice.
            self.last_checkpoint = 0;
        }
        self.open = next.1;
        if self.open.is_none() {
            let _ = fs::remove_file(self.open_path());
        }
        self.last_sample = now;
        self.checkpoint(now);
    }

    fn clear(&mut self) {
        self.open = None;
        let _ = fs::remove_file(self.log_path());
        let _ = fs::remove_file(self.open_path());
    }

    // A span left open by a crash or a quit goes into the log as it was.
    fn recover(&mut self) {
        if let Some(span) = fs::read(self.open_path()).ok().and_then(|b| serde_json::from_slice::<Span>(&b).ok()) {
            self.open = Some(span);
        }
        self.close();
    }

    fn prune(&self, now: i64) {
        let spans = self.read_spans();
        let kept = keep_recent(spans.clone(), now);
        if kept.len() != spans.len() {
            let _ = self.write_spans(&kept);
        }
    }
}

// One sample against the open span: (a span that ended, the open span now).
// The same window within GAP_MS stretches the open span to `now`.
fn merge(open: Option<Span>, last_sample: i64, now: i64, window: Option<(String, Option<String>)>) -> (Option<Span>, Option<Span>) {
    let fresh = now - last_sample <= GAP_MS;
    match (open, window) {
        (Some(mut span), Some((app, title))) if fresh && span.app == app && span.title == title => {
            span.end = now;
            (None, Some(span))
        }
        (open, window) => {
            // A gap ends the span at its last sample; a change ends it now.
            let ended = open.map(|mut span| {
                if fresh {
                    span.end = now;
                }
                span
            });
            let started = window.map(|(app, title)| Span { start: now, end: now, app, title });
            (ended, started)
        }
    }
}

fn keep_recent(spans: Vec<Span>, now: i64) -> Vec<Span> {
    spans.into_iter().filter(|s| s.end >= now - KEEP_DAYS * DAY_MS).collect()
}

fn without_titles(spans: Vec<Span>) -> Vec<Span> {
    spans.into_iter().map(|s| Span { title: None, ..s }).collect()
}

fn overlapping(spans: Vec<Span>, from: i64, to: i64) -> Vec<Span> {
    spans.into_iter().filter(|s| s.end > from && s.start < to).collect()
}

// --- Where the active window comes from ---

#[cfg(target_os = "linux")]
mod source {
    use super::Window;
    use std::io::{Read, Write};
    use std::os::unix::net::UnixStream;
    use std::process::Command;
    use std::time::Duration;

    fn hyprland_socket() -> Option<std::path::PathBuf> {
        let sig = std::env::var("HYPRLAND_INSTANCE_SIGNATURE").ok()?;
        let runtime = std::env::var("XDG_RUNTIME_DIR").unwrap_or_default();
        [format!("{runtime}/hypr/{sig}/.socket.sock"), format!("/tmp/hypr/{sig}/.socket.sock")]
            .into_iter()
            .map(std::path::PathBuf::from)
            .find(|p| p.exists())
    }

    // Not on XWayland: there `_NET_ACTIVE_WINDOW` misses native windows.
    fn x11() -> bool {
        static X11: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *X11.get_or_init(|| {
            std::env::var("XDG_SESSION_TYPE").is_ok_and(|t| t == "x11")
                && Command::new("xprop").arg("-version").output().is_ok_and(|o| o.status.success())
        })
    }

    pub fn supported() -> bool {
        hyprland_socket().is_some() || x11()
    }

    fn hyprland() -> Option<Option<Window>> {
        let path = hyprland_socket()?;
        let mut stream = UnixStream::connect(path).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
        stream.write_all(b"j/activewindow").ok()?;
        let mut reply = String::new();
        stream.read_to_string(&mut reply).ok()?;
        let json: serde_json::Value = serde_json::from_str(&reply).ok()?;
        let app = json.get("class").and_then(|v| v.as_str()).unwrap_or_default();
        let title = json.get("title").and_then(|v| v.as_str()).unwrap_or_default();
        // No window has focus (an empty workspace), or the lock screen has it.
        if app.is_empty() || app == "hyprlock" {
            return Some(None);
        }
        Some(Some(Window { app: app.into(), title: title.into() }))
    }

    fn xprop(args: &[&str]) -> Option<String> {
        let out = Command::new("xprop").args(args).output().ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    }

    // `WM_CLASS(STRING) = "code", "Code"` → Code; `_NET_WM_NAME(UTF8_STRING) = "x"` → x.
    pub(super) fn quoted(line: &str) -> Vec<String> {
        line.split('"').skip(1).step_by(2).map(str::to_string).collect()
    }

    fn x11_window() -> Option<Option<Window>> {
        let root = xprop(&["-root", "_NET_ACTIVE_WINDOW"])?;
        let id = root.split_whitespace().last()?.trim_end_matches(',').to_string();
        if !id.starts_with("0x") || id == "0x0" {
            return Some(None);
        }
        let props = xprop(&["-id", &id, "WM_CLASS", "_NET_WM_NAME"])?;
        let mut app = String::new();
        let mut title = String::new();
        for line in props.lines() {
            if line.starts_with("WM_CLASS") {
                app = quoted(line).pop().unwrap_or_default();
            } else if line.starts_with("_NET_WM_NAME") {
                title = quoted(line).into_iter().next().unwrap_or_default();
            }
        }
        Some((!app.is_empty()).then_some(Window { app, title }))
    }

    pub fn active() -> Option<Window> {
        hyprland().or_else(|| if x11() { x11_window() } else { None }).flatten()
    }

    // logind's hints, which most desktops set when the screen locks or the
    // person is idle. Where nothing sets them, idle time counts as the last
    // window.
    pub fn away() -> bool {
        use dbus::blocking::stdintf::org_freedesktop_dbus::Properties;
        let Ok(bus) = dbus::blocking::Connection::new_system() else { return false };
        let session = bus.with_proxy("org.freedesktop.login1", "/org/freedesktop/login1/session/auto", Duration::from_secs(2));
        let hint = |name: &str| session.get::<bool>("org.freedesktop.login1.Session", name).unwrap_or(false);
        hint("LockedHint") || hint("IdleHint")
    }
}

#[cfg(target_os = "macos")]
mod source {
    use super::Window;
    use std::process::Command;

    pub fn supported() -> bool {
        true
    }

    // The frontmost app's name only: its window title needs the
    // Accessibility permission.
    pub fn active() -> Option<Window> {
        let out = Command::new("osascript")
            .args(["-e", "tell application \"System Events\" to get name of first application process whose frontmost is true"])
            .output()
            .ok()?;
        let app = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (out.status.success() && !app.is_empty()).then_some(Window { app, title: String::new() })
    }

    // Seconds since the last key press or pointer move, from the HID system.
    pub fn away() -> bool {
        let Ok(out) = Command::new("ioreg").args(["-c", "IOHIDSystem", "-d", "4"]).output() else { return false };
        let text = String::from_utf8_lossy(&out.stdout);
        let idle_ns = text
            .lines()
            .find(|l| l.contains("\"HIDIdleTime\""))
            .and_then(|l| l.rsplit('=').next())
            .and_then(|n| n.trim().parse::<u64>().ok())
            .unwrap_or(0);
        idle_ns > 5 * 60 * 1_000_000_000
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
mod source {
    use super::Window;
    pub fn supported() -> bool {
        false
    }
    pub fn active() -> Option<Window> {
        None
    }
    pub fn away() -> bool {
        false
    }
}

// --- Commands ---

#[derive(Serialize)]
pub struct Status {
    mode: Mode,
    mine: bool,
    supported: bool,
    empty: bool,
}

fn with_log<R: Runtime, T>(app: &AppHandle<R>, f: impl FnOnce(&mut Log) -> T) -> Result<T, String> {
    let state = app.try_state::<State>().ok_or("the activity log is not available")?;
    let mut log = state.0.lock().map_err(|_| "the activity log is not available")?;
    Ok(f(&mut log))
}

#[tauri::command]
pub fn activity_status<R: Runtime>(app: AppHandle<R>, owner: String) -> Result<Status, String> {
    with_log(&app, |log| {
        let mine = !owner.is_empty() && log.settings.owner == owner;
        Status {
            mode: if mine { log.settings.mode } else { Mode::Off },
            mine,
            supported: source::supported(),
            empty: !mine || (log.open.is_none() && log.read_spans().is_empty()),
        }
    })
}

// Another person turning the log on starts a new one: the earlier owner's
// log is deleted, never shown to them.
#[tauri::command]
pub fn activity_set<R: Runtime>(app: AppHandle<R>, owner: String, mode: Mode) -> Result<(), String> {
    if owner.is_empty() {
        return Err("sign in first".into());
    }
    with_log(&app, |log| {
        if log.settings.owner != owner {
            log.clear();
            log.settings.owner = owner;
        }
        if mode != Mode::Titles {
            log.close();
            let spans = log.read_spans();
            if spans.iter().any(|s| s.title.is_some()) {
                log.write_spans(&without_titles(spans)).map_err(|e| e.to_string())?;
            }
        }
        log.settings.mode = mode;
        log.save_settings().map_err(|e| e.to_string())
    })?
}

#[tauri::command]
pub fn activity_spans<R: Runtime>(app: AppHandle<R>, owner: String, from: i64, to: i64) -> Result<Vec<Span>, String> {
    with_log(&app, |log| {
        if owner.is_empty() || log.settings.owner != owner {
            return vec![];
        }
        let mut spans = log.read_spans();
        spans.extend(log.open.clone());
        overlapping(spans, from, to)
    })
}

#[tauri::command]
pub fn activity_clear<R: Runtime>(app: AppHandle<R>, owner: String) -> Result<(), String> {
    with_log(&app, |log| {
        if log.settings.owner == owner {
            log.clear();
        }
    })
}

pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let Ok(dir) = app.path().app_data_dir().map(|d| d.join("activity")) else { return };
    let settings: Settings = fs::read(dir.join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let mut log = Log { dir, settings, open: None, last_sample: 0, last_checkpoint: 0 };
    log.recover();
    log.prune(now_ms());
    app.manage(State(Mutex::new(log)));
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut pruned = now_ms();
        loop {
            std::thread::sleep(SAMPLE_EVERY);
            let Some(state) = handle.try_state::<State>() else { return };
            let mode = state.0.lock().map(|l| l.settings.mode).unwrap_or_default();
            // Sampled outside the lock, since a lookup can take a moment.
            let window = (mode != Mode::Off && !source::away()).then(source::active).flatten();
            let Ok(mut log) = state.0.lock() else { return };
            let now = now_ms();
            if log.settings.mode == Mode::Off {
                log.close();
                continue;
            }
            log.record(now, window);
            if now - pruned > DAY_MS {
                pruned = now;
                log.prune(now);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(name: &str) -> Option<(String, Option<String>)> {
        Some((name.into(), None))
    }

    #[test]
    fn the_same_window_stretches_the_span_and_a_new_one_ends_it() {
        let (ended, open) = merge(None, 0, 1_000, app("code"));
        assert!(ended.is_none());
        let (ended, open) = merge(open, 1_000, 16_000, app("code"));
        assert!(ended.is_none());
        assert_eq!(open.as_ref().map(|s| (s.start, s.end)), Some((1_000, 16_000)));
        let (ended, open) = merge(open, 16_000, 31_000, app("firefox"));
        assert_eq!(ended.map(|s| (s.app, s.start, s.end)), Some(("code".into(), 1_000, 31_000)));
        assert_eq!(open.map(|s| (s.app, s.start)), Some(("firefox".into(), 31_000)));
    }

    #[test]
    fn a_gap_or_being_away_ends_the_span_at_its_last_sample() {
        let (_, open) = merge(None, 0, 1_000, app("code"));
        let (_, open) = merge(open, 1_000, 16_000, app("code"));
        let (ended, open) = merge(open, 16_000, 3_600_000, app("code"));
        assert_eq!(ended.map(|s| s.end), Some(16_000));
        assert_eq!(open.map(|s| s.start), Some(3_600_000));
        let (_, open) = merge(None, 0, 1_000, app("code"));
        let (ended, open) = merge(open, 1_000, 16_000, None);
        assert_eq!(ended.map(|s| s.end), Some(16_000));
        assert!(open.is_none());
    }

    #[test]
    fn a_new_title_in_the_same_app_starts_a_new_span() {
        let (_, open) = merge(None, 0, 1_000, Some(("code".into(), Some("a.rs".into()))));
        let (ended, open) = merge(open, 1_000, 16_000, Some(("code".into(), Some("b.rs".into()))));
        assert_eq!(ended.and_then(|s| s.title), Some("a.rs".into()));
        assert_eq!(open.and_then(|s| s.title), Some("b.rs".into()));
    }

    #[test]
    fn keeps_thirty_days_drops_titles_and_finds_spans_in_a_range() {
        let now = 40 * DAY_MS;
        let span = |start: i64, end: i64| Span { start, end, app: "code".into(), title: Some("secret.txt".into()) };
        let kept = keep_recent(vec![span(0, DAY_MS), span(now - DAY_MS, now)], now);
        assert_eq!(kept.len(), 1);
        assert!(without_titles(kept.clone()).iter().all(|s| s.title.is_none()));
        assert_eq!(overlapping(kept.clone(), now - 10, now + 10).len(), 1);
        assert!(overlapping(kept, now, now + 10).is_empty());
    }

    #[test]
    fn records_to_files_only_this_user_can_read_and_clears_them() {
        let dir = std::env::temp_dir().join(format!("aquamarine-activity-{}", std::process::id()));
        let mut log = Log { dir: dir.clone(), settings: Settings { mode: Mode::Apps, owner: "u1".into() }, open: None, last_sample: 0, last_checkpoint: 0 };
        let window = |app: &str| Some(Window { app: app.into(), title: "Bank statement.pdf".into() });
        // The checkpoint at 61 s writes the open evince span down.
        for at in [1_000, 16_000, 31_000, 46_000, 61_000] {
            log.record(at, window("evince"));
        }
        log.record(76_000, window("code"));
        let evince = Span { start: 1_000, end: 76_000, app: "evince".into(), title: None };
        assert_eq!(log.read_spans(), vec![evince.clone()]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(log.log_path()).unwrap().permissions().mode() & 0o777, 0o600);
        }
        // A quit right after a window change, then one after a checkpoint:
        // each start logs what was open once.
        let restart = || {
            let mut next = Log { dir: dir.clone(), settings: Settings { mode: Mode::Apps, owner: "u1".into() }, open: None, last_sample: 0, last_checkpoint: 0 };
            next.recover();
            next.read_spans()
        };
        assert_eq!(restart(), vec![evince.clone()]);
        for at in [91_000, 106_000, 121_000, 136_000] {
            log.record(at, window("code"));
        }
        let code = Span { start: 76_000, end: 136_000, app: "code".into(), title: None };
        assert_eq!(restart(), vec![evince, code]);
        log.clear();
        assert!(log.read_spans().is_empty() && log.open.is_none());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn reads_xprop_values() {
        assert_eq!(source::quoted("WM_CLASS(STRING) = \"code\", \"Code\""), vec!["code", "Code"]);
    }
}
