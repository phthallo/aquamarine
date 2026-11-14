//! The device's copy of a workspace and the outbox of writes that keep it
//! in step with the server, as docs/behaviour/foundations/records-and-sync.md
//! describes.
//!
//! A write is applied to the device's copy at once and queued. The client
//! then calls [`Store::flush`], and every [`SYNC_EVERY_MS`], when the
//! network comes back and when the window becomes visible, [`Store::sync`].
//! Nothing here spawns or sleeps: the client's own executor drives the
//! futures. The store is not `Send`; a native client runs it on one
//! thread.
mod calendars;
mod event;
mod platform;
mod publishing;
mod records;
mod request;
mod sync;
mod text;
mod write;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value, json};

pub use event::{Collection, Event, Status, Unsent};
pub use platform::{
    Clock, Encryption, Keys, Method, Request, Response, Storage, StorageError, Transport,
    Unreachable,
};
pub use publishing::{UNSYNCED, public_url};
pub use records::NotePage;
pub(crate) use sync::PAGE_LOCKED;
pub use text::{is_local, uuid};
pub use write::{EventDraft, EventTextDraft, PageAction, PageEdit, Shelf, TaskAction, Write};

use crate::api::calendar::Calendar;
use crate::api::focus::FocusSession;
use crate::api::notifications::Notification;
use crate::api::projects::Project;
use crate::api::routines::{Routine, RoutineInput, Step};
use crate::api::tasks::Task;
use crate::api::workspace::Me;
use records::{Queued, Records, Saved};

/// How often the client syncs while the app is open.
pub const SYNC_EVERY_MS: i64 = 30_000;
/// Within this long of the last full fetch, starting resumes from the
/// change feed instead of fetching everything again.
pub const REFRESH_AFTER_MS: i64 = 24 * 60 * 60 * 1000;

const SESSION: &str = "session";

fn workspace_key(account: &str) -> String {
    format!("workspace:{account}")
}

/// A request the server refused or could not be reached for. `status` is 0
/// when unreachable.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApiError {
    pub status: u16,
    pub message: String,
}

/// Why leaving a workspace did not happen.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LeaveError {
    /// Writes are waiting: warn with the count, and pass it back to go
    /// ahead.
    Unsent(Unsent),
    Refused(ApiError),
}

#[derive(serde::Serialize, serde::Deserialize)]
struct SavedSession {
    token: String,
    account: Option<String>,
}

#[derive(Default)]
struct State {
    token: Option<String>,
    account: Option<String>,
    records: Records,
    outbox: Vec<Queued>,
    next_seq: u64,
    /// Local id to server id, for ids the UI still holds.
    adopted: BTreeMap<String, String>,
    cursor: i64,
    refreshed_at: Option<i64>,
    /// The write being sent.
    sending: Option<u64>,
    /// Writes already retried after the keys were read again.
    resealed: BTreeSet<u64>,
    offline: bool,
    waiting_for_key: bool,
    synced_at: Option<i64>,
    refresh_again: bool,
    /// The calendar ranges fetched last, oldest first, as the server sent
    /// them.
    calendars: Vec<Calendar>,
}

impl State {
    /// A write other than the one being sent waits for `id`.
    fn waiting_after(&self, id: &str) -> bool {
        self.outbox
            .iter()
            .any(|q| Some(q.seq) != self.sending && q.write.target() == Some(id))
    }

    fn waiting(&self, id: &str) -> bool {
        self.outbox.iter().any(|q| q.write.target() == Some(id))
    }

    fn server_id(&self, id: &str) -> String {
        let mut current = id;
        while let Some(next) = self.adopted.get(current) {
            current = next;
        }
        current.to_string()
    }
}

pub struct Store<S, T, K, C> {
    storage: RefCell<S>,
    transport: T,
    keys: K,
    clock: C,
    state: RefCell<State>,
    events: RefCell<Vec<Event>>,
    /// Bumped on every workspace or session change; an answer to a request
    /// made before it is dropped.
    generation: Cell<u64>,
    flushing: Cell<Option<u64>>,
    syncing: Cell<Option<u64>>,
    reported: RefCell<Status>,
}

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// Opens the session and the current workspace's copy kept on the
    /// device. Load the workspace's keys before, so sealed text opens.
    pub fn new(storage: S, transport: T, keys: K, clock: C) -> Self {
        let store = Self {
            storage: RefCell::new(storage),
            transport,
            keys,
            clock,
            state: RefCell::new(State::default()),
            events: RefCell::new(Vec::new()),
            generation: Cell::new(0),
            flushing: Cell::new(None),
            syncing: Cell::new(None),
            reported: RefCell::new(Status::default()),
        };
        store.restore();
        store
    }

    fn restore(&self) {
        let session = self.storage.borrow().get(SESSION);
        let Some(session) = session.and_then(|s| serde_json::from_str::<SavedSession>(&s).ok())
        else {
            return;
        };
        let account = session.account.clone();
        {
            let mut st = self.state.borrow_mut();
            st.token = Some(session.token);
            st.account = session.account;
        }
        let Some(account) = account else { return };
        let Some(raw) = self.storage.borrow().get(&workspace_key(&account)) else {
            return;
        };
        let saved: Saved = match serde_json::from_str(&raw) {
            Ok(saved) => saved,
            Err(e) => {
                self.emit(Event::StorageFailed {
                    message: format!(
                        "The copy of this workspace on this device could not be read: {e}"
                    ),
                });
                return;
            }
        };
        let mut st = self.state.borrow_mut();
        let records = &mut st.records;
        records.me = saved.me;
        records.tasks = saved.tasks.into_iter().map(|r| (r.id.clone(), r)).collect();
        records.projects = saved
            .projects
            .into_iter()
            .map(|r| (r.id.clone(), r))
            .collect();
        records.routines = saved
            .routines
            .into_iter()
            .map(|r| (r.id.clone(), r))
            .collect();
        records.focus_sessions = saved
            .focus_sessions
            .into_iter()
            .map(|r| (r.id.clone(), r))
            .collect();
        records.notifications = saved
            .notifications
            .into_iter()
            .map(|r| (r.id.clone(), r))
            .collect();
        records.pages = saved
            .pages
            .into_iter()
            .map(|p| records::restore_page(p, |v| self.keys.pages_at(v)))
            .map(|p| (p.fields.id.clone(), p))
            .collect();
        st.outbox = saved
            .outbox
            .into_iter()
            .map(records::restore_write)
            .collect();
        st.next_seq = saved.next_seq;
        st.adopted = saved.adopted.into_iter().collect();
        st.cursor = saved.cursor;
        st.refreshed_at = saved.refreshed_at;
        st.calendars = saved.calendars;
        drop(st);
        self.unlock();
    }

    /// Opens text kept sealed that this device could not open before, and
    /// seals under the current keys the text kept plain or under an earlier
    /// key version. Call it once the workspace's keys are loaded or change,
    /// then [`Store::flush`] to send the writes that waited for them.
    pub fn unlock(&self) {
        let mut opened = Vec::new();
        {
            let mut st = self.state.borrow_mut();
            for queued in st.outbox.iter_mut() {
                records::unlock_write(
                    queued,
                    |v| self.keys.pages_at(v),
                    |v| self.keys.events_at(v),
                );
            }
            for page in st.records.pages.values_mut() {
                if let records::NoteText::Locked {
                    sealed: Some(sealed),
                    title,
                } = &page.text
                    && let Some(key) = self.keys.pages_at(sealed.key_version())
                    && let Ok(text) = sealed.open(&key, &page.fields.id)
                {
                    page.text = records::NoteText::Open {
                        title: text.title.or(title.clone()).unwrap_or_default(),
                        body: Some(text.body),
                    };
                    opened.push(page.fields.id.clone());
                }
            }
        }
        for id in opened {
            self.emit(Event::Changed {
                collection: Collection::Pages,
                id,
            });
        }
        if matches!(self.keys.pages(), Encryption::Sealed(Some(_)))
            || matches!(self.keys.events(), Encryption::Sealed(Some(_)))
        {
            self.save();
        }
        self.report();
    }

    // Session and workspace -------------------------------------------------

    /// How the store reaches the server, such as to read its address.
    pub fn transport(&self) -> &T {
        &self.transport
    }

    /// The keys the store seals and opens text with.
    pub fn keys(&self) -> &K {
        &self.keys
    }

    pub fn signed_in(&self) -> bool {
        self.state.borrow().token.is_some()
    }

    /// The current workspace's id.
    pub fn account(&self) -> Option<String> {
        self.state.borrow().account.clone()
    }

    /// Whether page text written now can be sent: pages are plain, or this
    /// device holds their key.
    pub fn can_write_pages(&self) -> bool {
        !matches!(self.keys.pages(), Encryption::Sealed(None))
    }

    /// Keeps the token of a finished sign-in. Choose a workspace next.
    pub fn sign_in(&self, token: &str) {
        self.state.borrow_mut().token = Some(token.to_string());
        self.save_session();
    }

    /// The writes the server has not taken yet.
    pub fn unsent(&self) -> Unsent {
        Unsent {
            count: self.state.borrow().outbox.len(),
        }
    }

    // Leaving a workspace drops its unsent writes, so it goes ahead only
    // when there are none or the user confirmed the count there is now.
    fn may_leave(&self, discard: Option<Unsent>) -> Result<(), Unsent> {
        let unsent = self.unsent();
        if unsent.count == 0 || discard == Some(unsent) {
            Ok(())
        } else {
            Err(unsent)
        }
    }

    /// Moves to workspace `id`. The device's copy of the current one is
    /// forgotten, so with writes waiting this answers their count first;
    /// pass it back as `discard` once the user agrees to lose them. Then
    /// call [`Store::refresh`].
    pub fn choose_workspace(&self, id: &str, discard: Option<Unsent>) -> Result<(), Unsent> {
        self.may_leave(discard)?;
        self.forget_workspace();
        self.state.borrow_mut().account = Some(id.to_string());
        self.save_session();
        self.emit(Event::Reloaded);
        self.report();
        Ok(())
    }

    /// Signs this device out and forgets the workspace, after the same
    /// check as [`Store::choose_workspace`]. The server is told when it can
    /// be reached; the token is forgotten here either way.
    pub async fn sign_out(&self, discard: Option<Unsent>) -> Result<(), Unsent> {
        self.may_leave(discard)?;
        let token = self.state.borrow().token.clone();
        let account = self.account();
        self.drop_session();
        self.report();
        if let Some(token) = token {
            let request = Request {
                method: Method::Delete,
                path: "/session".into(),
                body: None,
                token,
                account,
            };
            let _ = self.transport.send(request).await;
        }
        Ok(())
    }

    /// Deletes the current workspace on the server, with every record in
    /// it. A published page goes offline only with `confirm_takedown`.
    pub async fn delete_workspace(
        &self,
        confirm_takedown: bool,
        discard: Option<Unsent>,
    ) -> Result<(), LeaveError> {
        self.may_leave(discard).map_err(LeaveError::Unsent)?;
        let Some(id) = self.account() else {
            return Ok(());
        };
        let generation = self.generation.get();
        let body = confirm_takedown.then(|| json!({ "confirm_takedown": true }).to_string());
        let result = self
            .call(Method::Delete, format!("/accounts/{id}"), body)
            .await;
        if self.stale(generation) {
            return Ok(());
        }
        result.map_err(|f| LeaveError::Refused(f.into_error()))?;
        self.forget_workspace();
        self.state.borrow_mut().account = None;
        self.save_session();
        self.emit(Event::Reloaded);
        self.report();
        Ok(())
    }

    fn forget_workspace(&self) {
        let account = self.account();
        self.generation.set(self.generation.get() + 1);
        {
            let mut st = self.state.borrow_mut();
            let token = st.token.take();
            *st = State {
                token,
                account: st.account.take(),
                ..State::default()
            };
        }
        if let Some(account) = account {
            self.storage.borrow_mut().remove(&workspace_key(&account));
        }
    }

    fn drop_session(&self) {
        self.forget_workspace();
        {
            let mut st = self.state.borrow_mut();
            st.token = None;
            st.account = None;
        }
        self.storage.borrow_mut().remove(SESSION);
    }

    /// A 401: the token no longer works. The device forgets it, the copy
    /// and the outbox, as the spec says, and the UI is told how many writes
    /// went with them.
    fn signed_out_by_server(&self) {
        let dropped = self.unsent().count;
        self.drop_session();
        self.emit(Event::SignedOut { dropped });
        self.report();
    }

    fn save_session(&self) {
        let session = {
            let st = self.state.borrow();
            st.token.as_ref().map(|token| SavedSession {
                token: token.clone(),
                account: st.account.clone(),
            })
        };
        let Some(session) = session else { return };
        let value = serde_json::to_string(&session).expect("a session serializes");
        if let Err(StorageError(message)) = self.storage.borrow_mut().set(SESSION, &value) {
            self.emit(Event::StorageFailed { message });
        }
    }

    fn stale(&self, generation: u64) -> bool {
        generation != self.generation.get()
    }

    // Reading -------------------------------------------------------------

    pub fn status(&self) -> Status {
        let st = self.state.borrow();
        Status {
            syncing: self.syncing.get() == Some(self.generation.get()),
            offline: st.offline,
            waiting_for_key: st.waiting_for_key,
            synced_at: st.synced_at,
            unsent: st.outbox.len(),
        }
    }

    /// The events since the last call, oldest first.
    pub fn take_events(&self) -> Vec<Event> {
        std::mem::take(&mut self.events.borrow_mut())
    }

    pub fn me(&self) -> Option<Me> {
        self.state.borrow().records.me.clone()
    }

    /// Shows the "Use AI" setting `PATCH /ai/settings` answered, which
    /// `GET /me` is not read again for.
    pub fn set_ai_enabled(&self, on: bool) {
        if let Some(me) = self.state.borrow_mut().records.me.as_mut() {
            me.user.ai_enabled = on;
        }
        self.emit(Event::ProfileChanged);
    }

    pub fn tasks(&self) -> Vec<Task> {
        self.state
            .borrow()
            .records
            .tasks
            .values()
            .cloned()
            .collect()
    }

    pub fn task(&self, id: &str) -> Option<Task> {
        let st = self.state.borrow();
        st.records.tasks.get(&st.server_id(id)).cloned()
    }

    pub fn projects(&self) -> Vec<Project> {
        self.state
            .borrow()
            .records
            .projects
            .values()
            .cloned()
            .collect()
    }

    pub fn pages(&self) -> Vec<NotePage> {
        self.state
            .borrow()
            .records
            .pages
            .values()
            .cloned()
            .collect()
    }

    pub fn page(&self, id: &str) -> Option<NotePage> {
        let st = self.state.borrow();
        st.records.pages.get(&st.server_id(id)).cloned()
    }

    pub fn routines(&self) -> Vec<Routine> {
        self.state
            .borrow()
            .records
            .routines
            .values()
            .cloned()
            .collect()
    }

    pub fn focus_sessions(&self) -> Vec<FocusSession> {
        self.state
            .borrow()
            .records
            .focus_sessions
            .values()
            .cloned()
            .collect()
    }

    pub fn notifications(&self) -> Vec<Notification> {
        self.state
            .borrow()
            .records
            .notifications
            .values()
            .cloned()
            .collect()
    }

    /// The id the server gave a record made here, or `id` itself.
    pub fn server_id(&self, id: &str) -> String {
        self.state.borrow().server_id(id)
    }

    /// The body an edit of page `id` starts from. The editor keeps it from
    /// when editing began and sends it as [`PageEdit::base`], so a body
    /// changed on another device meanwhile is kept as a conflict copy.
    pub fn page_base(&self, id: &str) -> Option<String> {
        self.page(id).and_then(|p| p.body().map(str::to_string))
    }

    // Writing -------------------------------------------------------------

    /// Applies `write` to the device's copy and queues it. Answers the new
    /// record's local id for a create. Call [`Store::flush`] after.
    pub fn write(&self, mut write: Write) -> Option<String> {
        let now = text::iso(self.clock.now_ms());
        {
            let st = self.state.borrow();
            for (local, id) in &st.adopted {
                write.adopt(local, id);
            }
        }
        let created = write.is_create().then(text::local_id);
        if let Some(id) = &created {
            write.set_target(id.clone());
        }
        let queue = self.apply(&mut write, &now);
        let mut answer = created;
        match queue {
            Queue::Yes => {
                let mut st = self.state.borrow_mut();
                let seq = st.next_seq;
                st.next_seq += 1;
                st.outbox.push(Queued {
                    seq,
                    write,
                    locked: None,
                });
            }
            Queue::Folded | Queue::Forgotten => {}
            Queue::Running(id) => answer = Some(id),
        }
        self.save();
        self.report();
        answer
    }

    /// Drops a page nobody wrote in. One not sent yet is forgotten;
    /// otherwise it goes to the trash.
    pub fn discard_page(&self, id: &str) {
        let id = self.server_id(id);
        if self.forget_unsent(&id) {
            self.state.borrow_mut().records.pages.remove(&id);
            self.emit(Event::Removed {
                collection: Collection::Pages,
                id,
            });
            self.save();
            self.report();
        } else {
            self.write(Write::Page {
                id,
                action: PageAction::Archive {
                    confirm_takedown: false,
                },
            });
        }
    }

    // A record made here whose create is not being sent: its writes are
    // dropped, and answers true.
    fn forget_unsent(&self, id: &str) -> bool {
        let mut st = self.state.borrow_mut();
        let sending = st.sending;
        let in_flight = st
            .outbox
            .iter()
            .any(|q| Some(q.seq) == sending && q.write.target() == Some(id));
        if !is_local(id) || in_flight {
            return false;
        }
        st.outbox.retain(|q| q.write.target() != Some(id));
        true
    }

    fn apply(&self, write: &mut Write, now: &str) -> Queue {
        let changed = |collection, id: &str| {
            self.emit(Event::Changed {
                collection,
                id: id.to_string(),
            })
        };
        match write {
            Write::CreateTask { id, input } => {
                let defaults = task_defaults(id, now);
                if let Some(mut task) = records::built::<Task>(defaults, input) {
                    if let Some(names) = &input.tag_names {
                        task.tags = split_tags(names);
                    }
                    // Subtasks are not kept here, as in the change feed.
                    if task.parent_id.is_none() {
                        self.state
                            .borrow_mut()
                            .records
                            .tasks
                            .insert(id.clone(), task);
                        changed(Collection::Tasks, id);
                    }
                }
            }
            Write::UpdateTask { id, input } => {
                let tags = input.tag_names.as_deref().map(split_tags);
                self.patch_task(id, |task| {
                    if let Some(mut next) = records::merged(task, input) {
                        if let Some(tags) = tags {
                            next.tags = tags;
                        }
                        *task = next;
                    }
                });
            }
            Write::Task { id, action } => {
                let action = *action;
                self.patch_task(id, |task| match action {
                    TaskAction::Complete => {
                        task.status = "done".into();
                        task.completed_at = Some(now.to_string());
                    }
                    TaskAction::Reopen => {
                        task.status = "inbox".into();
                        task.completed_at = None;
                    }
                    TaskAction::Pause => task.paused_at = Some(now.to_string()),
                    TaskAction::Resume => task.paused_at = None,
                    TaskAction::Unschedule => {
                        task.scheduled_at = None;
                        task.status = "inbox".into();
                    }
                });
            }
            Write::DeleteTask { id } => {
                return self.delete(Collection::Tasks, id);
            }
            Write::ReorderTasks { ids } => {
                for (position, id) in ids.iter().enumerate() {
                    self.patch_task(id, |task| task.position = position as i64);
                }
            }
            Write::Capture { id, text } => {
                let defaults = task_defaults(id, now);
                if let Some(task) = records::built::<Task>(defaults, &json!({ "title": text })) {
                    self.state
                        .borrow_mut()
                        .records
                        .tasks
                        .insert(id.clone(), task);
                    changed(Collection::Tasks, id);
                }
            }
            Write::CreatePage {
                id,
                page_kind,
                parent_id,
                title,
                body,
            } => {
                let mut page = NotePage::new_local(id, page_kind, parent_id.clone(), now);
                page.set_text(Some(title.clone()), Some(body.clone()));
                self.state
                    .borrow_mut()
                    .records
                    .pages
                    .insert(id.clone(), page);
                changed(Collection::Pages, id);
            }
            Write::UpdatePage { id, edit } => {
                let found = {
                    let mut st = self.state.borrow_mut();
                    st.records.pages.get_mut(id.as_str()).map(|page| {
                        page.set_text(edit.title.clone(), edit.body.clone());
                        if let Some(icon) = &edit.icon {
                            page.fields.icon = icon.clone();
                        }
                        if let Some(parent) = &edit.parent_id {
                            page.fields.parent_id = parent.clone();
                        }
                        if let Some(names) = &edit.tag_names {
                            page.fields.tags = split_tags(names);
                        }
                        page.fields.updated_at = now.to_string();
                    })
                };
                if found.is_some() {
                    changed(Collection::Pages, id);
                }
            }
            Write::Page { id, action } => self.page_action(id, *action, now),
            Write::CreateProject { id, input } => {
                let defaults = json!({
                    "id": id, "name": "", "color": "gray", "keyword": null, "page_id": null,
                    "position": 1_000_000_000, "archived_at": null, "updated_at": now,
                });
                if let Some(project) = records::built::<Project>(defaults, input) {
                    self.state
                        .borrow_mut()
                        .records
                        .projects
                        .insert(id.clone(), project);
                    changed(Collection::Projects, id);
                }
            }
            Write::UpdateProject { id, input } => {
                self.patch(
                    Collection::Projects,
                    id,
                    |r| &mut r.projects,
                    |p| {
                        if let Some(next) = records::merged(p, input) {
                            *p = next;
                        }
                    },
                );
            }
            Write::Project { id, action } => {
                let archived = (*action == Shelf::Archive).then(|| now.to_string());
                self.patch(
                    Collection::Projects,
                    id,
                    |r| &mut r.projects,
                    |p| p.archived_at = archived,
                );
            }
            Write::DeleteProject { id } => return self.delete(Collection::Projects, id),
            Write::ReorderProjects { ids } => {
                for (position, id) in ids.iter().enumerate() {
                    self.patch(
                        Collection::Projects,
                        id,
                        |r| &mut r.projects,
                        |p| p.position = position as i64,
                    );
                }
            }
            Write::CreateRoutine { id, input } => {
                let defaults = json!({
                    "id": id, "name": "", "icon": null, "color": "gray", "days": [],
                    "halfway_cue": false, "sound": false, "position": 1_000_000_000,
                    "archived_at": null, "updated_at": now, "finish_by": null,
                    "predicted_seconds": 0, "steps": [],
                });
                if let Some(mut routine) = records::built::<Routine>(defaults, input) {
                    sent_steps(&mut routine, input);
                    self.state
                        .borrow_mut()
                        .records
                        .routines
                        .insert(id.clone(), routine);
                    changed(Collection::Routines, id);
                }
            }
            Write::UpdateRoutine { id, input } => {
                self.patch(
                    Collection::Routines,
                    id,
                    |r| &mut r.routines,
                    |routine| {
                        if let Some(next) = records::merged(routine, input) {
                            *routine = next;
                            sent_steps(routine, input);
                        }
                    },
                );
            }
            Write::Routine { id, action } => {
                let archived = (*action == Shelf::Archive).then(|| now.to_string());
                self.patch(
                    Collection::Routines,
                    id,
                    |r| &mut r.routines,
                    |routine| routine.archived_at = archived,
                );
            }
            Write::DeleteRoutine { id } => return self.delete(Collection::Routines, id),
            Write::StartFocus { id, input } => {
                let running = {
                    let st = self.state.borrow();
                    st.records
                        .focus_sessions
                        .values()
                        .find(|s| s.ended_at.is_none())
                        .map(|s| s.id.clone())
                };
                if let Some(running) = running {
                    return Queue::Running(running);
                }
                let started = input
                    .started_at
                    .get_or_insert_with(|| now.to_string())
                    .clone();
                let task = input.task_id.as_ref().and_then(|t| self.task(t));
                let session = FocusSession {
                    id: id.clone(),
                    task_id: task.as_ref().map(|t| t.id.clone()),
                    started_at: started,
                    ended_at: None,
                    planned_minutes: input.planned_minutes.unwrap_or(25).clamp(1, 240),
                    outcome: None,
                    auto_extend: false,
                    task_title: task.as_ref().map(|t| t.title.clone()),
                    task_scheduled_at: task.as_ref().and_then(|t| t.scheduled_at.clone()),
                };
                input.planned_minutes = Some(session.planned_minutes);
                self.state
                    .borrow_mut()
                    .records
                    .focus_sessions
                    .insert(id.clone(), session);
                changed(Collection::FocusSessions, id);
                if let Some(task) = task {
                    self.patch_task(&task.id, |t| t.paused_at = None);
                }
            }
            Write::UpdateFocus { id, input } => {
                let input = input.clone();
                self.patch(
                    Collection::FocusSessions,
                    id,
                    |r| &mut r.focus_sessions,
                    |s| {
                        if let Some(delta) = input.delta {
                            s.planned_minutes = (s.planned_minutes + delta).clamp(1, 240);
                        }
                        if let Some(on) = input.auto_extend {
                            s.auto_extend = on;
                        }
                    },
                );
            }
            Write::FinishFocus { id, input } => {
                let ended = input
                    .ended_at
                    .get_or_insert_with(|| now.to_string())
                    .clone();
                let outcome = input.outcome.clone().unwrap_or_else(|| "stopped".into());
                let mut task_id = None;
                self.patch(
                    Collection::FocusSessions,
                    id,
                    |r| &mut r.focus_sessions,
                    |s| {
                        if s.ended_at.is_none() {
                            s.ended_at = Some(ended.clone());
                            s.outcome = Some(outcome);
                        }
                        task_id = s.task_id.clone();
                    },
                );
                if let (Some(task_id), Some(then)) = (task_id, input.then.as_deref()) {
                    let pause = then == "pause";
                    self.patch_task(&task_id, |t| {
                        if pause {
                            t.paused_at = Some(ended.clone());
                        } else {
                            t.status = "done".into();
                            t.completed_at = Some(ended.clone());
                        }
                    });
                }
            }
            Write::MarkNotification { id, read } => {
                let read_at = read.then(|| now.to_string());
                self.patch(
                    Collection::Notifications,
                    id,
                    |r| &mut r.notifications,
                    |n| n.read_at = read_at,
                );
            }
            Write::ReadAllNotifications => {
                let ids: Vec<String> = {
                    let mut st = self.state.borrow_mut();
                    st.records
                        .notifications
                        .values_mut()
                        .filter(|n| n.read_at.is_none())
                        .map(|n| {
                            n.read_at = Some(now.to_string());
                            n.id.clone()
                        })
                        .collect()
                };
                for id in ids {
                    changed(Collection::Notifications, &id);
                }
            }
            Write::CreateEvent { .. } | Write::UpdateEvent { .. } => {
                self.emit(Event::TodayStale);
            }
            Write::DeleteEvent { id } => {
                self.emit(Event::TodayStale);
                if self.forget_unsent(id) {
                    return Queue::Forgotten;
                }
            }
            Write::Preferences { preferences } => {
                return self.fold_preferences(preferences);
            }
        }
        Queue::Yes
    }

    fn delete(&self, collection: Collection, id: &str) -> Queue {
        if self.state.borrow_mut().records.remove(collection, id) {
            self.emit(Event::Removed {
                collection,
                id: id.to_string(),
            });
        }
        if self.forget_unsent(id) {
            Queue::Forgotten
        } else {
            Queue::Yes
        }
    }

    fn page_action(&self, id: &str, action: PageAction, now: &str) {
        let mut moved = Vec::new();
        {
            let mut st = self.state.borrow_mut();
            let pages = &mut st.records.pages;
            let Some(page) = pages.get(id) else { return };
            let parent = page.fields.parent_id.clone();
            let holds = !page.is_note();
            match action {
                // As on the server, what a folder or section held moves up.
                PageAction::Archive { .. } => {
                    if holds {
                        for child in pages.values_mut() {
                            if child.fields.parent_id.as_deref() == Some(id)
                                && child.fields.archived_at.is_none()
                            {
                                child.fields.parent_id = parent.clone();
                                moved.push(child.fields.id.clone());
                            }
                        }
                    }
                    if let Some(page) = pages.get_mut(id) {
                        page.fields.archived_at = Some(now.to_string());
                    }
                }
                PageAction::Restore => {
                    if let Some(page) = pages.get_mut(id) {
                        page.fields.archived_at = None;
                    }
                }
                PageAction::Favorite => {
                    if let Some(page) = pages.get_mut(id) {
                        page.fields.favorite = !page.fields.favorite;
                    }
                }
            }
        }
        for id in moved.into_iter().chain([id.to_string()]) {
            self.emit(Event::Changed {
                collection: Collection::Pages,
                id,
            });
        }
    }

    // A burst of preference changes folds into the write still waiting.
    fn fold_preferences(&self, preferences: &Map<String, Value>) -> Queue {
        let mut st = self.state.borrow_mut();
        if let Some(me) = st.records.me.as_mut() {
            me.account.preferences.extend(preferences.clone());
        }
        let sending = st.sending;
        let waiting = st.outbox.iter_mut().find_map(|q| match &mut q.write {
            Write::Preferences { preferences } if Some(q.seq) != sending => Some(preferences),
            _ => None,
        });
        self.emit(Event::ProfileChanged);
        match waiting {
            Some(waiting) => {
                waiting.extend(preferences.clone());
                Queue::Folded
            }
            None => Queue::Yes,
        }
    }

    fn patch_task(&self, id: &str, f: impl FnOnce(&mut Task)) {
        self.patch(Collection::Tasks, id, |r| &mut r.tasks, f);
    }

    fn patch<R>(
        &self,
        collection: Collection,
        id: &str,
        map: impl FnOnce(&mut Records) -> &mut BTreeMap<String, R>,
        f: impl FnOnce(&mut R),
    ) {
        let found = {
            let mut st = self.state.borrow_mut();
            map(&mut st.records).get_mut(id).map(f)
        };
        if found.is_some() {
            self.emit(Event::Changed {
                collection,
                id: id.to_string(),
            });
        }
    }

    // Keeping -------------------------------------------------------------

    /// Writes the workspace's copy and outbox to the device, with page and
    /// event text sealed when the workspace encrypts them.
    fn save(&self) {
        let pages = self.keys.pages();
        let events = self.keys.events();
        let (account, value) = {
            let st = self.state.borrow();
            let Some(account) = st.account.clone() else {
                return;
            };
            let r = &st.records;
            let saved = Saved {
                me: r.me.clone(),
                tasks: r.tasks.values().cloned().collect(),
                projects: r.projects.values().cloned().collect(),
                pages: r
                    .pages
                    .values()
                    .map(|p| records::save_page(p, &pages))
                    .collect(),
                routines: r.routines.values().cloned().collect(),
                focus_sessions: r.focus_sessions.values().cloned().collect(),
                notifications: r.notifications.values().cloned().collect(),
                outbox: st
                    .outbox
                    .iter()
                    .map(|q| records::save_write(q, &pages, &events))
                    .collect(),
                next_seq: st.next_seq,
                adopted: st
                    .adopted
                    .iter()
                    .map(|(a, b)| (a.clone(), b.clone()))
                    .collect(),
                cursor: st.cursor,
                refreshed_at: st.refreshed_at,
                calendars: st.calendars.clone(),
            };
            (
                account,
                serde_json::to_string(&saved).expect("records serialize"),
            )
        };
        if let Err(StorageError(message)) = self
            .storage
            .borrow_mut()
            .set(&workspace_key(&account), &value)
        {
            self.emit(Event::StorageFailed { message });
        }
    }

    fn emit(&self, event: Event) {
        self.events.borrow_mut().push(event);
    }

    /// Emits the status when it changed since it was last emitted.
    fn report(&self) {
        let status = self.status();
        let mut reported = self.reported.borrow_mut();
        if *reported != status {
            *reported = status.clone();
            drop(reported);
            self.emit(Event::Status(status));
        }
    }
}

enum Queue {
    Yes,
    /// Folded into a write already waiting.
    Folded,
    /// A record made here and dropped before it was sent: nothing to send.
    Forgotten,
    /// A focus session is running; answers its id.
    Running(String),
}

fn task_defaults(id: &str, now: &str) -> Value {
    json!({
        "id": id, "title": "", "notes": "", "status": "inbox", "priority": 0,
        "duration_minutes": null, "due_on": null, "scheduled_at": null, "recurrence": null,
        "board_column": 0, "location": null, "category": null, "record_refs": [],
        "project_id": null, "parent_id": null, "page_id": null, "completed_at": null,
        "paused_at": null, "position": 1_000_000_000, "created_at": now, "updated_at": now,
        "tags": [], "scheduled_end": null,
    })
}

/// The steps a routine write sends, shown until the server answers: kept
/// in the order sent, a known step keeps its learned prediction while its
/// estimate is unchanged, and a new step gets a local id.
fn sent_steps(routine: &mut Routine, input: &RoutineInput) {
    let Some(sent) = &input.steps_attributes else {
        return;
    };
    let steps: Vec<Step> = sent
        .iter()
        .filter(|s| s.destroy != Some(true))
        .enumerate()
        .map(|(position, s)| {
            let was =
                s.id.as_ref()
                    .and_then(|id| routine.steps.iter().find(|k| &k.id == id));
            let estimated = s
                .estimated_seconds
                .or(was.map(|w| w.estimated_seconds))
                .unwrap_or(300);
            Step {
                id: s.id.clone().unwrap_or_else(text::local_id),
                name: s
                    .name
                    .clone()
                    .or_else(|| was.map(|w| w.name.clone()))
                    .unwrap_or_default(),
                icon: match &s.icon {
                    Some(icon) => icon.clone(),
                    None => was.and_then(|w| w.icon.clone()),
                },
                estimated_seconds: estimated,
                optional: s.optional.or(was.map(|w| w.optional)).unwrap_or(false),
                position: position as i64,
                page_id: match &s.page_id {
                    Some(page) => page.clone(),
                    None => was.and_then(|w| w.page_id.clone()),
                },
                predicted_seconds: match was {
                    Some(w) if w.estimated_seconds == estimated => w.predicted_seconds,
                    _ => estimated,
                },
            }
        })
        .collect();
    routine.predicted_seconds = steps.iter().map(|s| s.predicted_seconds).sum();
    routine.steps = steps;
}

fn split_tags(names: &str) -> Vec<String> {
    let mut tags = Vec::new();
    for name in names.split(',') {
        text::push_unique(&mut tags, name.trim());
    }
    tags
}
