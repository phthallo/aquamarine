//! The writes the outbox holds. Each is applied to the device's copy at
//! once and sent later, in order. They are kept on the device with the
//! records, so their shape is a storage format.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::event::Collection;
use crate::api::calendar::EventInput;
use crate::api::focus::{FinishFocus, StartFocus, UpdateFocus};
use crate::api::projects::ProjectInput;
use crate::api::routines::RoutineInput;
use crate::api::tasks::TaskInput;

/// A write waiting for the server. A create's `id` is replaced with a new
/// local id by [`Store::write`](super::Store::write), which returns it; the
/// server's id takes its place once the create is accepted.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Write {
    CreateTask {
        id: String,
        input: TaskInput,
    },
    UpdateTask {
        id: String,
        input: TaskInput,
    },
    Task {
        id: String,
        action: TaskAction,
    },
    DeleteTask {
        id: String,
    },
    /// Puts the tasks in this order.
    ReorderTasks {
        ids: Vec<String>,
    },
    /// A quick capture line; the server may make several tasks of it.
    Capture {
        id: String,
        text: String,
    },
    CreatePage {
        id: String,
        /// "page", "folder" or "section".
        page_kind: String,
        parent_id: Option<String>,
        title: String,
        body: String,
    },
    UpdatePage {
        id: String,
        edit: PageEdit,
    },
    Page {
        id: String,
        action: PageAction,
    },
    CreateProject {
        id: String,
        input: ProjectInput,
    },
    UpdateProject {
        id: String,
        input: ProjectInput,
    },
    Project {
        id: String,
        action: Shelf,
    },
    DeleteProject {
        id: String,
    },
    ReorderProjects {
        ids: Vec<String>,
    },
    CreateRoutine {
        id: String,
        input: RoutineInput,
    },
    UpdateRoutine {
        id: String,
        input: RoutineInput,
    },
    Routine {
        id: String,
        action: Shelf,
    },
    DeleteRoutine {
        id: String,
    },
    /// Sent with the device's start time, so a session run offline keeps
    /// its own times.
    StartFocus {
        id: String,
        input: StartFocus,
    },
    UpdateFocus {
        id: String,
        input: UpdateFocus,
    },
    FinishFocus {
        id: String,
        input: FinishFocus,
    },
    MarkNotification {
        id: String,
        read: bool,
    },
    ReadAllNotifications,
    CreateEvent {
        id: String,
        draft: EventDraft,
    },
    /// `external`: an event from a connected calendar, whose text is never
    /// sealed.
    UpdateEvent {
        id: String,
        draft: EventDraft,
        external: bool,
    },
    DeleteEvent {
        id: String,
    },
    /// Folded: a burst of changes becomes the one preference write still
    /// waiting.
    Preferences {
        preferences: Map<String, Value>,
    },
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TaskAction {
    Complete,
    Reopen,
    Pause,
    Resume,
    Unschedule,
}

impl TaskAction {
    pub(super) fn path(self) -> &'static str {
        match self {
            TaskAction::Complete => "complete",
            TaskAction::Reopen => "reopen",
            TaskAction::Pause => "pause",
            TaskAction::Resume => "resume",
            TaskAction::Unschedule => "unschedule",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PageAction {
    /// To the trash. A published page goes offline only with
    /// `confirm_takedown`.
    Archive {
        confirm_takedown: bool,
    },
    Restore,
    /// Toggles the favorite mark.
    Favorite,
}

/// Archiving and restoring projects and routines.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Shelf {
    Archive,
    Restore,
}

impl Shelf {
    pub(super) fn path(self) -> &'static str {
        match self {
            Shelf::Archive => "archive",
            Shelf::Restore => "restore",
        }
    }
}

/// A change to a page. A field left `None` keeps its value.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct PageEdit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    /// The body this edit started from, as
    /// [`Store::page_base`](super::Store::page_base) gave it when editing
    /// began. When the server's body differs from both this and `body`, the
    /// server's body is kept as a conflict copy before `body` is sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<Option<String>>,
    /// Comma-separated tag names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_names: Option<String>,
}

/// An event write. `input.text` is ignored: the text goes in `text`, all
/// of it, since a sealed event's text is replaced as a whole.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct EventDraft {
    pub input: EventInput,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<EventTextDraft>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct EventTextDraft {
    pub title: String,
    pub location: Option<String>,
    pub meeting_url: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    pub record_refs: Vec<String>,
}

/// The text a write carries, which is kept sealed at rest when its
/// collection is encrypted.
pub(super) enum Secret {
    Page(PageSecret),
    Event(EventTextDraft),
}

#[derive(Serialize, Deserialize, Default)]
pub(super) struct PageSecret {
    title: Option<String>,
    body: Option<String>,
    base: Option<String>,
}

impl Write {
    /// Moves the text out of the write, leaving it blank.
    pub(super) fn take_secret(&mut self) -> Option<Secret> {
        match self {
            Write::CreatePage { title, body, .. } => Some(Secret::Page(PageSecret {
                title: Some(std::mem::take(title)),
                body: Some(std::mem::take(body)),
                base: None,
            })),
            Write::UpdatePage { edit, .. }
                if edit.title.is_some() || edit.body.is_some() || edit.base.is_some() =>
            {
                Some(Secret::Page(PageSecret {
                    title: edit.title.take(),
                    body: edit.body.take(),
                    base: edit.base.take(),
                }))
            }
            Write::CreateEvent { draft, .. }
            | Write::UpdateEvent {
                draft,
                external: false,
                ..
            } => draft.text.take().map(Secret::Event),
            _ => None,
        }
    }

    pub(super) fn put_secret(&mut self, secret: Secret) {
        match (self, secret) {
            (Write::CreatePage { title, body, .. }, Secret::Page(page)) => {
                *title = page.title.unwrap_or_default();
                *body = page.body.unwrap_or_default();
            }
            (Write::UpdatePage { edit, .. }, Secret::Page(page)) => {
                edit.title = page.title;
                edit.body = page.body;
                edit.base = page.base;
            }
            (
                Write::CreateEvent { draft, .. } | Write::UpdateEvent { draft, .. },
                Secret::Event(text),
            ) => {
                draft.text = Some(text);
            }
            _ => {}
        }
    }

    /// The record this write changes, if it changes one.
    pub fn target(&self) -> Option<&str> {
        match self {
            Write::CreateTask { id, .. }
            | Write::UpdateTask { id, .. }
            | Write::Task { id, .. }
            | Write::DeleteTask { id }
            | Write::Capture { id, .. }
            | Write::CreatePage { id, .. }
            | Write::UpdatePage { id, .. }
            | Write::Page { id, .. }
            | Write::CreateProject { id, .. }
            | Write::UpdateProject { id, .. }
            | Write::Project { id, .. }
            | Write::DeleteProject { id }
            | Write::CreateRoutine { id, .. }
            | Write::UpdateRoutine { id, .. }
            | Write::Routine { id, .. }
            | Write::DeleteRoutine { id }
            | Write::StartFocus { id, .. }
            | Write::UpdateFocus { id, .. }
            | Write::FinishFocus { id, .. }
            | Write::MarkNotification { id, .. }
            | Write::CreateEvent { id, .. }
            | Write::UpdateEvent { id, .. }
            | Write::DeleteEvent { id } => Some(id),
            Write::ReorderTasks { .. }
            | Write::ReorderProjects { .. }
            | Write::ReadAllNotifications
            | Write::Preferences { .. } => None,
        }
    }

    /// The collection of the device's copy this write changes. Events are
    /// not kept here: Today and the calendar hold them.
    pub fn collection(&self) -> Option<Collection> {
        Some(match self {
            Write::CreateTask { .. }
            | Write::UpdateTask { .. }
            | Write::Task { .. }
            | Write::DeleteTask { .. }
            | Write::ReorderTasks { .. }
            | Write::Capture { .. } => Collection::Tasks,
            Write::CreatePage { .. } | Write::UpdatePage { .. } | Write::Page { .. } => {
                Collection::Pages
            }
            Write::CreateProject { .. }
            | Write::UpdateProject { .. }
            | Write::Project { .. }
            | Write::DeleteProject { .. }
            | Write::ReorderProjects { .. } => Collection::Projects,
            Write::CreateRoutine { .. }
            | Write::UpdateRoutine { .. }
            | Write::Routine { .. }
            | Write::DeleteRoutine { .. } => Collection::Routines,
            Write::StartFocus { .. } | Write::UpdateFocus { .. } | Write::FinishFocus { .. } => {
                Collection::FocusSessions
            }
            Write::MarkNotification { .. } | Write::ReadAllNotifications => {
                Collection::Notifications
            }
            Write::CreateEvent { .. }
            | Write::UpdateEvent { .. }
            | Write::DeleteEvent { .. }
            | Write::Preferences { .. } => return None,
        })
    }

    pub(super) fn is_create(&self) -> bool {
        matches!(
            self,
            Write::CreateTask { .. }
                | Write::Capture { .. }
                | Write::CreatePage { .. }
                | Write::CreateProject { .. }
                | Write::CreateRoutine { .. }
                | Write::StartFocus { .. }
                | Write::CreateEvent { .. }
        )
    }

    pub(super) fn set_target(&mut self, new: String) {
        if let Some(id) = self.target_mut() {
            *id = new;
        }
    }

    fn target_mut(&mut self) -> Option<&mut String> {
        match self {
            Write::CreateTask { id, .. }
            | Write::UpdateTask { id, .. }
            | Write::Task { id, .. }
            | Write::DeleteTask { id }
            | Write::Capture { id, .. }
            | Write::CreatePage { id, .. }
            | Write::UpdatePage { id, .. }
            | Write::Page { id, .. }
            | Write::CreateProject { id, .. }
            | Write::UpdateProject { id, .. }
            | Write::Project { id, .. }
            | Write::DeleteProject { id }
            | Write::CreateRoutine { id, .. }
            | Write::UpdateRoutine { id, .. }
            | Write::Routine { id, .. }
            | Write::DeleteRoutine { id }
            | Write::StartFocus { id, .. }
            | Write::UpdateFocus { id, .. }
            | Write::FinishFocus { id, .. }
            | Write::MarkNotification { id, .. }
            | Write::CreateEvent { id, .. }
            | Write::UpdateEvent { id, .. }
            | Write::DeleteEvent { id } => Some(id),
            _ => None,
        }
    }

    /// Points every reference to the local id `local` at the server's `id`.
    pub(super) fn adopt(&mut self, local: &str, id: &str) {
        let swap = |value: &mut String| {
            if value == local {
                *value = id.to_string();
            }
        };
        let swap_opt = |value: &mut Option<String>| {
            if value.as_deref() == Some(local) {
                *value = Some(id.to_string());
            }
        };
        let swap_nullable = |value: &mut Option<Option<String>>| {
            if let Some(inner) = value {
                swap_opt(inner);
            }
        };
        if let Some(target) = self.target_mut() {
            swap(target);
        }
        match self {
            Write::ReorderTasks { ids } | Write::ReorderProjects { ids } => {
                ids.iter_mut().for_each(swap);
            }
            Write::CreateTask { input, .. } | Write::UpdateTask { input, .. } => {
                swap_nullable(&mut input.parent_id);
                swap_nullable(&mut input.project_id);
                swap_nullable(&mut input.page_id);
            }
            Write::CreatePage { parent_id, .. } => swap_opt(parent_id),
            Write::UpdatePage { edit, .. } => swap_nullable(&mut edit.parent_id),
            Write::CreateProject { input, .. } | Write::UpdateProject { input, .. } => {
                swap_nullable(&mut input.page_id);
            }
            Write::CreateRoutine { input, .. } | Write::UpdateRoutine { input, .. } => {
                for step in input.steps_attributes.iter_mut().flatten() {
                    swap_nullable(&mut step.page_id);
                }
            }
            Write::StartFocus { input, .. } => swap_opt(&mut input.task_id),
            Write::CreateEvent { draft, .. } | Write::UpdateEvent { draft, .. } => {
                swap_nullable(&mut draft.input.record_id);
            }
            _ => {}
        }
    }
}
