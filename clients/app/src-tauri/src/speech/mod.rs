// Speaking into the write box on Linux, whose webview turns no speech into
// text. The sound is recorded, cut at the pauses and turned into words in this
// process, and only the words go to the page. It is never written down or sent
// anywhere, and is dropped after each pass and when listening stops.
//
// The page stops listening when the person leaves the box (ui/voice.tsx). A
// lost focus, a closed or reloaded window, a locked screen and sleep stop it
// here too, so that no fault of the page leaves the microphone on.
mod away;
mod mic;
mod model;
mod sentences;
mod whisper;

use sentences::Sentences;
use serde::Serialize;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::webview::PageLoadEvent;
use tauri::{
    plugin::TauriPlugin, AppHandle, Manager, RunEvent, Runtime, State, WebviewWindow, WindowEvent,
};
use webkit2gtk::WebViewExt;
use whisper::Whisper;

// The model leaves the memory after this long without use.
const IDLE: Duration = Duration::from_secs(60);
// Sound that waits for whisper. With more, listening pauses so that a slow
// computer can catch up.
const WAITING: usize = 60 * mic::RATE;

// Why something ended, as speech_desktop.ts reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Failure {
    Missing,
    Damaged,
    NotDownloaded,
    DiskFull,
    Memory,
    NoMicrophone,
    Busy,
    Refused,
    // The window has no focus any more.
    Left,
    Stopped,
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "kebab-case")]
pub enum Event {
    Listening,
    // The microphone is off, and words may still come.
    Paused,
    Text(String),
    End(Option<Failure>),
}

// One stretch of listening, from Speak to Pause.
struct Session {
    window: String,
    // The page's number for it, so that a late stop of an earlier one doesn't
    // reach it.
    id: u32,
    // Stops the microphone; what was heard still becomes text.
    pause: Arc<AtomicBool>,
    // Stops everything and drops what was heard.
    leave: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}

#[derive(Default)]
struct Download {
    running: Option<(tauri::async_runtime::JoinHandle<()>, Arc<model::Progress>)>,
    failed: Option<Failure>,
}

#[derive(Default)]
pub struct Speech {
    // One for all windows, so two never listen at once.
    session: Mutex<Option<Session>>,
    // Held while one session takes over from another.
    starting: Mutex<()>,
    whisper: Mutex<Option<Whisper>>,
    // Counts the sessions, to know whether the model was used meanwhile.
    used: AtomicU64,
    // Counts how often a window was left, also when nothing listened yet.
    left: AtomicU64,
    download: Mutex<Download>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Speech {
    // Drops what `window` still listens to, or any window.
    fn leave(&self, window: Option<&str>) {
        if let Some(session) = lock(&self.session).as_ref() {
            if window.is_none_or(|w| w == session.window) {
                session.leave.store(true, Ordering::Relaxed);
            }
        }
    }
}

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("speech")
        .setup(|app, _| {
            app.manage(Arc::new(Speech::default()));
            Ok(())
        })
        .on_webview_ready(|webview| {
            let (app, label) = (webview.app_handle().clone(), webview.label().to_string());
            let _ = webview.with_webview(move |platform| {
                // The window keeps the focus when its page crashes.
                platform
                    .inner()
                    .connect_web_process_terminated(move |_, _| leave(&app, &label));
            });
        })
        .on_page_load(|webview, load| {
            if load.event() == PageLoadEvent::Started {
                leave(webview.app_handle(), webview.label());
            }
        })
        .on_event(|app, event| {
            if let RunEvent::WindowEvent {
                label,
                event:
                    WindowEvent::Focused(false)
                    | WindowEvent::CloseRequested { .. }
                    | WindowEvent::Destroyed,
                ..
            } = event
            {
                leave(app, label);
            }
        })
        .build()
}

// The window was left or hidden: nothing in it may listen any more.
pub fn leave<R: Runtime>(app: &AppHandle<R>, window: &str) {
    if let Some(speech) = app.try_state::<Arc<Speech>>() {
        speech.left.fetch_add(1, Ordering::SeqCst);
        speech.leave(Some(window));
    }
}

fn dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, Failure> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("speech"))
        .map_err(|_| Failure::Stopped)
}

#[derive(Serialize)]
pub struct Status {
    // Whether this computer's processor can run whisper.cpp as it was built.
    supported: bool,
    ready: bool,
    // Bytes on the disk, a broken download's too.
    size: u64,
    // The bytes that a download has, and all it needs.
    downloading: Option<(u64, u64)>,
    // Why the last download failed.
    failed: Option<Failure>,
}

#[tauri::command(async)]
pub fn speech_status<R: Runtime>(
    app: AppHandle<R>,
    speech: State<Arc<Speech>>,
) -> Result<Status, Failure> {
    let dir = dir(&app)?;
    let download = lock(&speech.download);
    let downloading = download.running.as_ref().map(|(_, p)| {
        (
            p.done.load(Ordering::Relaxed),
            p.total.load(Ordering::Relaxed),
        )
    });
    Ok(Status {
        supported: whisper::supported(),
        ready: model::ready(&dir),
        size: model::size(&dir),
        downloading,
        failed: download.failed,
    })
}

// Goes on when the box or its window closes. A second call joins the first.
#[tauri::command(async)]
pub fn speech_download<R: Runtime>(
    app: AppHandle<R>,
    speech: State<Arc<Speech>>,
) -> Result<(), Failure> {
    let dir = dir(&app)?;
    let mut download = lock(&speech.download);
    if download.running.is_some() || model::ready(&dir) {
        return Ok(());
    }
    let progress = Arc::new(model::Progress::default());
    let (own, speech) = (progress.clone(), speech.inner().clone());
    download.failed = None;
    // It can't end before `running` is set, because the lock is held here.
    let task = tauri::async_runtime::spawn(async move {
        let failed = model::download(&dir, &own).await.err();
        *lock(&speech.download) = Download {
            running: None,
            failed,
        };
    });
    download.running = Some((task, progress));
    Ok(())
}

#[tauri::command(async)]
pub fn speech_cancel<R: Runtime>(
    app: AppHandle<R>,
    speech: State<Arc<Speech>>,
) -> Result<(), Failure> {
    let mut download = lock(&speech.download);
    if let Some((task, _)) = download.running.take() {
        task.abort();
        model::remove_part(&dir(&app)?).map_err(|_| Failure::Stopped)?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn speech_remove<R: Runtime>(
    app: AppHandle<R>,
    speech: State<Arc<Speech>>,
) -> Result<(), Failure> {
    speech_cancel(app.clone(), speech.clone())?;
    speech.leave(None);
    *lock(&speech.whisper) = None;
    model::remove(&dir(&app)?).map_err(|_| Failure::Stopped)
}

// `language` is the page's, such as "en-AU".
#[tauri::command(async)]
pub fn speech_start<R: Runtime>(
    window: WebviewWindow<R>,
    speech: State<Arc<Speech>>,
    id: u32,
    language: String,
    events: Channel<Event>,
) -> Result<(), Failure> {
    let left = speech.left.load(Ordering::SeqCst);
    let dir = dir(window.app_handle())?;
    if !whisper::supported() || !model::ready(&dir) {
        return Err(Failure::Missing);
    }
    let _starting = lock(&speech.starting);
    speech.leave(None);
    let last = lock(&speech.session).take();
    if let Some(last) = last {
        // Its microphone may be one that only one can use.
        let _ = last.thread.join();
    }
    let (pause, leave) = (Arc::<AtomicBool>::default(), Arc::<AtomicBool>::default());
    let listening = Listening {
        dir,
        language: whisper::language(&language),
        events,
        pause: pause.clone(),
        leave: leave.clone(),
        waiting: AtomicUsize::new(0),
    };
    let all = speech.inner().clone();
    let thread = std::thread::spawn(move || listening.run(&all));
    *lock(&speech.session) = Some(Session {
        window: window.label().to_string(),
        id,
        pause,
        leave,
        thread,
    });
    // The focus or the page may have gone before there was a session to stop.
    if speech.left.load(Ordering::SeqCst) != left
        || !window.is_focused().unwrap_or(false)
        || !window.is_visible().unwrap_or(false)
    {
        speech.leave(Some(window.label()));
        return Err(Failure::Left);
    }
    Ok(())
}

// Pause, or with `drop` leave the box and what was heard.
#[tauri::command(async)]
pub fn speech_stop<R: Runtime>(
    window: WebviewWindow<R>,
    speech: State<Arc<Speech>>,
    id: u32,
    drop: bool,
) {
    if let Some(session) = lock(&speech.session)
        .as_ref()
        .filter(|s| s.window == window.label() && s.id == id)
    {
        let how = if drop { &session.leave } else { &session.pause };
        how.store(true, Ordering::Relaxed);
    }
}

struct Listening {
    dir: PathBuf,
    language: Option<&'static str>,
    events: Channel<Event>,
    pause: Arc<AtomicBool>,
    leave: Arc<AtomicBool>,
    // Samples that were heard and are not text yet.
    waiting: AtomicUsize,
}

impl Listening {
    fn run(self, speech: &Arc<Speech>) {
        let use_id = speech.used.fetch_add(1, Ordering::Relaxed) + 1;
        let (heard, sentences) = channel();
        let failed = std::thread::scope(|threads| {
            let recording = threads.spawn(|| self.record(heard));
            // A panic here would leave the microphone on.
            let written = catch_unwind(AssertUnwindSafe(|| self.write(speech, sentences)))
                .unwrap_or(Err(Failure::Stopped));
            // Without a model there is nothing to listen for.
            if written.is_err() {
                self.leave.store(true, Ordering::Relaxed);
            }
            let recorded = recording.join().unwrap_or(Err(Failure::Stopped));
            written.and(recorded).err()
        });
        let _ = self.events.send(Event::End(failed));
        let speech = speech.clone();
        std::thread::spawn(move || {
            std::thread::sleep(IDLE);
            if speech.used.load(Ordering::Relaxed) == use_id {
                *lock(&speech.whisper) = None;
            }
        });
    }

    fn left(&self) -> bool {
        self.leave.load(Ordering::Relaxed)
    }

    fn record(&self, heard: Sender<Vec<f32>>) -> Result<(), Failure> {
        // First, because the system bus may be slow to answer.
        let mut away = away::Away::watch();
        let mut mic = mic::Mic::open()?;
        let mut sentences = Sentences::default();
        let mut listening = false;
        let hear = |sentence: Vec<f32>| {
            self.waiting.fetch_add(sentence.len(), Ordering::Relaxed);
            let _ = heard.send(sentence);
        };
        let mut ended = Ok(());
        while !self.pause.load(Ordering::Relaxed) && self.waiting.load(Ordering::Relaxed) < WAITING
        {
            if away.now() {
                self.leave.store(true, Ordering::Relaxed);
            }
            if self.left() {
                return Ok(());
            }
            match mic.read() {
                Ok(sound) => {
                    // A page that hears nothing any more can't show that it listens.
                    if !listening && !sound.is_empty() {
                        listening = self.events.send(Event::Listening).is_ok();
                        if !listening {
                            return Err(Failure::Stopped);
                        }
                    }
                    sentences.push(&sound).into_iter().for_each(hear);
                }
                // What was heard before the microphone went still becomes text.
                Err(why) => {
                    ended = Err(why);
                    break;
                }
            }
        }
        drop(mic);
        let _ = self.events.send(Event::Paused);
        sentences.finish().into_iter().for_each(hear);
        ended
    }

    fn write(&self, speech: &Speech, sentences: Receiver<Vec<f32>>) -> Result<(), Failure> {
        // The app's window goes first when there are few processor cores.
        // Threads that whisper starts from here take this over.
        unsafe { libc::setpriority(libc::PRIO_PROCESS, 0, 5) };
        let mut kept = lock(&speech.whisper);
        // Before the first words, so that a fault shows at once.
        let whisper = match kept.take() {
            Some(whisper) => whisper,
            None => Whisper::load(&self.dir)?,
        };
        let whisper = kept.insert(whisper);
        let mut next = None;
        while let Some(mut sound) = next.take().or_else(|| sentences.recv().ok()) {
            // A pass takes as long for one word as for 30 seconds, so what
            // waits goes together.
            while let Ok(more) = sentences.try_recv() {
                if sound.len() + more.len() > sentences::LONGEST {
                    next = Some(more);
                    break;
                }
                sound.extend(more);
            }
            if self.left() {
                break;
            }
            let taken = sound.len();
            let text = whisper.text(sound, self.language, &self.leave)?;
            self.waiting.fetch_sub(taken, Ordering::Relaxed);
            if !text.is_empty() && !self.left() {
                self.events
                    .send(Event::Text(text))
                    .map_err(|_| Failure::Stopped)?;
            }
        }
        Ok(())
    }
}
