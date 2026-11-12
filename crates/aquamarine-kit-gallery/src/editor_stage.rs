//! Fills the `NoteEditorStage` editors.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_kit::editor::{EditorFonts, EditorHost, History, NoteEditor};

use crate::NoteEditorStage;

pub const TRIP: &str = "# Trip plans\n\nAsk [[Anna|Anna B]] about the **train times** and *hotel*.\nThe `booking` code is in ==my email==.\n- [x] Book the train\n- [ ] Pack the bag";

pub const DRAFT: &str = "Send my ";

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
