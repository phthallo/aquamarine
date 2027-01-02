//! `POST /captures` and `POST /parse` (`Api::V1::CapturesController`,
//! `Api::V1::ParsesController`, `Capture` and `CaptureParser`). The tasks a
//! capture makes log changes; the webhooks and provider push Rails enqueues
//! for them are not ported yet (see docs/server-routes.md).
use std::sync::LazyLock;

use aquamarine_core::api::tasks::Task;
use aquamarine_core::dates::{self, Candidate, DateOrder, candidates, intent};
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::client_ids;
use super::identity::PROJECT_SHOWN;
use super::journal;
use super::tasks::{self, Fields, Stored, Ws};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, tags, time};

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
    other_names: Vec<String>,
}

async fn active_projects(
    conn: &mut PgConnection,
    account_id: Uuid,
) -> Result<Vec<Project>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT id, name, keyword, other_names FROM projects WHERE account_id = $1 AND archived_at IS NULL \
         AND {PROJECT_SHOWN} ORDER BY position, created_at"
    ))
    .bind(account_id)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter()
        .map(|row| {
            Ok(Project {
                id: row.try_get("id")?,
                name: row.try_get("name")?,
                keyword: row.try_get("keyword")?,
                other_names: row.try_get("other_names")?,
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
    recurrence: Option<String>,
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
    in_zone(r, at.zone, projects)
}

fn in_zone(r: dates::Parsed, zone: Tz, projects: &[Project]) -> Parsed {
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
            other_names: project.other_names.clone(),
        })
        .collect()
}

/// A line typed as a calendar event's title (`dates::event_line`): also the
/// repeat it names, as a rule, and a time range as the start and length.
fn parse_event_line(line: &str, at: Reading, projects: &[Project]) -> (Parsed, Option<String>) {
    let (r, repeat) = dates::event_line(line, at.today, at.order, &core_projects(projects));
    (in_zone(r, at.zone, projects), repeat)
}

/// What the line could be for, highest score first (`dates::intent`), as
/// the device reads it too.
fn readings(line: &str, at: Reading, projects: &[Project]) -> Value {
    let projects: Vec<intent::Project> = projects
        .iter()
        .map(|p| intent::Project {
            id: p.id.to_string(),
            name: p.name.clone(),
            keyword: p.keyword.clone(),
            other_names: p.other_names.clone(),
        })
        .collect();
    let settings = intent::Settings {
        today: at.today,
        order: at.order,
        projects: &projects,
    };
    json!(intent::readings(line, &settings))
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

/// The title that the quick-add parser gives `line`, which names no project.
pub(crate) fn title_of(line: &str, ws: &Ws) -> String {
    parse_line(line, Reading::of(ws), &[]).title
}

/// "@word", "@word word" after a space or at the start of a line.
static MENTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:^|\s)@([\p{L}\p{N}][\p{L}\p{N}_'’-]*)(?:[ \t]+([\p{L}\p{N}][\p{L}\p{N}_'’-]*))?",
    )
    .expect("a valid pattern")
});

/// The first "@name" in `line` that names a member of a shared workspace
/// (see `tasks::member_named`): the line without it, and the member's user
/// id. Any other "@" is left for the parser, which reads it as a project or
/// a place, so People mentions and "@ home" keep working.
fn take_member(line: &str, members: &[tasks::Member]) -> (String, Option<Uuid>) {
    if members.len() < 2 {
        return (line.to_string(), None);
    }
    for caps in MENTION.captures_iter(line) {
        let first = caps.get(1).expect("group 1");
        // With the space before it, so no double space is left.
        let at = caps.get(0).expect("group 0").start();
        let found = caps
            .get(2)
            .and_then(|second| {
                let both = &line[first.start()..second.end()];
                tasks::member_named(members, both).map(|m| (m, second.end()))
            })
            .or_else(|| tasks::member_named(members, first.as_str()).map(|m| (m, first.end())));
        // A line of only the name is a task called that name.
        if let Some((member, end)) = found
            && !(line[..at].trim().is_empty() && line[end..].trim().is_empty())
        {
            return (
                format!("{}{}", &line[..at], &line[end..]),
                Some(member.user_id),
            );
        }
    }
    (line.to_string(), None)
}

/// `dates::parse_candidate`: a line with its heading's project or tag.
fn parse_candidate(line: &Candidate, at: Reading, projects: &[Project]) -> Parsed {
    let r = dates::parse_candidate(line, at.today, at.order, &core_projects(projects));
    in_zone(r, at.zone, projects)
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
    let (made, repeat) = capture(
        &state.pool,
        &ws,
        &text,
        source,
        entry,
        id,
        Maker::Member(ctx.user.id),
        &params,
    )
    .await?;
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
    let made = capture(
        pool,
        ws,
        text,
        source,
        None,
        None,
        Maker::Provider(provider),
        &Params(serde_json::Map::new()),
    )
    .await?;
    Ok(made.0)
}

/// Who a capture is from: a member, whose tasks default to them in a shared
/// workspace, or a provider, whose tasks are nobody's until assigned.
#[derive(Clone, Copy)]
enum Maker<'a> {
    Member(Uuid),
    Provider(&'a str),
}

/// `run` under the capture id a device picked, answering whether the
/// capture was already made. The capture and its tasks commit together, so
/// a repeat finds either both or neither. `params`: the request, for whether
/// the AI reads the entry.
#[allow(clippy::too_many_arguments)]
async fn capture(
    pool: &PgPool,
    ws: &Ws,
    text: &str,
    source: &str,
    entry: Option<(Uuid, Option<String>)>,
    id: Option<Uuid>,
    maker: Maker<'_>,
    params: &Params,
) -> Result<(Vec<Stored>, bool), ApiError> {
    if text.chars().count() > MAX_TEXT {
        return Err(params::invalid(&[format!(
            "Text is too long (maximum is {MAX_TEXT} characters)"
        )]));
    }
    // A clip from the browser extension is text from a web page.
    let cleaned;
    let text = if source == "extension" {
        cleaned = aquamarine_core::untrusted::clean(text);
        cleaned.as_str()
    } else {
        text
    };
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
    let members = if lines.iter().any(|l| l.text.contains('@')) {
        tasks::members(&mut tx, ws.account_id).await?
    } else {
        Vec::new()
    };
    let assignee = match maker {
        Maker::Member(user) => tasks::default_assignee(&mut tx, ws.account_id, user).await?,
        Maker::Provider(_) => None,
    };
    let at = Reading::of(ws);
    // One transaction: a line that is refused saves none of the lines, so a
    // retry does not make the earlier ones twice.
    let mut made = Vec::with_capacity(lines.len());
    let mut changes = Changes::new(ws.account_id);
    if let Maker::Provider(provider) = maker {
        changes.by_provider(provider);
    }
    for (index, line) in lines.iter().enumerate() {
        let (text, named) = take_member(&line.text, &members);
        let line = Candidate {
            text,
            heading: line.heading.clone(),
        };
        let parsed = parse_candidate(&line, at, &projects);
        let mut task = Stored::new();
        task.id = task_id(capture, index);
        task.f = Fields {
            assignee_id: named.or(assignee),
            title: Some(parsed.title),
            project_id: parsed.project_id,
            due_on: parsed.due_on,
            scheduled_at: parsed.scheduled_at,
            duration_minutes: parsed.duration_minutes,
            priority: Some(parsed.priority),
            recurrence: parsed.recurrence,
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
    if let Some((page, anchor)) = &entry {
        let entry = (Some(*page), anchor.as_deref());
        journal::captured_unread(&mut tx, params, entry, made.len()).await?;
    }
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
    // The readings name projects by name too ("tasks for Home Renovation").
    let mut conn = state.pool.acquire().await?;
    let projects = active_projects(&mut conn, ctx.account.id).await?;
    let members = if line.contains('@') {
        tasks::members(&mut conn, ctx.account.id).await?
    } else {
        Vec::new()
    };
    drop(conn);
    // An event has no assignee, so its "@" stays a place.
    let event = params.text("kind") == "event";
    let (line, assignee) = if event {
        (line, None)
    } else {
        take_member(&line, &members)
    };
    let at = Reading::of(&Ws::of(&ctx));
    // `kind=event`: the line is an event's title, which can also name a
    // repeat and a time range.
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
        "readings": readings(&line, at, &projects),
    });
    if event {
        body["repeat"] = json!(repeat);
    } else {
        body["assignee_id"] = json!(assignee.map(|id| id.to_string()));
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
            other_names: vec![],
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

    /// `/parse` answers the readings the device's WebAssembly gives for the
    /// same line: the table aquamarine-core and quick_parse.ts are tested
    /// with, read with the server's projects.
    #[test]
    fn parse_readings_match_the_shared_table() {
        let table: Value = serde_json::from_str(include_str!(
            "../../../aquamarine-core/src/dates/intent_cases.json"
        ))
        .expect("cases are JSON");
        let projects: Vec<Project> = table["projects"]
            .as_array()
            .expect("projects")
            .iter()
            .enumerate()
            .map(|(i, p)| Project {
                id: Uuid::from_u128(i as u128 + 1),
                name: p["name"].as_str().expect("name").into(),
                keyword: p["keyword"].as_str().map(str::to_string),
                other_names: vec![],
            })
            .collect();
        let table_ids: Vec<(String, String)> = table["projects"]
            .as_array()
            .expect("projects")
            .iter()
            .zip(&projects)
            .map(|(p, ours)| (ours.id.to_string(), p["id"].as_str().expect("id").into()))
            .collect();
        let today = table["today"].as_str().expect("today");
        for case in table["cases"].as_array().expect("cases") {
            let text = case["text"].as_str().expect("text");
            let at = Reading {
                today: NaiveDate::parse_from_str(
                    case["today"].as_str().unwrap_or(today),
                    "%Y-%m-%d",
                )
                .expect("a date"),
                zone: Tz::UTC,
                order: DateOrder::of_format(case["order"].as_str().unwrap_or("")),
            };
            let mut got = readings(text, at, &projects).to_string();
            for (ours, theirs) in &table_ids {
                got = got.replace(ours, theirs);
            }
            let got: Value = serde_json::from_str(&got).expect("JSON");
            assert_eq!(got, case["readings"], "{text:?}");
        }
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
            other_names: vec![],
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
        assert_eq!(task.recurrence.as_deref(), Some("weekly"));
        assert_eq!(task.duration_minutes, None);
    }

    /// "@name" assigns a member of a shared workspace; any other "@" is
    /// left for the project and place rules. Ann Lee, José Ruiz, and two
    /// Sams, so "@sam" names nobody.
    #[test]
    fn an_at_name_assigns_the_member_it_names_and_leaves_other_ats() {
        let member = |id: u128, name: &str| tasks::Member {
            user_id: Uuid::from_u128(id),
            name: name.into(),
        };
        let members = [
            member(1, "Ann Lee"),
            member(2, "José Ruiz"),
            member(3, "Sam Ng"),
            member(4, "Sam Ito"),
        ];
        let cases: &[(&str, &str, Option<u128>)] = &[
            ("call bob @ann", "call bob", Some(1)),
            ("call bob @Ann tomorrow", "call bob tomorrow", Some(1)),
            ("@ANN call bob", " call bob", Some(1)),
            ("call bob @ann lee", "call bob", Some(1)),
            ("pay rent @jose", "pay rent", Some(2)),
            ("pay rent @José", "pay rent", Some(2)),
            ("pay rent @JOSÉ ruiz", "pay rent", Some(2)),
            ("lunch @sam", "lunch @sam", None),
            ("lunch @sam ito", "lunch", Some(4)),
            ("call @greg about it", "call @greg about it", None),
            ("call @greg @ann", "call @greg", Some(1)),
            ("email ann@example.com", "email ann@example.com", None),
            ("meet @ Room 204", "meet @ Room 204", None),
            ("email Bob @work", "email Bob @work", None),
            ("@ann", "@ann", None),
        ];
        for (line, rest, assignee) in cases {
            let (text, found) = take_member(line, &members);
            assert_eq!(
                (text.as_str(), found.map(|id| id.as_u128())),
                (*rest, *assignee),
                "{line}"
            );
        }
        // A workspace of one has no assignees: "@ann" stays a place.
        assert_eq!(
            take_member("call bob @ann", &members[..1]),
            ("call bob @ann".to_string(), None)
        );
        let parsed = parse_line(
            &take_member("call bob @ann, at the office", &members).0,
            UTC_TUESDAY,
            &[],
        );
        assert_eq!(parsed.title, "call bob, at the office");
        assert_eq!(parsed.location, None);
    }
}
