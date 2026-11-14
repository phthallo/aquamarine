//! The change log `GET /changes` reads (Rails' `Tracked` concern): one row
//! per record a transaction created, updated or deleted.
use sqlx::PgConnection;
use uuid::Uuid;

use crate::time;
use crate::webhooks::{self, Events};

/// The changes one transaction makes, saved with it. Like Rails' commit
/// callbacks, a record written more than once in the transaction gets one
/// row: "created" if it was new, "deleted" if it went, else "updated".
pub struct Changes {
    account_id: Uuid,
    entries: Vec<Entry>,
}

struct Entry {
    record_type: &'static str,
    id: Uuid,
    action: &'static str,
    /// Whether the record's last save finished it, which the commit
    /// callback reads from that save alone.
    finished: bool,
}

impl Changes {
    pub fn new(account_id: Uuid) -> Self {
        Self {
            account_id,
            entries: Vec::new(),
        }
    }

    pub fn created(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "created", false);
    }

    pub fn updated(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "updated", false);
    }

    /// An update that finished the record: a task's status moving to done,
    /// a routine run or focus session ending.
    pub fn finished(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "updated", true);
    }

    pub fn deleted(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "deleted", false);
    }

    fn note(&mut self, record_type: &'static str, id: Uuid, action: &'static str, finished: bool) {
        match self
            .entries
            .iter_mut()
            .find(|e| e.record_type == record_type && e.id == id)
        {
            Some(entry) => {
                if action == "deleted" {
                    entry.action = action;
                }
                entry.finished = finished;
            }
            None => self.entries.push(Entry {
                record_type,
                id,
                action,
                finished,
            }),
        }
    }

    /// Writes the rows and answers the webhook events they cause, which
    /// the caller sends once the transaction commits.
    pub async fn save(self, conn: &mut PgConnection) -> Result<Events, sqlx::Error> {
        let now = time::now();
        let mut events = Events::new(self.account_id);
        for entry in self.entries {
            sqlx::query(
                "INSERT INTO changes (account_id, record_type, record_id, action, created_at) \
                 VALUES ($1, $2, $3, $4, $5)",
            )
            .bind(self.account_id)
            .bind(entry.record_type)
            .bind(entry.id)
            .bind(entry.action)
            .bind(now)
            .execute(&mut *conn)
            .await?;
            if let Some(event) =
                webhooks::event_name(entry.record_type, entry.action, entry.finished)
            {
                events.push(event, entry.record_type, entry.id);
            }
        }
        Ok(events)
    }
}
