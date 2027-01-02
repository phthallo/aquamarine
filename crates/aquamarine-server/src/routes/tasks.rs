//! `/tasks` (`Api::V1::TasksController` and the `Task` model it drives).
//! Writes log changes; the webhooks and provider push Rails enqueues from
//! the same callbacks are not ported yet (see docs/server-routes.md).
use std::collections::{BTreeMap, HashMap, HashSet};

use aquamarine_core::api::tasks::{Status, Task, TaskDetail, TaskSource};
use aquamarine_core::dates::DateOrder;
use aquamarine_core::identity::Merges;
use aquamarine_core::recurrence::Freq;
use aquamarine_core::schedule;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{
    Datelike, Days, Months, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone, Timelike,
    Weekday,
};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::channels;
use super::deleted_items;
use super::identity;
use super::pages::{base_updated_at, changed_since};
use super::projects::{id_list, page_of};
use crate::ai_hours::Hours;
use crate::auth::{Account, Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params, Patch};
use crate::recurrence::{self, Span};
use crate::time::{micros, micros_of};
use crate::{ApiError, AppState, preferences, reminders, tags, task_source, time};

pub(crate) mod times;

pub struct TasksController;

impl Controller for TasksController {
    const PATH: &'static str = "tasks";
    const READ: Rule = Rule::All(&["read:tasks"]);
    const WRITE: Rule = Rule::All(&["write:tasks"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/tasks", get(index).post(create))
        .route("/tasks/reorder", post(reorder))
        .route("/tasks/autoplan", post(autoplan))
        .route(
            "/tasks/{id}",
            get(show).patch(update).put(update).delete(destroy),
        )
        .route("/tasks/{id}/complete", post(complete))
        .route("/tasks/{id}/wont_do", post(wont_do))
        .route("/tasks/{id}/reopen", post(reopen))
        .route("/tasks/{id}/restore", post(restore))
        .route("/tasks/{id}/pause", post(pause))
        .route("/tasks/{id}/resume", post(resume))
        .route("/tasks/{id}/unschedule", post(unschedule))
        .route("/tasks/{id}/times", post(times::create))
        .route(
            "/tasks/{id}/times/{time_id}",
            axum::routing::patch(times::update).delete(times::destroy),
        )
}

/// A task repeats by one of these words or by a rule `recurrence::Rule`
/// reads. A rule's COUNT is refused: a task keeps no series start to count from.
fn valid_recurrence(text: &str) -> bool {
    recurrence::Rule::parse(text).is_some_and(|rule| rule.count.is_none())
}
const DONE_COLUMN: i64 = 3;
/// `Api::V1::CalendarController::MAX_DAYS`.
pub(crate) const MAX_DAYS: u64 = 31;
/// A reminder is sent at most a week before the task's time.
pub(crate) const MAX_REMINDER_MINUTES: i64 = 7 * 24 * 60;
/// `RecordRefs::LIMIT`.
pub(crate) const REF_LIMIT: usize = 20;

pub(crate) const COLUMNS: &str = "id, project_id, parent_id, page_id, title, notes, status, priority, \
    duration_minutes, due_on, scheduled_at, recurrence, position, board_column, completed_at, \
    paused_at, created_at, updated_at, location, category, duration_before_focus, record_refs, \
    source_anchor, created_by, created_by_kind, repeat_from_completion, repeat_day, extension_id, \
    reminder_minutes, reminder_user_id, reminded_at, assignee_id, snoozed_until, blocked_by, \
    estimated_minutes, actual_minutes, source, time_id, other_times, repeat_time";

/// The most tasks one task waits for.
pub(crate) const BLOCKER_LIMIT: usize = 20;

/// Who made a task, when not the person in the app. The kind is kept in
/// `tasks.created_by_kind`, so that whether a workflow made a task never
/// depends on the name: a token's name is free text.
#[derive(Clone, PartialEq, Debug)]
pub(crate) enum Creator {
    /// An API or MCP client, by its token's name.
    Client(String),
    /// A workflow's run, by the workflow's name.
    Workflow(String),
}

impl Creator {
    /// The row's `created_by` and `created_by_kind`, which the table keeps
    /// both set or both null.
    fn read(name: Option<String>, kind: Option<&str>) -> Option<Self> {
        match (name, kind) {
            (Some(name), Some("workflow")) => Some(Self::Workflow(name)),
            (Some(name), Some(_)) => Some(Self::Client(name)),
            _ => None,
        }
    }

    fn name(&self) -> &str {
        match self {
            Self::Client(name) | Self::Workflow(name) => name,
        }
    }

    fn kind(&self) -> &'static str {
        match self {
            Self::Client(_) => "client",
            Self::Workflow(_) => "workflow",
        }
    }

    /// The label the task shows.
    fn label(&self) -> String {
        match self {
            Self::Client(name) => name.clone(),
            Self::Workflow(name) => format!("Workflow: {name}"),
        }
    }
}

/// The workspace a request writes in, with what the task model reads from it.
pub(crate) struct Ws {
    pub(crate) account_id: Uuid,
    pub(crate) zone: Tz,
    /// The workspace's own zone, also when `zone` is the one a calendar shows.
    pub(crate) home: Tz,
    pub(crate) default_minutes: i64,
    /// How the quick-add parser reads numeric dates like 11/12.
    pub(crate) date_order: Option<DateOrder>,
}

impl Ws {
    pub(crate) fn of<C>(ctx: &Ctx<C>) -> Self {
        Self::new(&ctx.account, ctx.zone)
    }

    pub(crate) fn new(account: &Account, zone: Tz) -> Self {
        Self {
            zone,
            ..Self::of_account(account.id, &account.preferences)
        }
    }

    /// The workspace in its own zone.
    pub(crate) fn of_account(account_id: Uuid, preferences: &Value) -> Self {
        let home = time::zone_of(preferences);
        Self {
            account_id,
            zone: home,
            home,
            default_minutes: preferences::get(preferences, "default_task_minutes")
                .as_i64()
                .unwrap_or(30),
            date_order: date_order(preferences),
        }
    }
}

/// Only a date format the user chose says how they write 11/12; the
/// default preference does not.
pub(crate) fn date_order(preferences: &Value) -> Option<DateOrder> {
    preferences
        .get("date_format")
        .and_then(Value::as_str)
        .and_then(DateOrder::of_format)
}

/// The columns a write can change. Fields a request may leave invalid are
/// options, so validation (or the database) can refuse them.
#[derive(Clone, PartialEq)]
pub(crate) struct Fields {
    pub(crate) project_id: Option<Uuid>,
    pub(crate) parent_id: Option<Uuid>,
    pub(crate) page_id: Option<Uuid>,
    pub(crate) title: Option<String>,
    pub(crate) notes: Option<String>,
    pub(crate) status: Status,
    pub(crate) priority: Option<i64>,
    pub(crate) duration_minutes: Option<i64>,
    pub(crate) due_on: Option<NaiveDate>,
    /// The next open time, whose length is `duration_minutes`.
    pub(crate) scheduled_at: Option<NaiveDateTime>,
    /// The id of the time in `scheduled_at`; none is the task's own.
    pub(crate) time_id: Option<Uuid>,
    /// The task's other times, by start.
    pub(crate) other_times: Vec<times::Time>,
    pub(crate) recurrence: Option<String>,
    /// The next occurrence counts from the day the task was completed
    /// rather than from its due date.
    pub(crate) repeat_from_completion: bool,
    /// The day of the month a monthly repeat falls on, once a month too
    /// short for it moved an occurrence earlier.
    pub(crate) repeat_day: Option<i16>,
    /// The clock time, in the workspace's zone, of the next occurrence when
    /// only this one was moved to another.
    pub(crate) repeat_time: Option<NaiveTime>,
    pub(crate) position: i64,
    pub(crate) board_column: Option<i64>,
    pub(crate) completed_at: Option<NaiveDateTime>,
    pub(crate) paused_at: Option<NaiveDateTime>,
    pub(crate) location: Option<String>,
    pub(crate) category: Option<String>,
    pub(crate) duration_before_focus: Option<i32>,
    pub(crate) record_refs: Vec<String>,
    /// The `HH:MM` stamp of the journal entry in `page_id` the task came from.
    pub(crate) source_anchor: Option<String>,
    /// The client or workflow that made the task; kept as text, so it
    /// outlives the token or workflow. Set once, on create.
    pub(crate) created_by: Option<Creator>,
    /// The extension whose own token made the task. Set once, on create.
    pub(crate) extension_id: Option<String>,
    /// Minutes before the task's time (its scheduled time, or
    /// the workspace's "Work starts" time on its due date) that a reminder is sent.
    pub(crate) reminder_minutes: Option<i64>,
    /// The member the reminder goes to; every member when none.
    pub(crate) reminder_user_id: Option<Uuid>,
    /// When the reminder for the task's current time was sent.
    pub(crate) reminded_at: Option<NaiveDateTime>,
    /// The user id of the member the task is for; none is everyone's.
    pub(crate) assignee_id: Option<Uuid>,
    /// Until then the task stays out of Today, the task lists and autoplan.
    pub(crate) snoozed_until: Option<NaiveDateTime>,
    /// The tasks to finish first, in this workspace.
    pub(crate) blocked_by: Vec<Uuid>,
    /// The last length a request set; never one Autoplan or focus gave.
    pub(crate) estimated_minutes: Option<i64>,
    /// How long the person says the task took.
    pub(crate) actual_minutes: Option<i64>,
    /// What the task was made from.
    pub(crate) source: Option<Box<TaskSource>>,
}

impl Fields {
    /// The names of the fields that differ from `before`, leaving out
    /// those the server keeps for itself and the task's place in a list.
    pub(crate) fn changed_from(&self, before: &Fields) -> Vec<&'static str> {
        [
            ("title", self.title != before.title),
            ("notes", self.notes != before.notes),
            ("status", self.status != before.status),
            ("priority", self.priority != before.priority),
            ("due_on", self.due_on != before.due_on),
            ("scheduled_at", self.scheduled_at != before.scheduled_at),
            ("other_times", self.other_times != before.other_times),
            (
                "duration_minutes",
                self.duration_minutes != before.duration_minutes,
            ),
            ("recurrence", self.recurrence != before.recurrence),
            ("project_id", self.project_id != before.project_id),
            ("parent_id", self.parent_id != before.parent_id),
            ("page_id", self.page_id != before.page_id),
            ("location", self.location != before.location),
            ("category", self.category != before.category),
            ("record_refs", self.record_refs != before.record_refs),
            (
                "reminder_minutes",
                self.reminder_minutes != before.reminder_minutes,
            ),
            ("assignee_id", self.assignee_id != before.assignee_id),
            ("paused_at", self.paused_at != before.paused_at),
            ("snoozed_until", self.snoozed_until != before.snoozed_until),
            ("blocked_by", self.blocked_by != before.blocked_by),
            (
                "actual_minutes",
                self.actual_minutes != before.actual_minutes,
            ),
        ]
        .into_iter()
        .filter(|(_, changed)| *changed)
        .map(|(name, _)| name)
        .collect()
    }
}

impl Default for Fields {
    /// A new task: the column defaults.
    fn default() -> Self {
        Self {
            project_id: None,
            parent_id: None,
            page_id: None,
            title: None,
            notes: Some(String::new()),
            status: Status::Inbox,
            priority: Some(0),
            duration_minutes: None,
            due_on: None,
            scheduled_at: None,
            time_id: None,
            other_times: Vec::new(),
            recurrence: None,
            repeat_from_completion: false,
            repeat_day: None,
            repeat_time: None,
            position: 0,
            board_column: Some(0),
            completed_at: None,
            paused_at: None,
            location: None,
            category: None,
            duration_before_focus: None,
            record_refs: Vec::new(),
            source_anchor: None,
            created_by: None,
            extension_id: None,
            reminder_minutes: None,
            reminder_user_id: None,
            reminded_at: None,
            assignee_id: None,
            snoozed_until: None,
            blocked_by: Vec::new(),
            estimated_minutes: None,
            actual_minutes: None,
            source: None,
        }
    }
}

#[derive(Clone)]
pub(crate) struct Stored {
    pub(crate) id: Uuid,
    pub(crate) created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
    pub(crate) f: Fields,
    /// `Task#resize_for_focus!`: the new length keeps `duration_before_focus`.
    pub(crate) resizing_for_focus: bool,
    /// The change says which of the task's times it is of.
    names_time: bool,
    /// The writer moves this occurrence of a repeating task, not the later ones.
    this_one_only: bool,
}

impl Stored {
    pub(crate) fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        let int = |name: &str| -> Result<Option<i64>, sqlx::Error> {
            Ok(row.try_get::<Option<i32>, _>(name)?.map(i64::from))
        };
        Ok(Self {
            id: row.try_get("id")?,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
            f: Fields {
                project_id: row.try_get("project_id")?,
                parent_id: row.try_get("parent_id")?,
                page_id: row.try_get("page_id")?,
                title: row.try_get("title")?,
                notes: row.try_get("notes")?,
                status: Status::parse(row.try_get("status")?).ok_or_else(|| {
                    sqlx::Error::ColumnDecode {
                        index: "status".into(),
                        source: "not a task status".into(),
                    }
                })?,
                priority: int("priority")?,
                duration_minutes: int("duration_minutes")?,
                due_on: row.try_get("due_on")?,
                scheduled_at: row.try_get("scheduled_at")?,
                time_id: row.try_get("time_id")?,
                other_times: row
                    .try_get::<sqlx::types::Json<Vec<times::Time>>, _>("other_times")?
                    .0,
                recurrence: row.try_get("recurrence")?,
                repeat_from_completion: row.try_get("repeat_from_completion")?,
                repeat_day: row.try_get("repeat_day")?,
                repeat_time: row.try_get("repeat_time")?,
                position: row.try_get::<i32, _>("position")?.into(),
                board_column: int("board_column")?,
                completed_at: row.try_get("completed_at")?,
                paused_at: row.try_get("paused_at")?,
                location: row.try_get("location")?,
                category: row.try_get("category")?,
                duration_before_focus: row.try_get("duration_before_focus")?,
                record_refs: row.try_get("record_refs")?,
                source_anchor: row.try_get("source_anchor")?,
                created_by: Creator::read(
                    row.try_get("created_by")?,
                    row.try_get::<Option<&str>, _>("created_by_kind")?,
                ),
                extension_id: row.try_get("extension_id")?,
                reminder_minutes: int("reminder_minutes")?,
                reminder_user_id: row.try_get("reminder_user_id")?,
                reminded_at: row.try_get("reminded_at")?,
                assignee_id: row.try_get("assignee_id")?,
                snoozed_until: row.try_get("snoozed_until")?,
                blocked_by: row.try_get("blocked_by")?,
                estimated_minutes: int("estimated_minutes")?,
                actual_minutes: int("actual_minutes")?,
                source: row
                    .try_get::<Option<sqlx::types::Json<Box<TaskSource>>>, _>("source")?
                    .map(|source| source.0),
            },
            resizing_for_focus: false,
            names_time: false,
            this_one_only: false,
        })
    }

    pub(crate) fn new() -> Self {
        Self {
            id: Uuid::nil(),
            created_at: NaiveDateTime::MIN,
            updated_at: NaiveDateTime::MIN,
            f: Fields::default(),
            resizing_for_focus: false,
            names_time: false,
            this_one_only: false,
        }
    }

    pub(crate) fn done(&self) -> bool {
        self.f.status == Status::Done
    }

    /// Done or won't do.
    pub(crate) fn closed(&self) -> bool {
        self.f.status.closed()
    }

    pub(crate) fn effective_duration(&self, ws: &Ws) -> i64 {
        self.f.duration_minutes.unwrap_or(ws.default_minutes)
    }

    pub(crate) fn scheduled_end(&self, ws: &Ws) -> Option<NaiveDateTime> {
        self.f
            .scheduled_at
            .map(|s| s + TimeDelta::minutes(self.effective_duration(ws)))
    }

    fn json(
        &self,
        ws: &Ws,
        tags: Vec<String>,
        (subtasks_done, subtasks_total): (i64, i64),
    ) -> Task {
        let at = |t: Option<NaiveDateTime>| t.map(|t| time::json(t, ws.zone));
        let id = |id: Option<Uuid>| id.map(|id| id.to_string());
        let f = &self.f;
        Task {
            id: self.id.to_string(),
            title: f.title.clone().unwrap_or_default(),
            notes: f.notes.clone().unwrap_or_default(),
            status: f.status,
            priority: f.priority.unwrap_or(0),
            duration_minutes: f.duration_minutes,
            estimated_minutes: f.estimated_minutes,
            actual_minutes: f.actual_minutes,
            due_on: f.due_on.map(|d| d.to_string()),
            scheduled_at: at(f.scheduled_at),
            time_id: id(f.time_id),
            other_times: f.other_times.iter().map(|t| t.json(ws)).collect(),
            recurrence: f.recurrence.clone(),
            repeat_from_completion: f.repeat_from_completion,
            reminder_minutes: f.reminder_minutes,
            assignee_id: id(f.assignee_id),
            snoozed_until: at(f.snoozed_until),
            blocked_by: f.blocked_by.iter().map(Uuid::to_string).collect(),
            board_column: f.board_column.unwrap_or(0),
            location: f.location.clone(),
            category: f.category.clone(),
            record_refs: f.record_refs.clone(),
            project_id: id(f.project_id),
            parent_id: id(f.parent_id),
            page_id: id(f.page_id),
            source_anchor: f.source_anchor.clone(),
            created_by: f.created_by.as_ref().map(Creator::label),
            created_by_kind: f.created_by.as_ref().map(|by| by.kind().to_string()),
            extension_id: f.extension_id.clone(),
            source: f.source.clone(),
            subtasks_done,
            subtasks_total,
            completed_at: at(f.completed_at),
            paused_at: at(f.paused_at),
            position: f.position,
            created_at: time::json(self.created_at, ws.zone),
            updated_at: time::json(self.updated_at, ws.zone),
            tags,
            scheduled_end: at(self.scheduled_end(ws)),
        }
    }

    /// `Task`'s validations, in order.
    fn validate(&self) -> Result<(), ApiError> {
        let f = &self.f;
        let mut errors = Vec::new();
        let title = f.title.as_deref().unwrap_or("");
        if params::blank(title) {
            errors.push("Title can't be blank".to_string());
        }
        if title.chars().count() > 300 {
            errors.push("Title is too long (maximum is 300 characters)".to_string());
        }
        if f.record_refs.len() > REF_LIMIT || !f.record_refs.iter().all(|r| valid_ref(r)) {
            errors.push(format!(
                "Record refs must be at most {REF_LIMIT} \"<extension>/<record id>\" links"
            ));
        }
        if !f.priority.is_some_and(|p| (0..=3).contains(&p)) {
            errors.push("Priority is not included in the list".to_string());
        }
        if f.duration_minutes.is_some_and(|m| !(1..=1440).contains(&m)) {
            errors.push("Duration minutes must be in 1..1440".to_string());
        }
        if f.estimated_minutes != f.duration_minutes
            && f.estimated_minutes
                .is_some_and(|m| !(1..=1440).contains(&m))
        {
            errors.push("Estimated minutes must be in 1..1440".to_string());
        }
        if f.actual_minutes.is_some_and(|m| !(1..=1440).contains(&m)) {
            errors.push("Actual minutes must be in 1..1440".to_string());
        }
        if f.recurrence
            .as_deref()
            .is_some_and(|r| !valid_recurrence(r))
        {
            errors.push("Recurrence is not included in the list".to_string());
        }
        if !f
            .board_column
            .is_some_and(|c| (0..=DONE_COLUMN).contains(&c))
        {
            errors.push("Board column is not included in the list".to_string());
        }
        if f.reminder_minutes
            .is_some_and(|m| !(0..=MAX_REMINDER_MINUTES).contains(&m))
        {
            errors.push(format!(
                "Reminder minutes must be in 0..{MAX_REMINDER_MINUTES}"
            ));
        }
        if f.source_anchor.as_deref().is_some_and(|a| !valid_anchor(a)) {
            errors.push("Source anchor must be a time as HH:MM or HH:MM:SS".to_string());
        }
        if f.blocked_by.len() > BLOCKER_LIMIT {
            errors.push(format!(
                "Blocked by must name at most {BLOCKER_LIMIT} tasks"
            ));
        }
        if f.blocked_by.contains(&self.id) {
            errors.push("A task can't be blocked by itself".to_string());
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }

    /// `before_validation :set_defaults`.
    fn prepare(&mut self) {
        if self.f.priority.is_none() {
            self.f.priority = Some(0);
        }
        if self.closed() {
            self.f.board_column = Some(DONE_COLUMN);
        }
    }

    fn before_save(&mut self, before: Option<&Fields>) {
        if !self.closed() {
            self.f.status = Status::open(self.f.scheduled_at.is_some());
        }
        let resized = before.map_or(self.f.duration_minutes.is_some(), |b| {
            b.duration_minutes != self.f.duration_minutes
        });
        if resized && !self.resizing_for_focus {
            self.f.duration_before_focus = None;
        }
        // A reminder is sent once for each time the task is set to; the times
        // already sent for stay in `reminded_for`.
        if before.is_some_and(|b| {
            (b.scheduled_at, b.due_on, b.reminder_minutes)
                != (self.f.scheduled_at, self.f.due_on, self.f.reminder_minutes)
        }) {
            self.f.reminded_at = None;
        }
        if self.f.reminder_minutes.is_none() {
            self.f.reminder_user_id = None;
        }
    }

    /// Before a save over `before`. Any other change of the time or the repeat
    /// is of the later occurrences too.
    fn keep_repeat_time(&mut self, before: &Fields, ws: &Ws) {
        let clock = |at: NaiveDateTime| ws.zone.from_utc_datetime(&at).time();
        let f = &mut self.f;
        if f.scheduled_at == before.scheduled_at && f.recurrence == before.recurrence {
            return;
        }
        f.repeat_time = before
            .repeat_time
            .or(before.scheduled_at.map(clock))
            .filter(|_| self.this_one_only && f.recurrence.is_some())
            .filter(|kept| f.scheduled_at.is_some_and(|at| clock(at) != *kept));
    }

    /// Sends the task's reminder to `user`, who set or changed it.
    pub(crate) fn remind(&mut self, user: Uuid, before: Option<&Fields>) {
        if self.f.reminder_minutes.is_some()
            && before.is_none_or(|b| b.reminder_minutes != self.f.reminder_minutes)
        {
            self.f.reminder_user_id = Some(user);
        }
    }

    /// `task_params`, assigned in their order. Answers the tag names when
    /// the request set them.
    pub(crate) async fn assign(
        &mut self,
        params: &Params,
        conn: &mut PgConnection,
        ws: &Ws,
    ) -> Result<Option<Vec<String>>, ApiError> {
        let p: TaskPatch = params.parse()?;
        // A blank id clears the link; any other must name a record here.
        let project_id = match p.project_id.sent().map(params::filled) {
            Some(Some(id)) => Some(Some(project_of(conn, ws, &id).await?)),
            cleared => cleared.map(|_| None),
        };
        let parent_id = match p.parent_id.sent().map(params::filled) {
            Some(Some(id)) => {
                let parent = find(conn, ws, &id).await?.id;
                // `save` refuses a loop.
                if self.f.parent_id != Some(parent) && !inside(conn, parent, self.id).await? {
                    // Held so that it stays a top task until this commits.
                    find_with(conn, ws, &id, " FOR SHARE").await?;
                    if let Some(problem) =
                        depth_problem(conn, ws.account_id, Some(self.id), parent).await?
                    {
                        return Err(params::invalid(&[problem.to_string()]));
                    }
                }
                Some(Some(parent))
            }
            cleared => cleared.map(|_| None),
        };
        let page_id = match p.page_id.sent().map(params::filled) {
            Some(Some(id)) => Some(Some(
                page_of(conn, ws.account_id, &Value::String(id)).await?,
            )),
            cleared => cleared.map(|_| None),
        };
        let assignee_id = match p.assignee_id.sent().map(params::filled) {
            Some(Some(id)) => Some(Some(member_of(conn, ws, &id).await?)),
            cleared => cleared.map(|_| None),
        };
        let blocked_by = match &p.blocked_by {
            Some(sent) => Some(blockers_of(conn, ws, sent).await?),
            None => None,
        };
        let f = &mut self.f;
        if let Some(ids) = blocked_by {
            f.blocked_by = ids;
        }
        // A blank value wakes the task; one that does not parse is refused.
        if let Some(at) = p.snoozed_until.sent() {
            f.snoozed_until = match params::filled(at) {
                Some(at) => Some(
                    time::parse_time(&at, ws.zone)
                        .ok_or_else(|| params::invalid(&["Snoozed until is not a time".into()]))?,
                ),
                None => None,
            };
        }
        if let Some(id) = assignee_id {
            f.assignee_id = id;
        }
        p.title.set(&mut f.title);
        p.notes.set(&mut f.notes);
        if let Some(id) = project_id {
            f.project_id = id;
        }
        if let Some(id) = parent_id {
            f.parent_id = id;
        }
        if let Some(id) = page_id {
            // An anchor names an entry in one note only.
            if f.page_id != id {
                f.source_anchor = None;
            }
            f.page_id = id;
        }
        if let Some(anchor) = p.source_anchor.sent() {
            f.source_anchor = params::filled(anchor).map(|a| params::strip(&a).to_string());
        }
        if f.page_id.is_none() {
            f.source_anchor = None;
        }
        p.priority.set(&mut f.priority);
        // The time that `scheduled_at` and `duration_minutes` change. Without
        // `time_id` it is the next one.
        let time = p
            .time_id
            .sent()
            .and_then(params::filled)
            .and_then(|id| Uuid::parse_str(&id).ok());
        self.names_time = time.is_some();
        self.this_one_only = p.this_one_only.sent().flatten().unwrap_or(false);
        let gone = time.is_some_and(|id| self.time_gone(id));
        let other = time.filter(|id| !gone && self.f.other_times.iter().any(|t| t.id == *id));
        let f = &mut self.f;
        let minutes = p.duration_minutes.sent().filter(|_| !gone);
        if minutes.flatten().is_some_and(|m| !(1..=1440).contains(&m)) && other.is_some() {
            return Err(params::invalid(&[
                "Duration minutes must be in 1..1440".to_string()
            ]));
        }
        if let Some(minutes) = minutes.filter(|_| other.is_none()) {
            f.duration_minutes = minutes;
            if minutes.is_some() {
                f.estimated_minutes = minutes;
            }
        }
        p.estimated_minutes.set(&mut f.estimated_minutes);
        p.actual_minutes.set(&mut f.actual_minutes);
        // A blank value clears the date; one that does not parse is refused,
        // so a mistyped date cannot remove the stored one.
        if let Some(day) = p.due_on.sent() {
            f.due_on = match params::filled(day) {
                Some(day) => Some(
                    time::parse_date(&day)
                        .ok_or_else(|| params::invalid(&["Due on is not a date".into()]))?,
                ),
                None => None,
            };
        }
        let at = match p.scheduled_at.sent().filter(|_| !gone) {
            Some(at) => Some(match params::filled(at) {
                Some(at) => Some(
                    time::parse_time(&at, ws.zone)
                        .ok_or_else(|| params::invalid(&["Scheduled at is not a time".into()]))?,
                ),
                None => None,
            }),
            None => None,
        };
        match (other, at) {
            // Named by a client that knows of the others, which move up.
            (None, Some(None)) if time.is_some() => self.remove_time(self.time_id(), ws),
            (None, Some(at)) => f.scheduled_at = at,
            (Some(id), Some(None)) => self.remove_time(id, ws),
            (Some(id), at) => self.change_other(id, at.flatten(), minutes),
            (None, None) => {}
        }
        let f = &mut self.f;
        if let Some(recurrence) = p.recurrence.sent() {
            f.recurrence = params::filled(recurrence);
        }
        if let Some(on) = p.repeat_from_completion.sent() {
            f.repeat_from_completion = on.unwrap_or(false);
        }
        p.reminder_minutes.set(&mut f.reminder_minutes);
        p.board_column.set(&mut f.board_column);
        p.location.set(&mut f.location);
        p.category.set(&mut f.category);
        if let Some(sent) = p.record_refs {
            let mut refs = clean_refs(&sent);
            let merges = identity::standing(conn, ws.account_id).await?;
            identity::unfollow_refs(&merges, &f.record_refs, &mut refs);
            f.record_refs = refs;
        }
        let tags = match p.tags {
            Some(names) => Some(names.join(",")),
            None => p.tag_names.sent().map(Option::unwrap_or_default),
        };
        Ok(tags.map(|t| tags::split(&t)))
    }
}

/// What a task write may set.
#[derive(Deserialize, Default)]
#[serde(default)]
struct TaskPatch {
    title: Patch<String>,
    notes: Patch<String>,
    project_id: Patch<String>,
    parent_id: Patch<String>,
    page_id: Patch<String>,
    source_anchor: Patch<String>,
    priority: Patch<i64>,
    duration_minutes: Patch<i64>,
    /// Follows `duration_minutes`. Sent alone to take that back.
    estimated_minutes: Patch<i64>,
    actual_minutes: Patch<i64>,
    due_on: Patch<String>,
    scheduled_at: Patch<String>,
    /// The time that `scheduled_at` and `duration_minutes` are of.
    time_id: Patch<String>,
    /// The `scheduled_at` sent is of this occurrence of a repeating task, and
    /// the next keeps the clock time that this one had.
    this_one_only: Patch<bool>,
    recurrence: Patch<String>,
    repeat_from_completion: Patch<bool>,
    reminder_minutes: Patch<i64>,
    assignee_id: Patch<String>,
    snoozed_until: Patch<String>,
    blocked_by: Option<Vec<String>>,
    board_column: Patch<i64>,
    location: Patch<String>,
    category: Patch<String>,
    record_refs: Option<Vec<String>>,
    tags: Option<Vec<String>>,
    tag_names: Patch<String>,
}

/// Sent record refs, stripped, with blanks and repeats dropped.
pub(crate) fn clean_refs(sent: &[String]) -> Vec<String> {
    let mut refs: Vec<String> = Vec::new();
    for r in sent.iter().map(|r| params::strip(r)) {
        if !r.is_empty() && !refs.iter().any(|kept| kept == r) {
            refs.push(r.to_string());
        }
    }
    refs
}

/// `RecordRefs::FORMAT` and the id in it.
pub(crate) use aquamarine_core::record_links::{
    record_id as valid_record_id, reference as valid_ref,
};

/// A sent `source_anchor`, stripped; blank is none.
pub(crate) fn anchor_param(value: &Value) -> Option<String> {
    params::present(value).then(|| params::strip(&params::to_s(value)).to_string())
}

/// `HH:MM`, the stamp the capture chat writes before a journal entry, or
/// `HH:MM:SS` for a second entry in the same minute.
pub(crate) fn valid_anchor(text: &str) -> bool {
    let b = text.as_bytes();
    let part = |at: usize, max: &str| {
        b[at..at + 2].iter().all(u8::is_ascii_digit) && &text[at..at + 2] < max
    };
    matches!(b.len(), 5 | 8)
        && b[2] == b':'
        && part(0, "24")
        && part(3, "60")
        && (b.len() == 5 || (b[5] == b':' && part(6, "60")))
}

async fn project_of(conn: &mut PgConnection, ws: &Ws, id: &str) -> Result<Uuid, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    identity::project_for_task(conn, ws.account_id, id)
        .await?
        .ok_or_else(ApiError::not_found)
}

/// Puts a task of a project that was merged into another in the kept one. One
/// that is gone leaves the task without a project.
async fn kept_project(conn: &mut PgConnection, ws: &Ws, f: &mut Fields) -> Result<(), sqlx::Error> {
    if let Some(id) = f.project_id {
        f.project_id = identity::project_for_task(conn, ws.account_id, id).await?;
    }
    Ok(())
}

const NOT_A_MEMBER: &str = "Assignee must be a member or an agent of this workspace";

/// The user id `id` names, when that user is a member or an agent of the
/// workspace.
async fn member_of(conn: &mut PgConnection, ws: &Ws, id: &str) -> Result<Uuid, ApiError> {
    let refused = || params::invalid(&[NOT_A_MEMBER.to_string()]);
    let id = Uuid::parse_str(id).map_err(|_| refused())?;
    sqlx::query_scalar(&format!(
        "{} AND u.id = $2",
        super::workflow_conditions::ASSIGNABLE
    ))
    .bind(ws.account_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(refused)
}

/// The task ids `sent` names, in the order sent, blanks and repeats
/// dropped. An id of no task in this workspace is dropped too, so a
/// blocker deleted on another device does not refuse the write.
async fn blockers_of(
    conn: &mut PgConnection,
    ws: &Ws,
    sent: &[String],
) -> Result<Vec<Uuid>, ApiError> {
    let mut ids: Vec<Uuid> = Vec::new();
    for text in sent
        .iter()
        .map(|s| params::strip(s))
        .filter(|s| !s.is_empty())
    {
        let id = Uuid::parse_str(text)
            .map_err(|_| params::invalid(&["Blocked by must list task ids".into()]))?;
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    if ids.is_empty() {
        return Ok(ids);
    }
    let found: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM tasks WHERE account_id = $1 AND id = ANY($2)")
            .bind(ws.account_id)
            .bind(&ids)
            .fetch_all(&mut *conn)
            .await?;
    ids.retain(|id| found.contains(id));
    Ok(ids)
}

/// Whether `task` is among the tasks `blockers` wait for, however far
/// down: blocking one of them would make tasks that wait for each other.
pub(crate) async fn waits_on(
    conn: &mut PgConnection,
    task: Uuid,
    blockers: &[Uuid],
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "WITH RECURSIVE up(id) AS ( \
           SELECT unnest($1::uuid[]) \
           UNION SELECT b FROM tasks t JOIN up ON t.id = up.id, unnest(t.blocked_by) AS b) \
         SELECT EXISTS (SELECT 1 FROM up WHERE id = $2)",
    )
    .bind(blockers)
    .bind(task)
    .fetch_one(&mut *conn)
    .await
}

/// The titles of the open tasks among `ids`, in the order given.
pub(crate) async fn open_blockers(
    conn: &mut PgConnection,
    account_id: Uuid,
    ids: &[Uuid],
) -> Result<Vec<String>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let open: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, title FROM tasks WHERE account_id = $1 AND id = ANY($2) \
         AND status NOT IN ('done', 'wont_do')",
    )
    .bind(account_id)
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    Ok(ids
        .iter()
        .filter_map(|id| open.iter().find(|(o, _)| o == id).map(|(_, t)| t.clone()))
        .collect())
}

/// The argument of a `tasks_create` with the ids of open tasks that the AI was
/// shown and that the new one is not. A change keeps those of the same title.
pub(crate) const DIFFERS_FROM: &str = "differs_from";

/// The open task that a new task with `args` would repeat: same title up to
/// case and outer spaces, under the same parent. The AI makes no task that
/// has one; a person still can. Those in `apart` are about something else,
/// and so are those that `args` names in [`DIFFERS_FROM`].
pub(crate) async fn open_twin(
    conn: &mut PgConnection,
    account_id: Uuid,
    args: &Map<String, Value>,
    apart: &[Uuid],
) -> Result<Option<Uuid>, sqlx::Error> {
    let title = args.get("title").map(params::to_s).unwrap_or_default();
    if title.trim().is_empty() {
        return Ok(None);
    }
    // Subtasks such as "Draft" repeat across parents. A parent the run has
    // not made yet has no id to compare.
    let parent = match args
        .get("parent_id")
        .filter(|id| !params::to_s(id).trim().is_empty())
    {
        None => None,
        Some(id) => match Uuid::parse_str(params::to_s(id).trim()) {
            Ok(id) => Some(id),
            Err(_) => return Ok(None),
        },
    };
    sqlx::query_scalar(
        "SELECT id FROM tasks WHERE account_id = $1 AND status NOT IN ('done', 'wont_do') \
         AND parent_id IS NOT DISTINCT FROM $3 AND id <> ALL($4) \
         AND NOT COALESCE($5::jsonb, '[]'::jsonb) ? id::text \
         AND lower(btrim(title)) = lower(btrim($2)) ORDER BY created_at LIMIT 1",
    )
    .bind(account_id)
    .bind(title)
    .bind(parent)
    .bind(apart)
    .bind(args.get(DIFFERS_FROM))
    .fetch_optional(conn)
    .await
}

/// A member or an agent a task can be assigned to.
pub(crate) struct Member {
    pub(crate) user_id: Uuid,
    pub(crate) name: String,
}

/// The workspace's members, oldest first, then its agents, oldest first.
pub(crate) async fn members(
    conn: &mut PgConnection,
    account_id: Uuid,
) -> Result<Vec<Member>, sqlx::Error> {
    sqlx::query_as::<_, (Uuid, String)>(
        "SELECT id, name FROM (SELECT u.id, u.name, 0 AS agent, m.created_at FROM memberships m \
         JOIN users u ON u.id = m.user_id WHERE m.account_id = $1 \
         UNION ALL SELECT id, name, 1, created_at FROM users WHERE account_id = $1 AND is_agent) \
         AS listed ORDER BY agent, created_at, id",
    )
    .bind(account_id)
    .fetch_all(&mut *conn)
    .await
    .map(|rows| {
        rows.into_iter()
            .map(|(user_id, name)| Member { user_id, name })
            .collect()
    })
}

pub(crate) use aquamarine_core::people::fold;

/// `people::member_named`, of `members`.
pub(crate) fn member_named<'a>(members: &'a [Member], name: &str) -> Option<&'a Member> {
    aquamarine_core::people::member_named(members, |m| &m.name, name)
}

/// Who a new task is for when its request names nobody: the member who made
/// it in a shared workspace, and nobody in a workspace of one.
pub(crate) async fn default_assignee(
    conn: &mut PgConnection,
    account_id: Uuid,
    user: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    let shared: bool = sqlx::query_scalar(
        "SELECT count(*) > 1 AND bool_or(user_id = $2) FROM memberships WHERE account_id = $1",
    )
    .bind(account_id)
    .bind(user)
    .fetch_one(&mut *conn)
    .await?;
    Ok(shared.then_some(user))
}

/// `account.tasks.find(id)`.
pub(crate) async fn find(conn: &mut PgConnection, ws: &Ws, id: &str) -> Result<Stored, ApiError> {
    find_with(conn, ws, id, "").await
}

/// `find` for a change: `save` writes every column back, so another
/// member's change to the task waits until this one commits instead of
/// being overwritten with what was read here.
pub(crate) async fn find_for_update(
    conn: &mut PgConnection,
    ws: &Ws,
    id: &str,
) -> Result<Stored, ApiError> {
    find_with(conn, ws, id, " FOR UPDATE").await
}

/// Locks task `id`, the `parent_id` a change sends for it and, when it
/// `toggles` the task, what [`Locks::toggled`] names, before anything else
/// locks the task.
pub(crate) async fn lock_for_move(
    conn: &mut PgConnection,
    ws: &Ws,
    id: &str,
    parent: Option<&Value>,
    toggles: bool,
) -> Result<(), sqlx::Error> {
    let Ok(id) = Uuid::parse_str(id) else {
        return Ok(());
    };
    let mut parent = parent.and_then(|p| Uuid::parse_str(params::to_s(p).trim()).ok());
    if parent.is_some() {
        let moves: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM tasks WHERE id = $1 AND parent_id IS DISTINCT FROM $2)",
        )
        .bind(id)
        .bind(parent)
        .fetch_one(&mut *conn)
        .await?;
        parent = parent.filter(|_| moves);
    }
    if parent.is_none() && !toggles {
        return Ok(());
    }
    let locks = Locks {
        changed: &[id],
        parents: parent.as_slice(),
        toggled: if toggles { &[id] } else { &[] },
        ..Locks::default()
    };
    lock_with_parents(conn, ws.account_id, locks).await
}

/// The tasks that a change names, for [`lock_with_parents`].
#[derive(Clone, Copy, Default)]
pub(crate) struct Locks<'a> {
    pub(crate) changed: &'a [Uuid],
    /// Kept where they are, with every task above them.
    pub(crate) parents: &'a [Uuid],
    /// Locked with every task that [`destroy_task`] changes.
    pub(crate) removed: &'a [Uuid],
    /// Closed or reopened by hand: locked with their subtasks, which the next
    /// occurrence copies, and with what taking that occurrence back changes.
    pub(crate) toggled: &'a [Uuid],
}

/// Locks every task that a change writes or relies on, in the order of their
/// ids. Everything that waits for more than one task takes them in that order,
/// so that no two can deadlock.
pub(crate) async fn lock_with_parents(
    conn: &mut PgConnection,
    account: Uuid,
    named: Locks<'_>,
) -> Result<(), sqlx::Error> {
    let mut above = with_above(conn, account, named.parents).await?;
    let mut linked = with_linked(conn, account, named).await?;
    loop {
        let mut locks: BTreeMap<Uuid, &str> = above.iter().map(|id| (*id, "SHARE")).collect();
        locks.extend(
            named
                .changed
                .iter()
                .chain(&linked)
                .map(|id| (*id, "UPDATE")),
        );
        let locks: Vec<(Uuid, &str)> = locks.into_iter().collect();
        sqlx::query("SAVEPOINT parents").execute(&mut *conn).await?;
        for run in locks.chunk_by(|a, b| a.1 == b.1) {
            let ids: Vec<Uuid> = run.iter().map(|(id, _)| *id).collect();
            sqlx::query(&format!(
                "SELECT 1 FROM tasks WHERE account_id = $1 AND id = ANY($2) ORDER BY id FOR {}",
                run[0].1
            ))
            .bind(account)
            .bind(ids)
            .execute(&mut *conn)
            .await?;
        }
        let now = (
            with_above(conn, account, named.parents).await?,
            with_linked(conn, account, named).await?,
        );
        if now == (above, linked) {
            sqlx::query("RELEASE SAVEPOINT parents")
                .execute(&mut *conn)
                .await?;
            return Ok(());
        }
        // A task moved or was added while this waited. This gives the locks
        // back, as one it needs now can come before them.
        sqlx::query("ROLLBACK TO SAVEPOINT parents")
            .execute(&mut *conn)
            .await?;
        (above, linked) = now;
    }
}

/// The tasks to lock for `removed` and `toggled`, in the order of their ids.
async fn with_linked(
    conn: &mut PgConnection,
    account: Uuid,
    named: Locks<'_>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    if named.removed.is_empty() && named.toggled.is_empty() {
        return Ok(Vec::new());
    }
    // Deleting a task clears `spawned_from_id` in its copies.
    sqlx::query_scalar(
        "WITH RECURSIVE down(id) AS ( \
           SELECT id FROM tasks WHERE account_id = $1 AND (id = ANY($2) OR spawned_from_id = ANY($3)) \
           UNION SELECT t.id FROM tasks t JOIN down ON t.parent_id = down.id) \
         SELECT id FROM tasks WHERE account_id = $1 AND (id IN (SELECT id FROM down) \
           OR spawned_from_id IN (SELECT id FROM down) \
           OR blocked_by && ARRAY(SELECT id FROM down) OR parent_id = ANY($3)) ORDER BY id",
    )
    .bind(account)
    .bind(named.removed)
    .bind(named.toggled)
    .fetch_all(conn)
    .await
}

/// `ids` and every task above them, in the order of their ids.
async fn with_above(
    conn: &mut PgConnection,
    account: Uuid,
    ids: &[Uuid],
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "WITH RECURSIVE up(id, parent_id) AS ( \
           SELECT id, parent_id FROM tasks WHERE account_id = $1 AND id = ANY($2) \
           UNION ALL SELECT t.id, t.parent_id FROM tasks t JOIN up ON t.id = up.parent_id) \
           CYCLE id SET is_cycle USING path \
         SELECT DISTINCT id FROM up ORDER BY id",
    )
    .bind(account)
    .bind(ids)
    .fetch_all(conn)
    .await
}

/// `find_for_update` for several tasks. They are locked in the order of
/// their ids, so two requests for the same tasks can't deadlock.
async fn find_all_for_update(
    conn: &mut PgConnection,
    ws: &Ws,
    ids: &[Uuid],
) -> Result<Vec<Stored>, sqlx::Error> {
    let found = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM tasks WHERE account_id = $1 AND id = ANY($2) \
         ORDER BY id FOR UPDATE"
    ))
    .bind(ws.account_id)
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    rows(&found)
}

async fn find_with(
    conn: &mut PgConnection,
    ws: &Ws,
    id: &str,
    lock: &str,
) -> Result<Stored, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM tasks WHERE account_id = $1 AND id = $2{lock}"
    ))
    .bind(ws.account_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Stored::from(&row)?)
}

fn int4(value: Option<i64>) -> Option<i32> {
    value.and_then(|v| i32::try_from(v).ok())
}

/// `create!`: tags named in the request are made first, as assigning
/// `tag_names` does, and attached once the task is valid.
pub(crate) async fn insert(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    mut task: Stored,
    tag_names: Option<Vec<String>>,
) -> Result<Stored, ApiError> {
    let tag_ids = match &tag_names {
        Some(names) => tags::find_or_create(conn, changes, ws.account_id, names).await?,
        None => Vec::new(),
    };
    task.prepare();
    task.validate()?;
    if tags::repeats(&tag_ids) {
        return Err(params::invalid(&["Taggings is invalid".to_string()]));
    }
    task.before_save(None);
    kept_project(conn, ws, &mut task.f).await?;
    let now = time::now();
    let f = &task.f;
    let row = sqlx::query(&format!(
        "INSERT INTO tasks (id, account_id, project_id, parent_id, page_id, title, notes, status, priority, \
         duration_minutes, due_on, scheduled_at, recurrence, position, board_column, completed_at, \
         paused_at, location, category, duration_before_focus, record_refs, source_anchor, \
         created_by, repeat_from_completion, repeat_day, created_at, updated_at, created_by_kind, \
         extension_id, reminder_minutes, reminder_user_id, assignee_id, snoozed_until, blocked_by, \
         estimated_minutes, actual_minutes, source) \
         VALUES (COALESCE($26, gen_random_uuid()), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $25, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36) \
         RETURNING {COLUMNS}"
    ))
    .bind(ws.account_id)
    .bind(f.project_id)
    .bind(f.parent_id)
    .bind(f.page_id)
    .bind(&f.title)
    .bind(&f.notes)
    .bind(f.status.as_str())
    .bind(int4(f.priority))
    .bind(int4(f.duration_minutes))
    .bind(f.due_on)
    .bind(f.scheduled_at)
    .bind(&f.recurrence)
    .bind(int4(Some(f.position)))
    .bind(int4(f.board_column))
    .bind(f.completed_at)
    .bind(f.paused_at)
    .bind(&f.location)
    .bind(&f.category)
    .bind(f.duration_before_focus)
    .bind(&f.record_refs)
    .bind(&f.source_anchor)
    .bind(f.created_by.as_ref().map(Creator::name))
    .bind(f.repeat_from_completion)
    .bind(f.repeat_day)
    .bind(now)
    .bind((!task.id.is_nil()).then_some(task.id))
    .bind(f.created_by.as_ref().map(Creator::kind))
    .bind(&f.extension_id)
    .bind(int4(f.reminder_minutes))
    .bind(f.reminder_user_id)
    .bind(f.assignee_id)
    .bind(f.snoozed_until)
    .bind(&f.blocked_by)
    .bind(int4(f.estimated_minutes))
    .bind(int4(f.actual_minutes))
    .bind(f.source.as_ref().map(sqlx::types::Json))
    .fetch_one(&mut *conn)
    .await?;
    let saved = Stored::from(&row)?;
    tags::replace(conn, changes, ws.account_id, "Task", saved.id, &tag_ids).await?;
    changes.created("Task", saved.id);
    if let Some(parent) = saved.f.parent_id {
        changes.updated("Task", parent);
    }
    Ok(saved)
}

/// `account.tasks.create!` for tasks the server makes itself.
pub(crate) async fn create_task(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: &crate::auth::Account,
    title: &str,
    duration_minutes: i64,
    page_id: Option<Uuid>,
    project_id: Option<Uuid>,
) -> Result<Uuid, ApiError> {
    let ws = Ws {
        account_id: account.id,
        zone: time::zone_of(&account.preferences),
        home: time::zone_of(&account.preferences),
        default_minutes: preferences::integer(&preferences::get(
            &account.preferences,
            "default_task_minutes",
        )),
        date_order: date_order(&account.preferences),
    };
    let mut task = Stored::new();
    task.f.title = Some(title.into());
    task.f.duration_minutes = Some(duration_minutes);
    task.f.page_id = page_id;
    task.f.project_id = project_id;
    Ok(insert(conn, changes, &ws, task, None).await?.id)
}

/// Whether task `id` is `parent` or one of the tasks above it. A task under
/// itself would never be listed. CYCLE ends the walk on a loop already in the
/// table.
pub(crate) async fn inside(
    conn: &mut PgConnection,
    parent: Uuid,
    id: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "WITH RECURSIVE up(id, parent_id) AS ( \
           SELECT id, parent_id FROM tasks WHERE id = $1 \
           UNION ALL SELECT t.id, t.parent_id FROM tasks t JOIN up ON t.id = up.parent_id) \
           CYCLE id SET is_cycle USING path \
         SELECT EXISTS (SELECT 1 FROM up WHERE id = $2)",
    )
    .bind(parent)
    .bind(id)
    .fetch_one(conn)
    .await
}

pub(crate) const UNDER_SUBTASK: &str = "Parent is itself a subtask, and a subtask can't have \
    subtasks. Use its own parent, or leave parent_id out";
/// Shown to the person by the app's Undo.
pub(crate) const EDITED_SINCE: &str =
    "This was edited after the change, so undo would lose that edit.";
const HAS_SUBTASKS: &str = "A task that has subtasks can't be put under another task";

/// Why `task` can't go under `parent`: the app shows subtasks one level deep,
/// so a deeper one would be in no list. One nested deeper already can stay.
pub(crate) async fn depth_problem(
    conn: &mut PgConnection,
    account: Uuid,
    task: Option<Uuid>,
    parent: Uuid,
) -> Result<Option<&'static str>, sqlx::Error> {
    let (stays, has, under): (bool, bool, bool) = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM tasks WHERE account_id = $1 AND id = $2 AND parent_id = $3), \
         EXISTS (SELECT 1 FROM tasks WHERE account_id = $1 AND parent_id = $2), \
         EXISTS (SELECT 1 FROM tasks WHERE account_id = $1 AND id = $3 AND parent_id IS NOT NULL)",
    )
    .bind(account)
    .bind(task)
    .bind(parent)
    .fetch_one(conn)
    .await?;
    Ok(match (stays, has, under) {
        (true, ..) => None,
        (_, true, _) => Some(HAS_SUBTASKS),
        (_, _, true) => Some(UNDER_SUBTASK),
        _ => None,
    })
}

/// The top task that `id` is under, or `id` itself. `None` when a task on the
/// way up is gone.
async fn top_of(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "WITH RECURSIVE up(id, parent_id) AS ( \
           SELECT id, parent_id FROM tasks WHERE account_id = $1 AND id = $2 \
           UNION ALL SELECT t.id, t.parent_id FROM tasks t JOIN up ON t.id = up.parent_id) \
           CYCLE id SET is_cycle USING path \
         SELECT id FROM up WHERE parent_id IS NULL",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(conn)
    .await
}

/// The task that a new subtask of `parent` goes under: `parent`, or the top
/// task when `parent` is itself a subtask. Locks what [`Locks::parents`] names.
pub(crate) async fn top_parent(
    conn: &mut PgConnection,
    account: Uuid,
    parent: Uuid,
) -> Result<Uuid, sqlx::Error> {
    let locks = Locks {
        parents: &[parent],
        ..Locks::default()
    };
    lock_with_parents(conn, account, locks).await?;
    Ok(top_of(conn, account, parent).await?.unwrap_or(parent))
}

/// Every task under `ids`, at any depth, as [`destroy_task`] deletes them.
pub(crate) async fn below(
    conn: &mut PgConnection,
    account: Uuid,
    ids: &[Uuid],
) -> Result<Vec<Uuid>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    sqlx::query_scalar(
        "WITH RECURSIVE down(id) AS ( \
           SELECT id FROM tasks WHERE account_id = $1 AND parent_id = ANY($2) \
           UNION SELECT t.id FROM tasks t JOIN down ON t.parent_id = down.id) \
         SELECT id FROM down ORDER BY id",
    )
    .bind(account)
    .bind(ids)
    .fetch_all(conn)
    .await
}

/// The parent Undo gives `task`, which was under `parent`, so that a list
/// shows it and its subtasks. The caller holds `lock_with_parents` for both.
pub(crate) async fn parent_after_undo(
    conn: &mut PgConnection,
    account: Uuid,
    task: Uuid,
    parent: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    let has_subtasks: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tasks WHERE account_id = $1 AND parent_id = $2)",
    )
    .bind(account)
    .bind(task)
    .fetch_one(&mut *conn)
    .await?;
    if has_subtasks {
        return Ok(None);
    }
    top_of(conn, account, parent).await
}

/// Refuses, for all but the member in the app, a change that would end the check of
/// one of `tasks`, whose locks the caller has: what an agent finished is closed by
/// the member. One that `closes` a task is refused from when an orchestrator gave it.
async fn refuse_checked(
    conn: &mut PgConnection,
    changes: &Changes,
    tasks: &[Uuid],
    closes: bool,
) -> Result<(), ApiError> {
    if changes.by_member() {
        return Ok(());
    }
    match channels::checks::kept(conn, tasks, closes).await? {
        Some(why) => Err(channels::refused(why)),
        None => Ok(()),
    }
}

/// As [`refuse_checked`], for all tasks of `projects`, which are archived or deleted.
/// The caller has the locks of the projects or of their tasks, which a finish needs.
pub(crate) async fn refuse_checked_in(
    conn: &mut PgConnection,
    changes: &Changes,
    projects: &[Uuid],
) -> Result<(), ApiError> {
    if changes.by_member() {
        return Ok(());
    }
    let tasks: Vec<Uuid> = sqlx::query_scalar(
        "SELECT t.id FROM tasks t JOIN task_briefs b ON b.task_id = t.id AND b.state <> 'ended' \
         WHERE t.project_id = ANY($1)",
    )
    .bind(projects)
    .fetch_all(&mut *conn)
    .await?;
    refuse_checked(conn, changes, &tasks, false).await
}

/// `update!`: new tags replace the old ones before the task is checked;
/// `updated_at` moves only when a column changed, and the update is
/// logged either way.
pub(crate) async fn save(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    before: &Stored,
    mut task: Stored,
    tag_names: Option<Vec<String>>,
) -> Result<Stored, ApiError> {
    let ends = task.closed()
        || task.f.board_column != before.f.board_column
        || task.f.project_id != before.f.project_id
        || task.f.assignee_id.is_some() && task.f.assignee_id != before.f.assignee_id;
    if ends && !before.closed() {
        refuse_checked(conn, changes, &[task.id], task.closed()).await?;
    }
    if let Some(names) = tag_names {
        let tag_ids = tags::find_or_create(conn, changes, ws.account_id, &names).await?;
        if tags::repeats(&tag_ids) {
            return Err(params::invalid(&["Tag has already been taken".to_string()]));
        }
        if tags::replace(conn, changes, ws.account_id, "Task", task.id, &tag_ids).await? {
            changes.updated("Task", task.id);
        }
    }
    task.prepare();
    task.validate()?;
    // A due date or repeat set by hand starts the monthly day over.
    if task.f.due_on != before.f.due_on || task.f.recurrence != before.f.recurrence {
        task.f.repeat_day = None;
    }
    if task.f.parent_id != before.f.parent_id
        && let Some(parent) = task.f.parent_id
        && inside(conn, parent, task.id).await?
    {
        return Err(params::invalid(&[
            "Parent cannot be the task itself or one of its subtasks".to_string(),
        ]));
    }
    if task.f.blocked_by != before.f.blocked_by
        && !task.f.blocked_by.is_empty()
        && waits_on(conn, task.id, &task.f.blocked_by).await?
    {
        return Err(params::invalid(&[
            "Blocked by can't name a task that waits for this one".to_string(),
        ]));
    }
    // What a provider changed isn't sent back to it, so a next time that moves
    // there is left to `times::settle_due`, whose change is.
    task.keep_times(&before.f);
    task.keep_repeat_time(&before.f, ws);
    if !task.f.other_times.is_empty() {
        if task.f.recurrence.is_some() && task.f.recurrence != before.f.recurrence {
            return Err(params::invalid(&[times::REPEATS.into()]));
        }
        if !changes.by_a_provider()
            && task.f.scheduled_at.is_some()
            && !times::in_focus(conn, task.id).await?
        {
            task.settle(ws, time::now());
        }
        if !task.readable_times() {
            return Err(params::invalid(&["Scheduled at is not a time".into()]));
        }
    }
    task.before_save(Some(&before.f));
    if task.f.project_id != before.f.project_id {
        kept_project(conn, ws, &mut task.f).await?;
    }
    if task.done() && task.f.status != before.f.status {
        changes.finished("Task", task.id);
    } else if task.f == before.f {
        changes.resaved("Task", task.id);
    } else {
        changes.updated("Task", task.id);
    }
    changes.changed_fields("Task", task.id, &task.f.changed_from(&before.f));
    if task.f.status != before.f.status {
        changes.status_changed("Task", task.id);
        // The parent's subtask count changed.
        if let Some(parent) = task.f.parent_id {
            changes.updated("Task", parent);
        }
    }
    if task.f == before.f {
        return Ok(task);
    }
    // Before the update: it reads the old time from the row.
    reminders::follow_task(conn, changes, ws.account_id, before, &mut task).await?;
    let f = &task.f;
    let row = sqlx::query(&format!(
        "UPDATE tasks SET project_id = $2, parent_id = $3, page_id = $4, title = $5, notes = $6, \
         status = $7, priority = $8, duration_minutes = $9, due_on = $10, scheduled_at = $11, \
         recurrence = $12, position = $13, board_column = $14, completed_at = $15, paused_at = $16, \
         location = $17, category = $18, duration_before_focus = $19, record_refs = $20, \
         source_anchor = $21, updated_at = $22, repeat_from_completion = $23, repeat_day = $24, \
         reminder_minutes = $25, reminder_user_id = $26, reminded_at = $27, assignee_id = $28, \
         snoozed_until = $29, blocked_by = $30, estimated_minutes = $31, actual_minutes = $32, \
         source = $33, time_id = $34, other_times = $35, repeat_time = $36 \
         WHERE id = $1 RETURNING {COLUMNS}"
    ))
    .bind(task.id)
    .bind(f.project_id)
    .bind(f.parent_id)
    .bind(f.page_id)
    .bind(&f.title)
    .bind(&f.notes)
    .bind(f.status.as_str())
    .bind(int4(f.priority))
    .bind(int4(f.duration_minutes))
    .bind(f.due_on)
    .bind(f.scheduled_at)
    .bind(&f.recurrence)
    .bind(int4(Some(f.position)))
    .bind(int4(f.board_column))
    .bind(f.completed_at)
    .bind(f.paused_at)
    .bind(&f.location)
    .bind(&f.category)
    .bind(f.duration_before_focus)
    .bind(&f.record_refs)
    .bind(&f.source_anchor)
    .bind(time::now())
    .bind(f.repeat_from_completion)
    .bind(f.repeat_day)
    .bind(int4(f.reminder_minutes))
    .bind(f.reminder_user_id)
    .bind(f.reminded_at)
    .bind(f.assignee_id)
    .bind(f.snoozed_until)
    .bind(&f.blocked_by)
    .bind(int4(f.estimated_minutes))
    .bind(int4(f.actual_minutes))
    .bind(f.source.as_ref().map(sqlx::types::Json))
    .bind(f.time_id)
    .bind(sqlx::types::Json(&f.other_times))
    .bind(f.repeat_time)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Stored::from(&row)?)
}

/// `Task#complete!`: a recurring task leaves its next occurrence behind.
pub(crate) async fn complete_task(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    before: &Stored,
) -> Result<Stored, ApiError> {
    close_task(conn, changes, ws, before, Status::Done).await
}

/// Closes the task as done or won't do. Either way a recurring task leaves
/// its next occurrence behind, so skipping one keeps the series going. A
/// won't-do task has no `completed_at`: it never counts as finished.
pub(crate) async fn close_task(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    before: &Stored,
    status: Status,
) -> Result<Stored, ApiError> {
    debug_assert!(status.closed());
    // Closing a closed task again would leave a second next occurrence.
    // The row lock makes a request from another device wait for this one.
    sqlx::query("SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE")
        .bind(before.id)
        .execute(&mut *conn)
        .await?;
    // Read again under the lock: a change saved since `before` was read
    // would otherwise be written back over.
    let before = &find(conn, ws, &before.id.to_string()).await?;
    let already_closed = before.closed();
    if before.f.status == status {
        return Ok(before.clone());
    }
    let mut task = before.clone();
    task.f.status = status;
    task.f.completed_at = (status == Status::Done).then(time::now);
    task.f.paused_at = None;
    task.f.board_column = Some(DONE_COLUMN);
    let task = save(conn, changes, ws, before, task, None).await?;
    if !already_closed && task.f.recurrence.is_some() {
        spawn_next_occurrence(conn, changes, ws, &task).await?;
    }
    Ok(task)
}

/// `Task#reopen!`.
pub(crate) async fn reopen_task(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    before: &Stored,
) -> Result<Stored, ApiError> {
    let mut task = before.clone();
    task.f.status = Status::open(task.f.scheduled_at.is_some());
    task.f.completed_at = None;
    task.f.board_column = task.f.board_column.map(|c| c.min(2));
    save(conn, changes, ws, before, task, None).await
}

/// `reopen_task` for a person's reopen, which also takes back the next
/// occurrence. The AI's reopen leaves it: its undo restores the task's
/// fields only, so the repeat would end with no occurrence.
pub(crate) async fn reopen_by_hand(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    before: &Stored,
) -> Result<Stored, ApiError> {
    let task = reopen_task(conn, changes, ws, before).await?;
    if before.closed() {
        take_back_occurrence(conn, changes, before.id).await?;
    }
    Ok(task)
}

/// Deletes the occurrence completing `id` made, while nobody has touched it
/// or its subtasks since and no subtask was added to it. Anything else
/// keeps it, so reopening never loses work. The caller holds
/// `lock_with_parents` for `id` as toggled: a subtask being added holds its
/// parent, so the check sees it.
async fn take_back_occurrence(
    conn: &mut PgConnection,
    changes: &mut Changes,
    id: Uuid,
) -> Result<(), ApiError> {
    let untouched: Vec<Uuid> = sqlx::query_scalar(
        "SELECT t.id FROM tasks t WHERE t.spawned_from_id = $1 \
         AND t.status NOT IN ('done', 'wont_do') \
         AND t.updated_at = t.created_at AND NOT EXISTS ( \
           SELECT 1 FROM tasks s WHERE s.parent_id = t.id \
           AND (s.spawned_from_id IS NULL OR s.updated_at <> s.created_at))",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    for occurrence in untouched {
        destroy_task(conn, changes, occurrence).await?;
    }
    Ok(())
}

/// Marks `copy` as made from `source` by a completion, with text from the
/// same place.
async fn mark_spawned(
    conn: &mut PgConnection,
    copy: Uuid,
    source: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE tasks t SET spawned_from_id = s.id, outside_from = s.outside_from \
         FROM tasks s WHERE t.id = $1 AND s.id = $2",
    )
    .bind(copy)
    .bind(source)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn spawn_next_occurrence(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    task: &Stored,
) -> Result<(), ApiError> {
    let f = &task.f;
    let base = if f.repeat_from_completion {
        time::today(ws.zone)
    } else {
        f.due_on
            .or(f.scheduled_at.map(|at| time::date_in(at, ws.zone)))
            .unwrap_or_else(|| time::today(ws.zone))
    };
    let Some((next, repeat_day)) = next_occurrence(f, base) else {
        return Ok(());
    };
    let scheduled_at = f.scheduled_at.map(|at| {
        let local = ws.zone.from_utc_datetime(&at).naive_local();
        time::local(
            ws.zone,
            next.and_time(f.repeat_time.unwrap_or(local.time())),
        )
    });
    let planned = match f.duration_before_focus {
        Some(0) => None,
        Some(minutes) => Some(minutes.into()),
        None => f.duration_minutes,
    };
    let names = tags::names(conn, "Task", &[task.id])
        .await?
        .remove(&task.id)
        .unwrap_or_default();
    let mut next_task = Stored::new();
    next_task.f = Fields {
        title: f.title.clone(),
        notes: f.notes.clone(),
        project_id: f.project_id,
        priority: f.priority,
        duration_minutes: planned,
        estimated_minutes: f.estimated_minutes,
        recurrence: f.recurrence.clone(),
        repeat_from_completion: f.repeat_from_completion,
        repeat_day,
        due_on: Some(next),
        scheduled_at,
        reminder_minutes: f.reminder_minutes,
        reminder_user_id: f.reminder_user_id,
        assignee_id: f.assignee_id,
        ..Fields::default()
    };
    let next_task = insert(conn, changes, ws, next_task, Some(names)).await?;
    mark_spawned(conn, next_task.id, task.id).await?;
    // The subtasks come along, open again.
    let subtasks = rows(
        &sqlx::query(&format!(
            "SELECT {COLUMNS} FROM tasks WHERE parent_id = $1 ORDER BY position, created_at"
        ))
        .bind(task.id)
        .fetch_all(&mut *conn)
        .await?,
    )?;
    let ids: Vec<Uuid> = subtasks.iter().map(|s| s.id).collect();
    let mut sub_names = tags::names(conn, "Task", &ids).await?;
    for sub in subtasks {
        let mut copy = Stored::new();
        copy.f = Fields {
            parent_id: Some(next_task.id),
            project_id: sub.f.project_id,
            title: sub.f.title.clone(),
            notes: sub.f.notes.clone(),
            priority: sub.f.priority,
            duration_minutes: sub.f.duration_minutes,
            position: sub.f.position,
            assignee_id: sub.f.assignee_id,
            ..Fields::default()
        };
        let names = sub_names.remove(&sub.id).unwrap_or_default();
        let copy = insert(conn, changes, ws, copy, Some(names)).await?;
        mark_spawned(conn, copy.id, sub.id).await?;
    }
    Ok(())
}

/// The next occurrence's due date counted from `base`, and the
/// `repeat_day` it keeps.
fn next_occurrence(f: &Fields, base: NaiveDate) -> Option<(NaiveDate, Option<i16>)> {
    let day = match f.repeat_day {
        Some(day) if !f.repeat_from_completion => u32::try_from(day).unwrap_or(base.day()),
        _ => base.day(),
    };
    let next = next_occurrence_date(f.recurrence.as_deref(), base, day)?;
    let by_month = f.recurrence.as_deref().is_some_and(|r| {
        r == "monthly"
            || recurrence::Rule::parse(r)
                .is_some_and(|rule| matches!(rule.freq, Freq::Monthly | Freq::Yearly))
    });
    let repeat_day = (by_month && !f.repeat_from_completion && next.day() != day)
        .then(|| i16::try_from(day).ok())
        .flatten();
    Some((next, repeat_day))
}

/// `day` of the month `months` after `from`'s, or its last day when shorter.
fn months_on(from: NaiveDate, months: u32, day: u32) -> Option<NaiveDate> {
    let first = from.with_day(1)?.checked_add_months(Months::new(months))?;
    let last = first.checked_add_months(Months::new(1))?.pred_opt()?.day();
    first.with_day(day.clamp(1, last))
}

/// `Task#next_occurrence_date`. A monthly or yearly repeat falls on `day`
/// of its next month, or on that month's last day when it is shorter.
fn next_occurrence_date(recurrence: Option<&str>, from: NaiveDate, day: u32) -> Option<NaiveDate> {
    match recurrence? {
        "daily" => from.checked_add_days(Days::new(1)),
        "weekdays" => {
            let mut date = from.checked_add_days(Days::new(1))?;
            while matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
                date = date.checked_add_days(Days::new(1))?;
            }
            Some(date)
        }
        "weekly" => from.checked_add_days(Days::new(7)),
        "monthly" => months_on(from, 1, day),
        // `from` starts the run, so an interval and weekdays count from it,
        // and a rule past its UNTIL gives no next date.
        other => {
            let rule = recurrence::Rule::parse(other)?;
            let next = match rule.freq {
                Freq::Monthly => months_on(from, rule.interval, day)?,
                Freq::Yearly => months_on(from, rule.interval * 12, day)?,
                Freq::Daily | Freq::Weekly => {
                    // INTERVAL goes to 99, so a weekly rule may next fall 99 weeks on.
                    let last = from.checked_add_days(Days::new(7 * 100))?;
                    rule.dates(from, from.succ_opt()?, last).next()?
                }
            };
            rule.until.is_none_or(|until| next <= until).then_some(next)
        }
    }
}

/// Locks every task that destroying `id` changes, before anything else locks
/// one of them.
pub(crate) async fn lock_to_destroy(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<(), sqlx::Error> {
    let locks = Locks {
        removed: &[id],
        ..Locks::default()
    };
    lock_with_parents(conn, account, locks).await
}

/// Destroys a task the way `dependent:` options do: its taggings and
/// subtasks (recursively) and calendar events go, focus sessions keep
/// their times without it.
pub(crate) async fn destroy_task(
    conn: &mut PgConnection,
    changes: &mut Changes,
    id: Uuid,
) -> Result<(), ApiError> {
    lock_to_destroy(conn, changes.account(), id).await?;
    let below: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "WITH RECURSIVE down(id, parent_id, position, created_at) AS ( \
           SELECT id, parent_id, position, created_at FROM tasks WHERE parent_id = $1 \
           UNION ALL SELECT t.id, t.parent_id, t.position, t.created_at FROM tasks t \
           JOIN down ON t.parent_id = down.id) \
           CYCLE id SET is_cycle USING path \
         SELECT id, parent_id FROM down WHERE NOT is_cycle ORDER BY position, created_at",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let gone = subtasks_first(id, &below);
    refuse_checked(conn, changes, &gone, false).await?;
    for task in gone {
        tags::remove_all(conn, "Task", task).await?;
        let events: Vec<Uuid> =
            sqlx::query_scalar("SELECT id FROM calendar_events WHERE task_id = $1")
                .bind(task)
                .fetch_all(&mut *conn)
                .await?;
        for event in events {
            tags::remove_all(conn, "CalendarEvent", event).await?;
            super::calendar::erase(conn, changes, event).await?;
        }
        sqlx::query("UPDATE focus_sessions SET task_id = NULL WHERE task_id = $1")
            .bind(task)
            .execute(&mut *conn)
            .await?;
        reminders::withdraw_task(conn, changes, task).await?;
        let title: Option<String> =
            sqlx::query_scalar("DELETE FROM tasks WHERE id = $1 RETURNING title")
                .bind(task)
                .fetch_optional(&mut *conn)
                .await?;
        changes.deleted("Task", task);
        changes.was_called("Task", task, title);
        let waiting: Vec<Uuid> = sqlx::query_scalar(
            "UPDATE tasks SET blocked_by = array_remove(blocked_by, $1), updated_at = $2 \
             WHERE $1 = ANY(blocked_by) RETURNING id",
        )
        .bind(task)
        .bind(time::now())
        .fetch_all(&mut *conn)
        .await?;
        for id in waiting {
            changes.updated("Task", id);
        }
    }
    Ok(())
}

/// `root` and every task under it in `below` (id, parent id, in sibling
/// order), each subtask before its parent. A loop in the parents is
/// walked once.
fn subtasks_first(root: Uuid, below: &[(Uuid, Uuid)]) -> Vec<Uuid> {
    let mut children: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for (id, parent) in below {
        children.entry(*parent).or_default().push(*id);
    }
    let mut order = Vec::new();
    let mut seen = HashSet::from([root]);
    let mut stack = vec![(root, 0)];
    while let Some((id, next)) = stack.pop() {
        let kids = children.get(&id).map(Vec::as_slice).unwrap_or_default();
        match kids[next..].iter().position(|k| !seen.contains(k)) {
            Some(skip) => {
                let kid = kids[next + skip];
                seen.insert(kid);
                stack.push((id, next + skip + 1));
                stack.push((kid, 0));
            }
            None => order.push(id),
        }
    }
    order
}

/// The tasks as the API answers them, each with its tags and subtask counts.
pub(crate) async fn serialize(
    conn: &mut PgConnection,
    ws: &Ws,
    tasks: &[Stored],
) -> Result<Vec<Task>, sqlx::Error> {
    let ids: Vec<Uuid> = tasks.iter().map(|t| t.id).collect();
    let mut names = tags::names(conn, "Task", &ids).await?;
    let counts: HashMap<Uuid, (i64, i64)> = sqlx::query_as::<_, (Uuid, i64, i64)>(
        // A won't-do subtask counts in neither, so it can't hold a parent open.
        "SELECT parent_id, count(*) FILTER (WHERE status = 'done'), \
         count(*) FILTER (WHERE status <> 'wont_do') FROM tasks \
         WHERE parent_id = ANY($1) GROUP BY parent_id",
    )
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|(id, done, total)| (id, (done, total)))
    .collect();
    let merges = if tasks.iter().all(|t| t.f.record_refs.is_empty()) {
        Merges::default()
    } else {
        identity::standing(conn, ws.account_id).await?
    };
    Ok(tasks
        .iter()
        .map(|t| {
            let count = counts.get(&t.id).copied().unwrap_or((0, 0));
            let mut task = t.json(ws, names.remove(&t.id).unwrap_or_default(), count);
            identity::follow_refs(&merges, &mut task.record_refs);
            task
        })
        .collect())
}

async fn one(conn: &mut PgConnection, ws: &Ws, task: &Stored) -> Result<Task, sqlx::Error> {
    Ok(serialize(conn, ws, std::slice::from_ref(task))
        .await?
        .remove(0))
}

/// The task as a webhook payload carries it, in UTC; `None` once deleted.
pub(crate) async fn webhook_record(
    conn: &mut PgConnection,
    account_id: Uuid,
    id: Uuid,
) -> Result<Option<String>, ApiError> {
    let preferences = crate::preferences::of_account(conn, account_id).await?;
    let ws = Ws {
        zone: Tz::UTC,
        ..Ws::of_account(account_id, &preferences)
    };
    let Some(row) = sqlx::query(&format!("SELECT {COLUMNS} FROM tasks WHERE id = $1"))
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Ok(None);
    };
    let task = one(conn, &ws, &Stored::from(&row)?).await?;
    Ok(Some(
        serde_json::to_string(&task).expect("a task serializes"),
    ))
}

/// The local day `date` in `zone`, as `scheduled_on` bounds it: midnight to
/// the last microsecond.
pub(crate) fn day_range(date: NaiveDate, zone: Tz) -> (NaiveDateTime, NaiveDateTime) {
    let start = time::local(zone, date.and_time(chrono::NaiveTime::MIN));
    let end = time::local(
        zone,
        date.and_hms_micro_opt(23, 59, 59, 999_999)
            .unwrap_or(date.and_time(chrono::NaiveTime::MIN)),
    );
    (start, end)
}

pub(crate) fn rows(rows: &[PgRow]) -> Result<Vec<Stored>, sqlx::Error> {
    rows.iter().map(Stored::from).collect()
}

/// `GET /tasks`: root tasks, filtered by `status` and the `date` they are
/// scheduled on; with `reference`, the tasks linking that record instead.
async fn index(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Vec<Task>>, ApiError> {
    let ws = Ws::of(&ctx);
    let mut conn = state.pool.acquire().await?;
    if params.present("reference") {
        let merges = identity::standing(&mut conn, ws.account_id).await?;
        let found = sqlx::query(&format!(
            "SELECT {COLUMNS} FROM tasks WHERE account_id = $1 AND record_refs && $2::varchar[] \
             ORDER BY updated_at DESC LIMIT 200"
        ))
        .bind(ws.account_id)
        .bind(merges.links(&params.text("reference")))
        .fetch_all(&mut *conn)
        .await?;
        return Ok(Json(serialize(&mut conn, &ws, &rows(&found)?).await?));
    }
    let statuses: Option<Vec<String>> = match params.get("status") {
        Some(v) if params::present(v) => Some(match v {
            Value::Array(items) => items.iter().map(params::to_s).collect(),
            other => vec![params::to_s(other)],
        }),
        _ => None,
    };
    let range = if params.present("date") {
        let date = time::parse_date(&params.text("date"))
            .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "date must be YYYY-MM-DD"))?;
        Some(day_range(date, ws.zone))
    } else {
        None
    };
    // As `tasks_list`: `me` is the caller's own and unassigned tasks.
    let (owner, member) = match params.text("assignee").trim() {
        "" | "everyone" => ("everyone", None),
        "me" => ("mine", Some(ctx.user.id)),
        "unassigned" => ("unassigned", None),
        id => ("of", Some(member_of(&mut conn, &ws, id).await?)),
    };
    let found = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
         AND ($2::text[] IS NULL OR status = ANY($2)) \
         AND ($3::timestamp IS NULL OR scheduled_at BETWEEN $3 AND $4) \
         AND CASE $5::text WHEN 'mine' THEN assignee_id IS NULL OR assignee_id = $6 \
           WHEN 'of' THEN assignee_id = $6 WHEN 'unassigned' THEN assignee_id IS NULL ELSE true END \
         ORDER BY position, created_at LIMIT 5000"
    ))
    .bind(ws.account_id)
    .bind(statuses)
    .bind(range.map(|r| r.0))
    .bind(range.map(|r| r.1))
    .bind(owner)
    .bind(member)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Json(serialize(&mut conn, &ws, &rows(&found)?).await?))
}

/// `GET /tasks/:id`: the task with its subtasks.
async fn show(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<TaskDetail>, ApiError> {
    let ws = Ws::of(&ctx);
    let mut conn = state.pool.acquire().await?;
    let task = find(&mut conn, &ws, &id).await?;
    Ok(Json(TaskDetail {
        subtasks: subtasks_of(&mut conn, &ws, task.id).await?,
        task: one(&mut conn, &ws, &task).await?,
    }))
}

async fn subtasks_of(
    conn: &mut PgConnection,
    ws: &Ws,
    parent: Uuid,
) -> Result<Vec<Task>, sqlx::Error> {
    let found = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM tasks WHERE parent_id = $1 ORDER BY position, created_at"
    ))
    .bind(parent)
    .fetch_all(&mut *conn)
    .await?;
    serialize(conn, ws, &rows(&found)?).await
}

/// The most subtasks a create may bring.
const SUBTASK_LIMIT: usize = 200;

/// A subtask that `POST /tasks` makes with its task.
#[derive(Deserialize)]
struct NewSubtask {
    /// Picked by the device, as the task's own `id` is.
    id: Option<Uuid>,
    title: String,
}

#[derive(Deserialize)]
struct NewSubtasks {
    subtasks: Option<Vec<NewSubtask>>,
}

/// What `POST /tasks` answers: the task, and its subtasks when some were sent.
#[derive(Serialize)]
struct Made {
    #[serde(flatten)]
    task: Task,
    #[serde(skip_serializing_if = "Option::is_none")]
    subtasks: Option<Vec<Task>>,
}

impl Made {
    async fn read(
        conn: &mut PgConnection,
        ws: &Ws,
        task: &Stored,
        with_subtasks: bool,
    ) -> Result<Json<Self>, sqlx::Error> {
        Ok(Json(Self {
            task: one(conn, ws, task).await?,
            subtasks: if with_subtasks {
                Some(subtasks_of(conn, ws, task.id).await?)
            } else {
                None
            },
        }))
    }
}

/// `POST /tasks`. `subtasks`, a list of `{ id, title }`, are made with the
/// task, all or none. A repeat of a create with the same client `id` answers
/// the task it made with 200. Tried again after a deadlock with an Undo or a
/// delete, which lock both projects of a write that names a hidden one.
async fn create(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Made>), ApiError> {
    tried(|| create_once(&ctx, &state, &params)).await
}

/// Runs `once`, again when it ends in a deadlock, up to `identity::TRIES`
/// times: a deadlock in the last answers 409.
async fn tried<T, F>(once: impl Fn() -> F) -> Result<T, ApiError>
where
    F: Future<Output = Result<T, ApiError>>,
{
    for _ in 0..identity::TRIES {
        match once().await {
            Err(error) if error.deadlock() => {}
            done => return done,
        }
    }
    Err(ApiError::new(
        StatusCode::CONFLICT,
        "The task or its project changed meanwhile. Try again.",
    ))
}

async fn create_once(
    ctx: &Ctx<TasksController>,
    state: &AppState,
    params: &Params,
) -> Result<(StatusCode, Json<Made>), ApiError> {
    let ws = Ws::of(ctx);
    let mut params = Params(params.0.clone());
    let id = super::client_ids::requested(&params)?;
    let subtasks = params.parse::<NewSubtasks>()?.subtasks.unwrap_or_default();
    let with_subtasks = !subtasks.is_empty();
    if with_subtasks && params.present("parent_id") {
        return Err(params::invalid(&[
            "A subtask can't have subtasks".to_string()
        ]));
    }
    if subtasks.len() > SUBTASK_LIMIT {
        return Err(params::invalid(&[format!(
            "Subtasks must be at most {SUBTASK_LIMIT} tasks"
        )]));
    }
    let mut tx = state.pool.begin().await?;
    if let Some(id) = id
        && super::client_ids::made(&mut tx, "tasks", ws.account_id, id).await?
    {
        let task = find(&mut tx, &ws, &id.to_string()).await?;
        let body = Made::read(&mut tx, &ws, &task, with_subtasks).await?;
        return Ok((StatusCode::OK, body));
    }
    let mut changes = Changes::new(ws.account_id);
    let mut task = Stored::new();
    if let Some(id) = id {
        task.id = id;
    }
    let client = ctx.session.agent_name("API client");
    // The app's create, or an extension's, can have waited on a device while
    // its parent went under another task, so it goes to the top task instead
    // of being refused.
    if client.is_none()
        && let Some(parent) = params.get("parent_id").filter(|p| params::present(p))
    {
        let parent = find(&mut tx, &ws, &params::to_s(parent)).await?.id;
        let top = top_parent(&mut tx, ws.account_id, parent).await?;
        params.0.insert("parent_id".into(), json!(top));
    }
    let tag_names = task.assign(&params, &mut tx, &ws).await?;
    if !params.has("assignee_id") {
        task.f.assignee_id = default_assignee(&mut tx, ws.account_id, ctx.user.id).await?;
    }
    task.remind(ctx.user.id, None);
    task.f.created_by = client.map(|name| Creator::Client(name.to_string()));
    task.f.extension_id = ctx.session.token_extension_id().map(str::to_string);
    if let Some(sent) = params.get("source").filter(|sent| sent.is_object()) {
        task.f.source = task_source::sent(sent, &ctx.session, &task.f.record_refs).map(Box::new);
    }
    let task = insert(&mut tx, &mut changes, &ws, task, tag_names).await?;
    super::client_ids::keep_outside_from(&mut tx, "tasks", ws.account_id, task.id, &params).await?;
    let entry = (task.f.page_id, task.f.source_anchor.as_deref());
    super::journal::captured_unread(&mut tx, &params, entry, 1).await?;
    // Each as its own create with `parent_id` would make it, in the order sent.
    let assignee_id = if with_subtasks {
        default_assignee(&mut tx, ws.account_id, ctx.user.id).await?
    } else {
        None
    };
    for new in subtasks {
        let mut subtask = Stored::new();
        if let Some(id) = new.id {
            if super::client_ids::made(&mut tx, "tasks", ws.account_id, id).await? {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "a record with that id already exists",
                ));
            }
            subtask.id = id;
        }
        subtask.f.title = Some(new.title);
        subtask.f.parent_id = Some(task.id);
        subtask.f.assignee_id = assignee_id;
        subtask.f.created_by = task.f.created_by.clone();
        subtask.f.extension_id = task.f.extension_id.clone();
        let subtask = insert(&mut tx, &mut changes, &ws, subtask, None).await?;
        super::client_ids::keep_outside_from(&mut tx, "tasks", ws.account_id, subtask.id, &params)
            .await?;
    }
    let body = Made::read(&mut tx, &ws, &task, with_subtasks).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, body))
}

/// `PATCH` and `PUT /tasks/:id`. When the notes change and `base_updated_at`
/// is sent, a task saved since then is refused with 409 and the task as it is
/// now. Tried again after a deadlock, as `create` is.
async fn update(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Task>, ApiError> {
    tried(|| update_once(&ctx, &state, &id, &params)).await
}

async fn update_once(
    ctx: &Ctx<TasksController>,
    state: &AppState,
    id: &str,
    params: &Params,
) -> Result<Json<Task>, ApiError> {
    let ws = Ws::of(ctx);
    let base = base_updated_at(params, ws.zone)?;
    let mut tx = state.pool.begin().await?;
    let mut changes = Changes::new(ws.account_id);
    let closes = closes(params.get("status"));
    lock_for_move(&mut tx, &ws, id, params.get("parent_id"), closes).await?;
    let before = find_for_update(&mut tx, &ws, id).await?;
    if params.has("notes") && base.is_some_and(|base| changed_since(before.updated_at, base)) {
        let current = one(&mut tx, &ws, &before).await?;
        return Err(ApiError::with(
            StatusCode::CONFLICT,
            json!({
                "error": "This task changed since base_updated_at.",
                "task": current,
            }),
        ));
    }
    let mut task = before.clone();
    let tag_names = task.assign(params, &mut tx, &ws).await?;
    // Only the extension that made the task can say what it is from.
    if before.f.extension_id.is_some()
        && before.f.extension_id.as_deref() == ctx.session.token_extension_id()
        && let Some(sent) = params.get("source")
    {
        task.f.source = task_source::sent(sent, &ctx.session, &task.f.record_refs).map(Box::new);
    }
    task.remind(ctx.user.id, Some(&before.f));
    let task = save(&mut tx, &mut changes, &ws, &before, task, tag_names).await?;
    let task = close_if_sent(&mut tx, &mut changes, &ws, params, task).await?;
    let body = one(&mut tx, &ws, &task).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// `DELETE /tasks/:id`. With `only_subtasks`, a list of ids, a task that has
/// any other subtask is refused with 409, and so is a subtask of one of them:
/// that one's own delete takes it, and when that is refused both stay.
async fn destroy(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    let ws = Ws::of(&ctx);
    let mut tx = state.pool.begin().await?;
    let task = find(&mut tx, &ws, &id).await?;
    // An extension's own token deletes only the tasks it made, as it reaches
    // only its own calendar events.
    if let Some(extension) = ctx.session.token_extension_id()
        && task.f.extension_id.as_deref() != Some(extension)
    {
        return Err(ApiError::not_found());
    }
    if params.has("only_subtasks") {
        // Anything but a list is refused: without the check, all would go.
        let only: Vec<Uuid> = params
            .list("only_subtasks")
            .ok_or_else(params::bad_request)?
            .iter()
            .filter_map(|id| Uuid::parse_str(id.as_str()?).ok())
            .collect();
        // A subtask being added holds its parent, so the check below sees it.
        lock_to_destroy(&mut tx, ws.account_id, task.id).await?;
        let below = below(&mut tx, ws.account_id, &[task.id]).await?;
        let under: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM tasks WHERE id = $1 AND parent_id = ANY($2))",
        )
        .bind(task.id)
        .bind(&only)
        .fetch_one(&mut *tx)
        .await?;
        if under || below.iter().any(|id| !only.contains(id)) {
            return Err(ApiError::new(StatusCode::CONFLICT, EDITED_SINCE));
        }
    }
    let mut changes = Changes::new(ws.account_id);
    deleted_items::keep(&mut tx, &mut changes, deleted_items::TASK, task.id).await?;
    destroy_task(&mut tx, &mut changes, task.id).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /tasks/:id/restore`: brings a deleted task back, with its subtasks,
/// for who may delete it.
async fn restore(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let mut changes = Changes::new(ctx.account.id);
    let extension = ctx.session.token_extension_id();
    let left_out =
        deleted_items::restore(&mut tx, &mut changes, deleted_items::TASK, &id, extension).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(left_out.answer())
}

/// Whether an update with this `status` closes the task.
pub(crate) fn closes(status: Option<&Value>) -> bool {
    status.and_then(Value::as_str) == Some(Status::WontDo.as_str())
}

/// An update's `status`: `wont_do` closes the task as won't do, the way
/// `POST /tasks/:id/wont_do` does. Other values are left to complete and
/// reopen, and ignored here.
pub(crate) async fn close_if_sent(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    params: &Params,
    task: Stored,
) -> Result<Stored, ApiError> {
    if closes(params.get("status")) {
        close_task(conn, changes, ws, &task, Status::WontDo).await
    } else {
        Ok(task)
    }
}

/// The member actions: one model method on one task.
#[derive(Clone, Copy)]
enum Action {
    Complete,
    WontDo,
    Reopen,
    Pause,
    Resume,
    /// With the id of the time to remove, as a client that knows of several
    /// sends; else the next one.
    Unschedule(Option<Uuid>),
}

async fn act(
    ctx: Ctx<TasksController>,
    state: AppState,
    id: String,
    action: Action,
) -> Result<Json<Task>, ApiError> {
    let ws = Ws::of(&ctx);
    let mut tx = state.pool.begin().await?;
    let mut changes = Changes::new(ws.account_id);
    let toggles = matches!(action, Action::Complete | Action::WontDo | Action::Reopen);
    lock_for_move(&mut tx, &ws, &id, None, toggles).await?;
    let before = find_for_update(&mut tx, &ws, &id).await?;
    let task = match action {
        Action::Complete => complete_task(&mut tx, &mut changes, &ws, &before).await?,
        Action::WontDo => close_task(&mut tx, &mut changes, &ws, &before, Status::WontDo).await?,
        Action::Reopen => reopen_by_hand(&mut tx, &mut changes, &ws, &before).await?,
        Action::Pause | Action::Resume | Action::Unschedule(_) => {
            let mut task = before.clone();
            match action {
                Action::Pause => task.f.paused_at = Some(time::now()),
                Action::Resume => task.f.paused_at = None,
                Action::Unschedule(Some(id)) => task.remove_time(id, &ws),
                _ => task.f.scheduled_at = None,
            }
            save(&mut tx, &mut changes, &ws, &before, task, None).await?
        }
    };
    let body = one(&mut tx, &ws, &task).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// `POST /tasks/:id/complete`. A task waiting for open tasks is refused
/// unless `anyway` is true.
async fn complete(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Task>, ApiError> {
    if !params
        .get("anyway")
        .and_then(params::boolean)
        .unwrap_or(false)
    {
        let ws = Ws::of(&ctx);
        let mut conn = state.pool.acquire().await?;
        let task = find(&mut conn, &ws, &id).await?;
        if !task.done() {
            refuse_blocked(&mut conn, ws.account_id, &task).await?;
        }
    }
    act(ctx, state, id, Action::Complete).await
}

/// Refuses to complete `task` while a task it waits for is open.
pub(crate) async fn refuse_blocked(
    conn: &mut PgConnection,
    account_id: Uuid,
    task: &Stored,
) -> Result<(), ApiError> {
    let open = open_blockers(conn, account_id, &task.f.blocked_by).await?;
    if open.is_empty() {
        return Ok(());
    }
    Err(params::invalid(&[format!(
        "Blocked by {}; pass anyway to complete it",
        open.join(", ")
    )]))
}

/// `POST /tasks/:id/wont_do`: closes the task without finishing it. A
/// blocked task can be closed this way; nothing is waiting on its work.
async fn wont_do(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Task>, ApiError> {
    act(ctx, state, id, Action::WontDo).await
}

async fn reopen(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Task>, ApiError> {
    act(ctx, state, id, Action::Reopen).await
}

async fn pause(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Task>, ApiError> {
    act(ctx, state, id, Action::Pause).await
}

async fn resume(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Task>, ApiError> {
    act(ctx, state, id, Action::Resume).await
}

async fn unschedule(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Task>, ApiError> {
    let time = Uuid::parse_str(&params.text("time_id")).ok();
    act(ctx, state, id, Action::Unschedule(time)).await
}

/// `POST /tasks/reorder`: `ids` in their new order, optionally with a
/// board column; a move into or out of the done column completes or
/// reopens the task.
async fn reorder(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    let ws = Ws::of(&ctx);
    let mut ids = id_list(params.get("ids"));
    ids.truncate(500);
    // A boolean or a list is not a column; it is refused below.
    let column = params
        .has("board_column")
        .then(|| match params.get("board_column") {
            Some(Value::Bool(_) | Value::Array(_) | Value::Object(_)) => None,
            Some(v) => Some(params::integer(v).unwrap_or(0)),
            None => Some(0),
        });
    let uuids: Vec<Uuid> = ids
        .iter()
        .filter_map(|id| Uuid::parse_str(id).ok())
        .collect();
    let mut tx = state.pool.begin().await?;
    if column.is_some() {
        let locks = Locks {
            changed: &uuids,
            toggled: &uuids,
            ..Locks::default()
        };
        lock_with_parents(&mut tx, ws.account_id, locks).await?;
    }
    let found = find_all_for_update(&mut tx, &ws, &uuids).await?;
    let column = match column {
        Some(None) if !found.is_empty() => {
            return Err(params::invalid(&["Board column is not a number".into()]));
        }
        Some(c) => c,
        None => None,
    };
    let mut changes = Changes::new(ws.account_id);
    for (position, id) in ids.iter().enumerate() {
        if !found.iter().any(|t| t.id.to_string() == *id) {
            continue;
        }
        // A repeated id is moved again, to its later place, so read the
        // task as the earlier pass left it. Reopening an earlier task may
        // have deleted this one, its untouched next occurrence.
        let current = match find(&mut tx, &ws, id).await {
            Ok(task) => task,
            Err(e) if e.status() == StatusCode::NOT_FOUND => continue,
            Err(e) => return Err(e),
        };
        let current = match column {
            Some(DONE_COLUMN) if !current.closed() => {
                complete_task(&mut tx, &mut changes, &ws, &current).await?
            }
            Some(_) if current.closed() => {
                reopen_by_hand(&mut tx, &mut changes, &ws, &current).await?
            }
            _ => current,
        };
        let mut task = current.clone();
        task.f.position = position as i64;
        if column.is_some() {
            task.f.board_column = column;
        }
        if task.f == current.f {
            continue;
        }
        save(&mut tx, &mut changes, &ws, &current, task, None).await?;
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /tasks/autoplan`: schedules unscheduled open tasks into the free
/// time of the work days from `from` to `to` (`date` is the older
/// single-day form) and answers what it placed and what it could not. With
/// `task_ids` only those tasks are candidates. With `preview`
/// nothing is written. With `ids` only those tasks' placements are kept;
/// the rest of the plan is still worked out, so the kept ones land where a
/// preview of the same state showed them. With `placements` (id and
/// `scheduled_at` pairs from a preview) those tasks are kept at those
/// times while the times are still free, and planned again otherwise.
/// With `next_work_day`, a range without a work day is moved to the next
/// work day, and the answer's `from` and `to` say which day that is. With
/// `realistic`, a length the person set is scaled by how long their tasks
/// really take; `realistic` in the answer counts the tasks it changes.
/// Each placement's `given_minutes` and `given_from` say when Autoplan
/// filled the length in and from what. Saving writes `duration_minutes`,
/// never `estimated_minutes`.
async fn autoplan(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let ws = Ws::of(&ctx);
    let preview = params
        .get("preview")
        .and_then(params::boolean)
        .unwrap_or(false);
    let fixed: Vec<(Uuid, NaiveDateTime)> = params
        .get("placements")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let id = Uuid::parse_str(p.get("id")?.as_str()?).ok()?;
            let at = time::parse_time(p.get("scheduled_at")?.as_str()?, ws.zone)?;
            Some((id, at))
        })
        .collect();
    let keep: Option<Vec<Uuid>> = if params.has("ids") {
        Some(
            id_list(params.get("ids"))
                .iter()
                .filter_map(|id| Uuid::parse_str(id).ok())
                .collect(),
        )
    } else if params.has("placements") {
        Some(fixed.iter().map(|(id, _)| *id).collect())
    } else {
        None
    };
    let bad = || ApiError::new(StatusCode::BAD_REQUEST, "dates must be YYYY-MM-DD");
    let start = ["from", "date"]
        .into_iter()
        .find(|key| params.present(key))
        .map(|key| params.text(key));
    let from = match start {
        Some(text) => time::parse_date(&text).ok_or_else(bad)?,
        None => time::today(ws.zone),
    };
    let to = if params.present("to") {
        time::parse_date(&params.text("to")).ok_or_else(bad)?
    } else {
        from
    };
    let last = from + Days::new(MAX_DAYS - 1);
    let to = to.clamp(from, last);
    let skip_off_days = params
        .get("next_work_day")
        .and_then(params::boolean)
        .unwrap_or(false);
    let (from, to) = match skip_off_days
        .then(|| next_work_day(&ctx.account.preferences, from, to))
        .flatten()
    {
        Some(day) => (day, day),
        None => (from, to),
    };
    let mut tx = state.pool.begin().await?;
    let only: Option<Vec<Uuid>> = params.has("task_ids").then(|| {
        id_list(params.get("task_ids"))
            .iter()
            .filter_map(|id| Uuid::parse_str(id).ok())
            .collect()
    });
    let replan = params
        .get("replan")
        .and_then(params::boolean)
        .unwrap_or(false);
    let realistic = params
        .get("realistic")
        .and_then(params::boolean)
        .unwrap_or(false);
    let mut proposal = plan_with(
        &mut tx,
        &ws,
        &ctx.account.preferences,
        from,
        to,
        ctx.user.id,
        only.as_deref().map(|ids| Only { ids, replan }),
        &fixed,
        realistic,
    )
    .await?;
    if let Some(keep) = &keep {
        proposal.placed.retain(|(task, _)| keep.contains(&task.id));
    }
    if !preview {
        let mut changes = Changes::new(ws.account_id);
        let ids: Vec<Uuid> = proposal.placed.iter().map(|(task, _)| task.id).collect();
        let current = find_all_for_update(&mut tx, &ws, &ids).await?;
        // A task closed, deleted, scheduled or given another length since it
        // was planned no longer fits the plan.
        proposal.placed.retain_mut(|(task, _)| {
            let Some(now) = current.iter().find(|now| now.id == task.id) else {
                return false;
            };
            let fits = !now.closed()
                && now.f.scheduled_at == task.f.scheduled_at
                && now.f.duration_minutes == task.f.duration_minutes;
            *task = now.clone();
            fits
        });
        for (before, slot) in &proposal.placed {
            let mut task = before.clone();
            task.f.scheduled_at = Some(*slot);
            task.f.duration_minutes = Some(proposal.minutes(before, &ws));
            save(&mut tx, &mut changes, &ws, before, task, None).await?;
        }
        let events = changes.save(&mut tx).await?;
        tx.commit().await?;
        events.send(&state.pool);
    }
    let title = |task: &Stored| task.f.title.clone().unwrap_or_default();
    let placements: Vec<Value> = proposal
        .placed
        .iter()
        .map(|(task, slot)| {
            let given = proposal.given.get(&task.id);
            json!({
                "id": task.id.to_string(),
                "title": title(task),
                "scheduled_at": time::json(*slot, ws.zone),
                "duration_minutes": proposal.minutes(task, &ws),
                "given_minutes": given.map(|_| proposal.minutes(task, &ws)),
                "given_from": given.map(|g| g.json()),
            })
        })
        .collect();
    let unplaced: Vec<Value> = proposal
        .unplaced
        .iter()
        .map(|(task, reason)| {
            json!({
                "id": task.id.to_string(),
                "title": title(task),
                "duration_minutes": proposal.minutes(task, &ws),
                "reason": reason.code(),
            })
        })
        .collect();
    Ok(Json(json!({
        "date": from.to_string(),
        "from": from.to_string(),
        "to": to.to_string(),
        "preview": preview,
        "past": proposal.past,
        "planned": placements.len(),
        "moved": proposal
            .placed
            .iter()
            .filter(|(task, _)| proposal.moved.contains(&task.id))
            .count(),
        "placements": placements,
        "unplaced": unplaced,
        "realistic": proposal.realistic,
    })))
}

/// With `next_work_day`, a range that holds no work day is planned on the
/// first work day of the week after it instead. `None` when the range has
/// a work day, or when no day of the week is one.
fn next_work_day(preferences: &Value, from: NaiveDate, to: NaiveDate) -> Option<NaiveDate> {
    if from
        .iter_days()
        .take_while(|d| *d <= to)
        .any(|d| preferences::work_day(preferences, d))
    {
        return None;
    }
    to.iter_days()
        .skip(1)
        .take(7)
        .find(|d| preferences::work_day(preferences, *d))
}

/// `Planner::GAP`.
const GAP: TimeDelta = TimeDelta::minutes(5);

fn from_micros(at: i64) -> NaiveDateTime {
    chrono::DateTime::from_timestamp_micros(at)
        .map(|at| at.naive_utc())
        .unwrap_or_default()
}

/// A date as the scheduler labels days.
fn day_label(date: NaiveDate) -> i64 {
    date.num_days_from_ce().into()
}

/// What the planner would do, in the order it decided it.
pub(crate) struct Proposal {
    /// Every day asked for is before today; no task was considered.
    pub(crate) past: bool,
    pub(crate) placed: Vec<(Stored, NaiveDateTime)>,
    pub(crate) unplaced: Vec<(Stored, schedule::Unplaced)>,
    /// Tasks sent with a time that was no longer free.
    pub(crate) moved: Vec<Uuid>,
    /// Each candidate's length in minutes: its own, else its estimate,
    /// else the workspace default. With `realistic`, a length the person
    /// set is scaled by how long their tasks really take.
    lengths: HashMap<Uuid, i64>,
    /// The lengths Autoplan filled in rather than took as set, and from what.
    pub(crate) given: HashMap<Uuid, Given>,
    /// How many tasks planned would get another length with `realistic`.
    pub(crate) realistic: usize,
}

/// Where a length Autoplan filled in came from.
#[derive(Clone, Copy)]
pub(crate) enum Given {
    /// The median of this many done tasks with a similar title.
    Estimate(usize),
    /// The length the person set, scaled by how long tasks like it took.
    Realistic(aquamarine_core::estimate::Bias),
    /// The workspace's default length.
    Default,
}

impl Given {
    pub(crate) fn json(self) -> Value {
        let (kind, count) = match self {
            Given::Estimate(count) => ("similar", Some(count)),
            Given::Realistic(bias) => (bias.scope.code(), Some(bias.count)),
            Given::Default => ("default", None),
        };
        json!({ "kind": kind, "count": count })
    }
}

impl Proposal {
    pub(crate) fn minutes(&self, task: &Stored, ws: &Ws) -> i64 {
        self.lengths
            .get(&task.id)
            .copied()
            .unwrap_or_else(|| task.effective_duration(ws))
    }
}

/// Recent done tasks, for estimates, newest first.
struct Past(Vec<Done>);

/// A done task as estimates read it.
struct Done {
    title: String,
    project: Option<String>,
    /// The minutes it took.
    minutes: i64,
    /// The length the person set.
    estimated: Option<i64>,
}

/// A done task's title, project, the minutes it took as given, focus
/// minutes, minutes from start to done, length, and the length the person
/// set.
type DoneRow = (
    String,
    Option<Uuid>,
    Option<i32>,
    Option<i64>,
    Option<i64>,
    Option<i32>,
    Option<i32>,
);

/// The length Autoplan plans a task for.
struct Length {
    minutes: i64,
    /// Set when Autoplan filled the length in.
    given: Option<Given>,
    /// Whether `realistic` gives the task another length.
    realistic_differs: bool,
}

impl Past {
    /// How many done tasks an estimate looks through.
    const LIMIT: i64 = 500;

    async fn load(conn: &mut PgConnection, account_id: Uuid) -> Result<Self, sqlx::Error> {
        let rows: Vec<DoneRow> = sqlx::query_as(
            "SELECT t.title, t.project_id, t.actual_minutes, \
               (SELECT (sum(extract(epoch FROM f.ended_at - f.started_at)) / 60)::bigint \
                  FROM focus_sessions f WHERE f.task_id = t.id AND f.ended_at IS NOT NULL), \
               (extract(epoch FROM t.completed_at - t.scheduled_at) / 60)::bigint, \
               t.duration_minutes, t.estimated_minutes \
             FROM tasks t WHERE t.account_id = $1 AND t.status = 'done' \
             ORDER BY t.completed_at DESC NULLS LAST LIMIT $2",
        )
        .bind(account_id)
        .bind(Self::LIMIT)
        .fetch_all(&mut *conn)
        .await?;
        Ok(Self(
            rows.into_iter()
                .filter_map(
                    |(title, project, recorded, focus, elapsed, length, estimated)| {
                        let minutes = aquamarine_core::estimate::actual_minutes(
                            recorded.map(i64::from),
                            focus.unwrap_or(0),
                            elapsed,
                            length.map(i64::from),
                        )?;
                        Some(Done {
                            title,
                            project: project.map(|id| id.to_string()),
                            minutes,
                            estimated: estimated.map(i64::from),
                        })
                    },
                )
                .collect(),
        ))
    }

    /// The length autoplan gives `task`: its own, else the estimate from
    /// similar done tasks, else the default. With `realistic`, its own
    /// length scaled by how long the person's tasks really take.
    fn length(&self, task: &Stored, ws: &Ws, realistic: bool) -> Length {
        use aquamarine_core::estimate;
        let title = task.f.title.as_deref().unwrap_or("");
        let Some(own) = task.f.duration_minutes else {
            let found = estimate::task_estimate_from(
                title,
                self.0.iter().map(|d| (d.title.as_str(), d.minutes)),
            );
            return Length {
                minutes: schedule::length(None, found.map(|(m, _)| m), ws.default_minutes),
                given: Some(found.map_or(Given::Default, |(_, n)| Given::Estimate(n))),
                realistic_differs: false,
            };
        };
        let project = task.f.project_id.map(|id| id.to_string());
        let bias = estimate::bias(
            title,
            project.as_deref(),
            self.0.iter().filter_map(|d| {
                Some(estimate::Sample {
                    title: &d.title,
                    project: d.project.as_deref(),
                    estimated: d.estimated?,
                    actual: d.minutes,
                })
            }),
        )
        .filter(|b| estimate::biased(own, b) != own);
        match bias {
            Some(b) if realistic => Length {
                minutes: estimate::biased(own, &b),
                given: Some(Given::Realistic(b)),
                realistic_differs: true,
            },
            _ => Length {
                minutes: own,
                given: None,
                realistic_differs: bias.is_some(),
            },
        }
    }
}

/// The tasks a plan may place, named by the caller. With `replan`
/// ("Replan"), an open task whose time has already passed is planned again
/// too, and a task past due may go on any day of the range.
#[derive(Clone, Copy)]
pub(crate) struct Only<'a> {
    pub(crate) ids: &'a [Uuid],
    pub(crate) replan: bool,
}

/// What Autoplan would place from `from` to `to`, without writing: loads
/// the work days and candidates and hands them to
/// `aquamarine_core::schedule`, which sets the order and the times. With
/// `only`, the other tasks are left out. With `fixed` times, only those
/// tasks are planned: each keeps its time while it is free, the rest are
/// placed after. The best hours are those of `member`. Takes nothing from
/// the request, so a workflow step can call it as the route does.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn plan(
    conn: &mut PgConnection,
    ws: &Ws,
    preferences: &Value,
    from: NaiveDate,
    to: NaiveDate,
    member: Uuid,
    only: Option<Only<'_>>,
    fixed: &[(Uuid, NaiveDateTime)],
) -> Result<Proposal, ApiError> {
    plan_with(conn, ws, preferences, from, to, member, only, fixed, false).await
}

/// [`plan`], with `realistic` lengths: a length the person set is scaled
/// by how long their tasks really take (core `estimate::bias`).
#[allow(clippy::too_many_arguments)]
async fn plan_with(
    conn: &mut PgConnection,
    ws: &Ws,
    preferences: &Value,
    from: NaiveDate,
    to: NaiveDate,
    member: Uuid,
    only: Option<Only<'_>>,
    fixed: &[(Uuid, NaiveDateTime)],
    realistic: bool,
) -> Result<Proposal, ApiError> {
    let today = time::today(ws.zone);
    let first = from.max(today);
    let mut days = Vec::new();
    if first <= to {
        let busy = Busy::load(conn, ws, first, to).await?;
        let best: Option<(i32, i32)> = sqlx::query_as(
            "SELECT start_minute, end_minute FROM best_hours \
             WHERE account_id = $1 AND user_id = $2",
        )
        .bind(ws.account_id)
        .bind(member)
        .fetch_optional(&mut *conn)
        .await?;
        let mut date = first;
        while date <= to {
            if preferences::work_day(preferences, date) {
                let at = |minute: i32| {
                    let clock = date.and_time(chrono::NaiveTime::MIN);
                    micros(time::local(
                        ws.zone,
                        clock + TimeDelta::minutes(minute.into()),
                    ))
                };
                days.push(schedule::Day {
                    best: best.map(|(start, end)| (at(start), at(end))),
                    ..open_day(ws, preferences, &busy, date, today)
                });
            }
            date = date + Days::new(1);
        }
    }
    let mut proposal = Proposal {
        past: first > to,
        placed: vec![],
        unplaced: vec![],
        moved: vec![],
        lengths: HashMap::new(),
        given: HashMap::new(),
        realistic: 0,
    };
    if proposal.past {
        return Ok(proposal);
    }
    // Left out: tasks waiting for an open task that has no time yet, and
    // tasks snoozed past the last day. With `replan`, a task whose time has
    // passed is in too. The scheduler sets the order.
    let replan = only.is_some_and(|o| o.replan);
    let candidates = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
         AND status NOT IN ('done', 'wont_do') \
         AND (scheduled_at IS NULL OR ($3 AND scheduled_at < $4)) \
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(other_times) o \
           WHERE NOT (o->>'done')::boolean \
           AND (o->>'starts_at')::timestamptz AT TIME ZONE 'UTC' > $4) \
         AND (snoozed_until IS NULL OR snoozed_until < $2) \
         AND NOT EXISTS (SELECT 1 FROM tasks b WHERE b.id = ANY(tasks.blocked_by) \
           AND b.status NOT IN ('done', 'wont_do') AND b.scheduled_at IS NULL)"
    ))
    .bind(ws.account_id)
    .bind(day_range(to, ws.zone).1)
    .bind(replan)
    .bind(time::now())
    .fetch_all(&mut *conn)
    .await?;
    let mut tasks = rows(&candidates)?;
    if let Some(only) = only {
        tasks.retain(|task| only.ids.contains(&task.id));
    }
    if !fixed.is_empty() {
        tasks.retain(|task| fixed.iter().any(|(id, _)| *id == task.id));
    }
    let past = Past::load(conn, ws.account_id).await?;
    for task in &tasks {
        let length = past.length(task, ws, realistic);
        proposal.lengths.insert(task.id, length.minutes);
        if let Some(given) = length.given {
            proposal.given.insert(task.id, given);
        }
        proposal.realistic += usize::from(length.realistic_differs);
    }
    let links = Links::load(conn, ws, &tasks).await?;
    let ids: Vec<Uuid> = tasks.iter().map(|task| task.id).collect();
    let all_off = Hours::of(preferences).is_some_and(|hours| {
        days.iter().all(|day| {
            let (open, end) = (from_micros(day.open), from_micros(day.end));
            let off = hours.within((open, end));
            off.iter().any(|(from, to)| *from <= open && end <= *to)
        })
    });
    let input = schedule::Input {
        today: day_label(today),
        gap: micros_of(GAP),
        days,
        tasks: tasks
            .iter()
            .map(|task| schedule::Task {
                id: task.id,
                length: micros_of(TimeDelta::minutes(proposal.minutes(task, ws))),
                priority: task.f.priority.unwrap_or(0),
                due: task.f.due_on.map(day_label),
                position: task.f.position,
                wakes: task.f.snoozed_until.map(micros),
                after: links.after.get(&task.id).copied().map(micros),
                before: links.before.get(&task.id).copied().map(micros),
                blocked_by: task
                    .f
                    .blocked_by
                    .iter()
                    .filter(|id| ids.contains(id))
                    .copied()
                    .collect(),
                at: fixed
                    .iter()
                    .find(|(id, _)| *id == task.id)
                    .map(|(_, at)| micros(*at)),
                // Best hours are the member's, so another member's task
                // doesn't go into them.
                long: task.f.assignee_id.is_none_or(|id| id == member)
                    && proposal.minutes(task, ws) >= schedule::LONG_MINUTES,
            })
            .collect(),
        horizon: Some(micros(day_range(to, ws.zone).1)),
        overdue_later: replan,
    };
    let plan = schedule::schedule(input);
    let mut by_id: HashMap<Uuid, Stored> = tasks.into_iter().map(|t| (t.id, t)).collect();
    proposal.placed = plan
        .placed
        .into_iter()
        .filter_map(|(id, at)| Some((by_id.remove(&id)?, from_micros(at))))
        .collect();
    proposal.unplaced = plan
        .unplaced
        .into_iter()
        .filter_map(|(id, reason)| {
            let off = all_off && matches!(reason.code(), "no_room" | "due_date" | "blocks");
            let reason = if off {
                schedule::Unplaced::AiHours
            } else {
                reason
            };
            Some((by_id.remove(&id)?, reason))
        })
        .collect();
    proposal.moved = plan.moved;
    Ok(proposal)
}

/// How the candidates of a plan wait on tasks outside it that already have
/// a time.
struct Links {
    /// A candidate's open blockers outside the plan all have a time: when
    /// the last of them ends.
    after: HashMap<Uuid, NaiveDateTime>,
    /// A candidate blocks open tasks outside the plan that have a time still
    /// to come: when the first of them starts.
    before: HashMap<Uuid, NaiveDateTime>,
}

impl Links {
    async fn load(conn: &mut PgConnection, ws: &Ws, tasks: &[Stored]) -> Result<Self, sqlx::Error> {
        let ids: Vec<Uuid> = tasks.iter().map(|task| task.id).collect();
        let after = sqlx::query_as::<_, (Uuid, NaiveDateTime)>(
            "SELECT t.id, max(b.scheduled_at + make_interval(mins => \
               coalesce(b.duration_minutes, $3)::int)) \
             FROM tasks t JOIN tasks b ON b.id = ANY(t.blocked_by) \
             WHERE t.id = ANY($1) AND b.account_id = $2 \
               AND b.status NOT IN ('done', 'wont_do') \
               AND b.scheduled_at IS NOT NULL AND NOT (b.id = ANY($1)) \
             GROUP BY t.id",
        )
        .bind(&ids)
        .bind(ws.account_id)
        .bind(ws.default_minutes)
        .fetch_all(&mut *conn)
        .await?;
        let before = sqlx::query_as::<_, (Uuid, NaiveDateTime)>(
            "SELECT b, min(d.scheduled_at) FROM tasks d, unnest(d.blocked_by) AS b \
             WHERE d.account_id = $2 AND b = ANY($1) AND NOT (d.id = ANY($1)) \
               AND d.status NOT IN ('done', 'wont_do') AND d.scheduled_at > $3 \
             GROUP BY b",
        )
        .bind(&ids)
        .bind(ws.account_id)
        .bind(time::now())
        .fetch_all(&mut *conn)
        .await?;
        Ok(Self {
            after: after.into_iter().collect(),
            before: before.into_iter().collect(),
        })
    }
}

/// The scheduled tasks and the events that are not task blocks, over the
/// days a plan covers.
pub(crate) struct Busy {
    /// Each task's start and length.
    tasks: Vec<(NaiveDateTime, TimeDelta)>,
    events: Vec<BusyEvent>,
}

struct BusyEvent {
    starts: NaiveDateTime,
    ends: NaiveDateTime,
    all_day: bool,
    recurrence: Option<String>,
    excluded_dates: String,
    timezone: Option<String>,
    done_start: Option<NaiveDateTime>,
}

impl Busy {
    pub(crate) async fn load(
        conn: &mut PgConnection,
        ws: &Ws,
        first: NaiveDate,
        last: NaiveDate,
    ) -> Result<Self, sqlx::Error> {
        let (from, _) = day_range(first, ws.zone);
        let (_, to) = day_range(last, ws.zone);
        let tasks = sqlx::query(
            "SELECT scheduled_at, duration_minutes FROM tasks WHERE account_id = $1 \
             AND parent_id IS NULL AND scheduled_at BETWEEN $2 AND $3 \
             AND (other_times = '[]' OR status NOT IN ('done', 'wont_do')) \
             UNION ALL SELECT (o->>'starts_at')::timestamptz AT TIME ZONE 'UTC', (o->>'minutes')::int \
             FROM tasks t, jsonb_array_elements(t.other_times) o WHERE t.account_id = $1 \
             AND t.parent_id IS NULL AND t.other_times <> '[]' \
             AND (t.status NOT IN ('done', 'wont_do') OR (o->>'done')::boolean) \
             AND (o->>'starts_at')::timestamptz AT TIME ZONE 'UTC' BETWEEN $2 AND $3",
        )
        .bind(ws.account_id)
        .bind(from)
        .bind(to)
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(|row| {
            let minutes = row
                .try_get::<Option<i32>, _>("duration_minutes")?
                .map_or(ws.default_minutes, i64::from);
            Ok((row.try_get("scheduled_at")?, TimeDelta::minutes(minutes)))
        })
        .collect::<Result<_, sqlx::Error>>()?;
        let span = Span {
            from,
            to,
            zone: ws.zone,
            home: ws.home,
        };
        let reach = span.reach();
        let events = sqlx::query(
            "SELECT starts_at, ends_at, all_day, recurrence, excluded_dates, timezone, done_start \
             FROM calendar_events WHERE account_id = $1 \
             AND task_id IS NULL AND starts_at < $3 \
             AND (recurrence IS NOT NULL OR ends_at > $2)",
        )
        .bind(ws.account_id)
        .bind(reach.0)
        .bind(reach.1)
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(|row| {
            Ok(BusyEvent {
                starts: row.try_get("starts_at")?,
                ends: row.try_get("ends_at")?,
                all_day: row.try_get("all_day")?,
                recurrence: row.try_get("recurrence")?,
                excluded_dates: row.try_get("excluded_dates")?,
                timezone: row.try_get("timezone")?,
                done_start: row.try_get("done_start")?,
            })
        })
        .collect::<Result<_, sqlx::Error>>()?;
        Ok(Self { tasks, events })
    }
}

pub(crate) fn open_day(
    ws: &Ws,
    preferences: &Value,
    loaded: &Busy,
    date: NaiveDate,
    today: NaiveDate,
) -> schedule::Day {
    let at = |key: &str| {
        let text = preferences::get(preferences, key);
        let clock = chrono::NaiveTime::parse_from_str(text.as_str().unwrap_or(""), "%H:%M")
            .unwrap_or(chrono::NaiveTime::MIN);
        time::local(ws.zone, date.and_time(clock))
    };
    let (mut start, mut end) = (at("work_start"), at("work_end"));
    let window = micros_of(end - start);
    // The hours without AI shorten the work day at its ends, and are busy
    // inside it.
    let mut off = Hours::of(preferences).map_or(vec![], |hours| hours.within((start, end)));
    off.retain(|&(from, to)| {
        if from <= start && to < end {
            start = start.max(to);
        } else if from > start && to >= end {
            end = end.min(from);
        } else {
            return true;
        }
        false
    });
    let (open, cursor) = if date == today {
        todays_start(start, time::now())
    } else {
        (start, start)
    };
    let (day_start, day_end) = day_range(date, ws.zone);
    let mut busy = off;
    busy.extend(
        loaded
            .tasks
            .iter()
            .filter(|(at, _)| (day_start..=day_end).contains(at))
            .map(|&(at, length)| (at, at + length)),
    );
    // `CalendarEvent.occurring`, less the events that are task blocks.
    let shown = Span {
        from: day_start,
        to: day_end,
        zone: ws.zone,
        home: ws.home,
    };
    let mut full = false;
    for event in &loaded.events {
        // One all-day event takes the whole day, so no other one is read for it.
        if full && event.all_day {
            continue;
        }
        let timezone = event.timezone.as_deref();
        let (range, home) = if event.all_day {
            (shown.reach(), ws.home)
        } else {
            ((day_start, day_end), ws.zone)
        };
        if event.starts >= range.1 {
            continue;
        }
        let on = recurrence::occurrences(
            event.recurrence.as_deref(),
            &event.excluded_dates,
            (event.starts, event.ends),
            event.all_day,
            range,
            recurrence::zone(timezone, home),
        );
        if !event.all_day {
            // A finished one leaves the rest of its time free.
            busy.extend(
                on.into_iter()
                    .filter(|&(at, _)| !super::calendar::done(event.done_start, Some(at))),
            );
        } else if on.iter().any(|&times| shown.holds(times, true, timezone)) {
            busy.push((day_start, day_end));
            full = true;
        }
    }
    schedule::Day {
        date: day_label(date),
        open: micros(open),
        cursor: micros(cursor),
        end: micros(end),
        window,
        busy: busy
            .into_iter()
            .map(|(s, e)| (micros(s), micros(e)))
            .collect(),
        best: None,
    }
}

/// Today's `schedule::Day::open` and cursor for a work day starting at `start`.
fn todays_start(start: NaiveDateTime, now: NaiveDateTime) -> (NaiveDateTime, NaiveDateTime) {
    let next = round_up(now, GAP);
    (start.max(next - GAP), start.max(next))
}

/// `at` moved up to the next multiple of `step` past the hour, so a plan
/// for today starts at the same time for every request in that window.
fn round_up(at: NaiveDateTime, step: TimeDelta) -> NaiveDateTime {
    let step = step.num_seconds();
    let into = (i64::from(at.minute()) * 60 + i64::from(at.second())) % step;
    let floor = at
        .with_second(0)
        .and_then(|t| t.with_nanosecond(0))
        .unwrap_or(at)
        - TimeDelta::seconds(into - i64::from(at.second()));
    if floor == at {
        at
    } else {
        floor + TimeDelta::seconds(step)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deleting_a_task_removes_every_subtask_first_once_even_in_a_loop() {
        let chain: Vec<Uuid> = (0..=60).map(|_| Uuid::new_v4()).collect();
        let below: Vec<(Uuid, Uuid)> = chain.windows(2).map(|w| (w[1], w[0])).collect();
        let deepest_first: Vec<Uuid> = chain.iter().rev().copied().collect();
        assert_eq!(subtasks_first(chain[0], &below), deepest_first);

        let mut looped = below.clone();
        looped.push((chain[0], chain[60]));
        assert_eq!(subtasks_first(chain[0], &looped), deepest_first);

        let (root, a, b, a1) = (chain[0], chain[1], chain[2], chain[3]);
        let siblings = [(a, root), (b, root), (a1, a)];
        assert_eq!(subtasks_first(root, &siblings), [a1, a, b, root]);
    }

    #[test]
    fn a_range_without_a_work_day_moves_to_the_next_work_day() {
        let day = |text: &str| NaiveDate::parse_from_str(text, "%Y-%m-%d").unwrap();
        let weekdays =
            json!({ "work_days": ["monday", "tuesday", "wednesday", "thursday", "friday"] });
        // 2026-12-19 is a Saturday.
        assert_eq!(
            next_work_day(&weekdays, day("2026-12-20"), day("2026-12-20")),
            Some(day("2026-12-21"))
        );
        assert_eq!(
            next_work_day(&weekdays, day("2026-12-19"), day("2026-12-20")),
            Some(day("2026-12-21"))
        );
        assert_eq!(
            next_work_day(&weekdays, day("2026-12-18"), day("2026-12-20")),
            None
        );
        assert_eq!(
            next_work_day(&weekdays, day("2026-12-21"), day("2026-12-21")),
            None
        );
        let sundays = json!({ "work_days": ["sunday"] });
        assert_eq!(
            next_work_day(&sundays, day("2026-12-21"), day("2026-12-21")),
            Some(day("2026-12-27"))
        );
        assert_eq!(
            next_work_day(
                &json!({ "work_days": [] }),
                day("2026-12-20"),
                day("2026-12-20")
            ),
            None
        );
    }

    fn at(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    #[test]
    fn a_previewed_time_still_applies_after_the_next_five_minute_boundary() {
        let work = at("2026-11-12 09:00");
        let (_, previewed) = todays_start(work, at("2026-11-12 10:04"));
        assert_eq!(previewed, at("2026-11-12 10:05"));
        // A minute after the boundary, the previewed time is still open.
        let (open, cursor) = todays_start(work, at("2026-11-12 10:06"));
        assert_eq!((open, cursor), (previewed, at("2026-11-12 10:10")));
        assert_eq!(todays_start(work, at("2026-11-12 07:00")), (work, work));
    }

    #[test]
    fn recurrences_step_like_rails() {
        let d = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap();
        assert_eq!(
            next_occurrence_date(Some("weekdays"), d(2026, 11, 13), 13),
            Some(d(2026, 11, 16))
        );
        assert_eq!(
            next_occurrence_date(Some("yearly"), d(2026, 1, 1), 1),
            Some(d(2027, 1, 1))
        );
        // Every second week on Monday and Thursday, counted from the due day.
        let fortnightly = Some("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH");
        assert_eq!(
            next_occurrence_date(fortnightly, d(2026, 12, 14), 14),
            Some(d(2026, 12, 17))
        );
        assert_eq!(
            next_occurrence_date(fortnightly, d(2026, 12, 17), 17),
            Some(d(2026, 12, 28))
        );
        assert_eq!(
            next_occurrence_date(Some("FREQ=DAILY;UNTIL=20261215"), d(2026, 12, 15), 15),
            None
        );
        assert_eq!(
            next_occurrence_date(Some("FREQ=YEARLY;INTERVAL=5"), d(2026, 3, 1), 1),
            Some(d(2031, 3, 1))
        );
    }

    /// Each occurrence is made from the one before, as completing it does.
    fn monthly_dates(start: NaiveDate, count: usize) -> Vec<NaiveDate> {
        repeated_dates("monthly", start, count)
    }

    fn repeated_dates(recurrence: &str, start: NaiveDate, count: usize) -> Vec<NaiveDate> {
        let mut f = Fields {
            recurrence: Some(recurrence.into()),
            due_on: Some(start),
            ..Fields::default()
        };
        let mut dates = vec![start];
        for _ in 1..count {
            let (next, repeat_day) = next_occurrence(&f, f.due_on.unwrap()).unwrap();
            f.due_on = Some(next);
            f.repeat_day = repeat_day;
            dates.push(next);
        }
        dates
    }

    #[test]
    fn a_monthly_repeat_returns_to_its_day_after_a_short_month() {
        let d = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap();
        assert_eq!(
            monthly_dates(d(2026, 1, 31), 4),
            [
                d(2026, 1, 31),
                d(2026, 2, 28),
                d(2026, 3, 31),
                d(2026, 4, 30)
            ]
        );
        assert_eq!(
            monthly_dates(d(2027, 12, 30), 4),
            [
                d(2027, 12, 30),
                d(2028, 1, 30),
                d(2028, 2, 29),
                d(2028, 3, 30)
            ]
        );
        assert_eq!(
            monthly_dates(d(2026, 1, 29), 3),
            [d(2026, 1, 29), d(2026, 2, 28), d(2026, 3, 29)]
        );
        // Monthly and yearly rules keep their day the same way.
        assert_eq!(
            repeated_dates("FREQ=MONTHLY;UNTIL=20270101", d(2026, 1, 31), 3),
            [d(2026, 1, 31), d(2026, 2, 28), d(2026, 3, 31)]
        );
        assert_eq!(
            repeated_dates("yearly", d(2028, 2, 29), 3),
            [d(2028, 2, 29), d(2029, 2, 28), d(2030, 2, 28)]
        );
    }

    #[test]
    fn a_monthly_repeat_from_completion_counts_from_the_completion_day() {
        let f = Fields {
            recurrence: Some("monthly".into()),
            repeat_from_completion: true,
            repeat_day: Some(31),
            ..Fields::default()
        };
        let d = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap();
        assert_eq!(
            next_occurrence(&f, d(2026, 3, 10)),
            Some((d(2026, 4, 10), None))
        );
    }

    #[test]
    fn record_refs_need_an_extension_and_an_id() {
        assert!(valid_ref("people/7f73f511-80dc-46ee-b740-81f42efa8db7"));
        assert!(!valid_ref("p/abc"));
        assert!(!valid_ref("People/abc"));
        assert!(!valid_ref("people/"));
        assert!(!valid_ref("bad ref"));
    }
}
