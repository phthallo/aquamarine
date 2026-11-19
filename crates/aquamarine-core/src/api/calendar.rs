//! /calendar_events and /calendar.
use serde::{Deserialize, Serialize};

use super::tasks::Task;
use super::{NO_BODY, nullable, optional};
use crate::sealed::SealedEvent;
use crate::store::{ApiError, Clock, Keys, Method, Storage, Store, Transport};

// Event writes go through the outbox: `Write::CreateEvent` and its kin.
// Every event these answer comes with its sealed text opened when this
// device holds the key.
// `Store::calendar` is in store/calendars.rs, beside the ranges it keeps.
impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    pub async fn event(&self, id: &str) -> Result<CalendarEvent, ApiError> {
        let path = format!("/calendar_events/{}", self.server_id(id));
        let event = self.request(Method::Get, &path, &[], NO_BODY).await?;
        Ok(self.open_event(event))
    }

    /// `GET /calendar_events?tag=`.
    pub async fn tagged_events(&self, tag: &str) -> Result<Vec<CalendarEvent>, ApiError> {
        self.events_where(&[("tag", tag)]).await
    }

    /// `GET /calendar_events?reference=`: plain events that refer to an
    /// extension record, "<extension>/<record id>". The server cannot read
    /// a sealed event's refs.
    pub async fn events_linking(&self, reference: &str) -> Result<Vec<CalendarEvent>, ApiError> {
        self.events_where(&[("reference", reference)]).await
    }

    /// `GET /calendar_events?extension_id=`: an extension's events,
    /// narrowed to one record's or to one event.
    pub async fn extension_events(
        &self,
        extension_id: &str,
        record_id: Option<&str>,
        id: Option<&str>,
    ) -> Result<Vec<CalendarEvent>, ApiError> {
        let query = optional(&[
            ("extension_id", Some(extension_id)),
            ("record_id", record_id),
            ("id", id),
        ]);
        self.events_where(&query).await
    }

    async fn events_where(&self, query: &[(&str, &str)]) -> Result<Vec<CalendarEvent>, ApiError> {
        let events = self
            .request(Method::Get, "/calendar_events", query, NO_BODY)
            .await?;
        Ok(self.open_events(events))
    }
}

/// What every event row carries besides its text.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EventFields {
    pub id: String,
    pub starts_at: String,
    pub ends_at: String,
    pub all_day: bool,
    /// "aquamarine", or the calendar the event was imported from.
    pub source: String,
    pub task_id: Option<String>,
    /// Set on events an extension made, with the extension record they
    /// belong to.
    pub extension_id: Option<String>,
    pub record_id: Option<String>,
    pub recurrence: Option<String>,
    pub updated_at: String,
    /// Tag names.
    pub tags: Vec<String>,
    /// The IANA zone the event was written in; the workspace's when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timezone: Option<String>,
}

/// An event's title, place, meeting link, description and record refs:
/// plain, or sealed on a device. As with [`PageContent`](super::pages::PageContent),
/// the sealed slot takes only a [`SealedEvent`].
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(try_from = "ContentWire", into = "ContentWire")]
pub enum EventContent {
    Plain {
        title: String,
        location: Option<String>,
        meeting_url: Option<String>,
        /// Markdown.
        description: Option<String>,
        record_refs: Vec<String>,
    },
    Sealed {
        sealed: SealedEvent,
        /// The plain record refs of an event sealed before refs were.
        /// `None` once the refs are sealed too.
        record_refs: Option<Vec<String>>,
    },
}

// A sealed event's text fields are null. Its `record_refs` is null, or for
// an event sealed before refs were, the plain column: refs joined with
// commas, where a plain event sends a list.
#[derive(Serialize, Deserialize)]
struct ContentWire {
    title: Option<String>,
    location: Option<String>,
    meeting_url: Option<String>,
    #[serde(default)]
    description: Option<String>,
    record_refs: Option<Refs>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ciphertext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key_version: Option<u32>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Refs {
    List(Vec<String>),
    Joined(String),
}

impl TryFrom<ContentWire> for EventContent {
    type Error = &'static str;

    fn try_from(wire: ContentWire) -> Result<Self, Self::Error> {
        match (wire.ciphertext, wire.key_version) {
            (Some(ciphertext), Some(key_version)) => {
                if wire.title.is_some()
                    || wire.location.is_some()
                    || wire.meeting_url.is_some()
                    || wire.description.is_some()
                {
                    return Err("a sealed event has plain text");
                }
                let record_refs = match wire.record_refs {
                    None => None,
                    Some(Refs::Joined(refs)) => Some(refs.split(',').map(str::to_string).collect()),
                    Some(Refs::List(_)) => return Err("a sealed event has a list of refs"),
                };
                Ok(Self::Sealed {
                    sealed: SealedEvent::from_wire(ciphertext, key_version)
                        .map_err(|_| "malformed ciphertext")?,
                    record_refs,
                })
            }
            (None, None) => Ok(Self::Plain {
                title: wire.title.ok_or("a plain event has no title")?,
                location: wire.location,
                meeting_url: wire.meeting_url,
                description: wire.description,
                record_refs: match wire.record_refs {
                    Some(Refs::List(refs)) => refs,
                    _ => return Err("a plain event's refs are a list"),
                },
            }),
            _ => Err("ciphertext and key_version come together"),
        }
    }
}

impl From<EventContent> for ContentWire {
    fn from(content: EventContent) -> Self {
        match content {
            EventContent::Plain {
                title,
                location,
                meeting_url,
                description,
                record_refs,
            } => Self {
                title: Some(title),
                location,
                meeting_url,
                description,
                record_refs: Some(Refs::List(record_refs)),
                ciphertext: None,
                key_version: None,
            },
            EventContent::Sealed {
                sealed,
                record_refs,
            } => Self {
                title: None,
                location: None,
                meeting_url: None,
                description: None,
                record_refs: record_refs.map(|refs| Refs::Joined(refs.join(","))),
                ciphertext: Some(sealed.ciphertext().to_string()),
                key_version: Some(sealed.key_version()),
            },
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CalendarEvent {
    #[serde(flatten)]
    pub fields: EventFields,
    #[serde(flatten)]
    pub content: EventContent,
}

/// `POST /calendar_events` and `PATCH /calendar_events/:id`.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct EventInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starts_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ends_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub all_day: Option<bool>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub recurrence: Option<Option<String>>,
    /// Replaces the event's tags; the server prefers it to `tag_names`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    /// Comma-separated tag names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_names: Option<String>,
    /// Create only, and ignored for an extension's token, whose own id the
    /// server uses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub record_id: Option<Option<String>>,
    #[serde(flatten)]
    pub text: EventInputText,
}

/// The text an event request changes. The server refuses a request that
/// sends `ciphertext` with any of the plain text fields.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(try_from = "InputWire", into = "InputWire")]
pub enum EventInputText {
    #[default]
    Unchanged,
    Plain {
        title: Option<String>,
        location: Option<Option<String>>,
        meeting_url: Option<Option<String>>,
        description: Option<Option<String>>,
        record_refs: Option<Vec<String>>,
    },
    Sealed {
        /// Create only: the ciphertext is bound to the id.
        id: Option<String>,
        sealed: SealedEvent,
    },
}

#[derive(Serialize, Deserialize)]
struct InputWire {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    location: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    meeting_url: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    description: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    record_refs: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ciphertext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key_version: Option<u32>,
}

impl TryFrom<InputWire> for EventInputText {
    type Error = &'static str;

    fn try_from(wire: InputWire) -> Result<Self, Self::Error> {
        let plain = wire.title.is_some()
            || wire.location.is_some()
            || wire.meeting_url.is_some()
            || wire.description.is_some()
            || wire.record_refs.is_some();
        match (wire.ciphertext, wire.key_version) {
            (Some(_), Some(_)) if plain => Err("send the text or ciphertext, not both"),
            (Some(ciphertext), Some(key_version)) => Ok(Self::Sealed {
                id: wire.id,
                sealed: SealedEvent::from_wire(ciphertext, key_version)
                    .map_err(|_| "malformed ciphertext")?,
            }),
            (None, None) if wire.id.is_some() => Err("an id goes only with a ciphertext"),
            (None, None) if !plain => Ok(Self::Unchanged),
            (None, None) => Ok(Self::Plain {
                title: wire.title,
                location: wire.location,
                meeting_url: wire.meeting_url,
                description: wire.description,
                record_refs: wire.record_refs,
            }),
            _ => Err("ciphertext and key_version come together"),
        }
    }
}

impl From<EventInputText> for InputWire {
    fn from(text: EventInputText) -> Self {
        let mut wire = InputWire {
            title: None,
            location: None,
            meeting_url: None,
            description: None,
            record_refs: None,
            id: None,
            ciphertext: None,
            key_version: None,
        };
        match text {
            EventInputText::Unchanged => {}
            EventInputText::Plain {
                title,
                location,
                meeting_url,
                description,
                record_refs,
            } => {
                wire.title = title;
                wire.location = location;
                wire.meeting_url = meeting_url;
                wire.description = description;
                wire.record_refs = record_refs;
            }
            EventInputText::Sealed { id, sealed } => {
                wire.id = id;
                wire.ciphertext = Some(sealed.ciphertext().to_string());
                wire.key_version = Some(sealed.key_version());
            }
        }
        wire
    }
}

/// `GET /calendar?from=&to=`: each day's events and tasks.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Calendar {
    pub from: String,
    pub to: String,
    pub today: String,
    /// The hours the day view shows, from the workday settings.
    pub hours: Vec<u32>,
    pub days: Vec<CalendarDay>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CalendarDay {
    pub date: String,
    pub events: Vec<CalendarEvent>,
    pub scheduled: Vec<Task>,
    pub due: Vec<Task>,
}
