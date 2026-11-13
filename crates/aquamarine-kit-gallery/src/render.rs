//! The gallery catalog: every kit component as a stage the render harness
//! in aquamarine-kit-render draws to images.

use std::any::Any;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use image::RgbImage;
use slint::{ComponentHandle, LogicalPosition, PlatformError};

use aquamarine_kit::theme::{self, ResolvedTheme};
use aquamarine_kit_render::{Poke, capture, open};

pub use aquamarine_kit_render::{
    DESKTOP, EMOJI_FONT_PATHS, Error, LARGE_TILE, Live, PHONE, SMALL_TILE, Shot, State, TABLET,
    VIEWPORTS, Viewport, default_look, live,
};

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
    "picker-async" => PickerAsyncStage with fill_slow_picker, 240.0;
    "chip-input" => ChipInputStage, 160.0;
    "image-input" => ImageInputStage with crate::editor_stage::fill_image_input, 160.0;
    "field" => FieldStage, 200.0;
    "form" => FormStage, 360.0;
    "form-actions" => FormActionsStage, 120.0;
    "list-toolbar" => ListToolbarStage, 200.0;
    "dialog" => DialogStage, 0.0;
    "confirm-dialog" => ConfirmDialogStage, 0.0;
    "drawer" => DrawerStage, 0.0;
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
    "drag" => DragStage, 176.0;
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
    "note-editor-images" => NoteImagesStage with fill_image_editor, 0.0;
    "extension" => ExtensionStage with fill_extension, 0.0;
}

/// Answers each query after 600 ms with the names that contain it.
fn fill_slow_picker(stage: &crate::PickerAsyncStage) {
    use aquamarine_kit::OptionItem;
    use aquamarine_kit::suggest::Suggestions;

    const NAMES: [&str; 4] = ["Ada Lovelace", "Alan Turing", "Grace Hopper", "Hedy Lamarr"];
    let weak = stage.as_weak();
    let suggestions = Rc::new(Suggestions::new(move |on| {
        if let Some(stage) = weak.upgrade() {
            stage.set_searching(on);
        }
    }));
    stage.set_found(suggestions.model());
    stage.on_query(move |text| {
        let query = suggestions.ask();
        let text = text.to_lowercase();
        let suggestions = suggestions.clone();
        slint::Timer::single_shot(Duration::from_millis(600), move || {
            let found = NAMES
                .iter()
                .filter(|name| name.to_lowercase().contains(&text))
                .map(|name| OptionItem {
                    label: (*name).into(),
                    ..Default::default()
                });
            suggestions.answer(query, found);
        });
    });
}

fn fill_extension(stage: &crate::ExtensionStage) {
    // The host lives on in the KitExtensions callback.
    crate::extension_stage::fill(stage);
}

fn fill_editors(stage: &crate::NoteEditorStage) {
    // The host lives on in the KitEditor callbacks.
    crate::editor_stage::fill(stage);
}

fn fill_image_editor(stage: &crate::NoteImagesStage) {
    crate::editor_stage::fill_images(stage);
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

    if entry.cell_height <= 0.0 {
        let (_built, window) = open(|| (entry.build)(&setup(shot.state)))?;
        let size = (width, shot.viewport.height as f32);
        let centre = LogicalPosition::new(size.0 / 2.0, size.1 / 2.0);
        return capture(
            &window,
            Poke::for_state(shot.state, centre),
            size,
            shot.scale,
        );
    }

    let per_cell = matches!(shot.state, State::Hover | State::Pressed | State::Focus);
    let base_state = if per_cell { State::Default } else { shot.state };
    let (built, window) = open(|| (entry.build)(&setup(base_state)))?;
    let rows = built.cells.div_ceil(per_row);
    let size = (
        width,
        (shot.viewport.height as f32).max(rows as f32 * entry.cell_height),
    );
    let mut image = capture(&window, Poke::Nothing, size, shot.scale)?;
    let cells = built.cells;
    drop(built);
    if !per_cell {
        return Ok(image);
    }

    for cell in 0..cells {
        let x = (cell % per_row) as f32 * cell_width;
        let y = (cell / per_row) as f32 * entry.cell_height;
        let (built, window) = open(|| (entry.build)(&setup(State::Default)))?;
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
        let cell_image = capture(&window, poke, size, shot.scale)?;
        paste(
            &mut image,
            &cell_image,
            (x, y, cell_width, entry.cell_height),
            shot.scale,
        );
    }
    Ok(image)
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
