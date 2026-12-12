//! `POST /captures` and `POST /parse` (`Api::V1::CapturesController`,
//! `Api::V1::ParsesController`, `Capture` and `CaptureParser`). The tasks a
//! capture makes log changes; the webhooks and provider push Rails enqueues
//! for them are not ported yet (see docs/server-routes.md).
use aquamarine_core::api::tasks::Task;
use aquamarine_core::dates::{self, Candidate, Context, DateOrder, candidates, time_range};
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::client_ids;
use super::tasks::{self, Fields, Stored, Ws};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, recurrence, tags, time};

pub struct CapturesController;

impl Controller for CapturesController {
    const PATH: &'static str = "captures";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::All(&["write:tasks"]);
}

pub struct ParsesController;

impl Controller for ParsesController {
    const PATH: &'static str = "parses";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::All(&["read:tasks"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/captures", post(create))
        .route("/parse", post(parse))
}

/// `Capture::SOURCES`.
const SOURCES: &[&str] = &["web", "extension", "desktop", "android", "api"];
const MAX_TEXT: usize = 20_000;

/// A project a hashtag can name: `account.projects.active`.
struct Project {
    id: Uuid,
    name: String,
    keyword: Option<String>,
}

async fn active_projects(
    conn: &mut PgConnection,
    account_id: Uuid,
) -> Result<Vec<Project>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT id, name, keyword FROM projects WHERE account_id = $1 AND archived_at IS NULL",
    )
    .bind(account_id)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter()
        .map(|row| {
            Ok(Project {
                id: row.try_get("id")?,
                name: row.try_get("name")?,
                keyword: row.try_get("keyword")?,
            })
        })
        .collect()
}

#[derive(Debug, PartialEq)]
struct Parsed {
    due_on: Option<NaiveDate>,
    scheduled_at: Option<NaiveDateTime>,
    duration_minutes: Option<i64>,
    priority: i64,
    tags: Vec<String>,
    project_id: Option<Uuid>,
    recurrence: Option<&'static str>,
    location: Option<String>,
    title: String,
}

/// Where and when a line is read: today and the zone of the workspace, and
/// how its user writes numeric dates.
#[derive(Clone, Copy)]
struct Reading {
    today: NaiveDate,
    zone: Tz,
    order: Option<DateOrder>,
}

impl Reading {
    fn of(ws: &Ws) -> Self {
        Self {
            today: time::today(ws.zone),
            zone: ws.zone,
            order: ws.date_order,
        }
    }
}

/// `CaptureParser#parse` (aquamarine_core::dates), with the wall-clock time
/// read in the workspace's zone and the project as its id.
fn parse_line(line: &str, at: Reading, projects: &[Project]) -> Parsed {
    let r = dates::parse_line(line, at.today, at.order, &core_projects(projects));
    let zone = at.zone;
    Parsed {
        due_on: r.due_on,
        scheduled_at: r.scheduled_at.map(|at| time::local(zone, at)),
        duration_minutes: r.duration_minutes,
        priority: r.priority,
        tags: r.tags,
        project_id: r.project.map(|index| projects[index].id),
        recurrence: r.recurrence,
        location: r.location,
        title: r.title,
    }
}

fn core_projects(projects: &[Project]) -> Vec<dates::Project> {
    projects
        .iter()
        .map(|project| dates::Project {
            name: project.name.clone(),
            keyword: project.keyword.clone(),
        })
        .collect()
}

/// A line typed as a calendar event's title: `parse_line`, and also the
/// repeat it names (see `recurrence::phrase`) as a rule, and a time range
/// ("10-11:30am") as the start and the length.
fn parse_event_line(line: &str, at: Reading, projects: &[Project]) -> (Parsed, Option<String>) {
    let mut text = line.to_string();
    let mut repeat = None;
    if let Some(phrase) = recurrence::phrase(line, at.today) {
        text = phrase.rest;
        // Read below as the event's day.
        if let Some(start) = phrase.start {
            text.push_str(&format!(" {start}"));
        }
        repeat = Some(phrase.rule.to_string());
    }
    let length = time_range(&text).map(|(spoken, (hour, minute), minutes)| {
        // Read below as the event's start.
        text.replace_range(spoken, &format!(" at {hour:02}:{minute:02} "));
        minutes
    });
    let mut parsed = parse_line(&text, at, projects);
    if length.is_some() {
        parsed.duration_minutes = length;
    }
    parsed.recurrence = None;
    (parsed, repeat)
}

/// The day the quick-add parser reads from `text`, if it names one.
pub(crate) fn named_day(text: &str, today: NaiveDate, zone: Tz) -> Option<NaiveDate> {
    let at = Reading {
        today,
        zone,
        order: None,
    };
    parse_line(text, at, &[]).due_on
}

/// A line parsed, then given its heading's project when it names none of
/// its own, or its heading's tag.
fn parse_candidate(line: &Candidate, at: Reading, projects: &[Project]) -> Parsed {
    let mut parsed = parse_line(&line.text, at, projects);
    match line
        .heading
        .as_deref()
        .and_then(|h| dates::heading_context(h, &core_projects(projects)))
    {
        Some(Context::Project(index)) => {
            parsed.project_id.get_or_insert(projects[index].id);
        }
        Some(Context::Tag(tag)) if !parsed.tags.iter().any(|t| tags::normalize(t) == tag) => {
            parsed.tags.push(tag);
        }
        _ => {}
    }
    parsed
}

/// `POST /captures`: `Capture.run!`. A repeat of a create with the same
/// client `id` answers the tasks the capture made with 200.
async fn create(
    ctx: Ctx<CapturesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let id = client_ids::requested(&params)?;
    let text = match params.get("text") {
        Some(value) if params::present(value) => params::to_s(value),
        _ => return Err(params::bad_request()),
    };
    let source = params
        .get("source")
        .and_then(Value::as_str)
        .filter(|s| SOURCES.contains(s))
        .unwrap_or("api");
    let ws = Ws::of(&ctx);
    // The journal entry the text was written as, which each task links to.
    let entry = match params.get("page_id").filter(|v| params::present(v)) {
        Some(page) => {
            let mut conn = state.pool.acquire().await?;
            let page = super::projects::page_of(&mut conn, ws.account_id, page).await?;
            let anchor = params.get("source_anchor").and_then(tasks::anchor_param);
            Some((page, anchor))
        }
        None => None,
    };
    let (made, repeat) = capture(&state.pool, &ws, &text, source, entry, id, None).await?;
    let mut conn = state.pool.acquire().await?;
    let body: Vec<Task> = tasks::serialize(&mut conn, &ws, &made).await?;
    let status = if repeat {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(json!({ "tasks": body }))))
}

/// `Capture.run!` for the Slack slash command: its tasks are changes from
/// `provider`.
pub(crate) async fn run(
    pool: &PgPool,
    ws: &Ws,
    text: &str,
    source: &str,
    provider: &str,
) -> Result<Vec<Stored>, ApiError> {
    let made = capture(pool, ws, text, source, None, None, Some(provider)).await?;
    Ok(made.0)
}

/// `run` under the capture id a device picked, answering whether the
/// capture was already made. The capture and its tasks commit together, so
/// a repeat finds either both or neither.
async fn capture(
    pool: &PgPool,
    ws: &Ws,
    text: &str,
    source: &str,
    entry: Option<(Uuid, Option<String>)>,
    id: Option<Uuid>,
    provider: Option<&str>,
) -> Result<(Vec<Stored>, bool), ApiError> {
    if text.chars().count() > MAX_TEXT {
        return Err(params::invalid(&[format!(
            "Text is too long (maximum is {MAX_TEXT} characters)"
        )]));
    }
    let mut tx = pool.begin().await?;
    if let Some(id) = id
        && client_ids::made(&mut tx, "captures", ws.account_id, id).await?
    {
        return Ok((made_by(&mut tx, ws.account_id, id).await?, true));
    }
    let capture = id.unwrap_or_else(Uuid::new_v4);
    let lines = candidates(text);
    let projects = if lines
        .iter()
        .any(|l| l.text.contains(['#', '@']) || l.heading.is_some())
    {
        active_projects(&mut tx, ws.account_id).await?
    } else {
        Vec::new()
    };
    let at = Reading::of(ws);
    // One transaction: a line that is refused saves none of the lines, so a
    // retry does not make the earlier ones twice.
    let mut made = Vec::with_capacity(lines.len());
    let mut changes = Changes::new(ws.account_id);
    if let Some(provider) = provider {
        changes.by_provider(provider);
    }
    for (index, line) in lines.iter().enumerate() {
        let parsed = parse_candidate(line, at, &projects);
        let mut task = Stored::new();
        task.id = task_id(capture, index);
        task.f = Fields {
            title: Some(parsed.title),
            project_id: parsed.project_id,
            due_on: parsed.due_on,
            scheduled_at: parsed.scheduled_at,
            duration_minutes: parsed.duration_minutes,
            priority: Some(parsed.priority),
            recurrence: parsed.recurrence.map(str::to_string),
            location: parsed.location,
            page_id: entry.as_ref().map(|(page, _)| *page),
            source_anchor: entry.as_ref().and_then(|(_, anchor)| anchor.clone()),
            ..Fields::default()
        };
        let names = tags::split(&parsed.tags.join(","));
        made.push(tasks::insert(&mut tx, &mut changes, ws, task, Some(names)).await?);
    }
    sqlx::query(
        "INSERT INTO captures (id, account_id, text, source, task_count, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $6)",
    )
    .bind(capture)
    .bind(ws.account_id)
    .bind(text)
    .bind(source)
    .bind(i32::try_from(made.len()).unwrap_or(i32::MAX))
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok((made, false))
}

/// The id of the `index`th task a capture makes, which lets a repeat of the
/// capture find its tasks without a column linking them.
fn task_id(capture: Uuid, index: usize) -> Uuid {
    let digest = Sha256::new()
        .chain_update(capture.as_bytes())
        .chain_update((index as u64).to_be_bytes())
        .finalize();
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    uuid::Builder::from_random_bytes(bytes).into_uuid()
}

/// The tasks capture `id` made that still exist, in the order it made them.
async fn made_by(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Vec<Stored>, ApiError> {
    let count: i32 = sqlx::query_scalar("SELECT task_count FROM captures WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    let ids: Vec<Uuid> = (0..usize::try_from(count).unwrap_or(0))
        .map(|index| task_id(id, index))
        .collect();
    let rows = sqlx::query(&format!(
        "SELECT {} FROM tasks WHERE account_id = $1 AND id = ANY($2) \
         ORDER BY array_position($2, id)",
        tasks::COLUMNS
    ))
    .bind(account)
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows.iter().map(Stored::from).collect::<Result<_, _>>()?)
}

/// `POST /parse`: what capture would read from one line, without saving.
async fn parse(
    ctx: Ctx<ParsesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let line = params.text("text");
    let projects = if line.contains(['#', '@']) {
        let mut conn = state.pool.acquire().await?;
        active_projects(&mut conn, ctx.account.id).await?
    } else {
        Vec::new()
    };
    let at = Reading::of(&Ws::of(&ctx));
    // `kind=event`: the line is an event's title, which can also name a
    // repeat and a time range.
    let event = params.text("kind") == "event";
    let (r, repeat) = if event {
        parse_event_line(&line, at, &projects)
    } else {
        (parse_line(&line, at, &projects), None)
    };
    let mut body = json!({
        "due_on": r.due_on.map(|d| d.to_string()),
        "scheduled_at": r.scheduled_at.map(|at| time::json(at, ctx.zone)),
        "duration_minutes": r.duration_minutes,
        "priority": r.priority,
        "tags": r.tags,
        "recurrence": r.recurrence,
        "location": r.location,
        "title": r.title,
        "project_id": r.project_id.map(|id| id.to_string()),
    });
    if event {
        body["repeat"] = json!(repeat);
    }
    Ok(Json(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TUESDAY: NaiveDate = NaiveDate::from_ymd_opt(2026, 11, 3).unwrap();

    fn work() -> Vec<Project> {
        vec![Project {
            id: Uuid::from_u128(1),
            name: "Work".into(),
            keyword: Some("work".into()),
        }]
    }

    const UTC_TUESDAY: Reading = Reading {
        today: TUESDAY,
        zone: Tz::UTC,
        order: None,
    };

    fn date(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    fn at(y: i32, m: u32, d: u32, h: u32, min: u32) -> Option<NaiveDateTime> {
        date(y, m, d).and_hms_opt(h, min, 0)
    }

    /// A repeated capture finds its tasks by these ids.
    #[test]
    fn a_capture_gives_its_tasks_the_same_ids_every_time() {
        let capture = Uuid::from_u128(7);
        assert_eq!(task_id(capture, 0), task_id(capture, 0));
        assert_ne!(task_id(capture, 0), task_id(capture, 1));
        assert_ne!(task_id(capture, 0), task_id(Uuid::from_u128(8), 0));
    }

    /// The server's part of a parse: the wall-clock time read in the
    /// workspace's zone, the project as its id, and the user's date order.
    #[test]
    fn a_parse_answers_in_the_workspace_zone_with_project_ids() {
        let sydney = Reading {
            today: TUESDAY,
            zone: chrono_tz::Australia::Sydney,
            order: Some(DateOrder::DayMonth),
        };
        let r = parse_line("Call Bob 4/12 at 5pm @work", sydney, &work());
        assert_eq!(r.project_id, Some(Uuid::from_u128(1)));
        assert_eq!(r.due_on, Some(date(2026, 12, 4)));
        // 5pm in Sydney in December is 6am UTC.
        assert_eq!(r.scheduled_at, at(2026, 12, 4, 6, 0));
    }

    /// A task's title, project id and tags.
    type Made = (String, Option<u128>, Vec<String>);

    /// Each task's title, project and tags, for a capture in a workspace
    /// with the projects Work (keyword "work") and Home (no keyword).
    fn captured(text: &str) -> Vec<Made> {
        let mut projects = work();
        projects.push(Project {
            id: Uuid::from_u128(2),
            name: "Home".into(),
            keyword: None,
        });
        candidates(text)
            .iter()
            .map(|c| {
                let p = parse_candidate(c, UTC_TUESDAY, &projects);
                (p.title, p.project_id.map(|id| id.as_u128()), p.tags)
            })
            .collect()
    }

    fn task(title: &str, project: Option<u128>, tags: &[&str]) -> Made {
        (
            title.into(),
            project,
            tags.iter().map(|t| t.to_string()).collect(),
        )
    }

    #[test]
    fn a_heading_above_a_list_puts_its_tasks_in_the_project_it_names_or_tags_them() {
        let cases: &[(&str, Vec<Made>)] = &[
            (
                "## Groceries\n- milk\n- eggs",
                vec![
                    task("milk", None, &["groceries"]),
                    task("eggs", None, &["groceries"]),
                ],
            ),
            (
                "Groceries:\n- milk",
                vec![task("milk", None, &["groceries"])],
            ),
            (
                "# work stuff\n- email Bob",
                vec![task("email Bob", None, &["work-stuff"])],
            ),
            ("# Work\n- email Bob", vec![task("email Bob", Some(1), &[])]),
            ("WORK:\n1. email Bob", vec![task("email Bob", Some(1), &[])]),
            ("#work\n- email Bob", vec![task("email Bob", Some(1), &[])]),
            ("🏠 Home\n- vacuum", vec![task("vacuum", Some(2), &[])]),
            (
                "🛒 Groceries 🥛\n- milk",
                vec![task("milk", None, &["groceries"])],
            ),
            ("## 🛒\n- milk", vec![task("milk", None, &[])]),
            (
                "Errands, Saturday:\n- post office",
                vec![task("post office", None, &["errands-saturday"])],
            ),
            (
                "## Home\n- vacuum\n\n## Work\n- email Bob #urgent",
                vec![
                    task("vacuum", Some(2), &[]),
                    task("email Bob", Some(1), &["urgent"]),
                ],
            ),
            // A line's own project wins; the heading's tag is not added twice.
            (
                "## Home\n- email Bob #work",
                vec![task("email Bob", Some(1), &[])],
            ),
            (
                "Groceries\n- milk #groceries",
                vec![task("milk", None, &["groceries"])],
            ),
            // A heading with no list under it is left as it was.
            (
                "## Groceries\nmilk\neggs",
                vec![
                    task("## Groceries", None, &[]),
                    task("milk", None, &[]),
                    task("eggs", None, &[]),
                ],
            ),
            ("- milk\n## Later", vec![task("milk", None, &[])]),
        ];
        for (text, want) in cases {
            assert_eq!(&captured(text), want, "{text:?}");
        }
        let long = captured(&format!("{}\n- milk", "word ".repeat(20)));
        assert!(long[0].2[0].chars().count() <= 40);
        assert!(!long[0].2[0].ends_with('-'));
    }

    #[test]
    fn an_event_title_names_its_class_times_place_and_repeat() {
        let event = |line: &str| parse_event_line(line, UTC_TUESDAY, &[]);
        let (class, repeat) =
            event("CS101 every mon and wed 10-11:30am @ Room 204, until dec 12 #uni");
        assert_eq!(class.title, "CS101");
        assert_eq!(
            repeat.as_deref(),
            Some("FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261212")
        );
        assert_eq!(class.scheduled_at, at(2026, 11, 3, 10, 0));
        assert_eq!(class.duration_minutes, Some(90));
        assert_eq!(class.location.as_deref(), Some("Room 204"));
        assert_eq!(class.tags, ["uni"]);
        assert_eq!(class.recurrence, None);

        let (lab, repeat) = event("Chem lab fortnightly on thursdays starting jan 14 2-5pm");
        assert_eq!(lab.title, "Chem lab");
        assert_eq!(repeat.as_deref(), Some("FREQ=WEEKLY;INTERVAL=2;BYDAY=TH"));
        assert_eq!(lab.scheduled_at, at(2027, 1, 14, 14, 0));
        assert_eq!(lab.duration_minutes, Some(180));

        // A task title keeps the words an event title reads.
        let task = parse_line("CS101 every monday 10-11:30am", UTC_TUESDAY, &[]);
        assert_eq!(task.recurrence, Some("weekly"));
        assert_eq!(task.duration_minutes, None);
    }
}
