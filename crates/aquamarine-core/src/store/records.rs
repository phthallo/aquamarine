//! The device's copy of the workspace, and how it is kept at rest.
use std::collections::BTreeMap;
use std::rc::Rc;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::event::Collection;
use super::platform::Encryption;
use super::write::{PageSecret, Secret, Write};
use crate::api::calendar::Calendar;
use crate::api::extensions::{CoreContent, CoreRecord};
use crate::api::focus::FocusSession;
use crate::api::notifications::Notification;
use crate::api::pages::{ListedPage, ListedTitle, Page, PageContent, PageFields};
use crate::api::projects::Project;
use crate::api::routines::Routine;
use crate::api::tasks::Task;
use crate::api::workspace::Me;
use crate::sealed::{CollectionKey, EventText, PageText, SealedEvent, SealedPage};

/// A page, folder or section on this device.
#[derive(Clone, Debug)]
pub struct NotePage {
    pub fields: PageFields,
    pub(super) text: NoteText,
}

#[derive(Clone, Debug)]
pub(super) enum NoteText {
    /// `body` is `None` until fetched: the page list leaves bodies out.
    Open { title: String, body: Option<String> },
    /// Sealed, and not opened on this device. `sealed` is kept to open
    /// later; `title` is the plain title of a page sealed before titles
    /// were.
    Locked {
        sealed: Option<SealedPage>,
        title: Option<String>,
    },
}

impl NotePage {
    pub fn id(&self) -> &str {
        &self.fields.id
    }

    /// `None` while the page is sealed and not opened here.
    pub fn title(&self) -> Option<&str> {
        match &self.text {
            NoteText::Open { title, .. } => Some(title),
            NoteText::Locked { title, .. } => title.as_deref(),
        }
    }

    /// `None` until the body is fetched, and while the page is locked.
    pub fn body(&self) -> Option<&str> {
        match &self.text {
            NoteText::Open { body, .. } => body.as_deref(),
            NoteText::Locked { .. } => None,
        }
    }

    /// Sealed, and this device has not opened it.
    pub fn locked(&self) -> bool {
        matches!(self.text, NoteText::Locked { .. })
    }

    /// Notes hold text; folders and sections hold notes.
    pub fn is_note(&self) -> bool {
        is_note(&self.fields.kind)
    }

    pub(super) fn from_page(page: Page, key: Option<&CollectionKey<PageText>>) -> Self {
        let id = page.fields.id.clone();
        let text = match page.content {
            PageContent::Plain { title, body } => NoteText::Open {
                title,
                body: Some(body),
            },
            PageContent::Sealed { sealed, title } => {
                match key.and_then(|key| sealed.open(key, &id).ok()) {
                    Some(text) => NoteText::Open {
                        title: text.title.or(title).unwrap_or_default(),
                        body: Some(text.body),
                    },
                    None => NoteText::Locked {
                        sealed: Some(sealed),
                        title,
                    },
                }
            }
        };
        Self {
            fields: page.fields,
            text,
        }
    }

    /// A row of the page list, which has no body. The text this device
    /// already has stays while the row is the same version.
    pub(super) fn from_listed(row: ListedPage, known: Option<&NotePage>) -> Self {
        let same = known.filter(|k| k.fields.updated_at == row.fields.updated_at);
        let text = match (row.title, same) {
            (ListedTitle::Plain(title), Some(known)) => NoteText::Open {
                title,
                body: known.body().map(str::to_string),
            },
            (ListedTitle::Plain(title), None) => NoteText::Open { title, body: None },
            (ListedTitle::Sealed { .. }, Some(known)) => known.text.clone(),
            (ListedTitle::Sealed { title, .. }, None) => NoteText::Locked {
                sealed: None,
                title,
            },
        };
        Self {
            fields: row.fields,
            text,
        }
    }

    /// Opens a row of every page's text, as the encryption endpoint sends
    /// it. Answers false when it does not open.
    pub(super) fn open_core(
        &mut self,
        record: CoreRecord<PageText>,
        key: &CollectionKey<PageText>,
    ) -> bool {
        let string = |data: &Option<serde_json::Map<String, Value>>, name: &str| {
            data.as_ref()
                .and_then(|d| d.get(name))
                .and_then(Value::as_str)
                .map(str::to_string)
        };
        let (title, body) = match &record.content {
            CoreContent::Plain { data } => {
                let data = Some(data.clone());
                (string(&data, "title"), string(&data, "body"))
            }
            CoreContent::Sealed { sealed, data } => match sealed.open(key, &record.id) {
                Ok(text) => (text.title.or(string(data, "title")), Some(text.body)),
                Err(_) => return false,
            },
        };
        let Some(body) = body else { return false };
        let title = title.or_else(|| self.title().map(str::to_string));
        self.text = NoteText::Open {
            title: title.unwrap_or_default(),
            body: Some(body),
        };
        true
    }

    pub(super) fn set_text(&mut self, title: Option<String>, body: Option<String>) {
        if let NoteText::Open {
            title: old_title,
            body: old_body,
        } = &mut self.text
        {
            if let Some(title) = title {
                *old_title = title;
            }
            if body.is_some() {
                *old_body = body;
            }
        }
    }

    pub(super) fn new_local(id: &str, kind: &str, parent: Option<String>, now: &str) -> Self {
        let fields = PageFields {
            id: id.to_string(),
            kind: kind.to_string(),
            icon: None,
            parent_id: parent,
            position: 0,
            template: false,
            favorite: false,
            archived_at: None,
            updated_at: now.to_string(),
            tags: Vec::new(),
            links: Vec::new(),
            aliases: Vec::new(),
            category: None,
            date: None,
            publication: None,
        };
        Self {
            fields,
            text: NoteText::Open {
                title: String::new(),
                body: Some(String::new()),
            },
        }
    }
}

pub(super) fn is_note(kind: &str) -> bool {
    !matches!(kind, "folder" | "section")
}

/// The records this device holds for the current workspace.
#[derive(Default)]
pub(super) struct Records {
    pub tasks: BTreeMap<String, Task>,
    pub projects: BTreeMap<String, Project>,
    pub pages: BTreeMap<String, NotePage>,
    pub routines: BTreeMap<String, Routine>,
    pub focus_sessions: BTreeMap<String, FocusSession>,
    pub notifications: BTreeMap<String, Notification>,
    pub me: Option<Me>,
}

impl Records {
    pub fn remove(&mut self, collection: Collection, id: &str) -> bool {
        match collection {
            Collection::Tasks => self.tasks.remove(id).is_some(),
            Collection::Projects => self.projects.remove(id).is_some(),
            Collection::Pages => self.pages.remove(id).is_some(),
            Collection::Routines => self.routines.remove(id).is_some(),
            Collection::FocusSessions => self.focus_sessions.remove(id).is_some(),
            Collection::Notifications => self.notifications.remove(id).is_some(),
        }
    }

    /// Moves a record made here to the id the server gave it, and points
    /// every reference to it there. Answers the collection it was in.
    pub fn rename(&mut self, local: &str, id: &str) -> Option<Collection> {
        let swap = |value: &mut Option<String>| {
            if value.as_deref() == Some(local) {
                *value = Some(id.to_string());
            }
        };
        let mut found = None;
        if let Some(mut task) = self.tasks.remove(local) {
            task.id = id.to_string();
            self.tasks.insert(id.to_string(), task);
            found = Some(Collection::Tasks);
        }
        if let Some(mut project) = self.projects.remove(local) {
            project.id = id.to_string();
            self.projects.insert(id.to_string(), project);
            found = Some(Collection::Projects);
        }
        if let Some(mut page) = self.pages.remove(local) {
            page.fields.id = id.to_string();
            self.pages.insert(id.to_string(), page);
            found = Some(Collection::Pages);
        }
        if let Some(mut routine) = self.routines.remove(local) {
            routine.id = id.to_string();
            self.routines.insert(id.to_string(), routine);
            found = Some(Collection::Routines);
        }
        if let Some(mut session) = self.focus_sessions.remove(local) {
            session.id = id.to_string();
            self.focus_sessions.insert(id.to_string(), session);
            found = Some(Collection::FocusSessions);
        }
        for page in self.pages.values_mut() {
            swap(&mut page.fields.parent_id);
        }
        for task in self.tasks.values_mut() {
            swap(&mut task.page_id);
            swap(&mut task.project_id);
            swap(&mut task.parent_id);
        }
        for project in self.projects.values_mut() {
            swap(&mut project.page_id);
        }
        for step in self.routines.values_mut().flat_map(|r| r.steps.iter_mut()) {
            swap(&mut step.page_id);
        }
        for session in self.focus_sessions.values_mut() {
            swap(&mut session.task_id);
        }
        found
    }
}

/// `record` with the fields `input` sets. Fields of the input the record
/// does not have, such as `tag_names`, are left out.
pub(super) fn merged<R: Serialize + DeserializeOwned>(
    record: &R,
    input: &impl Serialize,
) -> Option<R> {
    let Ok(Value::Object(mut target)) = serde_json::to_value(record) else {
        return None;
    };
    let Ok(Value::Object(source)) = serde_json::to_value(input) else {
        return None;
    };
    for (name, value) in source {
        if let Some(slot) = target.get_mut(&name) {
            *slot = value;
        }
    }
    serde_json::from_value(Value::Object(target)).ok()
}

/// A record made from `defaults` and the fields `input` sets.
pub(super) fn built<R: DeserializeOwned>(defaults: Value, input: &impl Serialize) -> Option<R> {
    serde_json::from_value(merged(&defaults, input)?).ok()
}

/// A waiting write as kept at rest.
#[derive(Clone, Debug)]
pub(super) struct Queued {
    pub seq: u64,
    pub write: Write,
    /// The write's text, sealed at rest and not yet opened: this device
    /// has no key at the moment.
    pub locked: Option<SavedSecret>,
}

/// Everything one workspace keeps on the device, in one value.
#[derive(Serialize, Deserialize, Default)]
pub(super) struct Saved {
    pub me: Option<Me>,
    pub tasks: Vec<Task>,
    pub projects: Vec<Project>,
    pub pages: Vec<SavedPage>,
    pub routines: Vec<Routine>,
    pub focus_sessions: Vec<FocusSession>,
    pub notifications: Vec<Notification>,
    pub outbox: Vec<SavedWrite>,
    pub next_seq: u64,
    pub adopted: Vec<(String, String)>,
    pub cursor: i64,
    pub refreshed_at: Option<i64>,
    #[serde(default)]
    pub calendars: Vec<Calendar>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct SavedPage {
    fields: PageFields,
    text: SavedText,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum SavedText {
    Plain {
        title: String,
        body: Option<String>,
    },
    /// Sealed with the pages key under the page's id, as the server keeps
    /// it. `loaded`: the body is the page's, not a blank stand-in.
    Sealed {
        sealed: SealedPage,
        loaded: bool,
        title: Option<String>,
    },
    Locked {
        title: Option<String>,
    },
}

#[derive(Serialize, Deserialize)]
pub(super) struct SavedWrite {
    seq: u64,
    write: Write,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sealed: Option<SavedSecret>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "snake_case")]
pub(super) enum SavedSecret {
    Page(SealedPage),
    Event(SealedEvent),
}

// The sealed text of a waiting write is bound to its place in the outbox,
// not to a record: it is never sent as it is.
fn secret_id(seq: u64) -> String {
    format!("outbox-{seq}")
}

pub(super) fn save_page(page: &NotePage, pages: &Encryption<PageText>) -> SavedPage {
    let text = match (&page.text, pages) {
        (NoteText::Open { title, body }, Encryption::Plain) => SavedText::Plain {
            title: title.clone(),
            body: body.clone(),
        },
        (NoteText::Open { title, body }, Encryption::Sealed(Some(key))) => {
            let text = PageText {
                title: Some(title.clone()),
                body: body.clone().unwrap_or_default(),
            };
            match SealedPage::seal(key, page.id(), &text) {
                Ok(sealed) => SavedText::Sealed {
                    sealed,
                    loaded: body.is_some(),
                    title: None,
                },
                Err(_) => SavedText::Locked { title: None },
            }
        }
        // Encryption was turned on elsewhere and this device has no key:
        // the text it already held stays as it was.
        (NoteText::Open { title, body }, Encryption::Sealed(None)) => SavedText::Plain {
            title: title.clone(),
            body: body.clone(),
        },
        (
            NoteText::Locked {
                sealed: Some(sealed),
                title,
            },
            _,
        ) => SavedText::Sealed {
            sealed: sealed.clone(),
            loaded: true,
            title: title.clone(),
        },
        (
            NoteText::Locked {
                sealed: None,
                title,
            },
            _,
        ) => SavedText::Locked {
            title: title.clone(),
        },
    };
    SavedPage {
        fields: page.fields.clone(),
        text,
    }
}

pub(super) fn restore_page(
    saved: SavedPage,
    pages_at: impl Fn(u32) -> Option<Rc<CollectionKey<PageText>>>,
) -> NotePage {
    let id = saved.fields.id.clone();
    let text = match saved.text {
        SavedText::Plain { title, body } => NoteText::Open { title, body },
        SavedText::Sealed {
            sealed,
            loaded,
            title,
        } => match pages_at(sealed.key_version()).and_then(|key| sealed.open(&key, &id).ok()) {
            Some(text) => NoteText::Open {
                title: text.title.or(title).unwrap_or_default(),
                body: loaded.then_some(text.body),
            },
            None => NoteText::Locked {
                sealed: loaded.then_some(sealed),
                title,
            },
        },
        SavedText::Locked { title } => NoteText::Locked {
            sealed: None,
            title,
        },
    };
    NotePage {
        fields: saved.fields,
        text,
    }
}

pub(super) fn save_write(
    queued: &Queued,
    pages: &Encryption<PageText>,
    events: &Encryption<EventText>,
) -> SavedWrite {
    let mut write = queued.write.clone();
    let sealed = match (write.take_secret(), &queued.locked) {
        (_, Some(locked)) => Some(locked.clone()),
        (None, None) => None,
        (Some(Secret::Page(secret)), None) => match pages {
            Encryption::Sealed(Some(key)) => {
                let text = PageText {
                    title: None,
                    body: serde_json::to_string(&secret).unwrap_or_default(),
                };
                SealedPage::seal(key, &secret_id(queued.seq), &text)
                    .ok()
                    .map(SavedSecret::Page)
            }
            _ => {
                write.put_secret(Secret::Page(secret));
                None
            }
        },
        (Some(Secret::Event(draft)), None) => match events {
            Encryption::Sealed(Some(key)) => {
                let text = EventText {
                    title: draft.title.clone(),
                    location: draft.location.clone().unwrap_or_default(),
                    meeting_url: draft.meeting_url.clone().unwrap_or_default(),
                    description: draft.description.clone().unwrap_or_default(),
                    record_refs: Some(draft.record_refs.clone()),
                };
                SealedEvent::seal(key, &secret_id(queued.seq), &text)
                    .ok()
                    .map(SavedSecret::Event)
            }
            _ => {
                write.put_secret(Secret::Event(draft));
                None
            }
        },
    };
    SavedWrite {
        seq: queued.seq,
        write,
        sealed,
    }
}

pub(super) fn restore_write(saved: SavedWrite) -> Queued {
    Queued {
        seq: saved.seq,
        write: saved.write,
        locked: saved.sealed,
    }
}

/// Puts back the text of a write restored sealed. Answers false while this
/// device has no key that opens it. The text is sealed again under the
/// current key when it is next saved.
pub(super) fn unlock_write(
    queued: &mut Queued,
    pages_at: impl Fn(u32) -> Option<Rc<CollectionKey<PageText>>>,
    events_at: impl Fn(u32) -> Option<Rc<CollectionKey<EventText>>>,
) -> bool {
    let id = secret_id(queued.seq);
    let secret = match &queued.locked {
        None => return true,
        Some(SavedSecret::Page(sealed)) => pages_at(sealed.key_version())
            .and_then(|key| sealed.open(&key, &id).ok())
            .and_then(|text| serde_json::from_str::<PageSecret>(&text.body).ok())
            .map(Secret::Page),
        Some(SavedSecret::Event(sealed)) => {
            let text = events_at(sealed.key_version()).and_then(|key| sealed.open(&key, &id).ok());
            text.map(|text| {
                let some = |s: String| (!s.is_empty()).then_some(s);
                Secret::Event(super::write::EventTextDraft {
                    title: text.title,
                    location: some(text.location),
                    meeting_url: some(text.meeting_url),
                    description: some(text.description),
                    record_refs: text.record_refs.unwrap_or_default(),
                })
            })
        }
    };
    match secret {
        Some(secret) => {
            queued.write.put_secret(secret);
            queued.locked = None;
            true
        }
        None => false,
    }
}
