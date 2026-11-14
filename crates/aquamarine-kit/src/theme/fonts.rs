//! Picks the font family Slint draws with from a CSS-style font stack, and
//! adds fonts at run time where the system has none (the web build).

use std::sync::Arc;

use slint::SharedString;
use slint::fontique_012::fontique::{self, GenericFamily};

/// What a font added with [`add`] is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FontUse {
    /// More faces of a family that is already there, such as Inter Italic.
    Faces,
    /// The family for the `monospace` generic.
    Monospace,
    /// The family emoji fall back to.
    Emoji,
}

/// Adds the fonts in `data` (TrueType or OpenType, not WOFF) to `collection`
/// for `use_`. Returns whether `data` held any font.
pub fn add(collection: &mut fontique::Collection, data: Vec<u8>, use_: FontUse) -> bool {
    let mut families = Vec::new();
    for (id, _) in collection.register_fonts(fontique::Blob::new(Arc::new(data)), None) {
        if !families.contains(&id) {
            families.push(id);
        }
    }
    let generics: &[GenericFamily] = match use_ {
        FontUse::Faces => &[],
        FontUse::Monospace => &[GenericFamily::Monospace, GenericFamily::UiMonospace],
        // Parley asks the Emoji generic for every emoji cluster.
        FontUse::Emoji => &[GenericFamily::Emoji],
    };
    for &generic in generics {
        collection.set_generic_families(generic, families.iter().copied());
    }
    !families.is_empty()
}

/// The first family in `stack` that is installed, as a name for Slint's
/// `font-family`. A sans-serif generic gives the empty string, which is
/// Slint's default font; serif and monospace generics give the family the
/// system maps them to. Nothing installed also gives the default font.
pub fn pick<'a>(stack: impl IntoIterator<Item = &'a str>) -> SharedString {
    let mut collection = slint::fontique_012::shared_collection();
    for name in stack {
        let generic = match name {
            "sans-serif" | "system-ui" | "ui-sans-serif" => return SharedString::new(),
            "serif" | "ui-serif" => Some(GenericFamily::Serif),
            "monospace" | "ui-monospace" => Some(GenericFamily::Monospace),
            _ => None,
        };
        let id = match generic {
            Some(generic) => collection.generic_families(generic).next(),
            None => collection.family_id(name),
        };
        if let Some(found) = id.and_then(|id| collection.family_name(id).map(SharedString::from)) {
            return found;
        }
    }
    SharedString::new()
}
