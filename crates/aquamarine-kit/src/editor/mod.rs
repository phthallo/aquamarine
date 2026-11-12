//! The note editor: Markdown source edited in place with its styles shown.
//!
//! [`NoteEditor`] owns the source and splits it into one paragraph per
//! line. parley lays out each paragraph with the styles in [`EditorFonts`],
//! and only paragraphs an edit touched are laid out again. The caret and
//! selection are byte offsets into the source, and every change is reported
//! as an [`Edit`] against it, so the source round-trips unchanged.
//!
//! The Slint `NoteEditor` component in `ui/kit/editor.slint` draws the
//! runs the layout produced; [`EditorHost`] connects the two.

mod doc;
mod history;
mod layout;
mod note;
mod style;
mod view;

pub use doc::ItemKind;
pub use history::{Edit, EditKind, History, Step};
pub use layout::Run;
pub use note::{ItemView, KeyOutcome, Motion, NoteEditor, Rect, SharedHistory};
pub use style::{EditorFonts, TextStyle, Tone};
pub use view::EditorHost;
