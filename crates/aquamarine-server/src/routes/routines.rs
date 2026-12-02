//! `/routines` and their runs (`Api::V1::RoutinesController` and
//! `Api::V1::RoutineRunsController`). Routines, steps and runs log changes;
//! the `routine_run.finished` webhook is not ported yet (see
//! docs/server-routes.md).
use std::collections::HashMap;

use aquamarine_core::api::routines::{
    Routine as RoutineJson, RoutineDetail, RoutineRun as RunJson, Step as StepJson,
    StepRun as StepRunJson,
};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::projects::{COLORS, page_of};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, preferences, time};

pub struct RoutinesController;

impl Controller for RoutinesController {
    const PATH: &'static str = "routines";
    const READ: Rule = Rule::All(&["read:routines"]);
    const WRITE: Rule = Rule::All(&["write:routines"]);
}

pub struct RoutineRunsController;

impl Controller for RoutineRunsController {
    const PATH: &'static str = "routine_runs";
    const READ: Rule = Rule::All(&["read:routines"]);
    const WRITE: Rule = Rule::All(&["write:routines"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/routines", get(index).post(create))
        .route(
            "/routines/{id}",
            get(show).patch(update).put(update).delete(destroy),
        )
        .route("/routines/{id}/archive", post(archive))
        .route("/routines/{id}/restore", post(restore))
        .route("/routines/{id}/runs", post(start_run))
        .route("/routines/{id}/runs/{run_id}", get(show_run))
        .route("/routines/{id}/runs/{run_id}/advance", post(advance))
        .route("/routines/{id}/runs/{run_id}/defer", post(defer))
        .route("/routines/{id}/runs/{run_id}/abandon", post(abandon))
}

/// `Routine::DAYS` (`CaptureParser::WEEKDAYS`).
const DAYS: &[&str] = &[
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
];

/// `RoutineStep::HISTORY`: the completed runs a prediction looks back on.
const HISTORY: i64 = 7;

/// The keys `routine_params` permits in each of `steps_attributes`.
const STEP_KEYS: &[&str] = &[
    "id",
    "name",
    "icon",
    "estimated_seconds",
    "estimated_minutes",
    "optional",
    "position",
    "page_id",
    "_destroy",
];

pub(crate) const COLUMNS: &str =
    "id, name, icon, color, finish_by, days, position, halfway_cue, sound, archived_at, updated_at";

const STEP_COLUMNS: &str =
    "id, routine_id, name, icon, estimated_seconds, optional, position, page_id";

pub(crate) const RUN_COLUMNS: &str =
    "id, routine_id, started_at, finished_at, target_finish_at, status";

/// A routine as stored, or as a request left it before validation.
#[derive(Clone, PartialEq)]
pub(crate) struct Routine {
    id: Uuid,
    name: Option<String>,
    icon: Option<String>,
    color: Option<String>,
    /// Rails makes `time` columns zone-aware: the local time of day on
    /// 2000-01-01, stored in UTC.
    finish_by: Option<NaiveTime>,
    days: Vec<Option<String>>,
    position: i32,
    halfway_cue: bool,
    sound: bool,
    archived_at: Option<NaiveDateTime>,
    updated_at: NaiveDateTime,
}

impl Routine {
    pub(crate) fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            icon: row.try_get("icon")?,
            color: row.try_get("color")?,
            finish_by: row.try_get("finish_by")?,
            days: row.try_get("days")?,
            position: row.try_get("position")?,
            halfway_cue: row.try_get("halfway_cue")?,
            sound: row.try_get("sound")?,
            archived_at: row.try_get("archived_at")?,
            updated_at: row.try_get("updated_at")?,
        })
    }

    fn same(&self, other: &Self) -> bool {
        Self {
            updated_at: other.updated_at,
            ..self.clone()
        } == *other
    }

    fn json(&self, zone: Tz, steps: Vec<StepJson>) -> RoutineJson {
        RoutineJson {
            id: self.id.to_string(),
            name: self.name.clone().unwrap_or_default(),
            icon: self.icon.clone(),
            color: self.color.clone().unwrap_or_default(),
            days: self
                .days
                .iter()
                .map(|d| d.clone().unwrap_or_default())
                .collect(),
            halfway_cue: self.halfway_cue,
            sound: self.sound,
            position: self.position.into(),
            archived_at: self.archived_at.map(|at| time::json(at, zone)),
            updated_at: time::json(self.updated_at, zone),
            finish_by: self.finish_by.map(|t| {
                zone.from_utc_datetime(&finish_by_date().and_time(t))
                    .format("%H:%M")
                    .to_string()
            }),
            predicted_seconds: steps.iter().map(|s| s.predicted_seconds).sum(),
            steps,
        }
    }

    /// `Routine`'s own validations, in order.
    fn errors(&self, errors: &mut Vec<String>) {
        let name = self.name.as_deref().unwrap_or("");
        if params::blank(name) {
            errors.push("Name can't be blank".into());
        }
        if name.chars().count() > 80 {
            errors.push("Name is too long (maximum is 80 characters)".into());
        }
        if !self.color.as_deref().is_some_and(|c| COLORS.contains(&c)) {
            errors.push("Color is not included in the list".into());
        }
        if self.icon.as_deref().is_some_and(|i| i.chars().count() > 8) {
            errors.push("Icon is too long (maximum is 8 characters)".into());
        }
        if !self
            .days
            .iter()
            .all(|d| d.as_deref().is_some_and(|d| DAYS.contains(&d)))
        {
            errors.push("Days must be weekday names".into());
        }
    }

    /// The routine attributes `routine_params` permits.
    fn assign(&mut self, params: &Params, zone: Tz) {
        if let Some(value) = params.scalar("name") {
            self.name = params::string(value);
        }
        if let Some(value) = params.scalar("icon") {
            self.icon = params::string(value);
        }
        if let Some(value) = params.scalar("color") {
            self.color = params::string(value);
        }
        if let Some(value) = params.scalar("finish_by") {
            self.finish_by =
                clock(value).map(|t| time::local(zone, finish_by_date().and_time(t)).time());
        }
        if let Some(value) = params.scalar("halfway_cue") {
            self.halfway_cue = preferences::boolean(value);
        }
        if let Some(value) = params.scalar("sound") {
            self.sound = preferences::boolean(value);
        }
        if let Some(days) = params.list("days") {
            self.days = days.iter().map(params::string).collect();
        }
    }
}

fn finish_by_date() -> NaiveDate {
    NaiveDate::from_ymd_opt(2000, 1, 1).expect("a valid date")
}

/// A time of day as `ActiveModel::Type::Time` reads one: "H:MM", with
/// optional seconds. `None` for a blank value or one without an hour.
fn clock(value: &Value) -> Option<NaiveTime> {
    if !params::present(value) {
        return None;
    }
    let text = params::to_s(value);
    let text = text.trim();
    ["%H:%M:%S%.f", "%H:%M"]
        .iter()
        .find_map(|f| NaiveTime::parse_from_str(text, f).ok())
}

/// A step as stored, or as a request left it before validation.
#[derive(Clone, PartialEq)]
struct Step {
    id: Uuid,
    name: Option<String>,
    icon: Option<String>,
    estimated_seconds: Option<i64>,
    optional: bool,
    position: i64,
    page_id: Option<Uuid>,
}

impl Step {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            icon: row.try_get("icon")?,
            estimated_seconds: Some(row.try_get::<i32, _>("estimated_seconds")?.into()),
            optional: row.try_get("optional")?,
            position: row.try_get::<i32, _>("position")?.into(),
            page_id: row.try_get("page_id")?,
        })
    }

    fn json(&self, predicted_seconds: i64) -> StepJson {
        StepJson {
            id: self.id.to_string(),
            name: self.name.clone().unwrap_or_default(),
            icon: self.icon.clone(),
            estimated_seconds: self.estimated_seconds.unwrap_or_default(),
            optional: self.optional,
            position: self.position,
            page_id: self.page_id.map(|id| id.to_string()),
            predicted_seconds,
        }
    }
}

/// One step a nested-attributes write touches: a new one (`before` is
/// `None`) or an existing one, perhaps marked for removal.
struct Edit {
    before: Option<Step>,
    step: Step,
    /// `estimated_seconds` as sent, which `numericality` reads.
    estimate: Option<Value>,
    destroy: bool,
}

impl Edit {
    /// A new step: the column defaults.
    fn new() -> Self {
        Self {
            before: None,
            step: Step {
                id: Uuid::nil(),
                name: None,
                icon: None,
                estimated_seconds: Some(300),
                optional: false,
                position: 0,
                page_id: None,
            },
            estimate: None,
            destroy: false,
        }
    }

    fn existing(step: Step) -> Self {
        Self {
            before: Some(step.clone()),
            step,
            estimate: None,
            destroy: false,
        }
    }

    fn assign(&mut self, attributes: &Map<String, Value>) {
        for (key, value) in attributes {
            match key.as_str() {
                "name" => self.step.name = params::string(value),
                "icon" => self.step.icon = params::string(value),
                "estimated_seconds" => {
                    self.step.estimated_seconds = params::integer(value);
                    self.estimate = Some(value.clone());
                }
                "optional" => self.step.optional = preferences::boolean(value),
                "position" => self.step.position = params::integer(value).unwrap_or(0),
                "page_id" => {
                    self.step.page_id = Uuid::parse_str(&params::to_s(value)).ok();
                }
                _ => {}
            }
        }
    }

    /// Whether autosave writes it: new or changed, and not removed.
    fn saves(&self) -> bool {
        !self.destroy && self.before.as_ref() != Some(&self.step)
    }

    /// `RoutineStep`'s validations, as the routine reports them.
    fn errors(&self, errors: &mut Vec<String>) {
        let name = self.step.name.as_deref().unwrap_or("");
        if params::blank(name) {
            errors.push("Steps name can't be blank".into());
        }
        if name.chars().count() > 120 {
            errors.push("Steps name is too long (maximum is 120 characters)".into());
        }
        let raw = self
            .estimate
            .clone()
            .unwrap_or_else(|| json!(self.step.estimated_seconds));
        match params::number(&raw) {
            None => errors.push("Steps estimated seconds is not a number".into()),
            Some(n) if !(10.0..=28800.0).contains(&n) => {
                errors.push("Steps estimated seconds must be in 10..28800".into());
            }
            Some(_) => {}
        }
        if self
            .step
            .icon
            .as_deref()
            .is_some_and(|i| i.chars().count() > 8)
        {
            errors.push("Steps icon is too long (maximum is 8 characters)".into());
        }
    }
}

/// `routine_params[:steps_attributes]`: each step with only the permitted
/// scalar keys, `estimated_minutes` turned into `estimated_seconds` when
/// that is blank, and `page_id` checked against the workspace's pages.
async fn step_params(
    params: &Params,
    conn: &mut PgConnection,
    account_id: Uuid,
) -> Result<Vec<Map<String, Value>>, ApiError> {
    let Some(Value::Array(items)) = params.get("steps_attributes") else {
        return Ok(vec![]);
    };
    let mut steps = Vec::new();
    for item in items.iter().filter_map(Value::as_object) {
        let mut step: Map<String, Value> = item
            .iter()
            .filter(|(k, v)| {
                STEP_KEYS.contains(&k.as_str()) && !matches!(v, Value::Array(_) | Value::Object(_))
            })
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let minutes = step.remove("estimated_minutes");
        if minutes.as_ref().is_some_and(params::present)
            && !step.get("estimated_seconds").is_some_and(params::present)
        {
            let seconds = (to_f(minutes.as_ref().unwrap_or(&Value::Null)) * 60.0).round();
            step.insert("estimated_seconds".into(), json!(seconds as i64));
        }
        if let Some(page) = step.get("page_id").filter(|v| params::present(v)) {
            let id = page_of(conn, account_id, page).await?;
            step.insert("page_id".into(), Value::String(id.to_string()));
        }
        steps.push(step);
    }
    Ok(steps)
}

/// Ruby's `to_f`: a string's leading number, 0.0 when it has none.
fn to_f(value: &Value) -> f64 {
    match value {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => {
            let s = s.trim_start();
            let bytes = s.as_bytes();
            let mut end = 0;
            let mut seen_digit = false;
            let mut seen_dot = false;
            if matches!(bytes.first(), Some(b'+' | b'-')) {
                end = 1;
            }
            while end < bytes.len() {
                match bytes[end] {
                    b'0'..=b'9' => seen_digit = true,
                    b'.' if !seen_dot => seen_dot = true,
                    _ => break,
                }
                end += 1;
            }
            if seen_digit {
                s[..end].trim_end_matches('.').parse().unwrap_or(0.0)
            } else {
                0.0
            }
        }
        _ => 0.0,
    }
}

/// `accepts_nested_attributes_for :steps, allow_destroy: true`: a step
/// without an id is added unless it is marked `_destroy`; one with an id
/// must be a step of this routine.
async fn nested(
    conn: &mut PgConnection,
    routine_id: Option<Uuid>,
    inputs: &[Map<String, Value>],
) -> Result<Vec<Edit>, ApiError> {
    let ids: Vec<Uuid> = inputs
        .iter()
        .filter_map(|a| a.get("id"))
        .filter_map(|id| Uuid::parse_str(&params::to_s(id)).ok())
        .collect();
    let existing = match routine_id {
        Some(routine_id) if !ids.is_empty() => sqlx::query(&format!(
            "SELECT {STEP_COLUMNS} FROM routine_steps WHERE routine_id = $1 AND id = ANY($2)"
        ))
        .bind(routine_id)
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(Step::from)
        .collect::<Result<Vec<_>, _>>()?,
        _ => vec![],
    };
    let mut edits: Vec<Edit> = Vec::new();
    for attributes in inputs {
        let destroy = attributes.get("_destroy").is_some_and(preferences::boolean);
        let Some(id) = attributes.get("id").filter(|v| params::present(v)) else {
            if !destroy {
                let mut edit = Edit::new();
                edit.assign(attributes);
                edits.push(edit);
            }
            continue;
        };
        let id = params::to_s(id);
        let index = match edits
            .iter()
            .position(|e| e.before.as_ref().is_some_and(|b| b.id.to_string() == id))
        {
            Some(index) => index,
            None => {
                let step = existing
                    .iter()
                    .find(|s| s.id.to_string() == id)
                    .ok_or_else(ApiError::not_found)?;
                edits.push(Edit::existing(step.clone()));
                edits.len() - 1
            }
        };
        edits[index].assign(attributes);
        if destroy {
            edits[index].destroy = true;
        }
    }
    Ok(edits)
}

/// A timestamp after `last`, so steps written together keep their order
/// under `ORDER BY position, created_at`.
fn stamp_after(last: &mut NaiveDateTime) -> NaiveDateTime {
    let now = time::now();
    *last = if now > *last {
        now
    } else {
        *last + TimeDelta::microseconds(1)
    };
    *last
}

/// Validates and saves a routine with its step edits, as `create!` and
/// `update!` do with autosaved nested steps; answers the routine's id.
async fn save(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    before: Option<&Routine>,
    routine: &Routine,
    edits: &[Edit],
) -> Result<Uuid, ApiError> {
    // Autosave validates the steps before the routine's own validations.
    let mut errors = Vec::new();
    for edit in edits.iter().filter(|e| e.saves()) {
        edit.errors(&mut errors);
    }
    routine.errors(&mut errors);
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let mut stamp = time::now();
    let id = match before {
        None => {
            let id: Uuid = sqlx::query_scalar(
                "INSERT INTO routines (account_id, name, icon, color, finish_by, days, position, \
                 halfway_cue, sound, created_at, updated_at) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) RETURNING id",
            )
            .bind(account_id)
            .bind(&routine.name)
            .bind(&routine.icon)
            .bind(&routine.color)
            .bind(routine.finish_by)
            .bind(&routine.days)
            .bind(routine.position)
            .bind(routine.halfway_cue)
            .bind(routine.sound)
            .bind(stamp)
            .fetch_one(&mut *conn)
            .await?;
            changes.created("Routine", id);
            id
        }
        Some(before) => {
            changes.updated("Routine", routine.id);
            if !routine.same(before) {
                sqlx::query(
                    "UPDATE routines SET name = $2, icon = $3, color = $4, finish_by = $5, days = $6, \
                     position = $7, halfway_cue = $8, sound = $9, archived_at = $10, updated_at = $11 \
                     WHERE id = $1",
                )
                .bind(routine.id)
                .bind(&routine.name)
                .bind(&routine.icon)
                .bind(&routine.color)
                .bind(routine.finish_by)
                .bind(&routine.days)
                .bind(routine.position)
                .bind(routine.halfway_cue)
                .bind(routine.sound)
                .bind(routine.archived_at)
                .bind(stamp)
                .execute(&mut *conn)
                .await?;
            }
            routine.id
        }
    };
    for edit in edits.iter().filter(|e| e.saves()) {
        let step = &edit.step;
        let at = stamp_after(&mut stamp);
        let estimated = step.estimated_seconds.and_then(|s| i32::try_from(s).ok());
        let position = i32::try_from(step.position).unwrap_or(i32::MAX);
        if edit.before.is_none() {
            let step_id: Uuid = sqlx::query_scalar(
                "INSERT INTO routine_steps (account_id, routine_id, name, icon, estimated_seconds, \
                 optional, position, page_id, created_at, updated_at) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id",
            )
            .bind(account_id)
            .bind(id)
            .bind(&step.name)
            .bind(&step.icon)
            .bind(estimated)
            .bind(step.optional)
            .bind(position)
            .bind(step.page_id)
            .bind(at)
            .fetch_one(&mut *conn)
            .await?;
            changes.created("RoutineStep", step_id);
        } else {
            sqlx::query(
                "UPDATE routine_steps SET name = $2, icon = $3, estimated_seconds = $4, optional = $5, \
                 position = $6, page_id = $7, updated_at = $8 WHERE id = $1",
            )
            .bind(step.id)
            .bind(&step.name)
            .bind(&step.icon)
            .bind(estimated)
            .bind(step.optional)
            .bind(position)
            .bind(step.page_id)
            .bind(at)
            .execute(&mut *conn)
            .await?;
            changes.updated("RoutineStep", step.id);
        }
    }
    // Autosave removes marked steps after saving the rest.
    for edit in edits.iter().filter(|e| e.destroy) {
        destroy_steps(conn, changes, &[edit.step.id]).await?;
    }
    Ok(id)
}

/// A routine the server makes itself; `steps` are `(name, estimated_seconds)`.
pub(crate) struct NewRoutine<'a> {
    pub name: &'a str,
    pub icon: &'a str,
    pub color: &'a str,
    pub days: &'a [&'a str],
    pub steps: &'a [(&'a str, i64)],
}

/// `account.routines.create!` and then `routine.steps.create!` for each step.
pub(crate) async fn create_routine(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    new: NewRoutine<'_>,
) -> Result<Uuid, ApiError> {
    let NewRoutine {
        name,
        icon,
        color,
        days,
        steps,
    } = new;
    let routine = Routine {
        id: Uuid::nil(),
        name: Some(name.into()),
        icon: Some(icon.into()),
        color: Some(color.into()),
        finish_by: None,
        days: days.iter().map(|d| Some(d.to_string())).collect(),
        position: 0,
        halfway_cue: true,
        sound: true,
        archived_at: None,
        updated_at: time::now(),
    };
    let edits: Vec<Edit> = steps
        .iter()
        .enumerate()
        .map(|(i, (name, seconds))| {
            let mut edit = Edit::new();
            edit.step.name = Some(name.to_string());
            edit.step.estimated_seconds = Some(*seconds);
            edit.estimate = Some(Value::from(*seconds));
            edit.step.position = i as i64;
            edit
        })
        .collect();
    save(conn, changes, account_id, None, &routine, &edits).await
}

/// Steps go with their step runs (`dependent: :destroy`).
async fn destroy_steps(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ids: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM routine_step_runs WHERE routine_step_id = ANY($1)")
        .bind(ids)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM routine_steps WHERE id = ANY($1)")
        .bind(ids)
        .execute(&mut *conn)
        .await?;
    for id in ids {
        changes.deleted("RoutineStep", *id);
    }
    Ok(())
}

/// `account.routines.find(id)`.
async fn find(conn: &mut PgConnection, account_id: Uuid, id: &str) -> Result<Routine, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM routines WHERE account_id = $1 AND id = $2"
    ))
    .bind(account_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Routine::from(&row)?)
}

/// The steps of `routines` in `routine.steps` order, with their routine.
async fn steps_of(
    conn: &mut PgConnection,
    routines: &[Uuid],
) -> Result<Vec<(Uuid, Step)>, sqlx::Error> {
    sqlx::query(&format!(
        "SELECT {STEP_COLUMNS} FROM routine_steps WHERE routine_id = ANY($1) \
         ORDER BY position, created_at"
    ))
    .bind(routines)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| Ok((row.try_get("routine_id")?, Step::from(row)?)))
    .collect()
}

/// `RoutineStep#recent_actuals` for each step: the actual seconds of its
/// last few completed runs.
async fn recent_actuals(
    conn: &mut PgConnection,
    steps: &[Uuid],
) -> Result<HashMap<Uuid, Vec<i64>>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT routine_step_id, started_at, ended_at, paused_seconds FROM ( \
           SELECT routine_step_id, started_at, ended_at, paused_seconds, \
             ROW_NUMBER() OVER (PARTITION BY routine_step_id ORDER BY ended_at DESC) AS history_rank \
           FROM routine_step_runs \
           WHERE outcome = 'done' AND started_at IS NOT NULL AND routine_step_id = ANY($1)) ranked \
         WHERE history_rank <= $2",
    )
    .bind(steps)
    .bind(HISTORY)
    .fetch_all(&mut *conn)
    .await?;
    let now = time::now();
    let mut actuals: HashMap<Uuid, Vec<i64>> = HashMap::new();
    for row in rows {
        let started: NaiveDateTime = row.try_get("started_at")?;
        let ended: Option<NaiveDateTime> = row.try_get("ended_at")?;
        let paused: i32 = row.try_get("paused_seconds")?;
        actuals
            .entry(row.try_get("routine_step_id")?)
            .or_default()
            .push(seconds(ended.unwrap_or(now), started) - i64::from(paused));
    }
    Ok(actuals)
}

/// `RoutineStep#predicted_seconds`: the median of the recent runs once
/// there are two, else the estimate.
fn predicted(estimated: i64, samples: &[i64]) -> i64 {
    if samples.len() < 2 {
        return estimated;
    }
    let mut sorted = samples.to_vec();
    sorted.sort_unstable();
    let mid = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        ((sorted[mid - 1] + sorted[mid]) as f64 / 2.0).round() as i64
    }
}

/// Ruby's `(later - earlier).to_i`: whole seconds, toward zero.
pub(crate) fn seconds(later: NaiveDateTime, earlier: NaiveDateTime) -> i64 {
    (later - earlier).num_microseconds().unwrap_or(0) / 1_000_000
}

/// The steps of a routine with their predictions, in order.
async fn predicted_steps(
    conn: &mut PgConnection,
    routines: &[Uuid],
) -> Result<Vec<(Uuid, Step, i64)>, sqlx::Error> {
    let steps = steps_of(conn, routines).await?;
    let ids: Vec<Uuid> = steps.iter().map(|(_, s)| s.id).collect();
    let actuals = recent_actuals(conn, &ids).await?;
    Ok(steps
        .into_iter()
        .map(|(routine_id, step)| {
            let samples = actuals.get(&step.id).map_or(&[][..], Vec::as_slice);
            let prediction = predicted(step.estimated_seconds.unwrap_or_default(), samples);
            (routine_id, step, prediction)
        })
        .collect())
}

/// `RoutineReminderJob`: a routine with a finish-by time that is due today
/// gets one notification in the ten minutes after its predicted start.
pub(crate) async fn remind(pool: &sqlx::PgPool) -> Result<(), crate::queue::Failure> {
    for (account, ws) in crate::reports::onboarded(pool).await? {
        if !preferences::boolean(&preferences::get(&account.preferences, "routine_reminders")) {
            continue;
        }
        let zone = ws.zone;
        let now = time::now();
        let today = time::today(zone);
        let weekday = today.format("%A").to_string().to_lowercase();
        let mut conn = pool.acquire().await?;
        let routines = sqlx::query(&format!(
            "SELECT {COLUMNS} FROM routines WHERE account_id = $1 AND archived_at IS NULL \
             AND finish_by IS NOT NULL ORDER BY position, created_at"
        ))
        .bind(account.id)
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(Routine::from)
        .collect::<Result<Vec<_>, _>>()?;
        let routines: Vec<Routine> = routines
            .into_iter()
            .filter(|r| r.days.iter().flatten().any(|d| *d == weekday))
            .collect();
        if routines.is_empty() {
            continue;
        }
        let ids: Vec<Uuid> = routines.iter().map(|r| r.id).collect();
        let mut required: HashMap<Uuid, i64> = HashMap::new();
        for (routine_id, step, prediction) in predicted_steps(&mut conn, &ids).await? {
            if !step.optional {
                *required.entry(routine_id).or_default() += prediction;
            }
        }
        let (day_start, day_end) = super::tasks::day_range(today, zone);
        for routine in routines {
            let Some(finish_by) = routine.finish_by else {
                continue;
            };
            let clock = zone
                .from_utc_datetime(&finish_by_date().and_time(finish_by))
                .naive_local()
                .time();
            let finish = time::local(zone, today.and_time(clock));
            let start_at =
                finish - TimeDelta::seconds(required.get(&routine.id).copied().unwrap_or_default());
            if !(start_at <= now && start_at > now - TimeDelta::minutes(10)) {
                continue;
            }
            let name = routine.name.clone().unwrap_or_default();
            let pattern = format!("{}:%", super::pages::like_escape(&name));
            let sent: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM notifications WHERE account_id = $1 \
                 AND kind = 'routine_due' AND created_at BETWEEN $2 AND $3 AND title LIKE $4)",
            )
            .bind(account.id)
            .bind(day_start)
            .bind(day_end)
            .bind(&pattern)
            .fetch_one(&mut *conn)
            .await?;
            if sent {
                continue;
            }
            let stamp = time::now();
            sqlx::query(
                "INSERT INTO notifications (account_id, kind, title, path, created_at, updated_at) \
                 VALUES ($1, 'routine_due', $2, $3, $4, $4)",
            )
            .bind(account.id)
            .bind(format!(
                "{name}: start now to finish by {}",
                clock.format("%H:%M")
            ))
            .bind(format!("/{}/routines/{}/runs/new", account.id, routine.id))
            .bind(stamp)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/// The routines as the API answers them, with their steps' predictions
/// (`Routine.with_predictions`).
pub(crate) async fn serialize(
    conn: &mut PgConnection,
    zone: Tz,
    routines: &[Routine],
) -> Result<Vec<RoutineJson>, sqlx::Error> {
    let ids: Vec<Uuid> = routines.iter().map(|r| r.id).collect();
    let mut steps: HashMap<Uuid, Vec<StepJson>> = HashMap::new();
    for (routine_id, step, prediction) in predicted_steps(conn, &ids).await? {
        steps
            .entry(routine_id)
            .or_default()
            .push(step.json(prediction));
    }
    Ok(routines
        .iter()
        .map(|r| r.json(zone, steps.remove(&r.id).unwrap_or_default()))
        .collect())
}

async fn one(
    conn: &mut PgConnection,
    zone: Tz,
    routine: &Routine,
) -> Result<RoutineJson, sqlx::Error> {
    Ok(serialize(conn, zone, std::slice::from_ref(routine))
        .await?
        .remove(0))
}

/// `GET /routines`: active routines; `archived=1` lists the archived ones
/// with them.
async fn index(
    ctx: Ctx<RoutinesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Vec<RoutineJson>>, ApiError> {
    let filter = if params.present("archived") {
        ""
    } else {
        "AND archived_at IS NULL"
    };
    let mut conn = state.pool.acquire().await?;
    let routines = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM routines WHERE account_id = $1 {filter} ORDER BY position, created_at"
    ))
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(Routine::from)
    .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(serialize(&mut conn, ctx.zone, &routines).await?))
}

/// `GET /routines/:id`: the routine with its running run's id.
async fn show(
    ctx: Ctx<RoutinesController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<RoutineDetail>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let routine = find(&mut conn, ctx.account.id, &id).await?;
    let running = running_run(&mut conn, routine.id).await?;
    Ok(Json(RoutineDetail {
        routine: one(&mut conn, ctx.zone, &routine).await?,
        running_run_id: running.map(|id| id.to_string()),
    }))
}

/// `POST /routines`: placed after every other routine, archived ones too.
async fn create(
    ctx: Ctx<RoutinesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<RoutineJson>), ApiError> {
    let mut tx = state.pool.begin().await?;
    let inputs = step_params(&params, &mut tx, ctx.account.id).await?;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM routines WHERE account_id = $1")
        .bind(ctx.account.id)
        .fetch_one(&mut *tx)
        .await?;
    let mut routine = Routine {
        id: Uuid::nil(),
        name: None,
        icon: None,
        color: Some("blue".into()),
        finish_by: None,
        days: vec![],
        position: i32::try_from(count).unwrap_or(i32::MAX),
        halfway_cue: true,
        sound: true,
        archived_at: None,
        updated_at: time::now(),
    };
    routine.assign(&params, ctx.zone);
    let edits = nested(&mut tx, None, &inputs).await?;
    let mut changes = Changes::new(ctx.account.id);
    let id = save(
        &mut tx,
        &mut changes,
        ctx.account.id,
        None,
        &routine,
        &edits,
    )
    .await?;
    let events = changes.save(&mut tx).await?;
    let routine = find(&mut tx, ctx.account.id, &id.to_string()).await?;
    let json = one(&mut tx, ctx.zone, &routine).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, Json(json)))
}

/// `PATCH` and `PUT /routines/:id`.
async fn update(
    ctx: Ctx<RoutinesController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<RoutineJson>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let before = find(&mut tx, ctx.account.id, &id).await?;
    let inputs = step_params(&params, &mut tx, ctx.account.id).await?;
    let mut routine = before.clone();
    routine.assign(&params, ctx.zone);
    let edits = nested(&mut tx, Some(before.id), &inputs).await?;
    let mut changes = Changes::new(ctx.account.id);
    save(
        &mut tx,
        &mut changes,
        ctx.account.id,
        Some(&before),
        &routine,
        &edits,
    )
    .await?;
    let events = changes.save(&mut tx).await?;
    let routine = find(&mut tx, ctx.account.id, &id).await?;
    let json = one(&mut tx, ctx.zone, &routine).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(json))
}

/// `DELETE /routines/:id`: its steps and runs go with it.
async fn destroy(
    ctx: Ctx<RoutinesController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let routine = find(&mut tx, ctx.account.id, &id).await?;
    let mut changes = Changes::new(ctx.account.id);
    changes.deleted("Routine", routine.id);
    let steps: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM routine_steps WHERE routine_id = $1 ORDER BY position, created_at",
    )
    .bind(routine.id)
    .fetch_all(&mut *tx)
    .await?;
    destroy_steps(&mut tx, &mut changes, &steps).await?;
    let runs: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM routine_runs WHERE routine_id = $1 ORDER BY started_at DESC",
    )
    .bind(routine.id)
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM routine_step_runs WHERE routine_run_id = ANY($1)")
        .bind(&runs)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM routine_runs WHERE id = ANY($1)")
        .bind(&runs)
        .execute(&mut *tx)
        .await?;
    for run in &runs {
        changes.deleted("RoutineRun", *run);
    }
    sqlx::query("DELETE FROM routines WHERE id = $1")
        .bind(routine.id)
        .execute(&mut *tx)
        .await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

async fn archive(
    ctx: Ctx<RoutinesController>,
    state: State<AppState>,
    id: Path<String>,
) -> Result<Json<RoutineJson>, ApiError> {
    set_archived(ctx, state, id, Some(time::now())).await
}

async fn restore(
    ctx: Ctx<RoutinesController>,
    state: State<AppState>,
    id: Path<String>,
) -> Result<Json<RoutineJson>, ApiError> {
    set_archived(ctx, state, id, None).await
}

async fn set_archived(
    ctx: Ctx<RoutinesController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    archived_at: Option<NaiveDateTime>,
) -> Result<Json<RoutineJson>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let before = find(&mut tx, ctx.account.id, &id).await?;
    let mut routine = before.clone();
    routine.archived_at = archived_at;
    let mut changes = Changes::new(ctx.account.id);
    save(
        &mut tx,
        &mut changes,
        ctx.account.id,
        Some(&before),
        &routine,
        &[],
    )
    .await?;
    let events = changes.save(&mut tx).await?;
    let routine = find(&mut tx, ctx.account.id, &id).await?;
    let json = one(&mut tx, ctx.zone, &routine).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(json))
}

/// `Routine#running_run`: the latest run still running.
pub(crate) async fn running_run(
    conn: &mut PgConnection,
    routine_id: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT id FROM routine_runs WHERE routine_id = $1 AND status = 'running' \
         ORDER BY started_at DESC LIMIT 1",
    )
    .bind(routine_id)
    .fetch_optional(&mut *conn)
    .await
}

struct Run {
    id: Uuid,
    routine_id: Uuid,
    started_at: NaiveDateTime,
    finished_at: Option<NaiveDateTime>,
    target_finish_at: Option<NaiveDateTime>,
    status: String,
}

impl Run {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            routine_id: row.try_get("routine_id")?,
            started_at: row.try_get("started_at")?,
            finished_at: row.try_get("finished_at")?,
            target_finish_at: row.try_get("target_finish_at")?,
            status: row.try_get("status")?,
        })
    }

    fn running(&self) -> bool {
        self.status == "running"
    }
}

/// A step run with the name, icon and `optional` of its step.
struct StepRun {
    id: Uuid,
    step_id: Uuid,
    name: Option<String>,
    icon: Option<String>,
    optional: bool,
    position: i32,
    predicted_seconds: i32,
    started_at: Option<NaiveDateTime>,
    ended_at: Option<NaiveDateTime>,
    outcome: Option<String>,
    paused_seconds: i32,
}

impl StepRun {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            step_id: row.try_get("routine_step_id")?,
            name: row.try_get("name")?,
            icon: row.try_get("icon")?,
            optional: row.try_get::<Option<bool>, _>("optional")?.unwrap_or(false),
            position: row.try_get("position")?,
            predicted_seconds: row.try_get("predicted_seconds")?,
            started_at: row.try_get("started_at")?,
            ended_at: row.try_get("ended_at")?,
            outcome: row.try_get("outcome")?,
            paused_seconds: row.try_get("paused_seconds")?,
        })
    }

    fn open(&self) -> bool {
        self.ended_at.is_none() && self.outcome.is_none()
    }

    fn elapsed(&self, now: NaiveDateTime) -> i64 {
        let Some(started) = self.started_at else {
            return 0;
        };
        seconds(self.ended_at.unwrap_or(now), started) - i64::from(self.paused_seconds)
    }

    fn json(&self, zone: Tz, now: NaiveDateTime) -> StepRunJson {
        StepRunJson {
            id: self.id.to_string(),
            step_id: Some(self.step_id.to_string()),
            name: self.name.clone().unwrap_or_default(),
            icon: self.icon.clone(),
            optional: self.optional,
            position: self.position.into(),
            predicted_seconds: self.predicted_seconds.into(),
            started_at: self.started_at.map(|at| time::json(at, zone)),
            ended_at: self.ended_at.map(|at| time::json(at, zone)),
            outcome: self.outcome.clone(),
            elapsed_seconds: self.elapsed(now),
        }
    }
}

/// `routine.runs.find(id)`.
async fn find_run(conn: &mut PgConnection, routine_id: Uuid, id: &str) -> Result<Run, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {RUN_COLUMNS} FROM routine_runs WHERE routine_id = $1 AND id = $2"
    ))
    .bind(routine_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Run::from(&row)?)
}

/// `run.step_runs`, in position order.
async fn step_runs(conn: &mut PgConnection, run_id: Uuid) -> Result<Vec<StepRun>, sqlx::Error> {
    Ok(step_runs_of(conn, &[run_id])
        .await?
        .remove(&run_id)
        .unwrap_or_default())
}

/// The step runs of each of `runs`, in position order.
async fn step_runs_of(
    conn: &mut PgConnection,
    runs: &[Uuid],
) -> Result<HashMap<Uuid, Vec<StepRun>>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT sr.id, sr.routine_run_id, sr.routine_step_id, s.name, s.icon, s.optional, \
         sr.position, sr.predicted_seconds, sr.started_at, sr.ended_at, sr.outcome, \
         sr.paused_seconds \
         FROM routine_step_runs sr LEFT JOIN routine_steps s ON s.id = sr.routine_step_id \
         WHERE sr.routine_run_id = ANY($1) ORDER BY sr.position, sr.created_at",
    )
    .bind(runs)
    .fetch_all(&mut *conn)
    .await?;
    let mut by_run: HashMap<Uuid, Vec<StepRun>> = HashMap::new();
    for row in &rows {
        by_run
            .entry(row.try_get("routine_run_id")?)
            .or_default()
            .push(StepRun::from(row)?);
    }
    Ok(by_run)
}

/// `RoutineRun#current_step_run`: the first open step of a running run.
fn current(run: &Run, steps: &[StepRun]) -> Option<usize> {
    if run.running() {
        steps.iter().position(StepRun::open)
    } else {
        None
    }
}

/// The run as a webhook payload carries it, in UTC; `None` once deleted.
pub(crate) async fn webhook_record(
    conn: &mut PgConnection,
    id: Uuid,
) -> Result<Option<String>, ApiError> {
    let found: Option<Uuid> = sqlx::query_scalar("SELECT id FROM routine_runs WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    if found.is_none() {
        return Ok(None);
    }
    let run = run_json(conn, Tz::UTC, id).await?;
    Ok(Some(serde_json::to_string(&run).expect("a run serializes")))
}

/// The run as the API answers it.
async fn run_json(conn: &mut PgConnection, zone: Tz, run_id: Uuid) -> Result<RunJson, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {RUN_COLUMNS} FROM routine_runs WHERE id = $1"
    ))
    .bind(run_id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(runs_json(conn, zone, std::slice::from_ref(&row))
        .await?
        .remove(0))
}

/// Runs as the API answers them, from rows of `RUN_COLUMNS`.
pub(crate) async fn runs_json(
    conn: &mut PgConnection,
    zone: Tz,
    rows: &[PgRow],
) -> Result<Vec<RunJson>, sqlx::Error> {
    let runs = rows.iter().map(Run::from).collect::<Result<Vec<_>, _>>()?;
    let ids: Vec<Uuid> = runs.iter().map(|r| r.id).collect();
    let mut steps = step_runs_of(conn, &ids).await?;
    let now = time::now();
    Ok(runs
        .iter()
        .map(|run| run_value(run, &steps.remove(&run.id).unwrap_or_default(), zone, now))
        .collect())
}

fn run_value(run: &Run, steps: &[StepRun], zone: Tz, now: NaiveDateTime) -> RunJson {
    let cur = current(run, steps);
    let (predicted_finish_at, behind_seconds) = if run.running() {
        // Optional steps not yet started are the first to drop when time is
        // short, so they do not count against the finish.
        let mut remaining: i64 = steps
            .iter()
            .enumerate()
            .filter(|(_, s)| s.open())
            .map(|(i, s)| {
                if Some(i) == cur || !s.optional {
                    i64::from(s.predicted_seconds)
                } else {
                    0
                }
            })
            .sum();
        if let Some(i) = cur {
            remaining -= steps[i]
                .elapsed(now)
                .min(i64::from(steps[i].predicted_seconds));
        }
        let finish = now + TimeDelta::seconds(remaining);
        let behind = run.target_finish_at.map_or(0, |t| seconds(finish, t));
        (Some(time::json(finish, zone)), Some(behind))
    } else {
        (None, None)
    };
    RunJson {
        id: run.id.to_string(),
        routine_id: run.routine_id.to_string(),
        started_at: time::json(run.started_at, zone),
        finished_at: run.finished_at.map(|at| time::json(at, zone)),
        target_finish_at: run.target_finish_at.map(|at| time::json(at, zone)),
        status: run.status.clone(),
        predicted_finish_at,
        behind_seconds,
        current_step_run_id: cur.map(|i| steps[i].id.to_string()),
        steps: steps.iter().map(|s| s.json(zone, now)).collect(),
    }
}

/// `Time.zone.parse`: a date and time, or a bare time of day today.
pub(crate) fn moment(text: &str, zone: Tz) -> Option<NaiveDateTime> {
    time::parse_time(text, zone).or_else(|| {
        let clock = clock(&Value::String(text.into()))?;
        Some(time::local(zone, time::today(zone).and_time(clock)))
    })
}

/// `POST /routines/:id/runs`: the run in progress, or a new one with its
/// first step started. With `finish_by` the required steps' predictions
/// shrink to fit, to no less than a quarter.
async fn start_run(
    ctx: Ctx<RoutineRunsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<(StatusCode, Json<RunJson>), ApiError> {
    let mut tx = state.pool.begin().await?;
    let routine = find(&mut tx, ctx.account.id, &id).await?;
    let finish_by = if params.present("finish_by") {
        moment(&params.text("finish_by"), ctx.zone)
    } else {
        None
    };
    let mut changes = Changes::new(ctx.account.id);
    let run_id = match running_run(&mut tx, routine.id).await? {
        Some(run_id) => run_id,
        None => start(&mut tx, &mut changes, ctx.account.id, routine.id, finish_by).await?,
    };
    let events = changes.save(&mut tx).await?;
    let json = run_json(&mut tx, ctx.zone, run_id).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, Json(json)))
}

/// `Routine#start!`.
pub(crate) async fn start(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    routine_id: Uuid,
    finish_by: Option<NaiveDateTime>,
) -> Result<Uuid, sqlx::Error> {
    let steps = predicted_steps(conn, &[routine_id]).await?;
    let now = time::now();
    let required: i64 = steps
        .iter()
        .filter(|(_, s, _)| !s.optional)
        .map(|(_, _, p)| p)
        .sum();
    let scale = match finish_by.map(|f| seconds(f, now)) {
        Some(budget) if required > 0 => (budget as f64 / required as f64).clamp(0.25, 1.0),
        _ => 1.0,
    };
    let run_id: Uuid = sqlx::query_scalar(
        "INSERT INTO routine_runs (account_id, routine_id, started_at, target_finish_at, status, \
         created_at, updated_at) VALUES ($1, $2, $3, $4, 'running', $3, $3) RETURNING id",
    )
    .bind(account_id)
    .bind(routine_id)
    .bind(now)
    .bind(finish_by)
    .fetch_one(&mut *conn)
    .await?;
    changes.created("RoutineRun", run_id);
    for (index, (_, step, prediction)) in steps.iter().enumerate() {
        let predicted = (*prediction as f64 * scale).round() as i64;
        sqlx::query(
            "INSERT INTO routine_step_runs (account_id, routine_run_id, routine_step_id, position, \
             predicted_seconds, started_at, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $7)",
        )
        .bind(account_id)
        .bind(run_id)
        .bind(step.id)
        .bind(i32::try_from(index).unwrap_or(i32::MAX))
        .bind(i32::try_from(predicted).unwrap_or(i32::MAX))
        .bind((index == 0).then_some(now))
        .bind(now)
        .execute(&mut *conn)
        .await?;
    }
    Ok(run_id)
}

async fn show_run(
    ctx: Ctx<RoutineRunsController>,
    State(state): State<AppState>,
    Path((id, run_id)): Path<(String, String)>,
) -> Result<Json<RunJson>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let routine = find(&mut conn, ctx.account.id, &id).await?;
    let run = find_run(&mut conn, routine.id, &run_id).await?;
    Ok(Json(run_json(&mut conn, ctx.zone, run.id).await?))
}

pub(crate) enum Action {
    Advance(&'static str),
    Defer,
    Abandon,
}

async fn apply(
    conn: &mut PgConnection,
    changes: &mut Changes,
    run: &Run,
    action: Action,
) -> Result<(), sqlx::Error> {
    match action {
        Action::Advance(outcome) => complete_current(conn, changes, run, outcome).await,
        Action::Defer => defer_current(conn, run).await,
        Action::Abandon => abandon_run(conn, changes, run).await,
    }
}

/// `action` on the routine's running run, answered as the API answers it;
/// `None` when no run is going.
pub(crate) async fn change_running(
    conn: &mut PgConnection,
    changes: &mut Changes,
    zone: Tz,
    routine_id: Uuid,
    action: Action,
) -> Result<Option<RunJson>, ApiError> {
    let Some(run_id) = running_run(conn, routine_id).await? else {
        return Ok(None);
    };
    let run = find_run(conn, routine_id, &run_id.to_string()).await?;
    apply(conn, changes, &run, action).await?;
    Ok(Some(run_json(conn, zone, run.id).await?))
}

/// Finds the run, applies `action` in one transaction and answers the run.
async fn act(
    ctx: Ctx<RoutineRunsController>,
    state: AppState,
    id: String,
    run_id: String,
    action: Action,
) -> Result<Json<RunJson>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let routine = find(&mut tx, ctx.account.id, &id).await?;
    let run = find_run(&mut tx, routine.id, &run_id).await?;
    let mut changes = Changes::new(ctx.account.id);
    apply(&mut tx, &mut changes, &run, action).await?;
    let events = changes.save(&mut tx).await?;
    let json = run_json(&mut tx, ctx.zone, run.id).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(json))
}

/// `POST .../advance`: ends the current step with `outcome` ("done"
/// unless "skipped") and starts the next; after the last one the run is
/// finished. A run with no current step, running or not, is finished.
async fn advance(
    ctx: Ctx<RoutineRunsController>,
    State(state): State<AppState>,
    Path((id, run_id)): Path<(String, String)>,
    params: Params,
) -> Result<Json<RunJson>, ApiError> {
    let outcome = match params.get("outcome").and_then(Value::as_str) {
        Some("skipped") => "skipped",
        _ => "done",
    };
    act(ctx, state, id, run_id, Action::Advance(outcome)).await
}

/// `RoutineRun#complete_current!`.
async fn complete_current(
    conn: &mut PgConnection,
    changes: &mut Changes,
    run: &Run,
    outcome: &str,
) -> Result<(), sqlx::Error> {
    if !run.running() {
        return Ok(());
    }
    let now = time::now();
    let mut steps = step_runs(conn, run.id).await?;
    let Some(i) = current(run, &steps) else {
        return finish(conn, changes, run.id, now).await;
    };
    sqlx::query(
        "UPDATE routine_step_runs SET ended_at = $2, outcome = $3, updated_at = $2 WHERE id = $1",
    )
    .bind(steps[i].id)
    .bind(now)
    .bind(outcome)
    .execute(&mut *conn)
    .await?;
    steps[i].ended_at = Some(now);
    steps[i].outcome = Some(outcome.into());
    match current(run, &steps) {
        Some(next) => start_step(conn, steps[next].id, now).await,
        None => finish(conn, changes, run.id, now).await,
    }
}

/// `POST .../defer`: moves the current step to the end and starts the one
/// now first.
async fn defer(
    ctx: Ctx<RoutineRunsController>,
    State(state): State<AppState>,
    Path((id, run_id)): Path<(String, String)>,
) -> Result<Json<RunJson>, ApiError> {
    act(ctx, state, id, run_id, Action::Defer).await
}

/// `RoutineRun#defer_current!`.
async fn defer_current(conn: &mut PgConnection, run: &Run) -> Result<(), sqlx::Error> {
    let now = time::now();
    let steps = step_runs(conn, run.id).await?;
    let Some(i) = current(run, &steps) else {
        return Ok(());
    };
    let last = steps.iter().map(|s| s.position).max().unwrap_or(0) + 1;
    sqlx::query(
        "UPDATE routine_step_runs SET position = $2, started_at = NULL, paused_seconds = 0, \
         updated_at = $3 WHERE id = $1",
    )
    .bind(steps[i].id)
    .bind(last)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    let steps = step_runs(conn, run.id).await?;
    match current(run, &steps) {
        Some(next) => start_step(conn, steps[next].id, now).await,
        None => Ok(()),
    }
}

/// `POST .../abandon`: a running run skips its current step and ends;
/// any other run is answered as it is.
async fn abandon(
    ctx: Ctx<RoutineRunsController>,
    State(state): State<AppState>,
    Path((id, run_id)): Path<(String, String)>,
) -> Result<Json<RunJson>, ApiError> {
    act(ctx, state, id, run_id, Action::Abandon).await
}

/// `abandon! if run.running?`.
async fn abandon_run(
    conn: &mut PgConnection,
    changes: &mut Changes,
    run: &Run,
) -> Result<(), sqlx::Error> {
    if !run.running() {
        return Ok(());
    }
    let now = time::now();
    let steps = step_runs(conn, run.id).await?;
    if let Some(i) = current(run, &steps) {
        sqlx::query(
            "UPDATE routine_step_runs SET ended_at = $2, outcome = 'skipped', updated_at = $2 \
             WHERE id = $1",
        )
        .bind(steps[i].id)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    }
    sqlx::query(
        "UPDATE routine_runs SET status = 'abandoned', finished_at = $2, updated_at = $2 \
         WHERE id = $1",
    )
    .bind(run.id)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    changes.updated("RoutineRun", run.id);
    Ok(())
}

async fn start_step(
    conn: &mut PgConnection,
    id: Uuid,
    now: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE routine_step_runs SET started_at = $2, updated_at = $2 WHERE id = $1")
        .bind(id)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// `RoutineRun#finish!`.
async fn finish(
    conn: &mut PgConnection,
    changes: &mut Changes,
    run_id: Uuid,
    now: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE routine_runs SET status = 'finished', finished_at = $2, updated_at = $2 WHERE id = $1",
    )
    .bind(run_id)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    changes.finished("RoutineRun", run_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn predictions_use_the_median_once_there_are_two_runs() {
        assert_eq!(predicted(600, &[400]), 600);
        assert_eq!(predicted(600, &[400, 500]), 450);
        assert_eq!(predicted(600, &[400, 420, 3000, 410, 430]), 420);
        assert_eq!(predicted(600, &[1, 2]), 2);
    }

    #[test]
    fn minutes_read_like_ruby_to_f() {
        assert_eq!(to_f(&json!("10")), 10.0);
        assert_eq!(to_f(&json!("2.5min")), 2.5);
        assert_eq!(to_f(&json!("abc")), 0.0);
        assert_eq!(to_f(&json!(1.5)), 1.5);
    }

    #[test]
    fn finish_by_is_a_time_of_day() {
        let at = |h, m| NaiveTime::from_hms_opt(h, m, 0);
        assert_eq!(clock(&json!("08:30")), at(8, 30));
        assert_eq!(clock(&json!("8:30")), at(8, 30));
        assert_eq!(
            clock(&json!("08:30:15")),
            NaiveTime::from_hms_opt(8, 30, 15)
        );
        assert_eq!(clock(&json!("")), None);
        assert_eq!(clock(&json!("soon")), None);
    }

    #[test]
    fn seconds_truncate_toward_zero() {
        let t = |s: &str| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f").unwrap();
        assert_eq!(
            seconds(t("2026-01-01 00:00:01.9"), t("2026-01-01 00:00:00")),
            1
        );
        assert_eq!(
            seconds(t("2026-01-01 00:00:00"), t("2026-01-01 00:00:01.9")),
            -1
        );
    }
}
