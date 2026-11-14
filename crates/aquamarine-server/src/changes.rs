//! The change log `GET /changes` reads (Rails' `Tracked` concern): one row
//! per record a transaction created, updated or deleted.
use sqlx::PgConnection;
use uuid::Uuid;

use crate::time;

/// The changes one transaction makes, saved with it. Like Rails' commit
/// callbacks, a record written more than once in the transaction gets one
/// row: "created" if it was new, "deleted" if it went, else "updated".
pub struct Changes {
    account_id: Uuid,
    entries: Vec<(&'static str, Uuid, &'static str)>,
}

impl Changes {
    pub fn new(account_id: Uuid) -> Self {
        Self {
            account_id,
            entries: Vec::new(),
        }
    }

    pub fn created(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "created");
    }

    pub fn updated(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "updated");
    }

    pub fn deleted(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "deleted");
    }

    fn note(&mut self, record_type: &'static str, id: Uuid, action: &'static str) {
        match self
            .entries
            .iter_mut()
            .find(|(t, i, _)| *t == record_type && *i == id)
        {
            Some(entry) if action == "deleted" => entry.2 = action,
            Some(_) => {}
            None => self.entries.push((record_type, id, action)),
        }
    }

    pub async fn save(self, conn: &mut PgConnection) -> Result<(), sqlx::Error> {
        let now = time::now();
        for (record_type, id, action) in self.entries {
            sqlx::query(
                "INSERT INTO changes (account_id, record_type, record_id, action, created_at) \
                 VALUES ($1, $2, $3, $4, $5)",
            )
            .bind(self.account_id)
            .bind(record_type)
            .bind(id)
            .bind(action)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        }
        Ok(())
    }
}
