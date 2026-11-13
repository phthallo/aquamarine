//! What opening a reference does, from a note link or a "Linked" chip.

use aquamarine_core::links::{CORE, CoreKind, CoreRef};

use super::reference::Claim;
use crate::route::Route;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Opening {
    Route(Route),
    /// Open the task editor on this task.
    Task(String),
    /// Open the event editor on this event.
    Event(String),
    /// Nothing opens; show this.
    Notice(String),
}

/// An installed extension.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Extension {
    pub id: String,
    pub name: String,
    pub on: bool,
}

/// What opening `reference` ("<extension>/<record>") does. `label` is the
/// link's text: when an extension claims several prefixes, the one it
/// starts with picks the view. `claims` are those of the extensions that
/// are on.
pub fn open_reference(
    reference: &str,
    label: &str,
    claims: &[Claim],
    extensions: &[Extension],
) -> Option<Opening> {
    if let Some(core) = CoreRef::parse(reference) {
        return Some(match core.kind {
            CoreKind::Note => Opening::Route(Route::Page(core.id)),
            CoreKind::Task => Opening::Task(core.id),
            CoreKind::Event => Opening::Event(core.id),
        });
    }
    let (extension, record) = reference.split_once('/')?;
    if extension == CORE || record.is_empty() {
        return None;
    }
    let mine: Vec<&Claim> = claims
        .iter()
        .filter(|c| c.extension_id == extension)
        .collect();
    let claim = mine
        .iter()
        .find(|c| !c.prefix.is_empty() && label.starts_with(c.prefix.as_str()))
        .or(mine.first());
    if let Some(claim) = claim {
        return Some(Opening::Route(Route::Extension(format!(
            "{extension}/{}/{record}",
            claim.view
        ))));
    }
    match extensions.iter().find(|e| e.id == extension) {
        // On, but it shows no records.
        Some(e) if e.on => None,
        Some(e) => Some(Opening::Notice(format!(
            "Turn on {} under Settings, Extensions to open this.",
            e.name
        ))),
        None => Some(Opening::Notice(format!(
            "This links to the {extension} extension, which is not installed."
        ))),
    }
}
