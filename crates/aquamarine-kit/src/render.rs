//! Headless render harness: draws kit components and screens to images with
//! Slint's software renderer. No window, compositor or OS input is involved.
//!
//! Output is deterministic for a given font set:
//! - Text uses Inter from `fonts/` in this crate (the same file Slint embeds
//!   on wasm), then Noto Color Emoji from a fixed system path. Both replace
//!   the system's sans-serif and system-ui families, so fontconfig settings do
//!   not change the result. Characters neither font covers still fall back to
//!   the system's per-script fonts.
//! - Animation time comes from a clock that only this harness moves. Before
//!   each frame it jumps to the next whole minute, past the end of every
//!   transition, and looping animations whose period divides a minute are
//!   always on the same frame.

use std::any::Any;
use std::cell::{Cell, OnceCell, RefCell};
use std::fmt;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use image::RgbImage;
use slint::fontique_011::fontique;
use slint::platform::software_renderer::{MinimalSoftwareWindow, RepaintBufferType};
use slint::platform::{Key, Platform, PointerEventButton, WindowAdapter, WindowEvent};
use slint::{ComponentHandle, LogicalPosition, PhysicalSize, PlatformError, Rgb8Pixel};

use crate::theme::{self, Preferences, ResolvedTheme};
use crate::{KitButtonStage, ThemePreviewStage};

const INTER: &[u8] = include_bytes!("../fonts/Inter-VariableFont.ttf");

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
}

/// A component or screen the harness can render. Property states are set by
/// `build`; hover, focus and pressed are produced by the harness with
/// synthetic window events at the centre of the window.
pub struct Entry {
    pub name: &'static str,
    build: Build,
}

type Build = fn(State, &ResolvedTheme) -> Result<Box<dyn Any>, PlatformError>;

pub const CATALOG: &[Entry] = &[
    Entry {
        name: "kit-button",
        build: build_kit_button,
    },
    Entry {
        name: "theme-preview",
        build: build_theme_preview,
    },
];

pub fn entry(name: &str) -> Option<&'static Entry> {
    CATALOG.iter().find(|e| e.name == name)
}

fn build_kit_button(state: State, theme: &ResolvedTheme) -> Result<Box<dyn Any>, PlatformError> {
    let stage = KitButtonStage::new()?;
    theme::apply(&stage, theme);
    stage.set_enabled(state != State::Disabled);
    stage.set_loading(state == State::Loading);
    stage.set_error(state == State::Error);
    stage.show()?;
    Ok(Box::new(stage))
}

fn build_theme_preview(_: State, theme: &ResolvedTheme) -> Result<Box<dyn Any>, PlatformError> {
    let stage = ThemePreviewStage::new()?;
    theme::apply(&stage, theme);
    stage.show()?;
    Ok(Box::new(stage))
}

/// The stock default theme with default preferences in the light scheme,
/// which catalog renders use unless given a theme.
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

struct HeadlessPlatform {
    window: Rc<RefCell<Option<Rc<MinimalSoftwareWindow>>>>,
    clock: Rc<Cell<Duration>>,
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
}

struct Harness {
    window: Rc<RefCell<Option<Rc<MinimalSoftwareWindow>>>>,
    clock: Rc<Cell<Duration>>,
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
        slint::platform::set_platform(Box::new(HeadlessPlatform {
            window: window.clone(),
            clock: clock.clone(),
        }))
        .map_err(|e| Error::Platform(PlatformError::Other(e.to_string())))?;

        let mut collection = slint::fontique_011::shared_collection();
        let mut families = Vec::new();
        for data in [INTER.to_vec(), emoji] {
            let blob = fontique::Blob::new(Arc::new(data));
            families.extend(
                collection
                    .register_fonts(blob, None)
                    .into_iter()
                    .map(|(id, _)| id),
            );
        }
        for generic in [
            fontique::GenericFamily::SansSerif,
            fontique::GenericFamily::SystemUi,
            fontique::GenericFamily::UiSansSerif,
        ] {
            collection.set_generic_families(generic, families.iter().copied());
        }
        Ok(Harness { window, clock })
    }

    /// Moves the clock to the next whole minute and runs timers and
    /// animations at that time.
    fn settle(&self) {
        let minutes = self.clock.get().as_secs() / CLOCK_STEP.as_secs() + 1;
        self.clock.set(CLOCK_STEP * minutes as u32);
        slint::platform::update_timers_and_animations();
    }

    /// Runs `build` and returns the window it shows.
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
        state: State,
        viewport: Viewport,
        scale: f32,
    ) -> RgbImage {
        let width = (viewport.width as f32 * scale).round() as u32;
        let height = (viewport.height as f32 * scale).round() as u32;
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

        let centre =
            LogicalPosition::new(viewport.width as f32 / 2.0, viewport.height as f32 / 2.0);
        match state {
            State::Hover => window.dispatch_event(WindowEvent::PointerMoved { position: centre }),
            State::Pressed => {
                window.dispatch_event(WindowEvent::PointerMoved { position: centre });
                window.dispatch_event(WindowEvent::PointerPressed {
                    position: centre,
                    button: PointerEventButton::Left,
                });
            }
            State::Focus => {
                window.dispatch_event(WindowEvent::KeyPressed {
                    text: Key::Tab.into(),
                });
                window.dispatch_event(WindowEvent::KeyReleased {
                    text: Key::Tab.into(),
                });
            }
            State::Default | State::Disabled | State::Loading | State::Error => {}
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

fn with_harness<T>(f: impl FnOnce(&Harness) -> Result<T, Error>) -> Result<T, Error> {
    HARNESS.with(|cell| {
        if cell.get().is_none() {
            let _ = cell.set(Harness::new()?);
        }
        f(cell.get().expect("harness initialised"))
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
    with_harness(|h| {
        let (component, window) = h.open(build)?;
        Ok(Live { component, window })
    })
}

impl<C> Live<C> {
    pub fn render(&self, state: State, viewport: Viewport, scale: f32) -> Result<RgbImage, Error> {
        with_harness(|h| Ok(h.capture(&self.window, state, viewport, scale)))
    }
}

/// Renders the catalog entry `name` in `state` at `viewport`, scaled by
/// `scale` physical pixels per logical pixel, with the default theme.
pub fn render(name: &str, state: State, viewport: Viewport, scale: f32) -> Result<RgbImage, Error> {
    render_with(name, state, viewport, scale, &default_look())
}

/// `render` with the theme `look`.
pub fn render_with(
    name: &str,
    state: State,
    viewport: Viewport,
    scale: f32,
    look: &ResolvedTheme,
) -> Result<RgbImage, Error> {
    let entry = entry(name).ok_or_else(|| Error::UnknownComponent(name.to_string()))?;
    live(|| (entry.build)(state, look))?.render(state, viewport, scale)
}

/// The gallery path of one render, relative to the output directory.
pub fn gallery_path(name: &str, state: State, viewport: Viewport, scale: f32) -> PathBuf {
    PathBuf::from(name).join(format!("{}-{}@{scale}x.png", viewport.name, state.name()))
}

/// Renders every catalog entry in every state at every viewport into
/// `out_dir`, and returns the files written.
pub fn gallery(out_dir: &Path, scale: f32) -> Result<Vec<PathBuf>, Error> {
    let mut written = Vec::new();
    for entry in CATALOG {
        for viewport in VIEWPORTS {
            for state in State::ALL {
                let image = render(entry.name, state, viewport, scale)?;
                let path = out_dir.join(gallery_path(entry.name, state, viewport, scale));
                crate::compare::save_png(&image, &path)?;
                written.push(path);
            }
        }
    }
    Ok(written)
}
