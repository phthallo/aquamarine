//! `/onboarding` (`Api::V1::OnboardingsController`): the workday and look
//! preferences, then the first projects and optional starter content, which
//! mark the workspace onboarded. `at` records the step the person is on and
//! `answers` the first step's answers, which the client pre-fills from.
use aquamarine_core::api::workspace::{Onboarding, OnboardingAnswers};
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::NaiveDateTime;
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::accounts::account_errors;
use super::{pages, projects, routines, tasks};
use crate::auth::{self, Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, preferences, time};

pub struct OnboardingsController;

impl Controller for OnboardingsController {
    const PATH: &'static str = "onboardings";
    const READ: Rule = Rule::All(&["read:workspace"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new().route("/onboarding", get(show).patch(update).put(update))
}

const WORKDAY: &[&str] = &[
    "timezone",
    "work_start",
    "work_end",
    "time_format",
    "week_start",
];
const LOOK: &[&str] = &["theme", "font", "theme_tokens", "theme_style"];
const STEPS: &[&str] = &["workday", "look", "first"];
/// The first step's choices, in the order the client lists them.
const USES: &[&str] = &["work", "study", "personal", "writing"];
const HOURS: &[&str] = &["weekdays", "early", "evenings", "every_day"];

/// The account columns onboarding and `PATCH /me` change, and the
/// preferences of `user`'s membership.
#[derive(Clone, PartialEq)]
pub(super) struct Stored {
    user: Uuid,
    name: String,
    /// The workspace's preferences merged with the member's.
    pub(super) preferences: Value,
    onboarded_at: Option<NaiveDateTime>,
    onboarding_step: Option<String>,
    onboarding_answers: Value,
}

pub(super) async fn load(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Stored, ApiError> {
    let (name, preferences, onboarded_at, onboarding_step, onboarding_answers) = sqlx::query_as(
        "SELECT name, preferences, onboarded_at, onboarding_step, onboarding_answers \
         FROM accounts WHERE id = $1 FOR UPDATE",
    )
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    let member: Value = sqlx::query_scalar(
        "SELECT preferences FROM memberships WHERE account_id = $1 AND user_id = $2 FOR UPDATE",
    )
    .bind(account)
    .bind(user)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Stored {
        user,
        name,
        preferences: preferences::merge(&preferences, &member),
        onboarded_at,
        onboarding_step,
        onboarding_answers,
    })
}

/// The stored answers, dropping any value no longer in the lists.
fn answers(stored: &Value) -> OnboardingAnswers {
    let uses = stored.get("uses").and_then(Value::as_array);
    OnboardingAnswers {
        uses: USES
            .iter()
            .filter(|u| uses.is_some_and(|list| list.iter().any(|v| v == **u)))
            .map(|u| u.to_string())
            .collect(),
        hours: stored
            .get("hours")
            .and_then(Value::as_str)
            .filter(|h| HOURS.contains(h))
            .map(str::to_string),
    }
}

/// Writes the answers `params[:answers]` names; a key left out keeps its
/// saved value. Refuses a value outside the lists.
fn write_answers(stored: &mut Value, given: &Value) -> Result<(), ApiError> {
    let Value::Object(given) = given else {
        return Err(params::invalid(&["Onboarding answers is invalid".into()]));
    };
    let mut errors = Vec::new();
    let mut next = answers(stored);
    if let Some(uses) = given.get("uses") {
        match uses.as_array() {
            Some(list)
                if list
                    .iter()
                    .all(|v| v.as_str().is_some_and(|u| USES.contains(&u))) =>
            {
                next.uses = USES
                    .iter()
                    .filter(|u| list.iter().any(|v| v == **u))
                    .map(|u| u.to_string())
                    .collect();
            }
            _ => errors.push("Onboarding uses is not included in the list".to_string()),
        }
    }
    if let Some(hours) = given.get("hours") {
        match hours {
            Value::Null => next.hours = None,
            Value::String(h) if HOURS.contains(&h.as_str()) => next.hours = Some(h.clone()),
            _ => errors.push("Onboarding hours is not included in the list".to_string()),
        }
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    *stored = serde_json::to_value(next).expect("answers serialize");
    Ok(())
}

async fn payload(
    conn: &mut PgConnection,
    account: Uuid,
    state: &Stored,
) -> Result<Onboarding, ApiError> {
    let prefs = preferences::all(&state.preferences);
    let preferences: Map<String, Value> = WORKDAY
        .iter()
        .chain(&["work_days"])
        .chain(LOOK)
        .map(|key| {
            (
                key.to_string(),
                prefs.get(*key).cloned().unwrap_or(Value::Null),
            )
        })
        .collect();
    let projects: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM projects WHERE account_id = $1 ORDER BY position, created_at, id",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Onboarding {
        done: state.onboarded_at.is_some(),
        step: state
            .onboarding_step
            .clone()
            .unwrap_or_else(|| "workday".into()),
        preferences,
        projects,
        answers: answers(&state.onboarding_answers),
    })
}

/// `GET /onboarding`.
async fn show(
    ctx: Ctx<OnboardingsController>,
    State(app): State<AppState>,
) -> Result<Json<Onboarding>, ApiError> {
    let mut tx = app.pool.begin().await?;
    let state = load(&mut tx, ctx.account.id, ctx.user.id).await?;
    let body = payload(&mut tx, ctx.account.id, &state).await?;
    tx.commit().await?;
    Ok(Json(body))
}

/// `PATCH` and `PUT /onboarding`: saves one step and answers where
/// onboarding stands.
async fn update(
    ctx: Ctx<OnboardingsController>,
    State(app): State<AppState>,
    params: Params,
) -> Result<Json<Onboarding>, ApiError> {
    let account = ctx.account.id;
    let mut tx = app.pool.begin().await?;
    let mut changes = Changes::new(account);
    let before = load(&mut tx, account, ctx.user.id).await?;
    let mut state = before.clone();
    if params.has("at") {
        state.onboarding_step = params.get("at").and_then(params::string);
    }
    if let Some(given) = params.get("answers") {
        write_answers(&mut state.onboarding_answers, given)?;
    }
    // `account.update!` always validates; `save! if changed?` only when
    // something changed.
    let mut validate = false;
    match params.get("step").and_then(Value::as_str) {
        Some("workday") => {
            let prefs = preference_params(&params);
            for key in WORKDAY {
                if let Some(value) = prefs.get(*key).filter(|v| scalar(v)) {
                    preferences::write(&mut state.preferences, key, value.clone());
                }
            }
            if let Some(Value::Array(days)) = prefs.get("work_days")
                && days.iter().all(scalar)
            {
                let days = Value::Array(days.clone());
                preferences::write(&mut state.preferences, "work_days", days);
            }
            validate = true;
        }
        Some("look") => {
            let prefs = preference_params(&params);
            for key in ["theme", "font", "theme_style"] {
                if let Some(value) = prefs.get(key).filter(|v| scalar(v)) {
                    preferences::write(&mut state.preferences, key, value.clone());
                }
            }
            if let Some(tokens @ Value::Object(_)) = prefs.get("theme_tokens") {
                preferences::write(&mut state.preferences, "theme_tokens", tokens.clone());
            }
            validate = true;
        }
        Some("first") if state.onboarded_at.is_none() => {
            for (i, name) in project_names(&params).iter().enumerate() {
                projects::create_named(&mut tx, &mut changes, account, name, i as i32).await?;
            }
            state.onboarded_at = Some(time::now());
            save(&mut tx, &mut changes, account, &before, &state, true).await?;
            if params.get("starter").is_some_and(preferences::boolean) {
                let seeded = auth::Account {
                    id: account,
                    name: state.name.clone(),
                    preferences: state.preferences.clone(),
                    onboarded_at: state.onboarded_at,
                };
                let uses = answers(&state.onboarding_answers).uses;
                starter_content(&mut tx, &mut changes, &seeded, &uses).await?;
            }
            let events = changes.save(&mut tx).await?;
            let body = payload(&mut tx, account, &state).await?;
            tx.commit().await?;
            events.send(&app.pool);
            return Ok(Json(body));
        }
        _ => {}
    }
    save(&mut tx, &mut changes, account, &before, &state, validate).await?;
    let events = changes.save(&mut tx).await?;
    let body = payload(&mut tx, account, &state).await?;
    tx.commit().await?;
    events.send(&app.pool);
    Ok(Json(body))
}

/// `params.fetch(:preferences, {})`.
pub(super) fn preference_params(params: &Params) -> Map<String, Value> {
    match params.get("preferences") {
        Some(Value::Object(map)) => map.clone(),
        _ => Map::new(),
    }
}

/// A value `permit` lets through for a scalar key.
pub(super) fn scalar(value: &Value) -> bool {
    !matches!(value, Value::Array(_) | Value::Object(_))
}

/// `Array(params[:projects]).map { _1.to_s.strip }.reject(&:blank?).first(5)`.
fn project_names(params: &Params) -> Vec<String> {
    let items = match params.get("projects") {
        None | Some(Value::Null) | Some(Value::Object(_)) => Vec::new(),
        Some(Value::Array(items)) => items.clone(),
        Some(other) => vec![other.clone()],
    };
    items
        .iter()
        .map(|item| params::strip(&params::to_s(item)).to_string())
        .filter(|name| !params::blank(name))
        .take(5)
        .collect()
}

/// Validates and writes the account when `validate` (`update!`) or when a
/// column changed (`save! if changed?`); logs the change clients refetch
/// `/me` for.
pub(super) async fn save(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    before: &Stored,
    state: &Stored,
    validate: bool,
) -> Result<(), ApiError> {
    let changed = state != before;
    if !validate && !changed {
        return Ok(());
    }
    let (workspace, member) = preferences::split(&state.preferences);
    let (workspace_before, member_before) = preferences::split(&before.preferences);
    if preferences::all(&workspace) != preferences::all(&workspace_before)
        && !matches!(
            super::role(conn, state.user, account).await?,
            Some(super::ADMIN | super::OWNER)
        )
    {
        return Err(super::managers_only());
    }
    let mut errors = preferences::errors(&state.preferences);
    errors.extend(account_errors(&state.name));
    if state
        .onboarding_step
        .as_deref()
        .is_some_and(|step| !STEPS.contains(&step))
    {
        errors.push("Onboarding step is not included in the list".to_string());
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    if !changed {
        return Ok(());
    }
    if member != member_before {
        sqlx::query(
            "UPDATE memberships SET preferences = $3, updated_at = $4 \
             WHERE account_id = $1 AND user_id = $2",
        )
        .bind(account)
        .bind(state.user)
        .bind(&member)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    }
    sqlx::query(
        "UPDATE accounts SET preferences = $2, onboarded_at = $3, onboarding_step = $4, \
         onboarding_answers = $5, updated_at = $6 WHERE id = $1",
    )
    .bind(account)
    .bind(&workspace)
    .bind(state.onboarded_at)
    .bind(&state.onboarding_step)
    .bind(&state.onboarding_answers)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    if preferences::get(&workspace, "timezone") != preferences::get(&workspace_before, "timezone") {
        super::workflow_starts::rezone(conn, account).await?;
    }
    if state.preferences != before.preferences || state.onboarded_at != before.onboarded_at {
        changes.updated("Account", account);
    }
    Ok(())
}

/// What the starter content holds besides "Start here". The client's
/// `starterContent` in onboarding_plan.ts describes the same choice.
struct Starter {
    work: bool,
    focus: bool,
    study: bool,
    writing: bool,
    morning: bool,
}

/// No use chosen gives the full original set.
fn starter_for(uses: &[String]) -> Starter {
    let any = uses.is_empty();
    let has = |id: &str| uses.iter().any(|u| u == id);
    Starter {
        work: any || has("work"),
        focus: any,
        study: has("study"),
        writing: has("writing"),
        morning: any || has("personal"),
    }
}

/// `Seed.starter_content`, following the first step's answers: "Start
/// here" always, then the pages, tasks and routine those uses suggest.
async fn starter_content(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: &auth::Account,
    uses: &[String],
) -> Result<(), ApiError> {
    let starter = starter_for(uses);
    let mut start = String::from(
        "Pages hold notes. Link one with [[double brackets]], tag it with #tags.\n\n\
         - Tasks live in the inbox until you plan them onto a day.\n\
         - Press ? anywhere for the keyboard shortcuts.\n",
    );
    if starter.work {
        start.push_str("- [[Weekly review]] is a template you can copy.\n");
    }
    let page =
        pages::create_page(conn, account.id, changes, "Start here", "🌊", &start, false).await?;
    if starter.work {
        pages::create_page(
            conn,
            account.id,
            changes,
            "Weekly review",
            "🗓",
            "# Week of {{date}}\n\n## What went well\n\n## What slipped\n\n## Next week\n",
            true,
        )
        .await?;
    }
    if starter.writing {
        pages::create_page(
            conn,
            account.id,
            changes,
            "Drafts",
            "✏️",
            "Rough drafts and ideas. Give each piece its own page and link it here.\n",
            false,
        )
        .await?;
    }
    if starter.work {
        tasks::create_task(conn, changes, account, "Plan tomorrow", 10, Some(page)).await?;
    }
    if starter.focus {
        tasks::create_task(conn, changes, account, "Try a focus session", 25, None).await?;
    }
    if starter.study {
        tasks::create_task(conn, changes, account, "Plan a study session", 25, None).await?;
    }
    if !starter.morning {
        return Ok(());
    }
    routines::create_routine(
        conn,
        changes,
        account.id,
        routines::NewRoutine {
            name: "Morning",
            icon: "☀️",
            color: "amber",
            days: &["monday", "tuesday", "wednesday", "thursday", "friday"],
            steps: &[
                ("Water", 60),
                ("Shower", 600),
                ("Breakfast", 900),
                ("Plan the day", 300),
            ],
        },
    )
    .await?;
    Ok(())
}
