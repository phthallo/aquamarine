//! `/onboarding` (`Api::V1::OnboardingsController`): the workday and look
//! preferences, then the first projects and optional starter content, which
//! mark the workspace onboarded. `at` records the step the person is on and
//! `answers` the first step's answers, which the client pre-fills from.
//! `member` holds the asking member's answers to the questions step
//! (`memberships.setup`) until they finish, when the answers go to the
//! "memory" note or their "About me".
use aquamarine_core::api::tasks::Status;
use aquamarine_core::api::workspace::{
    DraftTask, Fact, FactValue, FollowUp, MemberAnswers, MemberSetup, Onboarding, OnboardingAnswers,
};
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{Days, NaiveDate, NaiveDateTime, NaiveTime, Weekday};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::accounts::account_errors;
use super::ai::agent;
use super::ai::settings::ABOUT_ME_LIMIT;
use super::identity::PROJECT_SHOWN;
use super::{calendar, pages, projects, routines, sealed, tasks};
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
const STEPS: &[&str] = &["workday", "model", "about", "look", "first"];
/// The first step's choices, in the order the client lists them.
const USES: &[&str] = &["work", "study", "personal", "writing"];
const HOURS: &[&str] = &["weekdays", "early", "evenings", "every_day"];

/// The questions step's questions, in order, with the heading each one's
/// answers go under in the "memory" note.
pub(crate) const QUESTIONS: [(&str, &str); 4] = [
    ("working_on", "Working on"),
    ("days", "Most days"),
    ("dropping", "Losing track of"),
    ("people", "People"),
];
pub(crate) const ANSWER_MAX: usize = 2_000;
pub(crate) const FOLLOW_UP_MAX: usize = 200;
const FACT_TEXT_MAX: usize = 200;
pub(crate) const FACTS_MAX: usize = 40;
pub(crate) const FACT_KINDS: [&str; 4] = ["note", "project", "weekly", "person"];
pub(crate) const WEEKDAYS: [&str; 7] = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
];
pub(crate) const TASKS_MAX: usize = 5;
const TASK_TITLE_MAX: usize = 200;
const TASK_MINUTES: std::ops::RangeInclusive<i64> = 1..=480;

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

fn too_long(text: &str, max: usize) -> bool {
    text.chars().count() > max
}

fn note_error(errors: &mut Vec<String>, error: &str) {
    if !errors.iter().any(|e| e == error) {
        errors.push(error.to_string());
    }
}

pub(crate) fn answer_mut<'a>(
    answers: &'a mut MemberAnswers,
    question: &str,
) -> Option<&'a mut Option<String>> {
    match question {
        "working_on" => Some(&mut answers.working_on),
        "days" => Some(&mut answers.days),
        "dropping" => Some(&mut answers.dropping),
        "people" => Some(&mut answers.people),
        _ => None,
    }
}

fn answer<'a>(answers: &'a MemberAnswers, question: &str) -> Option<&'a str> {
    match question {
        "working_on" => answers.working_on.as_deref(),
        "days" => answers.days.as_deref(),
        "dropping" => answers.dropping.as_deref(),
        "people" => answers.people.as_deref(),
        _ => None,
    }
}

/// Text that is blank is kept as none.
fn present(text: &str) -> Option<String> {
    (!params::blank(text)).then(|| text.to_string())
}

/// Writes the answers `given` names into `answers`: a question left out
/// keeps its saved answer, null or blank clears it.
pub(crate) fn read_member_answers(
    given: &Value,
    answers: &mut MemberAnswers,
    errors: &mut Vec<String>,
) {
    let Value::Object(given) = given else {
        return note_error(errors, "Member answers is invalid");
    };
    for (question, value) in given {
        let Some(slot) = answer_mut(answers, question) else {
            note_error(errors, "Member answers is invalid");
            continue;
        };
        match value {
            Value::Null => *slot = None,
            Value::String(text) if too_long(text, ANSWER_MAX) => note_error(
                errors,
                &format!("Member answer is too long (maximum is {ANSWER_MAX} characters)"),
            ),
            Value::String(text) => *slot = present(text),
            _ => note_error(errors, "Member answers is invalid"),
        }
    }
}

/// Writes the follow-ups `given` names, keyed by question: null removes
/// one, a question left out keeps its saved follow-up.
pub(crate) fn read_follow_ups(
    given: &Value,
    follow_ups: &mut std::collections::BTreeMap<String, FollowUp>,
    errors: &mut Vec<String>,
) {
    let Value::Object(given) = given else {
        return note_error(errors, "Member follow-ups is invalid");
    };
    for (question, value) in given {
        if !QUESTIONS.iter().any(|(q, _)| q == question) {
            note_error(errors, "Member follow-ups is invalid");
            continue;
        }
        if value.is_null() {
            follow_ups.remove(question);
            continue;
        }
        let asked = value.get("question").and_then(Value::as_str).unwrap_or("");
        let answer = match value.get("answer") {
            None | Some(Value::Null) => Some(None),
            Some(Value::String(text)) => Some(present(text)),
            Some(_) => None,
        };
        let Some(answer) = answer.filter(|_| !params::blank(asked)) else {
            note_error(errors, "Member follow-ups is invalid");
            continue;
        };
        if too_long(asked, FOLLOW_UP_MAX) {
            note_error(
                errors,
                &format!(
                    "Member follow-up question is too long (maximum is {FOLLOW_UP_MAX} characters)"
                ),
            );
            continue;
        }
        if answer.as_deref().is_some_and(|a| too_long(a, ANSWER_MAX)) {
            note_error(
                errors,
                &format!(
                    "Member follow-up answer is too long (maximum is {ANSWER_MAX} characters)"
                ),
            );
            continue;
        }
        follow_ups.insert(
            question.clone(),
            FollowUp {
                question: asked.to_string(),
                answer,
            },
        );
    }
}

/// A list of facts as sent, refusing more than `FACTS_MAX` or any that
/// [`fact`] refuses.
pub(crate) fn read_facts(given: &Value, errors: &mut Vec<String>) -> Vec<Fact> {
    let Value::Array(items) = given else {
        note_error(errors, "Member facts is invalid");
        return Vec::new();
    };
    if items.len() > FACTS_MAX {
        note_error(
            errors,
            &format!("Member facts are too many (maximum is {FACTS_MAX})"),
        );
        return Vec::new();
    }
    let mut facts = Vec::new();
    for item in items {
        match fact(item) {
            Ok(fact) => facts.push(fact),
            Err(error) => note_error(errors, &error),
        }
    }
    facts
}

/// A trimmed, non-blank string of at most `max` characters.
fn short(value: Option<&Value>, max: usize) -> Option<String> {
    let text = params::strip(value?.as_str()?);
    (!text.is_empty() && !too_long(text, max)).then(|| text.to_string())
}

/// An optional field of a fact's value: absent, null or blank is none,
/// anything else must pass `check`.
fn optional(value: Option<&Value>, check: impl Fn(&str) -> bool) -> Result<Option<String>, ()> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) if params::blank(text) => Ok(None),
        Some(Value::String(text)) if check(params::strip(text)) => {
            Ok(Some(params::strip(text).to_string()))
        }
        Some(_) => Err(()),
    }
}

fn month(text: &str) -> bool {
    chrono::NaiveDate::parse_from_str(&format!("{text}-01"), "%Y-%m-%d").is_ok() && text.len() == 7
}

fn clock(text: &str) -> bool {
    chrono::NaiveTime::parse_from_str(text, "%H:%M").is_ok() && text.len() == 5
}

/// One fact checked against the contract's shapes. The model's facts go
/// through this too, and are dropped when it refuses them.
pub(crate) fn fact(raw: &Value) -> Result<Fact, String> {
    let invalid = || "Member fact is invalid".to_string();
    let question = raw
        .get("question")
        .and_then(Value::as_str)
        .filter(|q| QUESTIONS.iter().any(|(k, _)| k == q))
        .ok_or_else(invalid)?;
    let text = raw
        .get("text")
        .and_then(Value::as_str)
        .map(params::strip)
        .filter(|t| !t.is_empty())
        .ok_or_else(invalid)?;
    if too_long(text, FACT_TEXT_MAX) {
        return Err(format!(
            "Member fact text is too long (maximum is {FACT_TEXT_MAX} characters)"
        ));
    }
    let kind = raw
        .get("kind")
        .and_then(Value::as_str)
        .filter(|k| FACT_KINDS.contains(k))
        .ok_or_else(invalid)?;
    let given = raw.get("value").filter(|v| !v.is_null());
    let field = |key: &str| given.and_then(|v| v.get(key));
    let value = match kind {
        "note" if given.is_none() => None,
        "note" => return Err(invalid()),
        "project" => Some(FactValue {
            name: Some(short(field("name"), FACT_TEXT_MAX).ok_or_else(invalid)?),
            ends: optional(field("ends"), month).map_err(|_| invalid())?,
            ..FactValue::default()
        }),
        "weekly" => {
            let mut days: Vec<String> = Vec::new();
            for day in field("days")
                .and_then(Value::as_array)
                .ok_or_else(invalid)?
            {
                let day = day
                    .as_str()
                    .filter(|d| WEEKDAYS.contains(d))
                    .ok_or_else(invalid)?;
                if !days.iter().any(|d| d == day) {
                    days.push(day.to_string());
                }
            }
            if days.is_empty() {
                return Err(invalid());
            }
            Some(FactValue {
                label: Some(short(field("label"), FACT_TEXT_MAX).ok_or_else(invalid)?),
                days: Some(days),
                start: optional(field("start"), clock).map_err(|_| invalid())?,
                end: optional(field("end"), clock).map_err(|_| invalid())?,
                ..FactValue::default()
            })
        }
        _ => Some(FactValue {
            name: Some(short(field("name"), FACT_TEXT_MAX).ok_or_else(invalid)?),
            role: optional(field("role"), |r| !too_long(r, FACT_TEXT_MAX))
                .map_err(|_| invalid())?,
            ..FactValue::default()
        }),
    };
    Ok(Fact {
        question: question.to_string(),
        text: text.to_string(),
        kind: kind.to_string(),
        value,
    })
}

/// Writes what `params[:member]` names into `setup`; a key left out keeps
/// its saved value. Refuses a value outside the limits.
fn write_member(setup: &mut MemberSetup, given: &Value) -> Result<(), ApiError> {
    let Value::Object(given) = given else {
        return Err(params::invalid(&["Member is invalid".into()]));
    };
    let mut errors = Vec::new();
    let mut next = setup.clone();
    if let Some(at) = given.get("at") {
        match at.as_u64().filter(|at| *at < QUESTIONS.len() as u64) {
            Some(at) => next.at = at as u8,
            None => note_error(&mut errors, "Member at must be from 0 to 3"),
        }
    }
    if let Some(answers) = given.get("answers") {
        read_member_answers(answers, &mut next.answers, &mut errors);
    }
    if let Some(follow_ups) = given.get("follow_ups") {
        read_follow_ups(follow_ups, &mut next.follow_ups, &mut errors);
    }
    if let Some(facts) = given.get("facts") {
        next.facts = read_facts(facts, &mut errors);
    }
    if let Some(drafts) = given.get("drafts") {
        next.drafts = read_drafts(drafts, &mut errors);
    }
    if let Some(added) = given.get("added") {
        next.added = read_added(added, next.drafts.len(), &mut errors);
    }
    if let Some(projects) = given.get("projects") {
        next.projects = read_member_projects(projects, &mut errors);
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    *setup = next;
    Ok(())
}

/// A member's saved drafts: tasks as `task` checks them, with any project
/// name up to the fact text limit.
fn read_drafts(given: &Value, errors: &mut Vec<String>) -> Vec<DraftTask> {
    let items = match given {
        Value::Array(items) if items.len() <= TASKS_MAX => items,
        _ => {
            note_error(errors, "Member drafts is invalid");
            return Vec::new();
        }
    };
    let mut drafts = Vec::new();
    for item in items {
        let named: Vec<String> = item
            .get("project")
            .and_then(Value::as_str)
            .map(params::strip)
            .filter(|p| !too_long(p, FACT_TEXT_MAX))
            .map(|p| vec![p.to_string()])
            .unwrap_or_default();
        match task(item, &named) {
            Ok(draft) => drafts.push(draft),
            Err(error) => note_error(errors, &error),
        }
    }
    drafts
}

/// A member's edited project names: at most five, each non-blank and at
/// most the fact text limit; null is none.
fn read_member_projects(given: &Value, errors: &mut Vec<String>) -> Option<Vec<String>> {
    let names = match given {
        Value::Null => return None,
        Value::Array(items) if items.len() <= 5 => items
            .iter()
            .map(|item| item.as_str().map(params::strip))
            .collect::<Option<Vec<_>>>()
            .filter(|names| {
                names
                    .iter()
                    .all(|n| !n.is_empty() && !too_long(n, FACT_TEXT_MAX))
            }),
        _ => None,
    };
    let Some(names) = names else {
        note_error(errors, "Member projects is invalid");
        return None;
    };
    Some(names.into_iter().map(str::to_string).collect())
}

/// Distinct indexes into the `count` drafts.
fn read_added(given: &Value, count: usize, errors: &mut Vec<String>) -> Vec<u8> {
    let mut added = Vec::new();
    for item in given.as_array().into_iter().flatten() {
        match item.as_u64().filter(|i| (*i as usize) < count) {
            Some(i) if !added.contains(&(i as u8)) => added.push(i as u8),
            Some(_) => {}
            None => note_error(errors, "Member added is not one of the drafts"),
        }
    }
    if !given.is_array() {
        note_error(errors, "Member added is invalid");
    }
    added
}

/// The finish request's `tasks`, each naming one of `projects` or none.
fn first_tasks(params: &Params, projects: &[String]) -> Result<Vec<DraftTask>, ApiError> {
    let items = match params.get("tasks") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(items)) if items.len() <= TASKS_MAX => items,
        Some(Value::Array(_)) => {
            return Err(params::invalid(&[format!(
                "Tasks are too many (maximum is {TASKS_MAX})"
            )]));
        }
        Some(_) => return Err(params::invalid(&["Tasks is invalid".into()])),
    };
    let mut errors = Vec::new();
    let mut tasks = Vec::new();
    for item in items {
        match task(item, projects) {
            Ok(task) => tasks.push(task),
            Err(error) => note_error(&mut errors, &error),
        }
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    Ok(tasks)
}

/// One first task checked: a title of at most 200 characters, 1 to 480
/// minutes, and `project` one of `projects` or null.
pub(crate) fn task(raw: &Value, projects: &[String]) -> Result<DraftTask, String> {
    let title = raw
        .get("title")
        .and_then(Value::as_str)
        .map(params::strip)
        .filter(|t| !t.is_empty())
        .ok_or("Task title can't be blank")?;
    if too_long(title, TASK_TITLE_MAX) {
        return Err(format!(
            "Task title is too long (maximum is {TASK_TITLE_MAX} characters)"
        ));
    }
    let minutes = raw
        .get("minutes")
        .and_then(Value::as_i64)
        .filter(|m| TASK_MINUTES.contains(m))
        .ok_or("Task minutes must be from 1 to 480")?;
    let project = match raw.get("project") {
        None | Some(Value::Null) => None,
        Some(Value::String(name)) => {
            let name = params::strip(name);
            Some(
                projects
                    .iter()
                    .find(|p| *p == name)
                    .cloned()
                    .ok_or("Task project is not one of the projects")?,
            )
        }
        Some(_) => return Err("Task project is not one of the projects".into()),
    };
    Ok(DraftTask {
        title: title.to_string(),
        minutes: minutes as u16,
        project,
    })
}

/// The member's answers as the "memory" note or "About me" keeps them: a
/// heading per question, then its facts one per line, or the answer as
/// typed and the follow-up's answer when it has no facts. None when the
/// member answered nothing. A line that repeats an earlier one, in any
/// section, is left out (see [`repeats`]).
fn remembered(setup: &MemberSetup) -> Option<String> {
    let mut sections = Vec::new();
    let mut kept: Vec<Vec<String>> = Vec::new();
    for (question, heading) in QUESTIONS {
        let facts: Vec<String> = setup
            .facts
            .iter()
            .filter(|f| f.question == question)
            .map(|f| f.text.clone())
            .collect();
        let lines = if facts.is_empty() {
            let follow_up = setup
                .follow_ups
                .get(question)
                .and_then(|f| f.answer.as_deref());
            [answer(&setup.answers, question), follow_up]
                .into_iter()
                .flatten()
                .map(|text| text.trim().to_string())
                .filter(|text| !text.is_empty())
                .collect()
        } else {
            facts
        };
        let lines: Vec<String> = lines
            .into_iter()
            .filter(|line| {
                let words = words(line);
                let new = !kept.iter().any(|earlier| repeats(&words, earlier));
                if new {
                    kept.push(words);
                }
                new
            })
            .collect();
        if !lines.is_empty() {
            sections.push(format!("## {heading}\n\n{}", lines.join("\n")));
        }
    }
    (!sections.is_empty()).then(|| sections.join("\n\n"))
}

/// Words that say nothing on their own about the person.
const FILLER: &[&str] = &[
    "a", "an", "the", "and", "or", "of", "to", "in", "on", "at", "for", "with", "from", "is",
    "are", "be", "it", "its", "they", "their", "them", "you", "your", "i", "my", "me",
];

/// A line's words, lowercase, without punctuation or filler.
fn words(line: &str) -> Vec<String> {
    line.split(|c: char| !c.is_alphanumeric() && c != '\'')
        .map(|w| w.trim_matches('\'').to_lowercase())
        .filter(|w| !w.is_empty() && !FILLER.contains(&w.as_str()))
        .collect()
}

/// Whether a line with `words` says what an earlier line with `earlier`
/// already said: the same words, or, for a line of three words or more,
/// at least four in five of its words found in the earlier line.
fn repeats(words: &[String], earlier: &[String]) -> bool {
    if words.is_empty() || words == earlier {
        return true;
    }
    if words.len() < 3 {
        return false;
    }
    let found = words.iter().filter(|w| earlier.contains(w)).count();
    found * 5 >= words.len() * 4
}

/// Writes the member's answers where the assistant reads them: the
/// "memory" note when they are the workspace's only member and its notes
/// are not end-to-end encrypted, else the end of their own "About me", cut
/// to its limit.
async fn remember(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ctx: &Ctx<OnboardingsController>,
    setup: &MemberSetup,
) -> Result<(), ApiError> {
    let Some(text) = remembered(setup) else {
        return Ok(());
    };
    let account = ctx.account.id;
    // The server cannot write or find a note in end-to-end encrypted pages.
    let notes_sealed = sealed::current_version(conn, account, "pages")
        .await?
        .is_some();
    if !notes_sealed && agent::alone(conn, account).await? {
        let keys = pages::ring(conn, ctx).await?;
        let (id, body) = match agent::memory_note(conn, account).await? {
            Some((id, body)) if !params::blank(&body) => {
                (Some(id), format!("{}\n\n{text}\n", body.trim_end()))
            }
            Some((id, _)) => (Some(id), format!("{text}\n")),
            None => (None, format!("{text}\n")),
        };
        let mut attrs = Map::new();
        attrs.insert("body".into(), json!(body));
        // A memory note from before the "System" folder moves into it; one the
        // member put in another folder stays there.
        let at_top = match id {
            Some(id) => {
                sqlx::query_scalar::<_, Option<Uuid>>("SELECT parent_id FROM pages WHERE id = $1")
                    .bind(id)
                    .fetch_one(&mut *conn)
                    .await?
                    .is_none()
            }
            None => {
                attrs.insert("title".into(), json!("Memory"));
                true
            }
        };
        if at_top {
            let folder = pages::system_folder(conn, account, keys.as_ref(), changes).await?;
            attrs.insert("parent_id".into(), json!(folder.to_string()));
        }
        let id = id.map(|id| id.to_string());
        pages::save_page(
            conn,
            account,
            changes,
            keys.as_ref(),
            id.as_deref(),
            &Params(attrs),
        )
        .await?;
        return Ok(());
    }
    let saved: Option<String> =
        sqlx::query_scalar("SELECT ai_about_me FROM users WHERE id = $1 FOR UPDATE")
            .bind(ctx.user.id)
            .fetch_one(&mut *conn)
            .await?;
    let saved = saved.unwrap_or_default();
    let joined = if params::blank(&saved) {
        text
    } else {
        format!("{}\n\n{text}", saved.trim_end())
    };
    let about_me: String = joined.chars().take(ABOUT_ME_LIMIT).collect();
    sqlx::query("UPDATE users SET ai_about_me = $2, updated_at = $3 WHERE id = $1")
        .bind(ctx.user.id)
        .bind(about_me.trim_end())
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    Ok(())
}

async fn load_setup(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<MemberSetup, ApiError> {
    let stored: Value = sqlx::query_scalar(
        "SELECT setup FROM memberships WHERE account_id = $1 AND user_id = $2 FOR UPDATE",
    )
    .bind(account)
    .bind(user)
    .fetch_one(&mut *conn)
    .await?;
    Ok(serde_json::from_value(stored).unwrap_or_default())
}

/// What `memberships.setup` keeps: everything until the member finishes,
/// then only `{"done": true}`.
fn stored_setup(setup: &MemberSetup) -> Value {
    if setup.done {
        json!({ "done": true })
    } else {
        serde_json::to_value(setup).expect("setup serializes")
    }
}

async fn save_setup(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    setup: &MemberSetup,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE memberships SET setup = $3, updated_at = $4 \
         WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .bind(stored_setup(setup))
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn payload(
    conn: &mut PgConnection,
    account: Uuid,
    state: &Stored,
    setup: &MemberSetup,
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
    let projects: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT name FROM projects WHERE account_id = $1 AND {PROJECT_SHOWN} \
         ORDER BY position, created_at, id"
    ))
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
        member: setup.clone(),
    })
}

/// `GET /onboarding`.
async fn show(
    ctx: Ctx<OnboardingsController>,
    State(app): State<AppState>,
) -> Result<Json<Onboarding>, ApiError> {
    let mut tx = app.pool.begin().await?;
    let state = load(&mut tx, ctx.account.id, ctx.user.id).await?;
    let setup = load_setup(&mut tx, ctx.account.id, ctx.user.id).await?;
    let body = payload(&mut tx, ctx.account.id, &state, &setup).await?;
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
    let setup_before = load_setup(&mut tx, account, ctx.user.id).await?;
    let mut setup = setup_before.clone();
    // Once finished, the answers stay removed.
    if let Some(given) = params.get("member").filter(|_| !setup.done) {
        write_member(&mut setup, given)?;
    }
    // `account.update!` always validates; `save! if changed?` only when
    // something changed.
    let mut validate = false;
    let mut saved = false;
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
        Some("first") => {
            // Skipping finishes with nothing made, whatever else was sent.
            let skip = params.get("skip").is_some_and(preferences::boolean);
            let starter = starter_choice(params.get("starter"))?;
            // Set up by someone else: a member finishing their own steps.
            let joining = state.onboarded_at.is_some();
            if state.onboarded_at.is_none() {
                let names = if skip {
                    Vec::new()
                } else {
                    project_names(&params)
                };
                let first = if skip {
                    Vec::new()
                } else {
                    first_tasks(&params, &names)?
                };
                let mut made = Vec::new();
                for (i, name) in names.iter().enumerate() {
                    let id = projects::create_named(&mut tx, &mut changes, account, name, i as i32)
                        .await?;
                    made.push((name, id));
                }
                let seeded = auth::Account {
                    id: account,
                    name: state.name.clone(),
                    preferences: state.preferences.clone(),
                    onboarded_at: state.onboarded_at,
                };
                for task in &first {
                    let project = made
                        .iter()
                        .find(|(name, _)| Some(*name) == task.project.as_ref())
                        .map(|(_, id)| *id);
                    let minutes = i64::from(task.minutes);
                    tasks::create_task(
                        &mut tx,
                        &mut changes,
                        &seeded,
                        &task.title,
                        minutes,
                        None,
                        project,
                    )
                    .await?;
                }
                state.onboarded_at = Some(time::now());
                save(&mut tx, &mut changes, account, &before, &state, true).await?;
                saved = true;
                if !skip {
                    match starter {
                        StarterChoice::Nothing => {}
                        StarterChoice::ByUses => {
                            let uses = answers(&state.onboarding_answers).uses;
                            starter_content(&mut tx, &mut changes, &seeded, &uses).await?;
                        }
                        StarterChoice::Set(set) => {
                            starter_set(&mut tx, &mut changes, &seeded, set).await?;
                        }
                    }
                }
            }
            if !setup.done {
                if !skip {
                    // A joining member's first tasks: no projects are made
                    // in a workspace someone else set up, so none names one.
                    if joining {
                        let account = auth::Account {
                            id: account,
                            name: state.name.clone(),
                            preferences: state.preferences.clone(),
                            onboarded_at: state.onboarded_at,
                        };
                        for task in first_tasks(&params, &[])? {
                            let minutes = i64::from(task.minutes);
                            tasks::create_task(
                                &mut tx,
                                &mut changes,
                                &account,
                                &task.title,
                                minutes,
                                None,
                                None,
                            )
                            .await?;
                        }
                    }
                    remember(&mut tx, &mut changes, &ctx, &setup).await?;
                }
                setup = MemberSetup {
                    done: true,
                    ..MemberSetup::default()
                };
            }
        }
        _ => {}
    }
    if !saved {
        save(&mut tx, &mut changes, account, &before, &state, validate).await?;
    }
    if setup != setup_before {
        save_setup(&mut tx, account, ctx.user.id, &setup).await?;
    }
    let events = changes.save(&mut tx).await?;
    let body = payload(&mut tx, account, &state, &setup).await?;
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

/// What the starter content holds besides "Start here".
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

/// The "Start here" page's body. "#" stays apart from the word after it, or
/// the page would get a tag of that word.
fn start_here(starter: &Starter) -> String {
    let mut start = String::from(
        "Pages hold notes. Link one with [[double brackets]], tag it by typing # before a word.\n\n\
         - Tasks live in Lists until you plan them onto a day.\n\
         - Press ? anywhere for the keyboard shortcuts.\n",
    );
    if starter.work {
        start.push_str("- [[Weekly review]] is a template you can copy.\n");
    }
    start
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
    let start = start_here(&starter);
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
        tasks::create_task(
            conn,
            changes,
            account,
            "Plan tomorrow",
            10,
            Some(page),
            None,
        )
        .await?;
    }
    if starter.focus {
        tasks::create_task(
            conn,
            changes,
            account,
            "Try a focus session",
            25,
            None,
            None,
        )
        .await?;
    }
    if starter.study {
        tasks::create_task(
            conn,
            changes,
            account,
            "Plan a study session",
            25,
            None,
            None,
        )
        .await?;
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

/// The sample sets `starter` may name. The demo (clients/app/src/demo/) and
/// `drive.mjs seed --set` read the same files.
pub(crate) const STARTER_SETS: [(&str, &str); 2] = [
    (
        "hackathon",
        include_str!("../../../../clients/app/src/demo/starter/hackathon.json"),
    ),
    (
        "coursework",
        include_str!("../../../../clients/app/src/demo/starter/coursework.json"),
    ),
];

const STARTER_INVALID: &str = "Starter must be true, false, hackathon or coursework";

/// What the last step's `starter` asks for.
#[derive(Debug, PartialEq)]
enum StarterChoice {
    Nothing,
    /// The original starter, following the first step's uses.
    ByUses,
    /// "Start here" and one of [`STARTER_SETS`].
    Set(&'static str),
}

fn starter_choice(value: Option<&Value>) -> Result<StarterChoice, ApiError> {
    let Some(value) = value else {
        return Ok(StarterChoice::Nothing);
    };
    if let Value::String(name) = value {
        if let Some((set, _)) = STARTER_SETS.iter().find(|(set, _)| set == name) {
            return Ok(StarterChoice::Set(set));
        }
        let flag = ["", "0", "1", "t", "f", "true", "false", "on", "off"];
        if !flag.contains(&name.to_ascii_lowercase().as_str()) {
            return Err(params::invalid(&[STARTER_INVALID.to_string()]));
        }
    }
    Ok(if preferences::boolean(value) {
        StarterChoice::ByUses
    } else {
        StarterChoice::Nothing
    })
}

/// A starter set file. Days count from the workspace's today; `weekday`
/// with `week` names a day of this week (0) or a later one, weeks starting
/// on Monday.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleSet {
    #[allow(dead_code)]
    version: u32,
    #[allow(dead_code)]
    id: String,
    #[allow(dead_code)]
    name: String,
    projects: Vec<String>,
    folders: Vec<SampleFolder>,
    notes: Vec<SampleNote>,
    daily: Vec<SampleDaily>,
    tasks: Vec<SampleTask>,
    events: Vec<SampleEvent>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleFolder {
    title: String,
    icon: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleNote {
    title: String,
    icon: Option<String>,
    folder: Option<String>,
    kind: Option<String>,
    #[serde(default)]
    body: String,
    /// A canvas's JSON Canvas body.
    canvas: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleDaily {
    day: i64,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleTask {
    title: String,
    minutes: Option<i64>,
    project: Option<String>,
    due: Option<i64>,
    scheduled: Option<SampleAt>,
    note: Option<String>,
    #[serde(default)]
    done: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleAt {
    day: i64,
    time: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleEvent {
    title: String,
    day: Option<i64>,
    weekday: Option<String>,
    week: Option<u64>,
    start: String,
    end: String,
    location: Option<String>,
}

impl SampleNote {
    fn body(&self) -> String {
        match &self.canvas {
            Some(canvas) => canvas.to_string(),
            None => self.body.clone(),
        }
    }
}

impl SampleEvent {
    fn date(&self, today: NaiveDate) -> Option<NaiveDate> {
        if let Some(day) = self.day {
            return offset(today, day);
        }
        let weekday: Weekday = self.weekday.as_deref()?.parse().ok()?;
        let monday = today.week(Weekday::Mon).first_day();
        let week = monday.checked_add_days(Days::new(7 * self.week.unwrap_or(0)))?;
        week.checked_add_days(Days::new(u64::from(weekday.num_days_from_monday())))
    }
}

fn sample_set(name: &str) -> Option<SampleSet> {
    let (_, text) = STARTER_SETS.iter().find(|(set, _)| *set == name)?;
    serde_json::from_str(text).ok()
}

fn offset(today: NaiveDate, days: i64) -> Option<NaiveDate> {
    let n = Days::new(days.unsigned_abs());
    if days < 0 {
        today.checked_sub_days(n)
    } else {
        today.checked_add_days(n)
    }
}

fn on_day(day: NaiveDate, text: &str) -> Option<NaiveDateTime> {
    NaiveTime::parse_from_str(text, "%H:%M")
        .ok()
        .map(|t| day.and_time(t))
}

/// "Start here", then the projects, folders, notes, daily notes, tasks and
/// events of the sample set `name`.
async fn starter_set(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: &auth::Account,
    name: &str,
) -> Result<(), ApiError> {
    let set = sample_set(name).ok_or_else(|| params::invalid(&[STARTER_INVALID.to_string()]))?;
    let start = start_here(&Starter {
        work: false,
        focus: false,
        study: false,
        writing: false,
        morning: false,
    });
    pages::create_page(conn, account.id, changes, "Start here", "🌊", &start, false).await?;
    let zone = time::zone_of(&account.preferences);
    let today = time::today(zone);
    let made: i64 = sqlx::query_scalar("SELECT count(*) FROM projects WHERE account_id = $1")
        .bind(account.id)
        .fetch_one(&mut *conn)
        .await?;
    let mut project_ids = Vec::new();
    for (i, project) in set.projects.iter().enumerate() {
        let position = i32::try_from(made).unwrap_or(0) + i as i32;
        let id = projects::create_named(conn, changes, account.id, project, position).await?;
        project_ids.push((project.as_str(), id));
    }
    let page = |fields: Value| match fields {
        Value::Object(map) => Params(map),
        _ => Params(Map::new()),
    };
    let mut folder_ids = Vec::new();
    for folder in &set.folders {
        let params = page(json!({ "title": folder.title, "icon": folder.icon, "kind": "folder" }));
        let id = pages::save_page(conn, account.id, changes, None, None, &params).await?;
        folder_ids.push((folder.title.as_str(), id));
    }
    let mut note_ids = Vec::new();
    for note in &set.notes {
        let parent = note
            .folder
            .as_deref()
            .and_then(|f| folder_ids.iter().find(|(t, _)| *t == f))
            .map(|(_, id)| id.to_string());
        let params = page(json!({
            "title": note.title,
            "icon": note.icon,
            "body": note.body(),
            "kind": note.kind.as_deref().unwrap_or("page"),
            "parent_id": parent,
        }));
        let id = pages::save_page(conn, account.id, changes, None, None, &params).await?;
        note_ids.push((note.title.as_str(), id));
    }
    for daily in &set.daily {
        let Some(day) = offset(today, daily.day) else {
            continue;
        };
        let (id, _) = pages::find_or_create_daily(conn, account.id, day, None, changes).await?;
        let params = page(json!({ "body": daily.body }));
        pages::save_page(
            conn,
            account.id,
            changes,
            None,
            Some(&id.to_string()),
            &params,
        )
        .await?;
    }
    let ws = tasks::Ws {
        account_id: account.id,
        zone,
        home: zone,
        default_minutes: preferences::integer(&preferences::get(
            &account.preferences,
            "default_task_minutes",
        )),
        date_order: tasks::date_order(&account.preferences),
    };
    for (position, sample) in set.tasks.iter().enumerate() {
        let mut task = tasks::Stored::new();
        task.f.title = Some(sample.title.clone());
        task.f.duration_minutes = sample.minutes;
        task.f.position = position as i64;
        task.f.project_id = sample
            .project
            .as_deref()
            .and_then(|p| project_ids.iter().find(|(n, _)| *n == p))
            .map(|(_, id)| *id);
        task.f.page_id = sample
            .note
            .as_deref()
            .and_then(|n| note_ids.iter().find(|(t, _)| *t == n))
            .map(|(_, id)| *id);
        task.f.due_on = sample.due.and_then(|d| offset(today, d));
        task.f.scheduled_at = sample
            .scheduled
            .as_ref()
            .and_then(|at| on_day(offset(today, at.day)?, &at.time))
            .map(|at| time::local(zone, at));
        if sample.done {
            let day = task.f.due_on.unwrap_or(today).min(today);
            task.f.status = Status::Done;
            task.f.completed_at = on_day(day, "17:00").map(|at| time::local(zone, at));
        }
        tasks::insert(conn, changes, &ws, task, None).await?;
    }
    for event in &set.events {
        let Some(day) = event.date(today) else {
            continue;
        };
        let at = |t: &str| format!("{}T{t}", day.format("%Y-%m-%d"));
        let params = page(json!({
            "title": event.title,
            "starts_at": at(&event.start),
            "ends_at": at(&event.end),
            "location": event.location,
        }));
        calendar::create_event(conn, changes, account.id, zone, &params, None, None).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starter_names_a_set_or_says_yes_or_no() {
        let choice = |v: Value| starter_choice(Some(&v)).map_err(|_| ());
        assert_eq!(starter_choice(None).unwrap(), StarterChoice::Nothing);
        assert_eq!(choice(json!(true)).unwrap(), StarterChoice::ByUses);
        assert_eq!(choice(json!("true")).unwrap(), StarterChoice::ByUses);
        assert_eq!(choice(json!(false)).unwrap(), StarterChoice::Nothing);
        assert_eq!(choice(json!("0")).unwrap(), StarterChoice::Nothing);
        assert_eq!(
            choice(json!("hackathon")).unwrap(),
            StarterChoice::Set("hackathon")
        );
        assert_eq!(
            choice(json!("coursework")).unwrap(),
            StarterChoice::Set("coursework")
        );
        assert!(choice(json!("garden")).is_err());
    }

    #[test]
    fn each_sample_set_holds_together() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 18).unwrap();
        for (name, _) in STARTER_SETS {
            let set = sample_set(name).unwrap_or_else(|| panic!("{name} does not parse"));
            let folders: Vec<&str> = set.folders.iter().map(|f| f.title.as_str()).collect();
            let notes: Vec<&str> = set.notes.iter().map(|n| n.title.as_str()).collect();
            for note in &set.notes {
                let body = note.body();
                if note.kind.as_deref() == Some(pages::canvas::KIND) {
                    assert_eq!(
                        pages::canvas::problem(&body),
                        None,
                        "{name}: {}",
                        note.title
                    );
                } else {
                    assert!(note.canvas.is_none(), "{name}: {}", note.title);
                    let parsed = pages::text::parse(&body);
                    assert_eq!(parsed.tag_names, Vec::<String>::new(), "{}", note.title);
                    for link in parsed.link_titles {
                        assert!(
                            notes.iter().any(|t| t.eq_ignore_ascii_case(&link)),
                            "{name}: {} links to a missing [[{link}]]",
                            note.title
                        );
                    }
                }
                if let Some(folder) = &note.folder {
                    assert!(folders.contains(&folder.as_str()), "{name}: {folder}");
                }
            }
            for daily in &set.daily {
                assert!(pages::text::parse(&daily.body).tag_names.is_empty());
            }
            for task in &set.tasks {
                if let Some(project) = &task.project {
                    assert!(set.projects.contains(project), "{name}: {project}");
                }
                if let Some(note) = &task.note {
                    assert!(notes.contains(&note.as_str()), "{name}: {note}");
                }
                if let Some(at) = &task.scheduled {
                    assert!(on_day(today, &at.time).is_some(), "{}", task.title);
                }
            }
            for event in &set.events {
                let day = event
                    .date(today)
                    .unwrap_or_else(|| panic!("{}", event.title));
                assert!(on_day(day, &event.start) < on_day(day, &event.end));
            }
        }
    }

    #[test]
    fn sample_weekdays_fall_in_the_named_week() {
        // A Friday.
        let today = NaiveDate::from_ymd_opt(2026, 12, 18).unwrap();
        let event = |weekday: &str, week| SampleEvent {
            title: String::new(),
            day: None,
            weekday: Some(weekday.into()),
            week: Some(week),
            start: "09:00".into(),
            end: "10:00".into(),
            location: None,
        };
        assert_eq!(
            event("monday", 0).date(today),
            NaiveDate::from_ymd_opt(2026, 12, 14)
        );
        assert_eq!(
            event("saturday", 1).date(today),
            NaiveDate::from_ymd_opt(2026, 12, 26)
        );
        assert_eq!(event("someday", 0).date(today), None);
    }

    #[test]
    fn the_start_here_page_has_no_tags() {
        for uses in [vec![], vec!["writing".to_string()]] {
            let body = start_here(&starter_for(&uses));
            assert!(body.contains('#'), "{body}");
            assert_eq!(
                pages::text::parse(&body).tag_names,
                Vec::<String>::new(),
                "{body}"
            );
        }
    }

    #[test]
    fn the_memory_note_leaves_out_repeated_lines() {
        // In order; `false` marks a line that repeats an earlier one.
        let lines = [
            (
                "working_on",
                "Website redesign is one of your current projects.",
                true,
            ),
            (
                "working_on",
                "website redesign is one of your current projects",
                false,
            ),
            (
                "working_on",
                "Website redesign is one of their current projects!",
                false,
            ),
            ("working_on", "Kitchen renovation at home", true),
            ("working_on", "Kitchen reno", true),
            ("days", "Gym before work, around 7ish", true),
            ("days", "Working on the website redesign", true),
            ("days", "Gym before work", false),
            ("dropping", "Keeps losing track of paying bills.", true),
            (
                "dropping",
                "Keeps losing track of replying to emails.",
                true,
            ),
            (
                "dropping",
                "Forgets birthdays; Mum's birthday is 14 February",
                true,
            ),
            ("dropping", "Mum's birthday: 14 Feb", true),
            (
                "people",
                "Sam from design; you pair a lot, usually on Thursdays.",
                true,
            ),
            ("people", "You usually pair with Sam on Thursdays.", false),
            ("people", "Priya is your manager.", true),
            ("people", "Priya: manager, approves leave", true),
            ("people", "Jess", true),
            ("people", "jess", false),
            ("people", "Jess (partner)", true),
        ];
        let setup = MemberSetup {
            facts: lines
                .iter()
                .map(|(question, text, _)| Fact {
                    question: question.to_string(),
                    text: text.to_string(),
                    kind: "note".into(),
                    value: None,
                })
                .collect(),
            ..MemberSetup::default()
        };
        let note = remembered(&setup).unwrap();
        let written: Vec<&str> = note
            .lines()
            .filter(|l| !l.is_empty() && !l.starts_with("## "))
            .collect();
        let expected: Vec<&str> = lines.iter().filter(|l| l.2).map(|l| l.1).collect();
        assert_eq!(written, expected, "{note}");
    }
}
