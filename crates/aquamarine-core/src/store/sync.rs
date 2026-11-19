//! Talking to the server: sending the outbox, the change feed and full
//! fetches.
use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;
use std::task::Poll;

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::json;

use super::event::{Collection, Event};
use super::platform::{Clock, Encryption, Keys, Method, Request, Response, Storage, Transport};
use super::records::{self, NotePage, Queued, Records};
use super::text::{self, is_local};
use super::write::{EventDraft, PageAction, Write};
use super::{ApiError, Store};
use crate::api::ErrorBody;
use crate::api::calendar::{CalendarEvent, EventInput, EventInputText};
use crate::api::changes::{Change, ChangeRecord, Changes};
use crate::api::extensions::CoreRecord;
use crate::api::focus::FocusSession;
use crate::api::notifications::Notification;
use crate::api::pages::{ListedPage, Page, PageInput, PageInputText};
use crate::api::projects::Project;
use crate::api::routines::Routine;
use crate::api::tasks::{Captured, Task};
use crate::api::workspace::Me;
use crate::sealed::{CollectionKey, EventText, PageText, SealedEvent, SealedPage};

/// The most notes `GET /pages` answers at once; folders and sections all
/// come on every page.
const PAGE_NOTES: usize = 200;
/// The rows `GET .../encryption/pages/records` answers at once.
const CORE_ROWS: usize = 500;

pub(crate) const PAGE_LOCKED: &str =
    "This page is end-to-end encrypted and this device has no key for it.";
pub(super) const EVENT_LOCKED: &str =
    "This event is end-to-end encrypted and this device has no key for it.";
const PUBLISHED: &str = "Not moved to trash: this page was published from another device.";

pub(super) enum Failure {
    Unreachable,
    /// A 401; the device is already signed out.
    Unauthorized,
    /// The collection is encrypted: the server refused plain text, or this
    /// device has no key to seal with.
    Locked(String),
    Refused {
        status: u16,
        message: String,
    },
    /// The workspace or session changed while the request was out.
    Stale,
}

impl Failure {
    pub(super) fn into_error(self) -> ApiError {
        let (status, message) = match self {
            Failure::Unreachable | Failure::Stale => {
                (0, "The server could not be reached.".to_string())
            }
            Failure::Unauthorized => (401, "This device was signed out.".to_string()),
            Failure::Locked(message) => (403, message),
            Failure::Refused { status, message } => (status, message),
        };
        ApiError { status, message }
    }
}

/// A 4xx answer other than 401.
pub(super) fn refusal(status: u16, body: &str) -> Failure {
    let body: Option<ErrorBody> = serde_json::from_str(body).ok();
    let locked = body.as_ref().and_then(|b| b.locked) == Some(true);
    let message = body
        .map(|b| b.error)
        .unwrap_or_else(|| format!("The server answered {status}."));
    if status == 403 && locked {
        Failure::Locked(message)
    } else {
        Failure::Refused { status, message }
    }
}

pub(super) fn parse<R: DeserializeOwned>(body: &str) -> Result<R, Failure> {
    serde_json::from_str(body).map_err(|e| Failure::Refused {
        status: 200,
        message: format!("The server's answer could not be read: {e}"),
    })
}

fn to_json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("API requests serialize")
}

/// Runs the futures together and answers their outputs in order.
async fn join_all<F: Future>(futures: Vec<F>) -> Vec<F::Output> {
    let mut futures: Vec<Pin<Box<F>>> = futures.into_iter().map(Box::pin).collect();
    let mut outputs: Vec<Option<F::Output>> = futures.iter().map(|_| None).collect();
    std::future::poll_fn(|cx| {
        let mut pending = false;
        for (future, output) in futures.iter_mut().zip(outputs.iter_mut()) {
            if output.is_none() {
                match future.as_mut().poll(cx) {
                    Poll::Ready(value) => *output = Some(value),
                    Poll::Pending => pending = true,
                }
            }
        }
        if pending {
            Poll::Pending
        } else {
            Poll::Ready(outputs.iter_mut().filter_map(Option::take).collect())
        }
    })
    .await
}

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    // Requests ---------------------------------------------------------------

    pub(super) async fn call(
        &self,
        method: Method,
        path: String,
        body: Option<String>,
    ) -> Result<String, Failure> {
        let response = self.exchange(method, path, body).await?;
        match response.status {
            200..=299 => Ok(response.body),
            status => Err(refusal(status, &response.body)),
        }
    }

    /// Sends one request. Answers the server's response when it is 2xx or
    /// a 4xx other than 401.
    pub(super) async fn exchange(
        &self,
        method: Method,
        path: String,
        body: Option<String>,
    ) -> Result<Response, Failure> {
        let (token, account) = {
            let st = self.state.borrow();
            (st.token.clone(), st.account.clone())
        };
        let Some(token) = token else {
            return Err(Failure::Unauthorized);
        };
        let generation = self.generation.get();
        let request = Request {
            method,
            path,
            body,
            token,
            account,
        };
        let Ok(response) = self.transport.send(request).await else {
            return Err(Failure::Unreachable);
        };
        if self.stale(generation) {
            return Err(Failure::Stale);
        }
        match response.status {
            401 => {
                self.signed_out_by_server();
                Err(Failure::Unauthorized)
            }
            0 | 500.. => Err(Failure::Unreachable),
            _ => Ok(response),
        }
    }

    async fn get<R: DeserializeOwned>(&self, path: String) -> Result<R, Failure> {
        parse(&self.call(Method::Get, path, None).await?)
    }

    async fn send_json<R: DeserializeOwned>(
        &self,
        method: Method,
        path: String,
        body: Option<&dyn erased::Json>,
    ) -> Result<R, Failure> {
        let body = body.map(erased::Json::json);
        parse(&self.call(method, path, body).await?)
    }

    fn fresh(&self, generation: u64) -> Result<(), Failure> {
        if self.stale(generation) {
            Err(Failure::Stale)
        } else {
            Ok(())
        }
    }

    fn page_key(&self) -> Option<Rc<CollectionKey<PageText>>> {
        match self.keys.pages() {
            Encryption::Sealed(key) => key,
            Encryption::Plain => None,
        }
    }

    fn has_workspace(&self) -> bool {
        let st = self.state.borrow();
        st.token.is_some() && st.account.is_some()
    }

    fn note(&self, failure: Failure) {
        if let Failure::Unreachable = failure {
            self.state.borrow_mut().offline = true;
        }
    }

    // The outbox -------------------------------------------------------------

    /// Sends the waiting writes one at a time, oldest first. Stops, keeping
    /// the write, when the server cannot be reached; drops and reverts one
    /// it refused, and goes on.
    pub async fn flush(&self) {
        let generation = self.generation.get();
        if self.flushing.get() == Some(generation) {
            return;
        }
        self.flushing.set(Some(generation));
        self.run_flush(generation).await;
        if self.flushing.get() == Some(generation) {
            self.flushing.set(None);
        }
        if !self.stale(generation) {
            self.report();
        }
    }

    async fn run_flush(&self, generation: u64) {
        loop {
            let queued = {
                let mut st = self.state.borrow_mut();
                let Some(first) = st.outbox.first_mut() else {
                    st.waiting_for_key = false;
                    return;
                };
                // Text kept sealed waits for the key that opens it.
                if !records::unlock_write(
                    first,
                    |v| self.keys.pages_at(v),
                    |v| self.keys.events_at(v),
                ) {
                    st.waiting_for_key = true;
                    return;
                }
                let queued = first.clone();
                st.sending = Some(queued.seq);
                queued
            };
            let result = self.send(&queued, generation).await;
            if self.stale(generation) {
                return;
            }
            self.state.borrow_mut().sending = None;
            match result {
                Ok(()) => {
                    let mut st = self.state.borrow_mut();
                    st.outbox.retain(|q| q.seq != queued.seq);
                    st.resealed.remove(&queued.seq);
                    st.offline = false;
                    st.waiting_for_key = false;
                }
                Err(Failure::Stale) | Err(Failure::Unauthorized) => return,
                Err(Failure::Unreachable) => {
                    self.state.borrow_mut().offline = true;
                    return;
                }
                Err(Failure::Locked(_)) => {
                    // Another device may have turned encryption on or
                    // rotated the key since this one looked: read the keys
                    // again once. Without a key the write waits; the text
                    // in it is never dropped.
                    if self.state.borrow_mut().resealed.insert(queued.seq) {
                        self.keys.reload().await;
                        if self.stale(generation) {
                            return;
                        }
                        self.unlock();
                        continue;
                    }
                    self.state.borrow_mut().waiting_for_key = true;
                    return;
                }
                Err(failure) => {
                    let message = match (&failure, &queued.write) {
                        (
                            Failure::Refused { status: 409, .. },
                            Write::Page {
                                action: PageAction::Archive { .. },
                                ..
                            },
                        ) => PUBLISHED.to_string(),
                        _ => failure.into_error().message,
                    };
                    {
                        let mut st = self.state.borrow_mut();
                        st.outbox.retain(|q| q.seq != queued.seq);
                        st.resealed.remove(&queued.seq);
                    }
                    self.emit(Event::Refused { message });
                    self.revert(&queued.write, generation).await;
                    if self.stale(generation) {
                        return;
                    }
                }
            }
            self.save();
            self.report();
        }
    }

    async fn send(&self, queued: &Queued, g: u64) -> Result<(), Failure> {
        use Method::{Delete, Patch, Post};
        let json = |value: &dyn erased::Json| Some(value.json());
        match &queued.write {
            Write::CreateTask { id, input } => {
                let task: Task = self.send_json(Post, "/tasks".into(), Some(input)).await?;
                self.adopt(id, &task.id);
                self.accept_task(task);
            }
            Write::UpdateTask { id, input } => {
                let task: Task = self
                    .send_json(Patch, format!("/tasks/{id}"), Some(input))
                    .await?;
                self.accept_task(task);
            }
            Write::Task { id, action } => {
                let path = format!("/tasks/{id}/{}", action.path());
                let task: Task = self.send_json(Post, path, None).await?;
                self.accept_task(task);
            }
            Write::DeleteTask { id } => {
                self.call(Delete, format!("/tasks/{id}"), None).await?;
            }
            Write::ReorderTasks { ids } => {
                let body = json(&json!({ "ids": ids }));
                self.call(Post, "/tasks/reorder".into(), body).await?;
                for (position, id) in ids.iter().enumerate() {
                    if let Some(task) = self.state.borrow_mut().records.tasks.get_mut(id) {
                        task.position = position as i64;
                    }
                }
            }
            Write::Capture { id, text } => {
                let body = json!({ "text": text, "source": "api" });
                let captured: Captured = self
                    .send_json(Post, "/captures".into(), Some(&body))
                    .await?;
                // One line may become several tasks; the local one stands in
                // for the first.
                match captured.tasks.first() {
                    Some(first) => self.adopt(id, &first.id),
                    None => self.remove(Collection::Tasks, id),
                }
                for task in captured.tasks {
                    self.accept_task(task);
                }
            }
            Write::CreatePage {
                id,
                page_kind,
                parent_id,
                title,
                body,
            } => {
                let page = self
                    .post_page(page_kind, parent_id.clone(), title, body)
                    .await?;
                self.adopt(id, &page.fields.id);
                self.accept_page(page, Some(body));
            }
            Write::UpdatePage { id, edit } => {
                let key = self.page_key();
                let sealed = !matches!(self.keys.pages(), Encryption::Plain);
                let whole = edit.title.is_some() && edit.body.is_some();
                let text_change = edit.title.is_some() || edit.body.is_some();
                let check = edit.body.is_some() && edit.base.is_some();
                let current = if check || (sealed && text_change && !whole) {
                    let page: Page = self.get(format!("/pages/{id}")).await?;
                    Some(NotePage::from_page(page, key.as_deref()))
                } else {
                    None
                };
                if let (Some(body), Some(base), Some(current)) = (&edit.body, &edit.base, &current)
                {
                    let Some(server) = current.body() else {
                        return Err(Failure::Locked(PAGE_LOCKED.into()));
                    };
                    if server != base && server != body {
                        self.keep_conflict_copy(queued.seq, id, current, g).await?;
                    }
                }
                let title = edit
                    .title
                    .clone()
                    .or_else(|| sealed.then(|| current.as_ref()?.title().map(str::to_string))?);
                let body = edit
                    .body
                    .clone()
                    .or_else(|| sealed.then(|| current.as_ref()?.body().map(str::to_string))?);
                let tags = self.page(id).map(|p| p.fields.tags).unwrap_or_default();
                let (text, derived_tags) = if text_change {
                    self.page_text(Some(id), title, body, tags)?
                } else {
                    (PageInputText::Unchanged, None)
                };
                let input = PageInput {
                    icon: edit.icon.clone(),
                    parent_id: edit.parent_id.clone(),
                    tag_names: derived_tags.or_else(|| edit.tag_names.clone()),
                    text,
                    ..PageInput::default()
                };
                let page: Page = self
                    .send_json(Patch, format!("/pages/{id}"), Some(&input))
                    .await?;
                self.accept_page(page, edit.body.as_deref());
            }
            Write::Page { id, action } => {
                let (path, body) = match action {
                    PageAction::Archive { confirm_takedown } => (
                        "archive",
                        confirm_takedown.then(|| json!({ "confirm_takedown": true })),
                    ),
                    PageAction::Restore => ("restore", None),
                    PageAction::Favorite => ("favorite", None),
                };
                let body = body.as_ref().map(|b| b as &dyn erased::Json);
                let page: Page = self
                    .send_json(Post, format!("/pages/{id}/{path}"), body)
                    .await?;
                self.accept_page(page, None);
            }
            Write::CreateProject { id, input } => {
                let project: Project = self
                    .send_json(Post, "/projects".into(), Some(input))
                    .await?;
                self.adopt(id, &project.id);
                self.accept(Collection::Projects, project.id.clone(), project, |r| {
                    &mut r.projects
                });
            }
            Write::UpdateProject { id, input } => {
                let project: Project = self
                    .send_json(Patch, format!("/projects/{id}"), Some(input))
                    .await?;
                self.accept(Collection::Projects, project.id.clone(), project, |r| {
                    &mut r.projects
                });
            }
            Write::Project { id, action } => {
                let path = format!("/projects/{id}/{}", action.path());
                let project: Project = self.send_json(Post, path, None).await?;
                self.accept(Collection::Projects, project.id.clone(), project, |r| {
                    &mut r.projects
                });
            }
            Write::DeleteProject { id } => {
                self.call(Delete, format!("/projects/{id}"), None).await?;
            }
            Write::ReorderProjects { ids } => {
                let body = json(&json!({ "ids": ids }));
                self.call(Post, "/projects/reorder".into(), body).await?;
                // A create sent before this answered with the server's
                // position; the order sent is the one that holds.
                for (position, id) in ids.iter().enumerate() {
                    if let Some(project) = self.state.borrow_mut().records.projects.get_mut(id) {
                        project.position = position as i64;
                    }
                }
            }
            Write::CreateRoutine { id, input } => {
                let routine: Routine = self
                    .send_json(Post, "/routines".into(), Some(input))
                    .await?;
                self.adopt(id, &routine.id);
                self.accept(Collection::Routines, routine.id.clone(), routine, |r| {
                    &mut r.routines
                });
            }
            Write::UpdateRoutine { id, input } => {
                let routine: Routine = self
                    .send_json(Patch, format!("/routines/{id}"), Some(input))
                    .await?;
                self.accept(Collection::Routines, routine.id.clone(), routine, |r| {
                    &mut r.routines
                });
            }
            Write::Routine { id, action } => {
                let path = format!("/routines/{id}/{}", action.path());
                let routine: Routine = self.send_json(Post, path, None).await?;
                self.accept(Collection::Routines, routine.id.clone(), routine, |r| {
                    &mut r.routines
                });
            }
            Write::DeleteRoutine { id } => {
                self.call(Delete, format!("/routines/{id}"), None).await?;
            }
            Write::StartFocus { id, input } => {
                let session: FocusSession = self
                    .send_json(Post, "/focus_sessions".into(), Some(input))
                    .await?;
                self.adopt(id, &session.id);
                self.accept_focus(session);
            }
            Write::UpdateFocus { id, input } => {
                let session: FocusSession = self
                    .send_json(Patch, format!("/focus_sessions/{id}"), Some(input))
                    .await?;
                self.accept_focus(session);
            }
            Write::FinishFocus { id, input } => {
                let path = format!("/focus_sessions/{id}/finish");
                let session: FocusSession = self.send_json(Post, path, Some(input)).await?;
                self.accept_focus(session);
            }
            Write::MarkNotification { id, read } => {
                let body = json!({ "read": read });
                let notification: Notification = self
                    .send_json(Patch, format!("/notifications/{id}"), Some(&body))
                    .await?;
                self.accept(
                    Collection::Notifications,
                    notification.id.clone(),
                    notification,
                    |r| &mut r.notifications,
                );
            }
            Write::ReadAllNotifications => {
                let all: Vec<Notification> = self
                    .send_json(Post, "/notifications/read_all".into(), None)
                    .await?;
                self.replace(by_id(all, |n| &n.id), |r| &mut r.notifications);
            }
            Write::CreateEvent { id, draft } => {
                let input = self.event_input(id, true, draft, false)?;
                let event: CalendarEvent = self
                    .send_json(Post, "/calendar_events".into(), Some(&input))
                    .await?;
                self.adopt(id, &event.fields.id);
                self.emit(Event::TodayStale);
            }
            Write::UpdateEvent {
                id,
                draft,
                external,
            } => {
                let input = self.event_input(id, false, draft, *external)?;
                let _: CalendarEvent = self
                    .send_json(Patch, format!("/calendar_events/{id}"), Some(&input))
                    .await?;
                self.emit(Event::TodayStale);
            }
            Write::DeleteEvent { id } => {
                self.call(Delete, format!("/calendar_events/{id}"), None)
                    .await?;
                self.emit(Event::TodayStale);
            }
            Write::Preferences { preferences } => {
                let body = json!({ "preferences": preferences });
                let me: Me = self.send_json(Patch, "/me".into(), Some(&body)).await?;
                self.take_me(me);
            }
        }
        Ok(())
    }

    /// The text of a page write: plain, or title and body sealed together
    /// with what the server would have read from the body sent beside it.
    /// `id` is `None` for a create, which picks the page's id here.
    fn page_text(
        &self,
        id: Option<&str>,
        title: Option<String>,
        body: Option<String>,
        tags: Vec<String>,
    ) -> Result<(PageInputText, Option<String>), Failure> {
        let key = match self.keys.pages() {
            Encryption::Plain => return Ok((PageInputText::Plain { title, body }, None)),
            Encryption::Sealed(None) => return Err(Failure::Locked(PAGE_LOCKED.into())),
            Encryption::Sealed(Some(key)) => key,
        };
        let Some(body) = body else {
            return Err(Failure::Locked(PAGE_LOCKED.into()));
        };
        let record_id = id.map_or_else(text::uuid, str::to_string);
        let derived = text::derived(&body);
        let mut tag_names = tags;
        for tag in &derived.tags {
            text::push_unique(&mut tag_names, tag);
        }
        let text = PageText {
            title: Some(title.unwrap_or_default()),
            body,
        };
        let sealed = SealedPage::seal(&key, &record_id, &text)
            .map_err(|_| Failure::Locked(PAGE_LOCKED.into()))?;
        let text = PageInputText::Sealed {
            id: id.is_none().then_some(record_id),
            sealed,
            category: Some(derived.category),
            date: Some(derived.date),
        };
        Ok((text, Some(tag_names.join(","))))
    }

    async fn post_page(
        &self,
        kind: &str,
        parent_id: Option<String>,
        title: &str,
        body: &str,
    ) -> Result<Page, Failure> {
        let (text, tag_names) =
            self.page_text(None, Some(title.into()), Some(body.into()), Vec::new())?;
        let input = PageInput {
            kind: Some(kind.into()),
            parent_id: parent_id.map(Some),
            tag_names,
            text,
            ..PageInput::default()
        };
        self.send_json(Method::Post, "/pages".into(), Some(&input))
            .await
    }

    /// The server's body of a page differs from both the one this edit
    /// started from and the one it sends: it is kept as a new note at the
    /// top level, and the edit is based on it from now on, so sending
    /// again makes no second copy.
    async fn keep_conflict_copy(
        &self,
        seq: u64,
        id: &str,
        current: &NotePage,
        g: u64,
    ) -> Result<(), Failure> {
        let server = current.body().unwrap_or_default().to_string();
        let title = format!("{} (conflict copy)", current.title().unwrap_or_default());
        let copy = self.post_page("page", None, &title, &server).await?;
        self.fresh(g)?;
        let copy = NotePage::from_page(copy, self.page_key().as_deref());
        let copy_id = copy.fields.id.clone();
        {
            let mut st = self.state.borrow_mut();
            st.records.pages.insert(copy_id.clone(), copy);
            for q in st.outbox.iter_mut().filter(|q| q.seq == seq) {
                if let Write::UpdatePage { edit, .. } = &mut q.write {
                    edit.base = Some(server.clone());
                }
            }
        }
        self.save();
        self.emit(Event::Changed {
            collection: Collection::Pages,
            id: copy_id.clone(),
        });
        self.emit(Event::ConflictCopy {
            page_id: id.to_string(),
            copy_id,
            title,
        });
        Ok(())
    }

    fn event_input(
        &self,
        id: &str,
        create: bool,
        draft: &EventDraft,
        external: bool,
    ) -> Result<EventInput, Failure> {
        let mut input = draft.input.clone();
        input.text = match &draft.text {
            None => EventInputText::Unchanged,
            Some(text) => match self.keys.events() {
                Encryption::Sealed(_) if !external => {
                    let Encryption::Sealed(Some(key)) = self.keys.events() else {
                        return Err(Failure::Locked(EVENT_LOCKED.into()));
                    };
                    let record_id = if create { text::uuid() } else { id.to_string() };
                    let fields = EventText {
                        title: text.title.clone(),
                        location: text.location.clone().unwrap_or_default(),
                        meeting_url: text.meeting_url.clone().unwrap_or_default(),
                        description: text.description.clone().unwrap_or_default(),
                        record_refs: Some(text.record_refs.clone()),
                    };
                    let sealed = SealedEvent::seal(&key, &record_id, &fields)
                        .map_err(|_| Failure::Locked(EVENT_LOCKED.into()))?;
                    EventInputText::Sealed {
                        id: create.then_some(record_id),
                        sealed,
                    }
                }
                _ => EventInputText::Plain {
                    title: Some(text.title.clone()),
                    location: Some(text.location.clone()),
                    meeting_url: Some(text.meeting_url.clone()),
                    description: Some(text.description.clone()),
                    record_refs: Some(text.record_refs.clone()),
                },
            },
        };
        Ok(input)
    }

    // The server refused the write: the record goes back to the server's
    // version, and one the server never had disappears.
    async fn revert(&self, write: &Write, g: u64) {
        let collection = write.collection();
        if let Some(id) = write.target().filter(|id| is_local(id)) {
            // Writes waiting for it would only be refused in turn.
            self.state
                .borrow_mut()
                .outbox
                .retain(|q| q.write.target() != Some(id));
            if let Some(collection) = collection {
                self.remove(collection, id);
            }
            return;
        }
        let target = write.target().map(str::to_string);
        let result = match (collection, target.as_deref()) {
            (Some(Collection::Tasks), Some(id)) => self
                .get::<Task>(format!("/tasks/{id}"))
                .await
                .map(|task| self.accept_task(task)),
            (Some(Collection::Tasks), None) => self
                .get::<Vec<Task>>("/tasks".into())
                .await
                .map(|all| self.replace(by_id(all, |t| &t.id), |r| &mut r.tasks)),
            (Some(Collection::Pages), Some(id)) => self
                .get::<Page>(format!("/pages/{id}"))
                .await
                .map(|page| self.accept_page(page, None)),
            (Some(Collection::Projects), Some(id)) => self
                .get::<Project>(format!("/projects/{id}"))
                .await
                .map(|p| self.accept(Collection::Projects, p.id.clone(), p, |r| &mut r.projects)),
            (Some(Collection::Projects), None) => self
                .get::<Vec<Project>>("/projects?archived=1".into())
                .await
                .map(|all| self.replace(by_id(all, |p| &p.id), |r| &mut r.projects)),
            (Some(Collection::Routines), Some(id)) => self
                .get::<Routine>(format!("/routines/{id}"))
                .await
                .map(|r| self.accept(Collection::Routines, r.id.clone(), r, |r| &mut r.routines)),
            (Some(Collection::FocusSessions), Some(id)) => self
                .get::<FocusSession>(format!("/focus_sessions/{id}"))
                .await
                .map(|s| self.accept_focus(s)),
            (Some(Collection::Notifications), _) => self
                .get::<Vec<Notification>>("/notifications".into())
                .await
                .map(|all| self.replace(by_id(all, |n| &n.id), |r| &mut r.notifications)),
            (None, _) if matches!(write, Write::Preferences { .. }) => self
                .get::<Me>("/me".into())
                .await
                .map(|me| self.take_me(me)),
            _ => {
                self.emit(Event::TodayStale);
                Ok(())
            }
        };
        if self.stale(g) {
            return;
        }
        // A record deleted on the server answers 404 and disappears here.
        if let (Err(Failure::Refused { status: 404, .. }), Some(c), Some(id)) =
            (result, collection, target)
        {
            self.remove(c, &id);
        }
    }

    // Taking the server's answers ---------------------------------------------

    /// A record made here got its server id: the copy and the waiting
    /// writes move over to it.
    fn adopt(&self, local: &str, id: &str) {
        if local == id {
            return;
        }
        let found = {
            let mut st = self.state.borrow_mut();
            st.adopted.insert(local.to_string(), id.to_string());
            for q in st.outbox.iter_mut() {
                q.write.adopt(local, id);
            }
            st.records.rename(local, id)
        };
        if let Some(collection) = found {
            self.emit(Event::Adopted {
                collection,
                local_id: local.to_string(),
                id: id.to_string(),
            });
        }
    }

    /// The server's version of a record, unless a later write to it is
    /// still waiting: its local version stays until that write's answer.
    fn accept<R>(
        &self,
        collection: Collection,
        id: String,
        record: R,
        map: impl FnOnce(&mut Records) -> &mut BTreeMap<String, R>,
    ) {
        {
            let mut st = self.state.borrow_mut();
            if st.waiting_after(&id) {
                return;
            }
            map(&mut st.records).insert(id.clone(), record);
        }
        self.emit(Event::Changed { collection, id });
    }

    fn accept_task(&self, task: Task) {
        // Subtasks are not kept here; their parent's editor loads them.
        if task.parent_id.is_none() {
            self.accept(Collection::Tasks, task.id.clone(), task, |r| &mut r.tasks);
        }
    }

    fn accept_focus(&self, session: FocusSession) {
        let id = session.id.clone();
        self.accept(Collection::FocusSessions, id, session, |r| {
            &mut r.focus_sessions
        });
    }

    /// `sent_body`: the body this write put on the page. Edits queued
    /// behind it were made on top of it, so it is their base now.
    fn accept_page(&self, page: Page, sent_body: Option<&str>) {
        let page = NotePage::from_page(page, self.page_key().as_deref());
        let id = page.fields.id.clone();
        if let Some(body) = sent_body {
            let mut st = self.state.borrow_mut();
            let sending = st.sending;
            for q in st.outbox.iter_mut().filter(|q| Some(q.seq) != sending) {
                if let Write::UpdatePage { id: target, edit } = &mut q.write
                    && *target == id
                    && edit.base.is_some()
                {
                    edit.base = Some(body.to_string());
                }
            }
        }
        self.accept(Collection::Pages, id, page, |r| &mut r.pages);
    }

    fn remove(&self, collection: Collection, id: &str) {
        if self.state.borrow_mut().records.remove(collection, id) {
            self.emit(Event::Removed {
                collection,
                id: id.to_string(),
            });
        }
    }

    fn replace<R>(
        &self,
        rows: Vec<(String, R)>,
        map: impl FnOnce(&mut Records) -> &mut BTreeMap<String, R>,
    ) {
        self.swap_in(rows, map);
        self.emit(Event::Reloaded);
    }

    /// Replaces a collection with the server's list, keeping the records
    /// that writes still wait for.
    fn swap_in<R>(
        &self,
        rows: Vec<(String, R)>,
        map: impl FnOnce(&mut Records) -> &mut BTreeMap<String, R>,
    ) {
        let mut st = self.state.borrow_mut();
        let waiting: BTreeSet<String> = st
            .outbox
            .iter()
            .filter_map(|q| q.write.target().map(str::to_string))
            .collect();
        let records = map(&mut st.records);
        let mut kept: BTreeMap<String, R> = std::mem::take(records)
            .into_iter()
            .filter(|(id, _)| waiting.contains(id))
            .collect();
        records.extend(rows);
        records.append(&mut kept);
    }

    /// The server's `me`, with the preference writes still waiting laid
    /// over it so a change not sent yet does not flick back.
    fn take_me(&self, mut me: Me) {
        {
            let mut st = self.state.borrow_mut();
            for q in &st.outbox {
                if let Write::Preferences { preferences } = &q.write {
                    me.account.preferences.extend(preferences.clone());
                }
            }
            st.records.me = Some(me);
        }
        self.emit(Event::ProfileChanged);
    }

    // Fetching ----------------------------------------------------------------

    /// On start: within [`REFRESH_AFTER_MS`](super::REFRESH_AFTER_MS) of
    /// the last full fetch, resumes from the change feed; otherwise fetches
    /// everything.
    pub async fn start(&self) {
        let now = self.clock.now_ms();
        let resume = {
            let st = self.state.borrow();
            st.records.me.is_some()
                && st.cursor > 0
                && st
                    .refreshed_at
                    .is_some_and(|at| now - at < super::REFRESH_AFTER_MS)
        };
        if resume {
            self.pull(true).await;
        } else {
            self.refresh().await;
        }
    }

    /// Sends the outbox, then reads the change feed from the cursor.
    pub async fn sync(&self) {
        self.pull(false).await;
    }

    /// Sends the outbox, then fetches every record again. Asked for during
    /// a sync, it runs once that sync ends.
    pub async fn refresh(&self) {
        let g = self.generation.get();
        if self.syncing.get() == Some(g) {
            self.state.borrow_mut().refresh_again = true;
            return;
        }
        self.run_refresh(g).await;
        self.refresh_if_asked(g).await;
    }

    async fn refresh_if_asked(&self, g: u64) {
        while !self.stale(g) && std::mem::take(&mut self.state.borrow_mut().refresh_again) {
            self.run_refresh(g).await;
        }
    }

    async fn run_refresh(&self, g: u64) {
        if !self.has_workspace() {
            return;
        }
        self.syncing.set(Some(g));
        self.report();
        let result = self.fetch_all(g).await;
        if self.stale(g) {
            return;
        }
        self.syncing.set(None);
        if let Err(failure) = result {
            self.note(failure);
        }
        self.report();
    }

    async fn pull(&self, resume: bool) {
        let g = self.generation.get();
        if self.syncing.get() == Some(g) || !self.has_workspace() {
            return;
        }
        self.syncing.set(Some(g));
        self.report();
        let result = self.read_feed(g, resume).await;
        if self.stale(g) {
            return;
        }
        self.syncing.set(None);
        if let Err(failure) = result {
            self.note(failure);
        }
        self.report();
        self.refresh_if_asked(g).await;
    }

    async fn fetch_all(&self, g: u64) -> Result<(), Failure> {
        self.flush().await;
        self.fresh(g)?;
        let paths = [
            "/me",
            "/tasks",
            "/projects?archived=1",
            "/routines?archived=1",
            "/focus_sessions",
            "/notifications",
        ];
        let calls = paths
            .iter()
            .map(|path| self.call(Method::Get, path.to_string(), None))
            .collect();
        let mut answers = join_all(calls).await.into_iter();
        self.fresh(g)?;
        let mut next = || answers.next().unwrap_or(Err(Failure::Stale));
        let me: Me = parse(&next()?)?;
        let tasks: Vec<Task> = parse(&next()?)?;
        let projects: Vec<Project> = parse(&next()?)?;
        let routines: Vec<Routine> = parse(&next()?)?;
        let focus: Vec<FocusSession> = parse(&next()?)?;
        let notifications: Vec<Notification> = parse(&next()?)?;
        let pages = self.all_pages(g).await?;

        let tasks = tasks
            .into_iter()
            .filter(|t| t.parent_id.is_none())
            .collect();
        self.swap_in(by_id(tasks, |t| &t.id), |r| &mut r.tasks);
        self.swap_in(by_id(projects, |p| &p.id), |r| &mut r.projects);
        self.swap_in(by_id(routines, |r| &r.id), |r| &mut r.routines);
        self.swap_in(by_id(focus, |s| &s.id), |r| &mut r.focus_sessions);
        self.swap_in(by_id(notifications, |n| &n.id), |r| &mut r.notifications);
        let pages = {
            let st = self.state.borrow();
            pages
                .into_iter()
                .map(|row| {
                    let known = st.records.pages.get(&row.fields.id);
                    (row.fields.id.clone(), NotePage::from_listed(row, known))
                })
                .collect()
        };
        self.replace(pages, |r| &mut r.pages);
        let now = self.clock.now_ms();
        {
            let mut st = self.state.borrow_mut();
            st.cursor = me.cursor;
            st.refreshed_at = Some(now);
            st.offline = false;
            st.synced_at = Some(now);
        }
        self.take_me(me);
        self.emit(Event::TodayStale);
        self.save();
        // Best effort: pages also open one at a time.
        self.open_sealed_pages(g).await;
        Ok(())
    }

    /// Every page, folder and section, archived ones too. The server answers
    /// at most [`PAGE_NOTES`] notes at a time.
    async fn all_pages(&self, g: u64) -> Result<Vec<ListedPage>, Failure> {
        let mut rows = Vec::new();
        let mut seen = BTreeSet::new();
        let mut notes = 0;
        loop {
            let path = match notes {
                0 => "/pages?archived=1".to_string(),
                n => format!("/pages?archived=1&offset={n}"),
            };
            let page: Vec<ListedPage> = self.get(path).await?;
            self.fresh(g)?;
            let answered = page
                .iter()
                .filter(|r| records::is_note(&r.fields.kind))
                .count();
            let mut new_notes = 0;
            for row in page {
                if seen.insert(row.fields.id.clone()) {
                    new_notes += usize::from(records::is_note(&row.fields.kind));
                    rows.push(row);
                }
            }
            notes += new_notes;
            // A server that does not page answers the same notes again.
            if answered < PAGE_NOTES || new_notes == 0 {
                return Ok(rows);
            }
        }
    }

    /// Opens every sealed page's title and body on this device, so search
    /// and the workspace folder have them: the page list leaves them out.
    async fn open_sealed_pages(&self, g: u64) {
        let Encryption::Sealed(Some(key)) = self.keys.pages() else {
            return;
        };
        let mut offset = 0;
        let mut opened = Vec::new();
        loop {
            let path = match offset {
                0 => "/extensions/aquamarine/encryption/pages/records".to_string(),
                n => format!("/extensions/aquamarine/encryption/pages/records?offset={n}"),
            };
            let Ok(rows) = self.get::<Vec<CoreRecord<PageText>>>(path).await else {
                break;
            };
            if self.stale(g) {
                return;
            }
            let count = rows.len();
            {
                let mut st = self.state.borrow_mut();
                for row in rows {
                    let id = row.id.clone();
                    if st.waiting(&id) {
                        continue;
                    }
                    let Some(page) = st.records.pages.get_mut(&id) else {
                        continue;
                    };
                    // An edit saved while the rows were loading is newer.
                    if page.fields.updated_at > row.updated_at {
                        continue;
                    }
                    if page.open_core(row, &key) {
                        opened.push(id);
                    }
                }
            }
            if count < CORE_ROWS {
                break;
            }
            offset += count;
        }
        if opened.is_empty() {
            return;
        }
        self.save();
        for id in opened {
            self.emit(Event::Changed {
                collection: Collection::Pages,
                id,
            });
        }
    }

    async fn read_feed(&self, g: u64, resume: bool) -> Result<(), Failure> {
        self.flush().await;
        self.fresh(g)?;
        let mut profile = resume;
        let mut today = resume;
        loop {
            let cursor = self.state.borrow().cursor;
            let feed: Changes = self.get(format!("/changes?since={cursor}")).await?;
            self.fresh(g)?;
            for change in feed.changes {
                let (p, t) = self.apply_change(change);
                profile |= p;
                today |= t;
            }
            self.state.borrow_mut().cursor = feed.cursor;
            if !feed.more {
                break;
            }
        }
        if profile {
            let me: Me = self.get("/me".into()).await?;
            self.fresh(g)?;
            self.take_me(me);
        }
        if today {
            self.emit(Event::TodayStale);
        }
        let now = self.clock.now_ms();
        {
            let mut st = self.state.borrow_mut();
            st.offline = false;
            st.synced_at = Some(now);
        }
        self.save();
        Ok(())
    }

    /// Answers whether /me and Today should be read again.
    fn apply_change(&self, change: Change) -> (bool, bool) {
        let id = change.record_id;
        let gone = change.action == "deleted";
        match change.record {
            ChangeRecord::Account | ChangeRecord::Tag(_) => return (true, false),
            ChangeRecord::ExtensionRecord(_) => {
                self.emit(Event::ExtensionRecordsChanged);
                return (false, false);
            }
            ChangeRecord::CalendarEvent(_) | ChangeRecord::RoutineRun(_) => return (false, true),
            ChangeRecord::RoutineStep(_) | ChangeRecord::Other { .. } => return (false, false),
            _ if self.state.borrow().waiting(&id) => return (false, false),
            ChangeRecord::Task(task) => match task.filter(|_| !gone) {
                // Subtasks are not kept here; Today is read again instead.
                Some(task) if task.parent_id.is_none() => {
                    self.put(Collection::Tasks, id, task, |r| &mut r.tasks)
                }
                _ => self.remove(Collection::Tasks, &id),
            },
            ChangeRecord::Page(page) => match page.filter(|_| !gone) {
                Some(page) => {
                    let page = NotePage::from_page(page, self.page_key().as_deref());
                    self.put(Collection::Pages, id, page, |r| &mut r.pages);
                }
                None => self.remove(Collection::Pages, &id),
            },
            ChangeRecord::Project(project) => match project.filter(|_| !gone) {
                Some(project) => self.put(Collection::Projects, id, project, |r| &mut r.projects),
                None => self.remove(Collection::Projects, &id),
            },
            ChangeRecord::Routine(routine) => match routine.filter(|_| !gone) {
                Some(routine) => self.put(Collection::Routines, id, routine, |r| &mut r.routines),
                None => self.remove(Collection::Routines, &id),
            },
            ChangeRecord::FocusSession(session) => {
                match session.filter(|_| !gone) {
                    Some(s) => {
                        self.put(Collection::FocusSessions, id, s, |r| &mut r.focus_sessions)
                    }
                    None => self.remove(Collection::FocusSessions, &id),
                }
                return (false, false);
            }
            ChangeRecord::Notification(notification) => {
                match notification.filter(|_| !gone) {
                    Some(n) => self.put(Collection::Notifications, id, n, |r| &mut r.notifications),
                    None => self.remove(Collection::Notifications, &id),
                }
                return (false, false);
            }
        }
        (false, true)
    }

    pub(super) fn put<R>(
        &self,
        collection: Collection,
        id: String,
        record: R,
        map: impl FnOnce(&mut Records) -> &mut BTreeMap<String, R>,
    ) {
        map(&mut self.state.borrow_mut().records).insert(id.clone(), record);
        self.emit(Event::Changed { collection, id });
    }

    /// Fetches a page with its body; the page list leaves bodies out. A
    /// body already on this device stands in while the server cannot be
    /// reached, and while an edit of it waits.
    pub async fn load_page(&self, id: &str) -> Result<NotePage, ApiError> {
        let id = self.server_id(id);
        let known = self.page(&id).filter(|p| p.body().is_some());
        if let Some(known) = &known
            && (is_local(&id) || self.state.borrow().waiting(&id))
        {
            return Ok(known.clone());
        }
        let g = self.generation.get();
        match self.get::<Page>(format!("/pages/{id}")).await {
            Ok(page) => {
                let page = NotePage::from_page(page, self.page_key().as_deref());
                if !self.stale(g) && !self.state.borrow().waiting(&id) {
                    self.put(Collection::Pages, id, page.clone(), |r| &mut r.pages);
                    self.save();
                }
                Ok(page)
            }
            Err(Failure::Unreachable) if known.is_some() => {
                self.state.borrow_mut().offline = true;
                self.report();
                Ok(known.expect("checked above"))
            }
            Err(failure) => Err(failure.into_error()),
        }
    }
}

fn by_id<R>(rows: Vec<R>, id: impl Fn(&R) -> &String) -> Vec<(String, R)> {
    rows.into_iter().map(|r| (id(&r).clone(), r)).collect()
}

// Request bodies of different types behind one reference.
mod erased {
    pub trait Json {
        fn json(&self) -> String;
    }

    impl<T: serde::Serialize> Json for T {
        fn json(&self) -> String {
            super::to_json(self)
        }
    }
}
