//! Fills the `NoteEditorStage` and `NoteImagesStage` editors.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_kit::editor::{EditorFonts, EditorHost, History, NoteEditor};
use slint::{Image, Rgb8Pixel, SharedPixelBuffer};

use crate::{ImageInputStage, NoteEditorStage, NoteImagesStage};

pub const TRIP: &str = "# Trip plans\n\nAsk [[Anna|Anna B]] about the **train times** and *hotel*.\nThe `booking` code is in ==my email==.\n- [x] Book the train\n- [ ] Pack the bag";

pub const DRAFT: &str = "Send my ";

/// A note with an image the app loads, one still loading and one that is
/// missing.
pub const LAKE: &str = "# Lake trip\n\n![The lake at dawn](lake.png)\nWe walked around it twice.\n![Map of the trail](https://example.invalid/map.png)\n![Tent](missing.png)\nBack by noon.";

/// Sets up the `KitEditor` global of `stage` with the two sample notes.
/// Call it after the theme is applied.
pub fn fill(stage: &NoteEditorStage) -> EditorHost {
    let host = EditorHost::install(stage);
    let history = || Rc::new(RefCell::new(History::new()));
    let trip = host.add(NoteEditor::new(TRIP, EditorFonts::default(), history()));
    let draft = host.add(NoteEditor::new(DRAFT, EditorFonts::default(), history()));
    host.apply_theme(stage);
    let from = TRIP.find("times").expect("sample text");
    let to = TRIP.find("booking").expect("sample text");
    host.update(trip, |e| e.set_selection(from, to));
    host.update(draft, |e| {
        e.set_selection(DRAFT.len(), DRAFT.len());
        e.set_preedit("résumé");
    });
    host
}

/// Sets up `stage` with [`LAKE`]: `lake.png` loads at once, the map never
/// answers and `missing.png` fails.
pub fn fill_images(stage: &NoteImagesStage) -> EditorHost {
    let host = EditorHost::install(stage);
    let answers = host.clone();
    host.on_image_request(move |id, src| match src {
        "lake.png" => answers.set_image(id, src, Some(picture(960, 400))),
        "missing.png" => answers.set_image(id, src, None),
        _ => {}
    });
    let history = Rc::new(RefCell::new(History::new()));
    host.add(NoteEditor::new(LAKE, EditorFonts::default(), history));
    host.apply_theme(stage);
    host
}

/// Sets the preview of the picked `ImageInput`.
pub fn fill_image_input(stage: &ImageInputStage) {
    stage.set_picture(picture(320, 240));
}

/// A `width` by `height` picture: a sky to water gradient with a sun.
pub fn picture(width: u32, height: u32) -> Image {
    let mut buffer = SharedPixelBuffer::<Rgb8Pixel>::new(width, height);
    let (cx, cy, r) = (
        width as f32 * 0.7,
        height as f32 * 0.35,
        height as f32 * 0.12,
    );
    for (i, px) in buffer.make_mut_slice().iter_mut().enumerate() {
        let (x, y) = ((i as u32 % width) as f32, (i as u32 / width) as f32);
        let t = y / height as f32;
        *px = if (x - cx).hypot(y - cy) < r {
            Rgb8Pixel::new(250, 214, 120)
        } else if t < 0.55 {
            Rgb8Pixel::new(120 + (t * 160.0) as u8, 170 + (t * 80.0) as u8, 225)
        } else {
            Rgb8Pixel::new(40, 90 + ((1.0 - t) * 120.0) as u8, 130)
        };
    }
    Image::from_rgb8(buffer)
}
