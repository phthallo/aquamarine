//! The change log `GET /changes` reads (Rails' `Tracked` concern): one row
//! per record a transaction created, updated or deleted.
use chrono::NaiveDateTime;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::integrations::google;
use crate::routes::ai::blocks;
use crate::time;
use crate::webhooks::{self, Events};

/// The record types Rails' `Synced` concern pushes to connected providers.
const SYNCED: &[&str] = &["Task", "Project", "CalendarEvent"];
/// `changes.record_type` of an extension's record, whose row also keeps its
/// `extension_id` and `collection`.
pub const EXTENSION_RECORD: &str = "ExtensionRecord";
/// `changes.record_type` of an own collection (`routes::collections`): its
/// name or fields changed, or it was made, deleted or put back.
pub const COLLECTION: &str = "Collection";

/// The record types that a stored answer of the AI can quote.
const QUOTED: &[&str] = &["Task", "CalendarEvent", "Page", EXTENSION_RECORD];

/// Whether anything but a member in the app made the change `c`: a run, a
/// service, an extension, another app or a token with scopes.
pub(crate) const BY_OTHERS: &str = "(c.origin IS NOT NULL OR c.client IS NOT NULL \
     OR c.run_id IS NOT NULL OR c.caller IS NOT NULL OR c.writer_scopes IS NOT NULL \
     OR c.writer_identity_id IS NULL)";

/// The changes one transaction makes, saved with it. Like Rails' commit
/// callbacks, a record written more than once in the transaction gets one
/// row: "created" if it was new, "deleted" if it went, else "updated".
pub struct Changes {
    account_id: Uuid,
    entries: Vec<Entry>,
    /// Rails' `skip_sync`: the changes came from a provider, so they are
    /// not pushed back to one.
    skip_sync: bool,
    /// Who made the changes, when not a person or an API client: `agent`
    /// for the app's own AI, `mcp` for an MCP client, `sync` for a provider.
    /// Of the `agent` changes only one that adds a tag may start a workflow.
    origin: Option<&'static str>,
    /// The MCP client's name, or the provider of a `sync` change.
    client: Option<String>,
    /// The AI run whose text these changes save: `pages::save_page` checks
    /// the images of a body it writes.
    run: Option<Uuid>,
    /// Texts of other records that go into the one being changed.
    moved: Vec<String>,
    /// The tags put on records that did not have them: record type, record
    /// and tag.
    added_tags: Vec<(&'static str, Uuid, Uuid)>,
    /// Whether [`calls`] leaves these out.
    uncounted: bool,
    /// Whether an import in the app makes them, which starts nothing that
    /// waits for a project made by hand.
    imported: bool,
    /// Whether they take back a change of the app's own AI.
    undo: bool,
}

/// The session a request signed in with, as `changes.writer_id`,
/// `writer_identity_id` and `writer_scopes` keep it. `scopes` is `None` only
/// for a full session that is neither an extension's nor a key token: the
/// member's own app, browser or full token. A limited run of a change-started
/// workflow reaches only what `scopes` do (`workflows::begin`).
#[derive(Clone, Debug)]
pub struct Writer {
    pub id: Uuid,
    pub identity: Uuid,
    pub scopes: Option<Vec<String>>,
    /// Whether it is the app's own session (`Session::app`), which a token with
    /// every scope isn't.
    pub app: bool,
    pub call: Option<Call>,
}

/// One MCP call or REST request of an outside client, as `changes.call_id`
/// and `caller` keep it: [`calls`] counts it once, however many rows it writes.
#[derive(Clone, Debug)]
pub struct Call {
    pub id: Uuid,
    pub client: String,
}

/// How many calls since `since` changed something in `account` for the client
/// that `writer` is a session of. Its other tokens have the same name, or had
/// it when they made their changes.
pub(crate) async fn calls(
    conn: &mut PgConnection,
    account: Uuid,
    writer: &Writer,
    since: NaiveDateTime,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT count(DISTINCT call_id) FROM changes WHERE account_id = $1 \
         AND writer_identity_id = $2 AND call_id IS NOT NULL AND created_at > $3 \
         AND (writer_id = $4 OR caller = $5)",
    )
    .bind(account)
    .bind(writer.identity)
    .bind(since)
    .bind(writer.id)
    .bind(writer.call.as_ref().map(|call| &call.client))
    .fetch_one(conn)
    .await
}

tokio::task_local! {
    /// The session of the request being served, set once it signs in. Unset
    /// in the background jobs, whose changes are the server's own.
    static WRITER: std::cell::RefCell<Option<Writer>>;
}

tokio::task_local! {
    /// The extension whose code made the request through the member's own
    /// session (`X-Aquamarine-Extension`), as the app sends a calendar write
    /// an extension asked for. Kept as `changes.client` with no origin.
    static MADE_FOR: std::cell::RefCell<Option<String>>;
}

/// Runs a request with room for its writer, which `authenticate` fills in.
pub async fn with_writer_slot<F: std::future::Future>(request: F) -> F::Output {
    let request = MADE_FOR.scope(std::cell::RefCell::new(None), request);
    WRITER.scope(std::cell::RefCell::new(None), request).await
}

/// Sets the extension the request being served writes for.
pub fn set_made_for(extension_id: String) {
    let _ = MADE_FOR.try_with(|slot| *slot.borrow_mut() = Some(extension_id));
}

pub(crate) fn current_made_for() -> Option<String> {
    MADE_FOR
        .try_with(|slot| slot.borrow().clone())
        .ok()
        .flatten()
}

/// Runs `work` with `writer` as the writer of the changes it saves, for
/// work the request's own task does not run, such as an MCP tool call.
pub async fn as_writer<F: std::future::Future>(writer: Writer, work: F) -> F::Output {
    WRITER
        .scope(std::cell::RefCell::new(Some(writer)), work)
        .await
}

/// Sets the writer of the request being served, if there is one.
pub fn set_writer(writer: Writer) {
    let _ = WRITER.try_with(|slot| *slot.borrow_mut() = Some(writer));
}

pub(crate) fn current_writer() -> Option<Writer> {
    WRITER.try_with(|slot| slot.borrow().clone()).ok().flatten()
}

/// Who makes a change, as `changes.origin` and `changes.client` keep it. The
/// default is a person or an API client.
#[derive(Clone, Default)]
pub struct Maker {
    origin: Option<&'static str>,
    client: Option<String>,
}

impl Maker {
    /// The app's own AI.
    pub fn agent() -> Self {
        Self {
            origin: Some("agent"),
            client: None,
        }
    }

    /// The MCP client of this name.
    pub fn mcp_client(name: &str) -> Self {
        Self {
            origin: Some("mcp"),
            client: Some(name.to_string()),
        }
    }
}

struct Entry {
    record_type: &'static str,
    id: Uuid,
    action: &'static str,
    /// Whether the record's last save finished it, which the commit
    /// callback reads from that save alone.
    finished: bool,
    /// Whether the record's last save changed its status
    /// (`saved_change_to_status?`).
    status_changed: bool,
    /// An extension record's extension and collection, when the row is
    /// gone by the time the changes are saved. A live one is read then.
    collection: Option<(String, String)>,
    /// The names of the fields the record's updates changed.
    fields: Vec<&'static str>,
    /// Every save so far left the record as it was.
    unchanged: bool,
    /// What a deleted record was called, as `changes.title` keeps it.
    title: Option<String>,
}

impl Changes {
    pub fn new(account_id: Uuid) -> Self {
        Self {
            account_id,
            entries: Vec::new(),
            skip_sync: false,
            origin: None,
            client: None,
            run: None,
            moved: Vec::new(),
            added_tags: Vec::new(),
            uncounted: false,
            imported: false,
            undo: false,
        }
    }

    /// Keeps these changes out of [`calls`].
    pub fn uncounted(&mut self) {
        self.uncounted = true;
    }

    /// Marks these changes as made by an import in the app.
    pub fn by_import(&mut self) {
        self.imported = true;
    }

    pub fn made_by_run(&mut self, run: Option<Uuid>) {
        self.run = run;
    }

    pub fn run(&self) -> Option<Uuid> {
        self.run
    }

    /// Notes that `text`, which another record holds, moves into this one,
    /// so its images are not new.
    pub fn moves(&mut self, text: &str) {
        self.moved.push(text.to_string());
    }

    pub fn moved(&self) -> &[String] {
        &self.moved
    }

    /// Marks these changes as pulled from `provider`, a connection's
    /// `provider`, which `client` keeps.
    pub fn skip_sync(&mut self, provider: &str) {
        self.skip_sync = true;
        self.by_provider(provider);
    }

    /// Marks these changes as made from what `provider` sent, still pushed
    /// to the providers connected.
    pub fn by_provider(&mut self, provider: &str) {
        self.origin = Some("sync");
        self.client = Some(provider.to_string());
    }

    /// Whether a provider sent what these changes are made from.
    pub(crate) fn by_a_provider(&self) -> bool {
        self.origin == Some("sync")
    }

    /// Marks these changes as made by the app's own AI: an assistant,
    /// capture or workflow run, or the undo of one of its changes.
    pub fn by_agent(&mut self) {
        self.origin = Some("agent");
    }

    /// Marks these changes as the undo of one that the app's own AI made.
    pub fn by_undo(&mut self) {
        self.by_agent();
        self.undo = true;
    }

    /// Whether the member makes these in the app, or in a service that they
    /// connected: only they close work that an agent finished for them.
    pub(crate) fn by_member(&self) -> bool {
        let app = current_writer().is_some_and(|w| w.app) && current_made_for().is_none();
        self.origin == Some("sync") || app && (self.origin.is_none() || self.undo)
    }

    /// Marks these changes as made by the MCP client of this name.
    pub fn by_mcp_client(&mut self, name: &str) {
        self.origin = Some("mcp");
        self.client = Some(name.to_string());
    }

    /// Who these changes are marked as made by, for a row logged apart from
    /// them in the same write.
    pub fn maker(&self) -> Maker {
        Maker {
            origin: self.origin,
            client: self.client.clone(),
        }
    }

    /// Whether [`BY_OTHERS`] will be true of these changes.
    pub(crate) fn by_others(&self) -> bool {
        self.origin.is_some()
            || self.client.is_some()
            || current_made_for().is_some()
            || current_writer().is_none_or(|w| w.scopes.is_some() || w.call.is_some())
    }

    pub(crate) fn account(&self) -> Uuid {
        self.account_id
    }

    /// An empty log for the same workspace whose changes `maker` makes.
    pub fn by(account_id: Uuid, maker: &Maker) -> Self {
        Self {
            origin: maker.origin,
            client: maker.client.clone(),
            ..Self::new(account_id)
        }
    }

    pub fn created(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "created", false);
    }

    pub fn updated(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "updated", false);
    }

    /// An update that left the record as it was, which is logged all the same
    /// but is no change of an outside client's.
    pub fn resaved(&mut self, record_type: &'static str, id: Uuid) {
        let at = |e: &Entry| e.record_type == record_type && e.id == id;
        let before = self.entries.iter().find(|e| at(e)).map(|e| e.unchanged);
        self.updated(record_type, id);
        if let Some(entry) = self.entries.iter_mut().find(|e| at(e)) {
            entry.unchanged = before.unwrap_or(true);
        }
    }

    /// An update that finished the record: a task's status moving to done,
    /// a routine run or focus session ending.
    pub fn finished(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "updated", true);
    }

    pub fn deleted(&mut self, record_type: &'static str, id: Uuid) {
        self.note(record_type, id, "deleted", false);
    }

    /// An extension record deleted from `collection` of `extension_id`.
    pub fn deleted_extension_record(&mut self, id: Uuid, extension_id: &str, collection: &str) {
        self.deleted(EXTENSION_RECORD, id);
        if let Some(entry) = self
            .entries
            .iter_mut()
            .find(|e| e.record_type == EXTENSION_RECORD && e.id == id)
        {
            entry.collection = Some((extension_id.to_string(), collection.to_string()));
        }
    }

    /// What the record, already noted as deleted, was called. An extension
    /// record's is encrypted at rest. Never that of an end-to-end encrypted one.
    pub fn was_called(&mut self, record_type: &'static str, id: Uuid, title: Option<String>) {
        let mut entries = self.entries.iter_mut();
        if let Some(entry) = entries.find(|e| e.record_type == record_type && e.id == id) {
            entry.title = title;
        }
    }

    /// The record's last save, already noted, changed its status.
    pub fn status_changed(&mut self, record_type: &'static str, id: Uuid) {
        if let Some(entry) = self
            .entries
            .iter_mut()
            .find(|e| e.record_type == record_type && e.id == id)
        {
            entry.status_changed = true;
        }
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
                entry.status_changed = false;
                entry.unchanged = false;
            }
            None => self.entries.push(Entry {
                record_type,
                id,
                action,
                finished,
                status_changed: false,
                collection: None,
                fields: Vec::new(),
                unchanged: false,
                title: None,
            }),
        }
    }

    /// The record, whose change is noted apart, got a tag it did not have.
    pub fn tag_added(&mut self, record_type: &'static str, id: Uuid, tag: Uuid) {
        self.added_tags.push((record_type, id, tag));
    }

    /// The fields the record's last update, already noted, changed, by
    /// name only.
    pub fn changed_fields(&mut self, record_type: &'static str, id: Uuid, names: &[&'static str]) {
        if let Some(entry) = self
            .entries
            .iter_mut()
            .find(|e| e.record_type == record_type && e.id == id)
        {
            for name in names {
                if !entry.fields.contains(name) {
                    entry.fields.push(name);
                }
            }
        }
    }

    /// Writes the rows, and the event and task changes that wait to go to
    /// Google, and answers the webhook events and provider pushes they
    /// cause, which the caller sends once the transaction commits.
    pub async fn save(self, conn: &mut PgConnection) -> Result<Events, sqlx::Error> {
        let now = time::now();
        let mut events = Events::new(self.account_id);
        // Before the lock below, as a run that ends takes its row first.
        let deleted: Vec<Uuid> = self
            .entries
            .iter()
            .filter(|e| e.action == "deleted" && QUOTED.contains(&e.record_type))
            .map(|e| e.id)
            .collect();
        if !deleted.is_empty() {
            blocks::forget_deleted(conn, self.account_id, &deleted).await?;
        }
        if !self.entries.is_empty() {
            // `GET /changes` reads `id > since`. Without the lock a later id
            // can commit first, and a reader that moves past it never sees
            // the earlier one. Held until the transaction ends.
            sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))")
                .bind(self.account_id)
                .execute(&mut *conn)
                .await?;
        }
        // An `agent` change starts a run only by a tag it adds, and what
        // that run may reach follows from `run_id`, so its writer is not kept.
        let writer = (self.origin != Some("agent"))
            .then(current_writer)
            .flatten();
        let call = writer.as_ref().and_then(|w| w.call.as_ref());
        let client = match (&self.client, self.origin, &writer) {
            (None, None, Some(_)) => current_made_for(),
            _ => self.client.clone(),
        };
        for entry in self.entries {
            let (extension_id, collection) = entry.collection.unzip();
            let added_tags: Vec<Uuid> = self
                .added_tags
                .iter()
                .filter(|(kind, id, _)| *kind == entry.record_type && *id == entry.id)
                .map(|(.., tag)| *tag)
                .collect();
            // An undo, which has no run, puts a tag back and adds none.
            let agent = self.origin == Some("agent");
            let tagged = !added_tags.is_empty()
                && entry.action != "deleted"
                && (!agent || self.run.is_some());
            sqlx::query(
                "INSERT INTO changes (account_id, record_type, record_id, action, created_at, \
                 origin, client, finished, extension_id, collection, writer_id, \
                 writer_identity_id, writer_scopes, fields, call_id, caller, \
                 added_tags, run_id, imported, title) \
                 SELECT $1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, r.extension_id), \
                 COALESCE($10, r.collection), $12, $13, $14, $15, $16, $17, $18, $19, $20, $21 \
                 FROM (SELECT 1) one \
                 LEFT JOIN extension_records r ON $2 = $11 AND r.id = $3 AND r.account_id = $1",
            )
            .bind(self.account_id)
            .bind(entry.record_type)
            .bind(entry.id)
            .bind(entry.action)
            .bind(now)
            .bind(self.origin)
            .bind(&client)
            .bind(entry.finished && entry.action == "updated")
            .bind(extension_id)
            .bind(collection)
            .bind(EXTENSION_RECORD)
            .bind(writer.as_ref().map(|w| w.id))
            .bind(writer.as_ref().map(|w| w.identity))
            .bind(writer.as_ref().and_then(|w| w.scopes.as_ref()))
            .bind((entry.action == "updated" && !entry.fields.is_empty()).then_some(&entry.fields))
            .bind(
                call.filter(|_| !entry.unchanged && !self.uncounted)
                    .map(|c| c.id),
            )
            .bind(call.filter(|_| !entry.unchanged).map(|c| &c.client))
            .bind(tagged.then_some(&added_tags))
            .bind(self.run.filter(|_| tagged && agent))
            .bind(self.imported.then_some(true))
            .bind(entry.title.filter(|_| entry.action == "deleted"))
            .execute(&mut *conn)
            .await?;
            events.push_changed(entry.record_type, entry.action, entry.id);
            if entry.finished && entry.action == "updated" {
                events.push_changed(entry.record_type, "completed", entry.id);
            }
            if let Some(event) =
                webhooks::event_name(entry.record_type, entry.action, entry.finished)
            {
                events.push(event, entry.record_type, entry.id);
            }
            match entry.record_type {
                "CalendarEvent" if !self.skip_sync => {
                    google::events::record(
                        conn,
                        self.account_id,
                        entry.id,
                        entry.action,
                        &entry.fields,
                    )
                    .await?;
                }
                // What Todoist changed on a task that is in Google counts as
                // changed here, or Google's older value would replace it.
                "Task" if !self.skip_sync || self.client.as_deref() != Some(google::KEY) => {
                    google::events::record_task(
                        conn,
                        self.account_id,
                        entry.id,
                        entry.action,
                        &entry.fields,
                        self.skip_sync,
                    )
                    .await?;
                }
                _ => {}
            }
            if !self.skip_sync && SYNCED.contains(&entry.record_type) {
                events.push_sync(
                    entry.record_type,
                    entry.id,
                    entry.action,
                    entry.status_changed,
                );
            }
        }
        Ok(events)
    }
}
