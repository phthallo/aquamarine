//! The Goal keeper: a standing agent (`users.agent_slug = 'goal-keeper'`)
//! whose daily workflow suggests the next step for each goal of the Goals
//! extension that its member switched it on for. The workflow's instructions
//! say what a good step is. Here is what they can't promise: which goals a
//! run reads, that no model is asked while nothing changed, the limits, and
//! that nothing is suggested twice.
//!
//! `GET /goals/:id/keeper` answers a goal's switch, its last check and its
//! earlier suggestions, `PUT` turns the switch, and `POST
//! /goals/:id/keeper/answers` answers the question that waits in Needs you.
use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgConnection, Row};
use uuid::Uuid;

use super::ai::existing_records::similar_titles;
use super::ai::providers;
use super::extension_records::{self, Records};
use super::{asks, extensions, identity, live, needs, workflows};
use crate::auth::{Controller, Ctx, Rule, hex};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

/// The run's context key: for each goal it is for, by id, the digest of what
/// it was shown (`seen`), its `scope`, and whether it may ask about it.
pub(crate) const CONTEXT: &str = "goal_keeper";
const SLUG: &str = "goal-keeper";
const EXTENSION: &str = "goals";
const COLLECTION: &str = "goals";
/// Suggestions that wait for one goal, and that one run makes.
const PER_GOAL: i64 = 2;
const PER_RUN: i64 = 5;
/// The goals one run is for. The rest come first the next day.
const GOALS: usize = 10;
/// Days without a done task or logged time before a question.
const QUIET_DAYS: i64 = 7;
/// Days a task waits, untouched, before a first step is suggested.
const WAITED_DAYS: i64 = 14;
const OPEN_TASKS: usize = 40;
const DONE_TASKS: usize = 5;
const ANSWERS: usize = 5;
const EARLIER: usize = 5;
const WHY_CHARS: usize = 500;
const REASON_CHARS: usize = 120;
const TITLE_CHARS: usize = 200;
const OPTIONS: usize = 3;
const OPTION_CHARS: usize = 60;
const ANSWER_CHARS: usize = 2_000;

pub(crate) const NOTHING_CHANGED: &str =
    "No goal with Goal keeper on has changed since the last check.";

/// Told to the model once the member was asked enough (`asks.rs`).
const ENOUGH: &str = "Leave this: enough was asked today.";
/// The key in the context of a run that was told so.
const NO_PLACE: &str = "no_place";

pub struct GoalKeeperController;

impl Controller for GoalKeeperController {
    const PATH: &'static str = "goal_keeper";
    // Suggestions are the member's own AI's, as in `needs`.
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/goals/{id}/keeper", get(show).put(switch))
        .route("/goals/{id}/keeper/answers", post(answer))
}

/// The tasks a goal counts, as `tasksOf` in community/goals/main.js.
#[derive(Clone, Debug, PartialEq)]
enum Scope {
    Project(Uuid),
    Tag(String),
}

impl Scope {
    fn of(goal: &Value) -> Option<Self> {
        let project = goal["project"]
            .as_str()
            .and_then(|r| r.strip_prefix("aquamarine/project-"))
            .and_then(|id| Uuid::parse_str(id).ok());
        let tag = || {
            goal["tag"]
                .as_str()
                .filter(|tag| !tag.is_empty())
                .map(|tag| Self::Tag(tag.to_lowercase()))
        };
        project.map(Self::Project).or_else(tag)
    }

    fn key(&self) -> String {
        match self {
            Self::Project(id) => format!("project {id}"),
            Self::Tag(tag) => format!("tag {tag}"),
        }
    }

    fn project(&self) -> Option<Uuid> {
        match self {
            Self::Project(id) => Some(*id),
            Self::Tag(_) => None,
        }
    }

    fn tag(&self) -> Option<&str> {
        match self {
            Self::Project(_) => None,
            Self::Tag(tag) => Some(tag),
        }
    }
}

/// An active goal with a project or a tag, which the server can read.
struct Goal {
    id: Uuid,
    title: String,
    data: Value,
    scope: Scope,
    untrusted: bool,
}

async fn records(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
) -> Result<Option<Records>, ApiError> {
    let install = extensions::find(conn, account, EXTENSION).await?;
    let install = install.filter(|i| i.collection(COLLECTION));
    Ok(match install {
        Some(install) => Some(Records {
            account_id: account,
            zone,
            install,
            collection: COLLECTION.to_string(),
            keys: None,
            at_rest: crate::encryption::key()?.clone(),
            merges: Arc::new(identity::standing(conn, account).await?),
        }),
        None => None,
    })
}

/// Those of `ids` that a run may read.
async fn open_goals(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Goal>, ApiError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let Some(records) = records(conn, account, zone).await? else {
        return Ok(HashMap::new());
    };
    let found = extension_records::scan(conn, &records, Some(ids), None, |record| {
        if params::present(&record.data["status"]) {
            return None;
        }
        Some(Goal {
            id: record.id,
            title: record.data["title"].as_str().unwrap_or_default().into(),
            scope: Scope::of(&record.data)?,
            untrusted: record.untrusted,
            data: record.data,
        })
    })
    .await?;
    Ok(found.into_iter().map(|goal| (goal.id, goal)).collect())
}

#[derive(FromRow)]
struct Task {
    id: Uuid,
    title: String,
    status: String,
    due_on: Option<NaiveDate>,
    assignee_id: Option<Uuid>,
    completed_at: Option<NaiveDateTime>,
    /// When it was last changed or worked on.
    touched: NaiveDateTime,
    focused: Option<NaiveDateTime>,
    /// Neither paused, snoozed, planned for later nor blocked.
    ready: bool,
    /// The Goal keeper itself added it, or gave it its due date, on Auto, and
    /// nobody changed it since.
    own: bool,
    own_due: bool,
}

impl Task {
    fn done(&self) -> bool {
        self.status == "done"
    }

    /// Of the member `user` or of nobody.
    fn theirs(&self, user: Uuid) -> bool {
        self.assignee_id.is_none_or(|id| id == user)
    }

    /// The days it has waited, once those are enough for a first step.
    fn waited(&self, user: Uuid, today: NaiveDate, zone: Tz) -> Option<i64> {
        let days = (today - time::date_in(self.touched, zone)).num_days();
        (!self.done() && self.ready && self.theirs(user) && days >= WAITED_DAYS).then_some(days)
    }
}

async fn tasks(
    conn: &mut PgConnection,
    account: Uuid,
    scope: &Scope,
    now: NaiveDateTime,
) -> Result<Vec<Task>, sqlx::Error> {
    sqlx::query_as(
        "SELECT t.id, t.title, t.status, t.due_on, t.assignee_id, t.completed_at, f.last AS focused, \
             GREATEST(t.created_at, t.updated_at, f.last) AS touched, \
             t.paused_at IS NULL AND COALESCE(t.snoozed_until <= $4, true) \
               AND COALESCE(t.scheduled_at <= $4, true) \
               AND NOT EXISTS (SELECT 1 FROM tasks b WHERE b.id = ANY(t.blocked_by) \
                 AND b.status NOT IN ('done', 'wont_do')) AS ready, \
             COALESCE(t.updated_at = k.saved AND k.added, false) AS own, \
             COALESCE(t.updated_at = k.saved AND k.dated, false) AS own_due \
         FROM tasks t LEFT JOIN LATERAL (SELECT max(started_at) AS last FROM focus_sessions \
             WHERE task_id = t.id) f ON true \
           LEFT JOIN (SELECT goal ->> 'task' AS task, max((goal ->> 'saved')::timestamp) AS saved, \
               bool_or(tool = 'tasks_create') AS added, bool_or(tool = 'tasks_update') AS dated \
             FROM ai_actions WHERE account_id = $1 AND goal IS NOT NULL AND goal ? 'saved' \
               AND status = 'applied' GROUP BY 1) k ON k.task = t.id::text \
         WHERE t.account_id = $1 AND t.status <> 'wont_do' AND (t.project_id = $2 \
           OR EXISTS (SELECT 1 FROM taggings g JOIN tags n ON n.id = g.tag_id \
             WHERE g.taggable_type = 'Task' AND g.taggable_id = t.id AND lower(n.name) = $3)) \
         ORDER BY t.position, t.created_at, t.id",
    )
    .bind(account)
    .bind(scope.project())
    .bind(scope.tag())
    .bind(now)
    .fetch_all(conn)
    .await
}

/// A suggestion made before, also one whose workflow is gone.
#[derive(FromRow)]
struct Earlier {
    /// The goal's id.
    goal: Option<String>,
    scope: Option<String>,
    /// The scope it was suggested in, once [`follow`] changed that.
    was: Option<String>,
    /// The title of a new task.
    title: Option<String>,
    /// The task given a due date.
    task: Option<String>,
    /// The task it is a first step of.
    of: Option<String>,
    status: String,
}

impl Earlier {
    /// Whether it waits, or the member dismissed or undid it.
    fn stays_away(&self) -> bool {
        self.status != "applied"
    }

    /// Whether it was for this goal, also one that had another project or tag
    /// then, or for another goal with the same tasks.
    fn is_for(&self, goal: &Goal) -> bool {
        let scope = Some(goal.scope.key());
        self.goal == Some(goal.id.to_string()) || self.scope == scope || self.was == scope
    }
}

async fn earlier(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Vec<Earlier>, sqlx::Error> {
    sqlx::query_as(
        "SELECT a.goal ->> 'id' AS goal, a.goal ->> 'scope' AS scope, \
           a.goal ->> 'was' AS was, CASE WHEN a.tool = 'tasks_create' THEN a.arguments ->> 'title' END AS title, \
           CASE WHEN a.tool = 'tasks_update' THEN a.arguments ->> 'id' END AS task, \
           a.goal ->> 'of' AS of, a.status \
         FROM ai_actions a WHERE a.account_id = $1 AND a.user_id = $2 AND a.goal IS NOT NULL \
           AND a.status IN ('proposed', 'applied', 'rejected', 'undone') \
         UNION ALL SELECT k.goal_id::text, s ->> 'scope', s ->> 'was', s ->> 'title', s ->> 'task', s ->> 'of', s ->> 'status' \
         FROM goal_keepers k, jsonb_array_elements(k.kept) s \
         WHERE k.account_id = $1 AND k.user_id = $2 AND s ? 'status'",
    )
    .bind(account)
    .bind(user)
    .fetch_all(conn)
    .await
}

/// Whether the workflow is the Goal keeper's own daily one.
pub(crate) async fn checks(conn: &mut PgConnection, workflow: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM workflows w JOIN users u ON u.id = w.agent_id \
         WHERE w.id = $1 AND w.instructions IS NOT NULL AND u.agent_slug = $2)",
    )
    .bind(workflow)
    .bind(SLUG)
    .fetch_one(conn)
    .await
}

/// What a run of the Goal keeper is for.
pub(crate) struct Look {
    /// What follows the instructions in its prompt.
    pub(crate) prompt: String,
    /// For the run's context, under [`CONTEXT`].
    pub(crate) context: Value,
    /// The tasks and goals the prompt quotes, for what they hold of outside
    /// text.
    pub(crate) tasks: Vec<Uuid>,
    pub(crate) untrusted: bool,
}

#[derive(FromRow)]
struct Keeper {
    goal_id: Uuid,
    seen: Option<String>,
    asked_at: Option<NaiveDateTime>,
    kept: Value,
    created_at: NaiveDateTime,
    waiting: i64,
}

fn cut(text: &str, chars: usize) -> String {
    if text.chars().count() <= chars {
        return text.to_string();
    }
    let kept: String = text.chars().take(chars - 1).collect();
    format!("{}…", kept.trim_end())
}

/// Reads the goals whose switch the member has on, and answers what a run is
/// for: `None` when none of them changed since the last good check, before
/// any model is asked. `trying`: a try acts as if nothing was seen before.
pub(crate) async fn look(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    zone: Tz,
    now: NaiveDateTime,
    trying: bool,
) -> Result<Option<Look>, ApiError> {
    // One whose task was finished, deleted or given a day meanwhile can't be
    // accepted any more, and would keep others away.
    sqlx::query(
        "UPDATE ai_actions a SET status = 'replaced', updated_at = $3 \
         WHERE a.account_id = $1 AND a.user_id = $2 AND a.goal IS NOT NULL AND a.status = 'proposed' \
           AND (a.tool = 'tasks_update' OR a.goal ? 'of') \
           AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.account_id = $1 \
             AND t.id::text = COALESCE(a.goal ->> 'of', a.arguments ->> 'id') \
             AND t.status NOT IN ('done', 'wont_do') AND (a.goal ? 'of' OR t.due_on IS NULL))",
    )
    .bind(account)
    .bind(user)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    let keepers: Vec<Keeper> = sqlx::query_as(
        "SELECT k.goal_id, k.seen, k.asked_at, k.kept, r.created_at, \
           (SELECT count(*) FROM ai_actions a WHERE a.goal ->> 'id' = k.goal_id::text \
             AND a.user_id = k.user_id AND a.status = 'proposed') AS waiting \
         FROM goal_keepers k JOIN extension_records r ON r.id = k.goal_id \
         WHERE k.account_id = $1 AND k.user_id = $2 AND k.active \
         ORDER BY k.checked_at NULLS FIRST, k.goal_id",
    )
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = keepers.iter().map(|k| k.goal_id).collect();
    let goals = open_goals(conn, account, zone, &ids).await?;
    let before = earlier(conn, account, user).await?;
    let today = time::date_in(now, zone);
    let mut checked = Vec::new();
    let mut shown = Vec::new();
    let mut context = Map::new();
    let mut quoted = Vec::new();
    let mut untrusted = false;
    for keeper in &keepers {
        let Some(goal) = goals.get(&keeper.goal_id) else {
            withdraw(conn, &[keeper.goal_id]).await?;
            continue;
        };
        if keeper.waiting >= PER_GOAL && !trying {
            checked.push(goal.id);
            continue;
        }
        let tasks = tasks(conn, account, &goal.scope, now).await?;
        let seen = Seen::of(goal, keeper, &tasks, (user, today, zone));
        if keeper.seen.as_deref() == Some(&seen.digest) && !trying {
            checked.push(goal.id);
            continue;
        }
        if shown.len() == GOALS {
            continue;
        }
        let scope = goal.scope.key();
        quoted.extend(tasks.iter().map(|t| t.id));
        untrusted |= goal.untrusted;
        shown.push(seen.json(goal, keeper, &before));
        context.insert(
            goal.id.to_string(),
            json!({ "seen": seen.digest, "scope": scope, "may_ask": seen.may_ask }),
        );
    }
    if !trying {
        sqlx::query(
            "UPDATE goal_keepers SET checked_at = $3, failed = false \
             WHERE user_id = $1 AND goal_id = ANY($2)",
        )
        .bind(user)
        .bind(&checked)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    }
    if shown.is_empty() {
        return Ok(None);
    }
    Ok(Some(Look {
        prompt: format!("Today is {today}. The goals, as data:\n{}", json!(shown)),
        context: Value::Object(context),
        tasks: quoted,
        untrusted,
    }))
}

/// A goal as a check sees it.
struct Seen {
    open: Vec<Value>,
    done: Vec<String>,
    may_ask: bool,
    digest: String,
}

impl Seen {
    fn of(
        goal: &Goal,
        keeper: &Keeper,
        tasks: &[Task],
        (user, today, zone): (Uuid, NaiveDate, Tz),
    ) -> Self {
        let answered = answers(&keeper.kept)
            .filter_map(|a| a["at"].as_str()?.parse::<NaiveDateTime>().ok())
            .max();
        // An answer counts as progress, so the next question is a week away.
        let moved = tasks
            .iter()
            .flat_map(|t| [t.completed_at.filter(|_| t.done()), t.focused])
            .chain([answered, Some(keeper.created_at)])
            .flatten()
            .max()
            .unwrap_or(keeper.created_at);
        let quiet = (today - time::date_in(moved, zone)).num_days() >= QUIET_DAYS;
        let may_ask = quiet && keeper.asked_at.is_none_or(|asked| asked < moved);
        let open: Vec<Value> = tasks
            .iter()
            .filter(|t| !t.done())
            .map(|t| {
                let mut out = json!({ "id": t.id, "title": t.title });
                if let Some(due) = t.due_on {
                    out["due_on"] = json!(due.to_string());
                }
                if let Some(days) = t.waited(user, today, zone) {
                    out["waited_days"] = json!(days);
                }
                if !t.theirs(user) {
                    out["someone_elses"] = json!(true);
                }
                out
            })
            .collect();
        let mut done: Vec<&Task> = tasks.iter().filter(|t| t.done()).collect();
        done.sort_by_key(|t| std::cmp::Reverse(t.completed_at));
        // The days a task has waited go up daily, so only that it waits
        // counts as a change. What a run saved by itself is no change until
        // the task waits, or else it would call for the next run.
        let same: Vec<Value> = tasks
            .iter()
            .filter(|t| !t.done())
            .zip(&open)
            .filter(|(t, shown)| !t.own || shown.get("waited_days").is_some())
            .map(|(t, shown)| {
                let mut same = shown.clone();
                if let Some(same) = same.as_object_mut().filter(|_| t.own_due) {
                    same.remove("due_on");
                }
                if let Some(days) = same.get_mut("waited_days") {
                    *days = json!(true);
                }
                same
            })
            .collect();
        let field = |name: &str| &goal.data[name];
        let all = json!([
            goal.title,
            field("why"),
            field("due_on"),
            field("hours"),
            goal.scope.key(),
            same,
            done.iter().map(|t| t.id).collect::<Vec<_>>(),
            answers(&keeper.kept).count(),
            may_ask,
        ]);
        Self {
            digest: hex(&Sha256::digest(all.to_string().as_bytes())),
            done: done
                .iter()
                .take(DONE_TASKS)
                .map(|t| t.title.clone())
                .collect(),
            open,
            may_ask,
        }
    }

    fn json(&self, goal: &Goal, keeper: &Keeper, before: &[Earlier]) -> Value {
        let suggested: Vec<&String> = before
            .iter()
            .filter(|e| e.is_for(goal))
            .filter_map(|e| e.title.as_ref())
            .collect();
        let answered: Vec<Value> = answers(&keeper.kept)
            .rev()
            .take(ANSWERS)
            .map(|a| json!({ "question": a["question"], "answer": a["answer"] }))
            .collect();
        json!({
            "goal_id": goal.id,
            "title": goal.title,
            "why": goal.data["why"].as_str().map(|why| cut(why, WHY_CHARS)),
            "due_on": goal.data["due_on"],
            "open_tasks": self.open.iter().take(OPEN_TASKS).collect::<Vec<_>>(),
            "more_open_tasks": self.open.len().saturating_sub(OPEN_TASKS),
            "done_lately": self.done,
            "suggested_before": suggested,
            "answers": answered,
            "may_ask": self.may_ask,
        })
    }
}

fn answers(kept: &Value) -> impl DoubleEndedIterator<Item = &Value> {
    let all = kept.as_array().map(Vec::as_slice).unwrap_or_default();
    all.iter().filter(|k| k.get("answer").is_some())
}

fn text(args: &Map<String, Value>, key: &str) -> String {
    let text = args.get(key).map(params::to_s).unwrap_or_default();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The goal of the run that a call names, and its keeper's switch.
async fn named(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    zone: Tz,
    goals: &Map<String, Value>,
    args: &Map<String, Value>,
) -> Result<Result<Goal, &'static str>, ApiError> {
    let id = Uuid::parse_str(&text(args, "goal_id")).ok();
    let Some(id) = id.filter(|id| goals.contains_key(&id.to_string())) else {
        return Ok(Err(
            "Not done: goal_id must be the id of a goal this run is for.",
        ));
    };
    let on: Option<bool> =
        sqlx::query_scalar("SELECT active FROM goal_keepers WHERE goal_id = $1 AND user_id = $2")
            .bind(id)
            .bind(user)
            .fetch_optional(&mut *conn)
            .await?;
    let goal = open_goals(conn, account, zone, &[id]).await?.remove(&id);
    Ok(match goal.filter(|_| on == Some(true)) {
        Some(goal) => Ok(goal),
        None => Err("Leave this goal: it was finished or switched off."),
    })
}

/// Whether the run of `context` started by itself and what it finds waits for
/// the member, so that its card takes a place (`asks.rs`).
fn takes_place(context: &Map<String, Value>) -> bool {
    !context.contains_key("asked") && !context.contains_key("replay")
}

/// Takes a place for a card of `run`. Without one, [`ended`] leaves the goals
/// that it has no card for to a later run.
async fn take(
    conn: &mut PgConnection,
    (run, account, user): (Uuid, Uuid, Uuid),
    card: &str,
) -> Result<bool, sqlx::Error> {
    let taken = asks::take_other(conn, (account, user), &format!("goals:{run}:{card}")).await?;
    if !taken {
        sqlx::query("UPDATE ai_runs SET context = context || $2 WHERE id = $1")
            .bind(run)
            .bind(json!({ NO_PLACE: true }))
            .execute(conn)
            .await?;
    }
    Ok(taken)
}

/// Whether a run that starts by itself has a place for a card. Without one it
/// waits for the next day, before any model is asked.
pub(crate) async fn may_ask(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    saves: bool,
) -> Result<bool, sqlx::Error> {
    Ok(saves || asks::room_for_other(conn, account, user).await?)
}

/// Checks a change that a run of the Goal keeper proposes, and leaves in
/// `args` only what the change itself needs. `Err`: why it may not, for the
/// model. `Ok`: what [`keep`] stores with it; `None` for any other run.
pub(crate) async fn check(
    conn: &mut PgConnection,
    (run, account, user): (Uuid, Uuid, Uuid),
    zone: Tz,
    context: &Map<String, Value>,
    tool: &str,
    args: &mut Map<String, Value>,
) -> Result<Result<Option<Value>, String>, ApiError> {
    let Some(goals) = context.get(CONTEXT).and_then(Value::as_object) else {
        return Ok(Ok(None));
    };
    let said = |why: &str| Ok(Err(why.to_string()));
    let goal = match named(conn, (account, user), zone, goals, args).await? {
        Ok(goal) => goal,
        Err(why) => return said(why),
    };
    let (of_goal, of_run, asked): (i64, i64, bool) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE goal ->> 'id' = $3 AND (status = 'proposed' OR ai_run_id = $1)), \
           count(*) FILTER (WHERE ai_run_id = $1), \
           EXISTS (SELECT 1 FROM ai_runs WHERE id = $1 AND question ->> 'goal' = $3) \
         FROM ai_actions WHERE user_id = $2 AND goal IS NOT NULL \
           AND status IN ('proposed', 'applied', 'undone', 'rejected', 'tried')",
    )
    .bind(run)
    .bind(user)
    .bind(goal.id.to_string())
    .fetch_one(&mut *conn)
    .await?;
    if of_run >= PER_RUN {
        return said("Leave this: this run has made its five suggestions.");
    }
    if of_goal >= PER_GOAL {
        return said("Leave this goal: two suggestions wait for it.");
    }
    if asked {
        return said("Leave this goal: you asked about it.");
    }
    let now = time::now();
    let today = time::date_in(now, zone);
    let scope = goal.scope.key();
    let tasks = tasks(conn, account, &goal.scope, now).await?;
    let before = if context.contains_key("replay") {
        Vec::new()
    } else {
        earlier(conn, account, user).await?
    };
    let reason = text(args, "why");
    let kept = if tool == "tasks_update" {
        let id = text(args, "id").to_lowercase();
        let Some(task) = tasks.iter().find(|t| t.id.to_string() == id && !t.done()) else {
            return said("Not done: id must be an open task of the goal.");
        };
        if !task.theirs(user) {
            return said("Leave this: it is another member's task.");
        }
        if task.due_on.is_some() {
            return said("Leave this: the task has a due date.");
        }
        let due = text(args, "due_on").parse::<NaiveDate>().ok();
        let Some(due) = due.filter(|due| *due >= today) else {
            return said("Not done: due_on must be today or a later day, as YYYY-MM-DD.");
        };
        if before
            .iter()
            .any(|e| e.stays_away() && e.task.as_deref() == Some(&id))
        {
            return said("Leave this: a due date for this task was suggested before.");
        }
        *args = Map::from_iter([
            ("id".to_string(), json!(id)),
            ("due_on".to_string(), json!(due.to_string())),
        ]);
        json!({ "id": goal.id, "scope": scope, "reason": cut(&reason, REASON_CHARS) })
    } else {
        let title = text(args, "title");
        if title.is_empty() || title.chars().count() > TITLE_CHARS {
            return said("Not done: a title has 1 to 200 characters.");
        }
        if tasks.iter().any(|t| same_title(&t.title, &title)) {
            return said("Leave this: the goal has a task with this title.");
        }
        let known = |e: &Earlier| {
            let Some(old) = &e.title else { return false };
            if e.is_for(&goal) {
                similar_titles(old, &title) && e.stays_away() || same_title(old, &title)
            } else {
                e.status == "proposed" && same_title(old, &title)
            }
        };
        if before.iter().any(known) {
            return said("Leave this: it was suggested before.");
        }
        let of = text(args, "step_of").to_lowercase();
        let mut kept = json!({ "id": goal.id, "scope": scope });
        if of.is_empty() {
            kept["reason"] = json!(cut(&reason, REASON_CHARS));
        } else {
            let task = tasks.iter().find(|t| t.id.to_string() == of);
            let waited = task.and_then(|t| Some((t, t.waited(user, today, zone)?)));
            let Some((task, days)) = waited else {
                return said("Not done: step_of must be a task listed with waited_days.");
            };
            if before
                .iter()
                .any(|e| e.stays_away() && e.of.as_deref() == Some(&of))
            {
                return said("Leave this: a first step of this task was suggested before.");
            }
            kept["of"] = json!(of);
            kept["reason"] = json!(format!("“{}” has waited {days} days", cut(&task.title, 80)));
        }
        *args = Map::from_iter([("title".to_string(), json!(title))]);
        match &goal.scope {
            Scope::Project(id) => args.insert("project_id".into(), json!(id.to_string())),
            Scope::Tag(tag) => args.insert("tags".into(), json!([tag])),
        };
        kept
    };
    if kept["reason"].as_str().is_none_or(str::is_empty) {
        return said("Not done: say in why, in a few words, what makes this useful now.");
    }
    // All suggestions of a run are on one card.
    if takes_place(context)
        && context.get("saves") != Some(&json!(true))
        && !take(conn, (run, account, user), "changes").await?
    {
        return said(ENOUGH);
    }
    Ok(Ok(Some(kept)))
}

fn same_title(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// Keeps what [`check`] answered with the change `action`.
pub(crate) async fn keep(
    conn: &mut PgConnection,
    action: Uuid,
    goal: &Value,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE ai_actions SET goal = $2 WHERE id = $1")
        .bind(action)
        .bind(goal)
        .execute(conn)
        .await?;
    Ok(())
}

/// After a run on Auto saved the change `action` by itself: which task it
/// was, and when that was saved, so that it doesn't count as a change of the
/// goal.
pub(crate) async fn saved_itself(conn: &mut PgConnection, action: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_actions a SET goal = a.goal || jsonb_build_object('task', t.id, 'saved', t.updated_at) \
         FROM tasks t WHERE a.id = $1 AND a.goal IS NOT NULL AND a.status = 'applied' \
           AND t.account_id = a.account_id AND t.id::text = COALESCE(a.arguments ->> 'id', a.result ->> 'id')",
    )
    .bind(action)
    .execute(conn)
    .await?;
    Ok(())
}

/// The `goals_ask` call of a run: one question, which waits in Needs you once
/// the run is done. Answers what the model is told, and whether it failed.
pub(crate) async fn ask(
    conn: &mut PgConnection,
    (run, account, user): (Uuid, Uuid, Uuid),
    zone: Tz,
    context: &Map<String, Value>,
    input: &Value,
) -> Result<(&'static str, bool), ApiError> {
    let nothing = Map::new();
    let goals = context.get(CONTEXT).and_then(Value::as_object);
    let goals = goals.unwrap_or(&nothing);
    let args = input.as_object().unwrap_or(&nothing);
    let goal = match named(conn, (account, user), zone, goals, args).await? {
        Ok(goal) => goal,
        Err(why) => return Ok((why, true)),
    };
    if goals[&goal.id.to_string()]["may_ask"] != json!(true) {
        return Ok(("Leave this: you may not ask about this goal now.", true));
    }
    let waits: bool = sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM ai_runs WHERE id = $3 AND question ? 'goal') \
           OR EXISTS (SELECT 1 FROM ai_runs r WHERE r.question ? 'goal' AND {}) \
           OR EXISTS (SELECT 1 FROM ai_actions WHERE user_id = $2 AND goal ->> 'id' = $4 \
             AND status = 'proposed')",
        needs::question_sql()
    ))
    .bind(account)
    .bind(user)
    .bind(run)
    .bind(goal.id.to_string())
    .fetch_one(&mut *conn)
    .await?;
    if waits {
        return Ok((
            "Leave this: a question or a suggestion for the goal waits already.",
            true,
        ));
    }
    let mut options: Vec<String> = Vec::new();
    for option in args
        .get("options")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let option = params::to_s(option);
        let option = option.split_whitespace().collect::<Vec<_>>().join(" ");
        let fits = !option.is_empty() && option.chars().count() <= OPTION_CHARS;
        if fits && !options.contains(&option) && options.len() < OPTIONS {
            options.push(option);
        }
    }
    if takes_place(context) && !take(conn, (run, account, user), "question").await? {
        return Ok((ENOUGH, true));
    }
    let question = format!(
        "Nothing has moved on “{}” for a week. What comes next?",
        goal.title
    );
    if !context.contains_key("replay") {
        sqlx::query("UPDATE ai_runs SET question = $2 WHERE id = $1")
            .bind(run)
            .bind(json!({ "text": question, "options": options, "goal": goal.id }))
            .execute(conn)
            .await?;
    }
    Ok(("Asked. The answer comes with a later run.", false))
}

/// After a run of the Goal keeper ended: what the goals it was for were last
/// checked with. A failed run leaves them to be read again.
pub(crate) async fn ended(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    type Row = (
        Uuid,
        Uuid,
        String,
        Value,
        NaiveDateTime,
        Option<String>,
        bool,
    );
    let row: Option<Row> = sqlx::query_as(
        "SELECT account_id, user_id, status, context -> $2, created_at, question ->> 'goal', \
           context ? $3 FROM ai_runs \
         WHERE id = $1 AND context ? $2 AND NOT context ? 'replay'",
    )
    .bind(run)
    .bind(CONTEXT)
    .bind(NO_PLACE)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((account, user, status, goals, at, asked, full)) = row else {
        return Ok(());
    };
    // Encrypted while the run read them.
    if encrypted(conn, account).await? {
        return forget_text(conn, account).await;
    }
    let made: Vec<String> = sqlx::query_scalar(
        "SELECT goal ->> 'id' FROM ai_actions WHERE ai_run_id = $1 AND goal IS NOT NULL",
    )
    .bind(run)
    .fetch_all(&mut *conn)
    .await?;
    if status == "failed" {
        asks::give_back(conn, (account, user), &format!("goals:{run}:question")).await?;
    }
    // A change can be refused after it took the place.
    if made.is_empty() {
        asks::give_back(conn, (account, user), &format!("goals:{run}:changes")).await?;
    }
    for (goal, shown) in goals.as_object().into_iter().flatten() {
        let Ok(id) = Uuid::parse_str(goal) else {
            continue;
        };
        // One the run had no suggestion or no place left for is looked at again.
        let has_card = made.contains(goal) || asked.as_ref() == Some(goal);
        let left = (full || made.len() as i64 >= PER_RUN) && !has_card;
        let seen = shown["seen"].as_str().filter(|_| status == "done" && !left);
        sqlx::query(
            "UPDATE goal_keepers SET checked_at = $3, failed = $4, seen = COALESCE($5, seen), \
               asked_at = CASE WHEN $6 THEN $3 ELSE asked_at END \
             WHERE goal_id = $1 AND user_id = $2",
        )
        .bind(id)
        .bind(user)
        .bind(at)
        .bind(status == "failed")
        .bind(seen)
        .bind(status == "done" && asked.as_ref() == Some(goal))
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// A new task's arguments with the scope `now` in place of the one with the
/// key `was`. `None` when they don't name that one.
fn moved(args: &Map<String, Value>, was: &str, now: &Scope) -> Option<Map<String, Value>> {
    let mut args = args.clone();
    let mut tags = args.get("tags").and_then(Value::as_array).cloned();
    let project = args.get("project_id").and_then(Value::as_str);
    if project.is_some_and(|id| was == format!("project {id}")) {
        args.remove("project_id");
    } else {
        let tags = tags.as_mut()?;
        let at = tags.iter().position(|tag| {
            tag.as_str()
                .is_some_and(|tag| was == format!("tag {}", tag.to_lowercase()))
        })?;
        tags.remove(at);
    }
    let mut tags = tags.unwrap_or_default();
    match now {
        Scope::Project(id) => {
            args.insert("project_id".into(), json!(id));
        }
        Scope::Tag(tag) => tags.push(json!(tag)),
    }
    args.remove("tags");
    if !tags.is_empty() {
        args.insert("tags".into(), Value::Array(tags));
    }
    Some(args)
}

/// Why a waiting suggestion can't be accepted any more.
pub(crate) async fn taken(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    (goal, arguments): (Option<&Value>, &Value),
) -> Result<Option<&'static str>, ApiError> {
    let Some(goal) = goal else { return Ok(None) };
    let id = |value: &Value| value.as_str().and_then(|id| Uuid::parse_str(id).ok());
    let Some(goal_id) = id(&goal["id"]) else {
        return Ok(None);
    };
    if open_goals(conn, account, zone, &[goal_id])
        .await?
        .is_empty()
    {
        return Ok(Some(closed(conn, account, zone, goal_id).await?));
    }
    let Some(task) = id(&goal["of"]).or_else(|| id(&arguments["id"])) else {
        return Ok(None);
    };
    let now: Option<(String, bool)> = sqlx::query_as(
        "SELECT status, due_on IS NOT NULL FROM tasks WHERE id = $1 AND account_id = $2",
    )
    .bind(task)
    .bind(account)
    .fetch_optional(conn)
    .await?;
    Ok(match now {
        None => Some("The task was deleted."),
        Some((status, _)) if status == "done" || status == "wont_do" => {
            Some("The task is finished.")
        }
        Some((_, true)) if goal["of"].is_null() => Some("The task has a due date already."),
        Some(_) => None,
    })
}

/// Why a run can't read the goal.
async fn closed(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    goal: Uuid,
) -> Result<&'static str, ApiError> {
    if encrypted(conn, account).await? {
        return Ok("Goals are end-to-end encrypted now.");
    }
    let Some(records) = records(conn, account, zone).await? else {
        return Ok("The Goals extension was removed.");
    };
    let finished = extension_records::scan(conn, &records, Some(&[goal]), None, |record| {
        Some(params::present(&record.data["status"]))
    })
    .await?;
    Ok(match finished.first() {
        None => "This goal was deleted.",
        Some(true) => "This goal is finished.",
        Some(false) => "This goal has no project or tag.",
    })
}

/// Why a dismissed suggestion can't wait again: the rules a run has. Locks
/// the switch, so that two at once don't make three wait.
pub(crate) async fn stays_dismissed(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    zone: Tz,
    (goal, arguments): (Option<&Value>, &Value),
) -> Result<Option<&'static str>, ApiError> {
    let Some(id) = goal.and_then(|goal| goal["id"].as_str()) else {
        return Ok(None);
    };
    if let Some(why) = taken(conn, account, zone, (goal, arguments)).await? {
        return Ok(Some(why));
    }
    let on: Option<bool> = sqlx::query_scalar(
        "SELECT active FROM goal_keepers WHERE goal_id::text = $1 AND user_id = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    if on != Some(true) {
        return Ok(Some("Goal keeper is off for this goal."));
    }
    let waiting: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM ai_actions WHERE goal ->> 'id' = $1 AND user_id = $2 AND status = 'proposed'",
    )
    .bind(id)
    .bind(user)
    .fetch_one(conn)
    .await?;
    Ok((waiting >= PER_GOAL).then_some("Two suggestions already wait for this goal."))
}

/// Locks what waits for `goals`. Whoever changes more than one of these
/// tables does it in this order: `ai_actions`, `ai_runs`, `goal_keepers`.
async fn lock_waiting(conn: &mut PgConnection, goals: &[String]) -> Result<(), sqlx::Error> {
    for sql in [
        "SELECT 1 FROM ai_actions WHERE goal ->> 'id' = ANY($1) AND status = 'proposed' \
         ORDER BY id FOR UPDATE",
        "SELECT 1 FROM ai_runs WHERE question ? 'goal' AND question ->> 'goal' = ANY($1) \
         ORDER BY id FOR UPDATE",
    ] {
        sqlx::query(sql).bind(goals).execute(&mut *conn).await?;
    }
    Ok(())
}

/// Takes back what waits for goals that were finished or deleted, or that a
/// run can't read. It was never decided on, so it can come again.
async fn withdraw(conn: &mut PgConnection, goals: &[Uuid]) -> Result<(), sqlx::Error> {
    let named: Vec<String> = goals.iter().map(Uuid::to_string).collect();
    lock_waiting(conn, &named).await?;
    sqlx::query(
        "UPDATE ai_actions SET status = 'replaced', updated_at = $2 \
         WHERE goal ->> 'id' = ANY($1) AND status = 'proposed'",
    )
    .bind(&named)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "UPDATE ai_runs SET question = question || '{\"dismissed\": true}' \
         WHERE question ? 'goal' AND question ->> 'goal' = ANY($1) AND NOT question ? 'dismissed'",
    )
    .bind(&named)
    .execute(&mut *conn)
    .await?;
    sqlx::query("UPDATE goal_keepers SET seen = NULL WHERE goal_id = ANY($1)")
        .bind(goals)
        .execute(conn)
        .await?;
    Ok(())
}

/// After `goal` was saved with the scope `now`: puts the new tasks suggested
/// for it there, unless the member chose another place for one. Dismissed
/// ones too, as Undo has them wait again.
async fn follow(conn: &mut PgConnection, goal: Uuid, now: &Scope) -> Result<(), sqlx::Error> {
    let suggested: Vec<(Uuid, String, Value)> = sqlx::query_as(
        "SELECT id, goal ->> 'scope', arguments FROM ai_actions \
         WHERE goal ->> 'id' = $1 AND goal ->> 'scope' <> $2 AND tool = 'tasks_create' \
           AND status IN ('proposed', 'rejected') ORDER BY id FOR UPDATE",
    )
    .bind(goal.to_string())
    .bind(now.key())
    .fetch_all(&mut *conn)
    .await?;
    for (id, was, arguments) in suggested {
        let Some(args) = arguments.as_object().and_then(|a| moved(a, &was, now)) else {
            continue;
        };
        sqlx::query(
            "UPDATE ai_actions SET arguments = $2, goal = goal || jsonb_build_object( \
               'scope', $3::text, 'was', COALESCE(goal -> 'was', goal -> 'scope')) WHERE id = $1",
        )
        .bind(id)
        .bind(Value::Object(args))
        .bind(now.key())
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// After the record `id` of an extension was saved with `data`, or deleted
/// (`None`).
pub(crate) async fn saved(
    conn: &mut PgConnection,
    (extension, collection): (&str, &str),
    id: Uuid,
    data: Option<&Value>,
) -> Result<(), sqlx::Error> {
    if (extension, collection) != (EXTENSION, COLLECTION) {
        return Ok(());
    }
    match data.filter(|data| !params::present(&data["status"])) {
        None => withdraw(conn, &[id]).await,
        Some(data) => match Scope::of(data) {
            Some(now) => follow(conn, id, &now).await,
            None => Ok(()),
        },
    }
}

/// Before the extension `extension` is removed from a workspace. Its records
/// and the switches on them stay.
pub(crate) async fn extension_removed(
    conn: &mut PgConnection,
    account: Uuid,
    extension: &str,
) -> Result<(), sqlx::Error> {
    if extension != EXTENSION {
        return Ok(());
    }
    let goals: Vec<Uuid> =
        sqlx::query_scalar("SELECT DISTINCT goal_id FROM goal_keepers WHERE account_id = $1")
            .bind(account)
            .fetch_all(&mut *conn)
            .await?;
    withdraw(conn, &goals).await
}

/// Whether `agent` is a Goal keeper that has another daily workflow than
/// `workflow`. Locks the agent, so that two at once don't both add one.
pub(crate) async fn has_other_workflow(
    conn: &mut PgConnection,
    agent: Uuid,
    workflow: Uuid,
) -> Result<bool, sqlx::Error> {
    let keeper: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM users WHERE id = $1 AND agent_slug = $2 FOR NO KEY UPDATE",
    )
    .bind(agent)
    .bind(SLUG)
    .fetch_optional(&mut *conn)
    .await?;
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM workflows WHERE agent_id = $1 AND id <> $2 \
         AND instructions IS NOT NULL AND proposed_by IS NULL)",
    )
    .bind(keeper)
    .bind(workflow)
    .fetch_one(conn)
    .await
}

/// Before `workflows` go with their runs: keeps with each goal the
/// suggestions the member decided on, so that they don't come again.
pub(crate) async fn keep_decided(
    conn: &mut PgConnection,
    workflows: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE goal_keepers k SET kept = k.kept || d.list FROM ( \
           SELECT a.goal ->> 'id' AS goal, a.user_id, jsonb_agg(jsonb_strip_nulls(jsonb_build_object( \
             'scope', a.goal -> 'scope', 'was', a.goal -> 'was', 'of', a.goal -> 'of', 'status', a.status, 'at', a.updated_at, \
             'title', CASE WHEN a.tool = 'tasks_create' THEN a.arguments -> 'title' END, \
             'task', CASE WHEN a.tool = 'tasks_update' THEN a.arguments -> 'id' END)) \
             ORDER BY a.updated_at) AS list \
           FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
           WHERE r.workflow_id = ANY($1) AND a.goal IS NOT NULL \
             AND a.status IN ('applied', 'rejected', 'undone') GROUP BY 1, 2) d \
         WHERE k.goal_id::text = d.goal AND k.user_id = d.user_id",
    )
    .bind(workflows)
    .execute(conn)
    .await?;
    Ok(())
}

/// Forgets the switches and answers of a member who leaves.
pub(crate) async fn forget_member(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM goal_keepers WHERE account_id = $1 AND user_id = $2")
        .bind(account)
        .bind(user)
        .execute(conn)
        .await?;
    Ok(())
}

async fn encrypted(conn: &mut PgConnection, account: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM extension_installs WHERE account_id = $1 \
         AND extension_id = $2 AND encrypted_collections ? $3)",
    )
    .bind(account)
    .bind(EXTENSION)
    .bind(COLLECTION)
    .fetch_one(conn)
    .await
}

/// Once a workspace's goals are end-to-end encrypted, the server keeps no
/// text of theirs: not in a suggestion, a question, an answer or a run. A
/// task that was added stays, as tasks are never encrypted.
pub(crate) async fn collection_encrypted(
    conn: &mut PgConnection,
    account: Uuid,
    (extension, collection): (&str, &str),
) -> Result<(), sqlx::Error> {
    if (extension, collection) == (EXTENSION, COLLECTION) {
        forget_text(conn, account).await?;
    }
    Ok(())
}

async fn forget_text(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    // The order of `lock_waiting`.
    sqlx::query(
        "SELECT 1 FROM ai_actions WHERE account_id = $1 AND goal IS NOT NULL ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "UPDATE ai_actions SET goal = jsonb_build_object('id', goal -> 'id'), \
           status = CASE WHEN status = 'proposed' THEN 'replaced' ELSE status END, \
           arguments = CASE WHEN status = 'applied' THEN arguments ELSE '{}' END, \
           summary = CASE WHEN status = 'applied' THEN summary ELSE 'Suggestion for an encrypted goal' END \
         WHERE account_id = $1 AND goal IS NOT NULL",
    )
    .bind(account)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "UPDATE ai_runs SET prompt = '', reply = NULL, transcript = '[]', question = NULL, \
           context = context - 'retrying' \
         WHERE account_id = $1 AND context ? $2 AND status <> 'running'",
    )
    .bind(account)
    .bind(CONTEXT)
    .execute(&mut *conn)
    .await?;
    sqlx::query("UPDATE goal_keepers SET seen = NULL, kept = '[]' WHERE account_id = $1")
        .bind(account)
        .execute(conn)
        .await?;
    Ok(())
}

/// The account's record `id` in the Goals extension.
async fn goal_of(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<Uuid, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    sqlx::query_scalar(
        "SELECT id FROM extension_records WHERE id = $1 AND account_id = $2 \
         AND extension_id = $3 AND collection = $4",
    )
    .bind(id)
    .bind(account)
    .bind(EXTENSION)
    .bind(COLLECTION)
    .fetch_optional(conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

async fn show(
    ctx: Ctx<GoalKeeperController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let goal = goal_of(&mut conn, ctx.account.id, &id).await?;
    Ok(Json(json_of(&mut conn, &ctx, goal).await?))
}

async fn json_of(
    conn: &mut PgConnection,
    ctx: &Ctx<GoalKeeperController>,
    goal: Uuid,
) -> Result<Value, ApiError> {
    let (account, user) = (ctx.account.id, ctx.user.id);
    let agent: Option<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "SELECT id, ai_provider_id FROM users WHERE is_agent AND account_id = $1 \
         AND owner_id = $2 AND agent_slug = $3",
    )
    .bind(account)
    .bind(user)
    .bind(SLUG)
    .fetch_optional(&mut *conn)
    .await?;
    let workflow: Option<(Uuid, bool, bool)> = sqlx::query_as(&format!(
        "SELECT w.id, w.enabled AND EXISTS (SELECT 1 FROM workflow_starts s \
           WHERE s.workflow_id = w.id AND s.next_run_at IS NOT NULL) AS runs, {} AS all_paused \
         FROM workflows w WHERE w.agent_id = $1 AND w.instructions IS NOT NULL \
         ORDER BY runs DESC, w.created_at LIMIT 1",
        workflows::PAUSED_ALL
    ))
    .bind(agent.map(|(id, _)| id))
    .fetch_optional(&mut *conn)
    .await?;
    let model = match agent.and_then(|(_, provider)| provider) {
        Some(_) => true,
        None => providers::chosen(conn, user).await?.is_some(),
    };
    let state = match workflow {
        _ if encrypted(conn, account).await? => "encrypted",
        _ if !model => "no_model",
        None => "removed",
        Some((_, _, true)) => "all_paused",
        Some((_, false, _)) => "paused",
        Some(_) => "ready",
    };
    let kept: Option<(bool, Option<NaiveDateTime>, bool)> = sqlx::query_as(
        "SELECT active, checked_at, failed FROM goal_keepers WHERE goal_id = $1 AND user_id = $2",
    )
    .bind(goal)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    let (on, checked_at, failed) = kept.unwrap_or_default();
    let earlier: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('text', e.text, 'due_on', e.due_on, 'outcome', e.outcome) FROM ( \
           SELECT COALESCE(a.arguments ->> 'title', t.title) AS text, a.arguments ->> 'due_on' AS due_on, \
             a.status AS outcome, a.updated_at AS at \
           FROM ai_actions a LEFT JOIN tasks t ON t.id::text = a.arguments ->> 'id' AND t.account_id = a.account_id \
           WHERE a.goal ->> 'id' = $1::text AND a.user_id = $2 AND a.status IN ('applied', 'rejected') \
           UNION ALL SELECT COALESCE(s ->> 'title', t.title, s ->> 'answer'), NULL, \
             COALESCE(s ->> 'status', 'answered'), (s ->> 'at')::timestamp \
           FROM goal_keepers k CROSS JOIN jsonb_array_elements(k.kept) s \
             LEFT JOIN tasks t ON t.id::text = s ->> 'task' AND t.account_id = k.account_id \
           WHERE k.goal_id = $1 AND k.user_id = $2 AND COALESCE(s ->> 'status', '') <> 'undone') e \
         WHERE e.text IS NOT NULL ORDER BY e.at DESC LIMIT $3",
    )
    .bind(goal)
    .bind(user)
    .bind(EARLIER as i64)
    .fetch_all(&mut *conn)
    .await?;
    Ok(json!({
        "on": on,
        "state": state,
        "checked_at": checked_at.map(|at| time::json(at, ctx.zone)),
        "failed": failed,
        "agent_id": agent.map(|(id, _)| id),
        "workflow_id": workflow.map(|(id, ..)| id),
        "earlier": earlier,
    }))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Switch {
    on: Option<bool>,
}

/// Off hides what waits for the goal, and on shows it again.
async fn switch(
    ctx: Ctx<GoalKeeperController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let on = params.parse::<Switch>()?.on;
    let on = on.ok_or_else(|| params::invalid(&["On must be true or false".into()]))?;
    match switch_once(&ctx, &state, &id, on).await {
        Err(error) if error.deadlock() => again(switch_once(&ctx, &state, &id, on).await),
        done => done,
    }
}

async fn switch_once(
    ctx: &Ctx<GoalKeeperController>,
    state: &AppState,
    id: &str,
    on: bool,
) -> Result<Json<Value>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let goal = goal_of(&mut tx, ctx.account.id, id).await?;
    lock_waiting(&mut tx, &[goal.to_string()]).await?;
    let marked = |column: &str| match on {
        true => format!("{column} = {column} - 'off'"),
        false => format!("{column} = {column} || '{{\"off\": true}}'"),
    };
    // One dismissed while the goal was off, from a window that still showed
    // it, has the mark too, and Undo has it wait again.
    sqlx::query(&format!(
        "UPDATE ai_actions SET {} WHERE goal ->> 'id' = $1 AND user_id = $2 \
         AND (status = 'proposed' OR status = 'rejected' AND goal ? 'off')",
        marked("goal")
    ))
    .bind(goal.to_string())
    .bind(ctx.user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(&format!(
        "UPDATE ai_runs SET {} WHERE question ? 'goal' AND question ->> 'goal' = $1 AND user_id = $2",
        marked("question")
    ))
    .bind(goal.to_string())
    .bind(ctx.user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO goal_keepers (goal_id, user_id, account_id, active) VALUES ($1, $2, $3, $4) \
         ON CONFLICT (goal_id, user_id) DO UPDATE SET active = EXCLUDED.active",
    )
    .bind(goal)
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .bind(on)
    .execute(&mut *tx)
    .await?;
    tell(&mut tx, ctx).await?;
    let body = json_of(&mut tx, ctx, goal).await?;
    tx.commit().await?;
    Ok(Json(body))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Answer {
    run_id: Option<String>,
    text: Option<String>,
}

/// Keeps the member's answer with the goal, for later runs. It starts none.
async fn answer(
    ctx: Ctx<GoalKeeperController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    let sent: Answer = params.parse()?;
    let text = params::strip(&sent.text.unwrap_or_default()).to_string();
    if text.is_empty() || text.chars().count() > ANSWER_CHARS {
        return Err(params::invalid(&[format!(
            "Text must have 1 to {ANSWER_CHARS} characters"
        )]));
    }
    let run = sent.run_id.and_then(|id| Uuid::parse_str(&id).ok());
    match answer_once(&ctx, &state, &id, run, &text).await {
        Err(error) if error.deadlock() => again(answer_once(&ctx, &state, &id, run, &text).await),
        done => done,
    }
}

async fn answer_once(
    ctx: &Ctx<GoalKeeperController>,
    state: &AppState,
    id: &str,
    run: Option<Uuid>,
    text: &str,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let goal = goal_of(&mut tx, ctx.account.id, id).await?;
    if encrypted(&mut tx, ctx.account.id).await? {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "Goals are end-to-end encrypted, so the server can't keep an answer.",
        ));
    }
    let question: Option<String> = sqlx::query(
        "UPDATE ai_runs SET question = question || '{\"dismissed\": true}' \
         WHERE id = $1 AND user_id = $2 AND account_id = $3 AND status = 'done' \
           AND question ->> 'goal' = $4 AND NOT question ? 'dismissed' \
         RETURNING question ->> 'text' AS text",
    )
    .bind(run)
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .bind(goal.to_string())
    .fetch_optional(&mut *tx)
    .await?
    .map(|row| row.try_get("text"))
    .transpose()?;
    let Some(question) = question else {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "This question was already answered or dismissed.",
        ));
    };
    sqlx::query(
        "UPDATE goal_keepers SET kept = kept || $3 WHERE goal_id = $1 AND user_id = $2",
    )
    .bind(goal)
    .bind(ctx.user.id)
    .bind(json!([{ "question": question, "answer": text, "at": time::now().format("%Y-%m-%dT%H:%M:%S%.6f").to_string() }]))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The second try after a deadlock: a deadlock again answers 409.
pub(super) fn again<T>(done: Result<T, ApiError>) -> Result<T, ApiError> {
    match done {
        Err(error) if error.deadlock() => Err(ApiError::new(
            StatusCode::CONFLICT,
            "This changed meanwhile. Try again.",
        )),
        done => done,
    }
}

/// Has the member's other devices ask for what waits again.
async fn tell(conn: &mut PgConnection, ctx: &Ctx<GoalKeeperController>) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_notify($1, $2)")
        .bind(live::CHANNEL)
        .bind(
            json!({ "kind": "needs", "account": ctx.account.id, "user": ctx.user.id }).to_string(),
        )
        .execute(conn)
        .await?;
    Ok(())
}
