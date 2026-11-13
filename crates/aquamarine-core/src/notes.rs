//! What the note screen loads besides the note itself: the notes linking
//! it, today's daily note, templates, and the conflict copies kept of it
//! (docs/behaviour/notes/links-and-backlinks.md, daily-note.md,
//! templates.md, conflict-copies.md).
use crate::links::LinkIndex;
use crate::store::{
    ApiError, Clock, Encryption, Keys, NotePage, PAGE_LOCKED, PageEdit, Storage, Store, Transport,
    Write,
};

/// The top-level folder new daily notes go in.
pub const DAILY_FOLDER: &str = "Daily notes";
/// The template a new daily note starts from.
pub const DAILY_TEMPLATE: &str = "Daily note";
const CONFLICT_COPY: &str = " (conflict copy)";
const NOTES_LOCKED: &str = "Notes are end-to-end encrypted and this device has no key for them.";

/// A template's body for a new note: every `{{date}}` and `{{title}}`
/// replaced, inside code too. Only the exact spelling is replaced. As
/// `Page#rendered_body` on the server.
pub fn render_template(body: &str, title: &str, date: &str) -> String {
    body.replace("{{date}}", date).replace("{{title}}", title)
}

/// A note in a "Linked from" list.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Backlink {
    pub id: String,
    pub title: String,
}

/// The notes linking note `id`, by title, archived ones too. A sealed note
/// is listed with its opened title once this device has opened it; a locked
/// one is not, as its links are unknown here.
pub fn backlinks<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    links: &LinkIndex,
    id: &str,
) -> Vec<Backlink> {
    links
        .backlinks(&store.server_id(id))
        .into_iter()
        .filter_map(|from| {
            let title = store.page(&from)?.title()?.to_string();
            Some(Backlink { id: from, title })
        })
        .collect()
}

/// Notes marked as templates, not in the trash and open on this device, by
/// title. The mark is set only through the API.
pub fn templates<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
) -> Vec<NotePage> {
    let mut found: Vec<NotePage> = store
        .pages()
        .into_iter()
        .filter(|p| p.is_note() && p.fields.template && p.fields.archived_at.is_none())
        .filter(|p| p.title().is_some())
        .collect();
    found.sort_by_cached_key(|p| {
        (
            p.title().unwrap_or_default().to_lowercase(),
            p.id().to_string(),
        )
    });
    found
}

/// The copies kept of note `id` when another device's body would have been
/// overwritten: notes titled "<its title> (conflict copy)", not in the
/// trash, newest first. A copy is titled with the note's title when it was
/// made, so one made before a rename is not found.
pub fn conflict_copies<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    id: &str,
) -> Vec<NotePage> {
    let Some(title) = store.page(id).and_then(|p| p.title().map(str::to_string)) else {
        return Vec::new();
    };
    let wanted = format!("{title}{CONFLICT_COPY}");
    active_notes(store)
        .into_iter()
        .filter(|p| p.title() == Some(wanted.as_str()))
        .collect()
}

/// Notes not in the trash, most recently changed first: the order the
/// daily note's lookups take the first match in.
fn active_notes<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
) -> Vec<NotePage> {
    let mut notes: Vec<NotePage> = store
        .pages()
        .into_iter()
        .filter(|p| p.is_note() && p.fields.archived_at.is_none())
        .collect();
    notes.sort_by(|a, b| {
        b.fields
            .updated_at
            .cmp(&a.fields.updated_at)
            .then_with(|| a.id().cmp(b.id()))
    });
    notes
}

/// [`Store::open_daily_note`]'s answer.
#[derive(Clone, Debug)]
pub struct DailyNote {
    pub page: NotePage,
    /// Made on this device because the server could not be reached. Shown
    /// with the offline error note.
    pub unreachable: bool,
}

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// Today's daily note: the note on this device titled `today`, else the
    /// server's, which it makes if it has none. It is made here when the
    /// workspace encrypts its notes, as the server cannot read titles, or
    /// when the server cannot be reached. `today` is the workspace's date
    /// from the last read of Today ("2026-11-11"); without it only the
    /// server can find or make the note.
    ///
    /// Made here, it goes in the top-level "Daily notes" folder, made if
    /// missing, and starts from the "Daily note" template if this device
    /// has its body. In an encrypted workspace call it after the first
    /// sync, which opens the sealed titles. Call [`Store::flush`] after.
    pub async fn open_daily_note(&self, today: Option<&str>) -> Result<DailyNote, ApiError> {
        let reached = |page| DailyNote {
            page,
            unreachable: false,
        };
        if let Some(date) = today {
            match self.page_encryption() {
                Encryption::Plain => {}
                Encryption::Sealed(None) => {
                    return Err(ApiError {
                        status: 403,
                        message: NOTES_LOCKED.into(),
                    });
                }
                Encryption::Sealed(Some(_)) => {
                    let page = self
                        .known_daily_note(date)
                        .unwrap_or_else(|| self.make_daily_note(date));
                    return Ok(reached(page));
                }
            }
            if let Some(page) = self.known_daily_note(date) {
                return Ok(reached(page));
            }
        }
        match self.daily_page().await {
            Ok((page, _)) => Ok(reached(page)),
            Err(e) if e.status == 0 && today.is_some() => Ok(DailyNote {
                page: self.make_daily_note(today.expect("checked in the guard")),
                unreachable: true,
            }),
            Err(e) => Err(e),
        }
    }

    // The most recently changed note with the date as its title, unless
    // that one is a template.
    fn known_daily_note(&self, date: &str) -> Option<NotePage> {
        let wanted = date.trim().to_lowercase();
        active_notes(self)
            .into_iter()
            .find(|p| p.title().is_some_and(|t| t.to_lowercase() == wanted))
            .filter(|p| !p.fields.template)
    }

    // The folder lookup also takes a top-level note titled "Daily notes".
    fn make_daily_note(&self, date: &str) -> NotePage {
        let folder = self
            .pages()
            .into_iter()
            .find(|p| {
                p.fields.archived_at.is_none()
                    && p.fields.parent_id.is_none()
                    && !p.fields.template
                    && p.fields.kind != "section"
                    && p.title() == Some(DAILY_FOLDER)
            })
            .map(|p| p.id().to_string())
            .or_else(|| self.create_page("folder", None, DAILY_FOLDER, ""));
        let body = active_notes(self)
            .into_iter()
            .find(|p| p.fields.template && p.title() == Some(DAILY_TEMPLATE))
            .and_then(|t| t.body().map(|body| render_template(body, date, date)))
            .unwrap_or_default();
        let id = self
            .create_page("page", folder, date, &body)
            .expect("a create answers its id");
        self.page(&id).expect("just written")
    }

    fn create_page(
        &self,
        kind: &str,
        parent_id: Option<String>,
        title: &str,
        body: &str,
    ) -> Option<String> {
        self.write(Write::CreatePage {
            id: String::new(),
            page_kind: kind.into(),
            parent_id,
            title: title.into(),
            body: body.into(),
        })
    }

    /// A copy of note `id` with its placeholders filled in, at the top
    /// level: how a template is used. `{{title}}` becomes the note's title
    /// and `{{date}}` today's date. The server makes the copy, with the
    /// date in the workspace's time zone. When the workspace encrypts its
    /// notes the server cannot read them, so the copy is made here, as
    /// queued writes, with `today` as the date; call [`Store::flush`] after.
    /// The copy keeps the icon and tags and drops the template mark.
    pub async fn duplicate_note(&self, id: &str, today: &str) -> Result<NotePage, ApiError> {
        if matches!(self.page_encryption(), Encryption::Plain) {
            return self.duplicate_page(id).await;
        }
        let page = self.load_page(id).await?;
        let (Some(title), Some(body)) = (page.title(), page.body()) else {
            return Err(ApiError {
                status: 403,
                message: PAGE_LOCKED.into(),
            });
        };
        let named = if title.is_empty() { "Untitled" } else { title };
        let copy = self
            .create_page("page", None, title, &render_template(body, named, today))
            .expect("a create answers its id");
        if page.fields.icon.is_some() || !page.fields.tags.is_empty() {
            self.write(Write::UpdatePage {
                id: copy.clone(),
                edit: PageEdit {
                    icon: Some(page.fields.icon.clone()),
                    tag_names: Some(page.fields.tags.join(",")),
                    ..PageEdit::default()
                },
            });
        }
        Ok(self.page(&copy).expect("just written"))
    }
}
