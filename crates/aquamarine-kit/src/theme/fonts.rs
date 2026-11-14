//! Picks the font family Slint draws with from a CSS-style font stack.

use slint::SharedString;
use slint::fontique_012::fontique::GenericFamily;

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
