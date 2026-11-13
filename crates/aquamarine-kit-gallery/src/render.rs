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
}

impl Viewport {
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

/// A component or screen the harness can render.
///
/// Kit components are gallery stages: a grid of cells of `cell_height`
/// logical pixels, one per variant. Disabled, loading and error are set on
/// every cell through the `Gallery` global. Hover, pressed and focus are
/// produced one cell at a time on a fresh instance (pointer events at the
/// cell's control, or `Gallery.focus-cell`) and pasted into one image.
/// Entries with no cell height take the pointer at the window centre and
/// Tab for focus.
pub struct Entry {
    pub name: &'static str,
    pub cell_height: f32,
    build: Build,
}

struct Setup<'a> {
    look: &'a ResolvedTheme,
    state: State,
    touch: bool,
    right_to_left: bool,
    cell_width: f32,
    cell_height: f32,
}

struct Built {
    _component: Box<dyn Any>,
    cells: usize,
    focus_cell: Box<dyn Fn(i32)>,
}

type Build = fn(&Setup) -> Result<Built, PlatformError>;

/// Shows `component` with the setup applied. `fill` runs last, before the
/// window shows, for stages whose content comes from Rust.
fn stage<C>(component: C, setup: &Setup, fill: impl FnOnce(&C)) -> Result<Built, PlatformError>
where
    C: ComponentHandle + 'static,
    for<'a> crate::Theme<'a>: slint::Global<'a, C>,
    for<'a> crate::Device<'a>: slint::Global<'a, C>,
    for<'a> crate::KitText<'a>: slint::Global<'a, C>,
    for<'a> crate::Gallery<'a>: slint::Global<'a, C>,
{
    theme::apply(&component, setup.look);
    aquamarine_kit::text::install(&component);
    let device = component.global::<crate::Device>();
    device.set_touch(setup.touch);
    device.set_right_to_left(setup.right_to_left);
    fill(&component);
    let gallery = component.global::<crate::Gallery>();
    gallery.set_cell_width(setup.cell_width);
    gallery.set_cell_height(setup.cell_height);
    gallery.set_enabled(setup.state != State::Disabled);
    gallery.set_loading(setup.state == State::Loading);
    gallery.set_error(setup.state == State::Error);
    let cells = usize::try_from(gallery.get_cell_count()).unwrap_or(0);
    component.show()?;
    let weak = component.as_weak();
    Ok(Built {
        _component: Box::new(component),
        cells,
        focus_cell: Box::new(move |i| {
            if let Some(c) = weak.upgrade() {
                c.global::<crate::Gallery>().set_focus_cell(i);
            }
        }),
    })
}

macro_rules! catalog {
    ($($name:literal => $stage:ident $(with $fill:path)?, $cell_height:literal;)*) => {
        pub const CATALOG: &[Entry] = &[
            $(Entry {
                name: $name,
                cell_height: $cell_height,
                build: |setup| stage(crate::$stage::new()?, setup, |_c| { $( $fill(_c); )? }),
            },)*
        ];
    };
}

catalog! {
    "button" => ButtonStage, 120.0;
    "icon-button" => IconButtonStage, 120.0;
    "adaptive-button" => AdaptiveButtonStage, 104.0;
    "stepper" => StepperStage, 104.0;
    "action-bar" => ActionBarStage, 104.0;
    "check-button" => CheckButtonStage, 104.0;
    "switch" => SwitchStage, 120.0;
    "checkbox" => CheckboxStage, 120.0;
    "checkbox-group" => CheckboxGroupStage, 300.0;
    "segmented-control" => SegmentedStage, 120.0;
    "color-swatches" => SwatchesStage, 120.0;
    "text-field" => TextFieldStage, 140.0;
    "search-field" => SearchFieldStage, 104.0;
    "text-area" => TextAreaStage, 200.0;
    "select" => SelectStage, 140.0;
    "date-field" => DateFieldStage, 140.0;
    "picker" => PickerStage, 140.0;
    "chip-input" => ChipInputStage, 160.0;
    "image-input" => ImageInputStage, 160.0;
    "field" => FieldStage, 200.0;
    "form" => FormStage, 360.0;
    "form-actions" => FormActionsStage, 120.0;
    "list-toolbar" => ListToolbarStage, 200.0;
    "dialog" => DialogStage, 0.0;
    "confirm-dialog" => ConfirmDialogStage, 0.0;
    "launcher-list" => LauncherListStage, 0.0;
    "launcher-list-empty" => LauncherEmptyStage, 0.0;
    "popover" => PopoverStage, 0.0;
    "dropdown-menu" => DropdownMenuStage, 0.0;
    "context-menu" => ContextMenuStage, 0.0;
    "menu" => MenuStage, 400.0;
    "tooltip" => TooltipStage, 120.0;
    "toast" => ToastStage, 132.0;
    "tabs" => TabsStage, 200.0;
    "tree" => TreeStage, 200.0;
    "nav-item" => NavItemStage, 88.0;
    "resizer" => ResizerStage, 104.0;
    "toolbar" => ToolbarStage, 104.0;
    "back-button" => BackButtonStage, 104.0;
    "heading" => HeadingStage, 140.0;
    "sidebar-heading" => SidebarHeadingStage, 104.0;
    "card" => CardStage, 140.0;
    "stack-row" => StackRowStage, 140.0;
    "theme-preview" => ThemePreviewStage, 0.0;
    "row-list" => RowListStage, 276.0;
    "task-row" => TaskRowStage, 120.0;
    "sortable-list" => SortableListStage, 176.0;
    "settings-row" => SettingsRowStage, 160.0;
    "secret-display" => SecretDisplayStage, 140.0;
    "table" => TableStage, 260.0;
    "description-list" => DescriptionListStage, 200.0;
    "stat-tile" => StatTileStage, 150.0;
    "progress-bar" => ProgressBarStage, 104.0;
    "chart" => ChartStage, 220.0;
    "month-grid" => MonthGridStage, 320.0;
    "dashboard-tile" => DashboardTileStage, 170.0;
    "dashboard" => DashboardStage, 0.0;
    "chip" => ChipStage, 104.0;
    "badge" => BadgeStage, 88.0;
    "status-dot" => StatusDotStage, 88.0;
    "kbd" => KbdStage, 104.0;
    "link" => LinkStage, 104.0;
    "backlink-list" => BacklinkListStage, 160.0;
    "body-text" => BodyTextStage, 200.0;
    "time-label" => TimeLabelStage, 88.0;
    "avatar" => AvatarStage, 104.0;
    "logo" => LogoStage, 104.0;
    "empty-state" => EmptyStateStage, 160.0;
    "spinner" => SpinnerStage, 88.0;
    "notice" => NoticeStage, 120.0;
    "note-editor" => NoteEditorStage with fill_editors, 0.0;
    "note-editor-source" => NoteEditorStage with fill_source_editors, 0.0;
    "extension" => ExtensionStage with fill_extension, 0.0;
}

fn fill_extension(stage: &crate::ExtensionStage) {
    // The host lives on in the KitExtensions callback.
    crate::extension_stage::fill(stage);
}

fn fill_editors(stage: &crate::NoteEditorStage) {
    // The host lives on in the KitEditor callbacks.
    crate::editor_stage::fill(stage);
}

fn fill_source_editors(stage: &crate::NoteEditorStage) {
    let host = crate::editor_stage::fill(stage);
    host.update(0, |e| e.set_source_mode(true));
}

pub fn entry(name: &str) -> Option<&'static Entry> {
    CATALOG.iter().find(|e| e.name == name)
}

/// The gallery grid at a window width: cells per row and the cell width.
fn grid(window_width: f32) -> (usize, f32) {
    let per_row = ((window_width / 360.0).floor() as usize).max(1);
    (per_row, window_width / per_row as f32)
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
    clipboard: RefCell<Option<String>>,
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
            clipboard: RefCell::new(None),
        }))
        .map_err(|e| Error::Platform(PlatformError::Other(e.to_string())))?;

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

    /// Draws `window` at `size` logical pixels after `poke`.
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
#[derive(Clone, Copy)]
enum Poke {
    Nothing,
    Hover(LogicalPosition),
    Press(LogicalPosition),
    Tab,
}

impl Poke {
    /// The input that puts a whole window in `state`, at `point`.
    fn for_state(state: State, point: LogicalPosition) -> Poke {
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
    /// Renders the window at `viewport`. Hover and pressed point at the
    /// window centre; focus presses Tab.
    pub fn render(&self, state: State, viewport: Viewport, scale: f32) -> Result<RgbImage, Error> {
        let size = (viewport.width as f32, viewport.height as f32);
        let centre = LogicalPosition::new(size.0 / 2.0, size.1 / 2.0);
        with_harness(|h| Ok(h.capture(&self.window, Poke::for_state(state, centre), size, scale)))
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
    render_shot(name, Shot::new(state, viewport, scale), look)
}

/// Renders the catalog entry `name` as `shot` describes, with the theme
/// `look`. A gallery stage grows taller than the viewport to fit its cells.
pub fn render_shot(name: &str, shot: Shot, look: &ResolvedTheme) -> Result<RgbImage, Error> {
    let entry = entry(name).ok_or_else(|| Error::UnknownComponent(name.to_string()))?;
    let width = shot.viewport.width as f32;
    let (per_row, cell_width) = grid(width);
    let setup = |state| Setup {
        look,
        state,
        touch: shot.viewport.touch(),
        right_to_left: shot.right_to_left,
        cell_width,
        cell_height: entry.cell_height,
    };

    with_harness(|h| {
        if entry.cell_height <= 0.0 {
            let (_built, window) = h.open(|| (entry.build)(&setup(shot.state)))?;
            let size = (width, shot.viewport.height as f32);
            let centre = LogicalPosition::new(size.0 / 2.0, size.1 / 2.0);
            return Ok(h.capture(
                &window,
                Poke::for_state(shot.state, centre),
                size,
                shot.scale,
            ));
        }

        let per_cell = matches!(shot.state, State::Hover | State::Pressed | State::Focus);
        let base_state = if per_cell { State::Default } else { shot.state };
        let (built, window) = h.open(|| (entry.build)(&setup(base_state)))?;
        let rows = built.cells.div_ceil(per_row);
        let size = (
            width,
            (shot.viewport.height as f32).max(rows as f32 * entry.cell_height),
        );
        let mut image = h.capture(&window, Poke::Nothing, size, shot.scale);
        let cells = built.cells;
        drop(built);
        if !per_cell {
            return Ok(image);
        }

        for cell in 0..cells {
            let x = (cell % per_row) as f32 * cell_width;
            let y = (cell / per_row) as f32 * entry.cell_height;
            let (built, window) = h.open(|| (entry.build)(&setup(State::Default)))?;
            // The centre of the control area of a gallery Cell.
            let point = LogicalPosition::new(
                x + cell_width / 2.0,
                y + 28.0 + (entry.cell_height - 36.0) / 2.0,
            );
            let poke = match shot.state {
                State::Hover => Poke::Hover(point),
                State::Pressed => Poke::Press(point),
                _ => {
                    (built.focus_cell)(cell as i32);
                    Poke::Nothing
                }
            };
            let cell_image = h.capture(&window, poke, size, shot.scale);
            paste(
                &mut image,
                &cell_image,
                (x, y, cell_width, entry.cell_height),
                shot.scale,
            );
        }
        Ok(image)
    })
}

/// Copies the logical rectangle `rect` (x, y, width, height) of `from` into
/// `into`, which has the same size.
fn paste(into: &mut RgbImage, from: &RgbImage, rect: (f32, f32, f32, f32), scale: f32) {
    let (x, y, w, h) = rect;
    let x0 = (x * scale).round() as u32;
    let y0 = (y * scale).round() as u32;
    let x1 = (((x + w) * scale).round() as u32).min(into.width());
    let y1 = (((y + h) * scale).round() as u32).min(into.height());
    for py in y0..y1 {
        for px in x0..x1 {
            into.put_pixel(px, py, *from.get_pixel(px, py));
        }
    }
}

/// The gallery path of one render, relative to the output directory.
pub fn gallery_path(name: &str, shot: Shot) -> PathBuf {
    let rtl = if shot.right_to_left { "-rtl" } else { "" };
    PathBuf::from(name).join(format!(
        "{}-{}{rtl}@{}x.png",
        shot.viewport.name,
        shot.state.name(),
        shot.scale
    ))
}

/// Renders every catalog entry in every state at each of `viewports` into
/// `out_dir` with the theme `look`, and returns the files written.
pub fn gallery(
    out_dir: &Path,
    viewports: &[Viewport],
    scale: f32,
    right_to_left: bool,
    look: &ResolvedTheme,
) -> Result<Vec<PathBuf>, Error> {
    let mut written = Vec::new();
    for entry in CATALOG {
        for &viewport in viewports {
            for state in State::ALL {
                let shot = Shot {
                    state,
                    viewport,
                    scale,
                    right_to_left,
                };
                let image = render_shot(entry.name, shot, look)?;
                let path = out_dir.join(gallery_path(entry.name, shot));
                crate::compare::save_png(&image, &path)?;
                written.push(path);
            }
        }
    }
    Ok(written)
}
