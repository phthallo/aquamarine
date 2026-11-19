//! What the store tells the UI. [`Store::take_events`](super::Store::take_events)
//! hands them over in the order they happened.

/// The record collections the store keeps on the device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Collection {
    Tasks,
    Projects,
    Pages,
    Routines,
    FocusSessions,
    Notifications,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    /// The device's copy of a record changed, from a local write, the
    /// server's answer, the change feed or a full fetch.
    Changed {
        collection: Collection,
        id: String,
    },
    Removed {
        collection: Collection,
        id: String,
    },
    /// A record made on this device got its server id.
    Adopted {
        collection: Collection,
        local_id: String,
        id: String,
    },
    /// Every record was fetched again; redraw everything.
    Reloaded,
    /// The workspace, its preferences or tag colors changed.
    ProfileChanged,
    /// A task, page, project, routine, event or routine run changed: Today
    /// and the calendar should be read again.
    TodayStale,
    /// An extension record changed; open extension views read again.
    ExtensionRecordsChanged,
    /// Another device's body of `page_id` was kept as the new note
    /// `copy_id`, titled `title`, and this device's body went on
    /// `page_id`. Shown as a status note.
    ConflictCopy {
        page_id: String,
        copy_id: String,
        title: String,
    },
    /// The server refused a write; the record went back to the server's
    /// version. Shown as an error note with the server's message.
    Refused {
        message: String,
    },
    Status(Status),
    /// A 401: this device was signed out and forgot the workspace's
    /// records and its `dropped` unsent writes.
    SignedOut {
        dropped: usize,
    },
    /// The device could not save, or read back, the records or the outbox.
    StorageFailed {
        message: String,
    },
}

/// What the sync status in the footer shows.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Status {
    pub syncing: bool,
    /// The last request did not reach the server.
    pub offline: bool,
    /// The next write holds page or event text this device cannot seal or
    /// open without the workspace's key. It and the writes after it wait;
    /// none is dropped. Shown as "Waiting for this device's key".
    pub waiting_for_key: bool,
    /// When the last sync finished, in milliseconds since the epoch.
    pub synced_at: Option<i64>,
    /// Writes the server has not taken yet.
    pub unsent: usize,
}

/// The writes that would be lost by leaving the workspace. Switching
/// workspace, deleting it and signing out first answer this, so the user
/// is warned with the count; they then pass it back to go ahead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[must_use]
pub struct Unsent {
    pub count: usize,
}
