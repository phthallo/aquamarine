//! The form fields and pickers screens share. The components are in
//! `ui/fields/`; a screen places them in its own `.slint` and binds them to
//! its global. The types here hold what they show and turn what the person
//! does into values.
//!
//! - [`date`]: `DateInput` and `TimeInput` hold ISO text; [`install`] sets
//!   the parsers they use.
//! - [`values`]: `TagsInput` and `ValueInput` (category, location), offered
//!   the values already in use.
//! - [`notes`]: the note search behind `NoteLink` and other note pickers.
//! - [`colors`]: the tag and project colours of `ColorChoice`.
//! - [`reference`]: the list a note editor opens on a claimed prefix
//!   (`ReferenceMenu`), and the link it inserts.
//! - [`record_links`]: the "Linked" field of tasks and events.
//! - [`open`]: what opening a reference does.
//! - [`confirm()`]: asks before an action, through the window's `ConfirmHost`.
//! - [`preference`]: one workspace preference as a `PreferenceControl`.

pub mod colors;
mod confirm;
pub mod date;
pub mod notes;
pub mod open;
pub mod preference;
pub mod record_links;
pub mod reference;
pub mod values;

pub use confirm::{Ask, confirm};

use slint::ComponentHandle;

use crate::FieldText;

/// The most suggestions a field lists.
pub const SUGGESTIONS: usize = 8;

/// Sets the parsers of `FieldText` on a window that shows date or time
/// fields. `App::new` does it for the app window.
pub fn install<C>(component: &C)
where
    C: ComponentHandle,
    for<'a> FieldText<'a>: slint::Global<'a, C>,
{
    let text = component.global::<FieldText>();
    text.on_date_of(|iso| date::parse(&iso).unwrap_or_default());
    text.on_time_of(|clock| date::parse_time(&clock).unwrap_or_default());
}

/// Whether `title` contains the typed `needle`, ignoring case; an empty
/// needle matches everything.
fn hit(title: &str, needle: &str) -> bool {
    needle.is_empty() || title.to_lowercase().contains(needle)
}
