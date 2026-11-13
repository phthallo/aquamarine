//! Headless render harness: draws kit components and screens to images with
//! Slint's software renderer. No window, compositor or OS input is involved.
//!
//! Output is deterministic for a given font set:
//! - Text uses Inter and Inter Italic from `fonts/` in aquamarine-kit (the
//!   upright file is the one Slint embeds on wasm), then Noto Color Emoji from
//!   a fixed system path. Both replace
//!   the system's sans-serif and system-ui families, so fontconfig settings do
//!   not change the result. Characters neither font covers still fall back to
//!   the system's per-script fonts.
//! - Animation time comes from a clock that only this harness moves. Before
//!   each frame it jumps to the next whole minute, past the end of every
//!   transition, and looping animations whose period divides a minute are
//!   always on the same frame.
//! - Work queued for the event loop, such as futures started with
//!   `slint::spawn_local`, runs when [`run_pending`] is called and before
//!   each frame.

pub mod compare;

use std::cell::{Cell, OnceCell, RefCell};
use std::fmt;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use image::RgbImage;
use slint::fontique_011::fontique;
use slint::platform::software_renderer::{MinimalSoftwareWindow, RepaintBufferType};
use slint::platform::{
    EventLoopProxy, Key, Platform, PointerEventButton, WindowAdapter, WindowEvent,
};
use slint::{EventLoopError, LogicalPosition, PhysicalSize, PlatformError, Rgb8Pixel};

use aquamarine_kit::theme::{self, Preferences, ResolvedTheme};

const INTER: &[u8] = include_bytes!("../../aquamarine-kit/fonts/Inter-VariableFont.ttf");
// The software renderer ignores fontique's synthesised slant, so italic
// text needs a real italic face.
const INTER_ITALIC: &[u8] = include_bytes!("../../aquamarine-kit/fonts/Inter-Italic.ttf");

/// Where Noto Color Emoji is installed: Fedora, then Debian and Ubuntu.
pub const EMOJI_FONT_PATHS: [&str; 2] = [
    "/usr/share/fonts/google-noto-color-emoji-fonts/NotoColorEmoji.ttf",
    "/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf",
];

const CLOCK_STEP: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Default,
    Hover,
    Focus,
    Pressed,
    Disabled,
    Loading,
    Error,
}

impl State {
    pub const ALL: [State; 7] = [
        State::Default,
        State::Hover,
        State::Focus,
        State::Pressed,
        State::Disabled,
        State::Loading,
        State::Error,
    ];

    pub fn name(self) -> &'static str {
        match self {
            State::Default => "default",
            State::Hover => "hover",
            State::Focus => "focus",
            State::Pressed => "pressed",
            State::Disabled => "disabled",
            State::Loading => "loading",
            State::Error => "error",
        }
    }

    pub fn from_name(name: &str) -> Option<State> {
        State::ALL.into_iter().find(|s| s.name() == name)
    }
}

/// A logical render size.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Viewport {
    pub name: &'static str,
    pub width: u32,
    pub height: u32,
}

pub const PHONE: Viewport = Viewport {
    name: "phone",
    width: 390,
    height: 844,
};
pub const TABLET: Viewport = Viewport {
    name: "tablet",
    width: 834,
    height: 1194,
};
pub const DESKTOP: Viewport = Viewport {
    name: "desktop",
    width: 1280,
    height: 800,
};
// Tile sizes follow the breakpoints in clients/app/src/ui/responsive.ts: a
// tile is compact below 420 px wide, full from 640 px, and short below 420 px
// tall. The small tile is the largest compact, short tile; the large tile is
// the smallest full, not-short tile.
pub const SMALL_TILE: Viewport = Viewport {
    name: "small-tile",
    width: 400,
    height: 400,
};
pub const LARGE_TILE: Viewport = Viewport {
    name: "large-tile",
    width: 640,
    height: 420,
};

pub const VIEWPORTS: [Viewport; 5] = [PHONE, TABLET, DESKTOP, SMALL_TILE, LARGE_TILE];

impl Viewport {
    pub fn from_name(name: &str) -> Option<Viewport> {
        VIEWPORTS.into_iter().find(|v| v.name == name)
    }

    /// Phones and small tiles take touch input; the others a mouse.
    pub fn touch(self) -> bool {
        self == PHONE || self == SMALL_TILE
    }
}

/// What one render shows: the state, the size, the scale in physical pixels
/// per logical pixel, and whether the interface language is right to left.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shot {
    pub state: State,
    pub viewport: Viewport,
    pub scale: f32,
    pub right_to_left: bool,
}

impl Shot {
    pub fn new(state: State, viewport: Viewport, scale: f32) -> Shot {
        Shot {
            state,
            viewport,
            scale,
            right_to_left: false,
        }
    }
}

/// The stock default theme with default preferences in the light scheme,
/// which renders use unless given a theme.
pub fn default_look() -> ResolvedTheme {
    theme::resolve(&theme::default_theme(), &Preferences::default(), false)
}

#[derive(Debug)]
pub enum Error {
    UnknownComponent(String),
    Platform(PlatformError),
    MissingEmojiFont,
    Image(image::ImageError),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::UnknownComponent(name) => write!(f, "unknown component or screen {name:?}"),
            Error::Platform(e) => write!(f, "Slint platform: {e}"),
            Error::MissingEmojiFont => {
                write!(
                    f,
                    "Noto Color Emoji not found at any of {EMOJI_FONT_PATHS:?}"
                )
            }
            Error::Image(e) => write!(f, "image: {e}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<PlatformError> for Error {
    fn from(e: PlatformError) -> Self {
        Error::Platform(e)
    }
}

impl From<image::ImageError> for Error {
    fn from(e: image::ImageError) -> Self {
        Error::Image(e)
    }
}

type Queued = Box<dyn FnOnce() + Send>;
type Queue = Arc<Mutex<Vec<Queued>>>;

struct HeadlessPlatform {
    window: Rc<RefCell<Option<Rc<MinimalSoftwareWindow>>>>,
    clock: Rc<Cell<Duration>>,
    clipboard: RefCell<Option<String>>,
    queue: Queue,
    installed: Rc<Cell<bool>>,
}

impl Platform for HeadlessPlatform {
    fn create_window_adapter(&self) -> Result<Rc<dyn WindowAdapter>, PlatformError> {
        let window = MinimalSoftwareWindow::new(RepaintBufferType::NewBuffer);
        *self.window.borrow_mut() = Some(window.clone());
        Ok(window)
    }

    fn duration_since_start(&self) -> Duration {
        self.clock.get()
    }

    // `set_platform` keeps the first proxy it is given for the whole process,
    // and refuses a second, which would stop tests on other threads from
    // starting. Proxies made after install are per thread, which is what
    // `spawn_local` uses; the process-wide `invoke_from_event_loop` is left
    // without one.
    fn new_event_loop_proxy(&self) -> Option<Box<dyn EventLoopProxy>> {
        let proxy: Box<dyn EventLoopProxy> = Box::new(Proxy(self.queue.clone()));
        self.installed.get().then_some(proxy)
    }

    fn set_clipboard_text(&self, text: &str, clipboard: slint::platform::Clipboard) {
        if clipboard == slint::platform::Clipboard::DefaultClipboard {
            *self.clipboard.borrow_mut() = Some(text.to_string());
        }
    }

    fn clipboard_text(&self, clipboard: slint::platform::Clipboard) -> Option<String> {
        (clipboard == slint::platform::Clipboard::DefaultClipboard)
            .then(|| self.clipboard.borrow().clone())
            .flatten()
    }
}

/// Keeps what other threads and wakers hand to the event loop until
/// [`run_pending`] runs it on the harness thread.
struct Proxy(Queue);

impl EventLoopProxy for Proxy {
    fn quit_event_loop(&self) -> Result<(), EventLoopError> {
        Ok(())
    }

    fn invoke_from_event_loop(&self, event: Queued) -> Result<(), EventLoopError> {
        self.0.lock().expect("queue lock").push(event);
        Ok(())
    }
}

struct Harness {
    window: Rc<RefCell<Option<Rc<MinimalSoftwareWindow>>>>,
    clock: Rc<Cell<Duration>>,
    queue: Queue,
}

thread_local! {
    // Slint's platform is per thread and can be set only once.
    static HARNESS: OnceCell<Harness> = const { OnceCell::new() };
}

impl Harness {
    fn new() -> Result<Harness, Error> {
        let emoji = EMOJI_FONT_PATHS
            .iter()
            .find_map(|path| std::fs::read(path).ok())
            .ok_or(Error::MissingEmojiFont)?;

        let window = Rc::new(RefCell::new(None));
        let clock = Rc::new(Cell::new(Duration::ZERO));
        let queue = Queue::default();
        let installed = Rc::new(Cell::new(false));
        slint::platform::set_platform(Box::new(HeadlessPlatform {
            window: window.clone(),
            clock: clock.clone(),
            clipboard: RefCell::new(None),
            queue: queue.clone(),
            installed: installed.clone(),
        }))
        .map_err(|e| Error::Platform(PlatformError::Other(e.to_string())))?;
        installed.set(true);

        let mut collection = slint::fontique_011::shared_collection();
        let mut families = Vec::new();
        for data in [INTER.to_vec(), INTER_ITALIC.to_vec(), emoji] {
            let blob = fontique::Blob::new(Arc::new(data));
            for (id, _) in collection.register_fonts(blob, None) {
                if !families.contains(&id) {
                    families.push(id);
                }
            }
        }
        for generic in [
            fontique::GenericFamily::SansSerif,
            fontique::GenericFamily::SystemUi,
            fontique::GenericFamily::UiSansSerif,
        ] {
            collection.set_generic_families(generic, families.iter().copied());
        }
        Ok(Harness {
            window,
            clock,
            queue,
        })
    }

    /// Runs what was queued for the event loop, and what that queued, until
    /// nothing is left.
    fn run_pending(&self) {
        loop {
            let batch = std::mem::take(&mut *self.queue.lock().expect("queue lock"));
            if batch.is_empty() {
                return;
            }
            for event in batch {
                event();
            }
        }
    }

    /// Moves the clock to the next whole minute and runs timers, animations
    /// and queued work at that time.
    fn settle(&self) {
        self.run_pending();
        let minutes = self.clock.get().as_secs() / CLOCK_STEP.as_secs() + 1;
        self.clock.set(CLOCK_STEP * minutes as u32);
        slint::platform::update_timers_and_animations();
        self.run_pending();
    }

    fn open<T>(
        &self,
        build: impl FnOnce() -> Result<T, PlatformError>,
    ) -> Result<(T, Rc<MinimalSoftwareWindow>), Error> {
        self.window.borrow_mut().take();
        let component = build()?;
        let window = self.window.borrow_mut().take().ok_or_else(|| {
            Error::Platform(PlatformError::Other("nothing was shown".to_string()))
        })?;
        Ok((component, window))
    }

    fn capture(
        &self,
        window: &MinimalSoftwareWindow,
        poke: Poke,
        size: (f32, f32),
        scale: f32,
    ) -> RgbImage {
        let width = (size.0 * scale).round() as u32;
        let height = (size.1 * scale).round() as u32;
        window.dispatch_event(WindowEvent::ScaleFactorChanged {
            scale_factor: scale,
        });
        window.set_size(PhysicalSize::new(width, height));
        let mut buffer = vec![Rgb8Pixel::default(); (width * height) as usize];
        let draw = |buffer: &mut [Rgb8Pixel]| {
            window.request_redraw();
            window.draw_if_needed(|renderer| {
                renderer.render(buffer, width as usize);
            });
        };

        self.settle();
        draw(&mut buffer);

        match poke {
            Poke::Nothing => {}
            Poke::Hover(position) => window.dispatch_event(WindowEvent::PointerMoved { position }),
            Poke::Press(position) => {
                window.dispatch_event(WindowEvent::PointerMoved { position });
                window.dispatch_event(WindowEvent::PointerPressed {
                    position,
                    button: PointerEventButton::Left,
                });
            }
            Poke::Tab => {
                window.dispatch_event(WindowEvent::KeyPressed {
                    text: Key::Tab.into(),
                });
                window.dispatch_event(WindowEvent::KeyReleased {
                    text: Key::Tab.into(),
                });
            }
        }

        // Transitions start when a frame first reads the changed property,
        // so draw once at the current time, then again after they have ended.
        draw(&mut buffer);
        self.settle();
        draw(&mut buffer);

        let bytes = buffer.iter().flat_map(|p| [p.r, p.g, p.b]).collect();
        RgbImage::from_raw(width, height, bytes).expect("buffer matches its size")
    }
}

/// The input sent between the first frame and the captured one.
#[derive(Clone, Copy, Debug)]
pub enum Poke {
    Nothing,
    Hover(LogicalPosition),
    Press(LogicalPosition),
    Tab,
}

impl Poke {
    /// The input that puts a whole window in `state`, at `point`.
    pub fn for_state(state: State, point: LogicalPosition) -> Poke {
        match state {
            State::Hover => Poke::Hover(point),
            State::Pressed => Poke::Press(point),
            State::Focus => Poke::Tab,
            State::Default | State::Disabled | State::Loading | State::Error => Poke::Nothing,
        }
    }
}

fn with_harness<T>(f: impl FnOnce(&Harness) -> Result<T, Error>) -> Result<T, Error> {
    HARNESS.with(|cell| {
        if cell.get().is_none() {
            let _ = cell.set(Harness::new()?);
        }
        f(cell.get().expect("harness initialised"))
    })
}

/// Runs `build`, which must show a component, and returns it with the
/// window it showed.
pub fn open<T>(
    build: impl FnOnce() -> Result<T, PlatformError>,
) -> Result<(T, Rc<MinimalSoftwareWindow>), Error> {
    with_harness(|h| h.open(build))
}

/// Draws `window` at `size` logical pixels, scaled by `scale`, after
/// sending `poke` between a first frame and the captured one.
pub fn capture(
    window: &MinimalSoftwareWindow,
    poke: Poke,
    size: (f32, f32),
    scale: f32,
) -> Result<RgbImage, Error> {
    with_harness(|h| Ok(h.capture(window, poke, size, scale)))
}

/// Runs the work queued for the event loop, such as the next step of a
/// future started with `slint::spawn_local`, until none is left.
pub fn run_pending() -> Result<(), Error> {
    with_harness(|h| {
        h.run_pending();
        Ok(())
    })
}

/// A component the caller keeps, rendered on demand. Changes made to it
/// between renders, such as applying another theme, show in the next one.
pub struct Live<C> {
    pub component: C,
    window: Rc<MinimalSoftwareWindow>,
}

/// Creates a component with `build`, which must show it.
pub fn live<C>(build: impl FnOnce() -> Result<C, PlatformError>) -> Result<Live<C>, Error> {
    let (component, window) = open(build)?;
    Ok(Live { component, window })
}

impl<C> Live<C> {
    /// Renders the window at `viewport`. Hover and pressed point at the
    /// window centre; focus presses Tab.
    pub fn render(&self, state: State, viewport: Viewport, scale: f32) -> Result<RgbImage, Error> {
        let size = (viewport.width as f32, viewport.height as f32);
        let centre = LogicalPosition::new(size.0 / 2.0, size.1 / 2.0);
        capture(&self.window, Poke::for_state(state, centre), size, scale)
    }
}
