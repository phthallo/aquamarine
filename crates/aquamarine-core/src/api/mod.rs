//! The JSON of the server's REST API under `/api/v1`, as
//! app/controllers/api/v1 and its `serializer.rb` write it.
//!
//! - A field the server always sends, possibly as null, is an `Option` that
//!   is written back as null. A field it sends only some of the time is
//!   left out when `None`.
//! - In a request, a field that can be cleared is an `Option<Option<T>>`:
//!   `None` leaves it out, `Some(None)` sends null.
//! - Timestamps and dates stay the strings the server sends.
//! - Fields this module does not know are ignored on read.
//! - Pages and calendar events carry their text either plain or as a
//!   [`Sealed`](crate::sealed::Sealed) value, never both: see
//!   [`pages::PageContent`] and [`calendar::EventContent`].
pub mod ai;
pub mod calendar;
pub mod changes;
pub mod extensions;
pub mod focus;
pub mod keys;
pub mod notifications;
pub mod pages;
pub mod projects;
pub mod routines;
pub mod session;
pub mod settings;
pub mod tasks;
pub mod workspace;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

/// Every error the API answers: `{"error": "..."}`, with more fields on
/// some, kept in `details`: `scopes` (403, a token without the scope),
/// `items` (409, links that need confirming), `publications` and
/// `linked_from` (409, a takedown that needs confirming), `sources` (422
/// from /ask), `action` (409 from /ai/actions), `server` (422 from
/// /ai/servers/:id/refresh).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ErrorBody {
    pub error: String,
    /// True when the record is end-to-end encrypted and the request does
    /// not carry its key (403).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
    #[serde(flatten)]
    pub details: Map<String, Value>,
}

/// `POST .../reorder`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Reorder {
    pub ids: Vec<String>,
    /// Tasks only: the board column the tasks move to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_column: Option<i64>,
}

/// An account as listed for the signed-in person.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AccountRef {
    pub id: String,
    pub name: String,
}

/// The tag colors of `Tag::COLORS` are not enforced here: a color the
/// server adds later still reads.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub color: String,
}

/// `{}`: the body of a POST that sends nothing.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Empty {}

// For `Option<Option<T>>` request fields: a present null reads as
// `Some(None)`, where serde alone would read `None`.
pub(crate) fn nullable<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}
