//! The Study agents' rule passes (WP 7.9, G39): draft flashcards from
//! lecture notes, a practice quiz 3 days before an exam, and times for
//! study sessions from Autoplan's scheduler (C7). No model, so they run with
//! AI off. Each change is recorded with the workspace's own tools
//! (`fixed_step::record`), so it waits in Needs you on the agent's tier.
//! A change any run of the agent proposed before, whatever became of it,
//! is never proposed again, so a dismissal sticks. Notes and events sealed
//! end to end are skipped and counted.
use std::collections::HashSet;

use aquamarine_core::api::tasks::TaskSource;
use chrono::{Days, NaiveDate, NaiveDateTime, TimeDelta};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::super::fixed_step;
use super::super::toolbox::{self, Tool};
use crate::routes::tasks::{self, Only, Ws};
use crate::{ApiError, encryption, preferences, recurrence, task_source, time};

pub(crate) const LECTURE_CARDS: &str = "lecture_flashcards";
pub(crate) const EXAM_PRACTICE: &str = "exam_practice_quiz";
pub(crate) const BOOK_SESSIONS: &str = "book_study_sessions";

pub(crate) const SCANS: &[&str] = &[LECTURE_CARDS, EXAM_PRACTICE, BOOK_SESSIONS];

/// Lecture notes changed this far back are read.
const LECTURE_DAYS: i64 = 7;
/// Notes edited this recently are still being written.
const SETTLE_MINUTES: i64 = 2;
const NOTES_READ: i64 = 200;
/// The most cards one note gets in one run.
const CARDS_A_NOTE: usize = 10;
pub(crate) const CARDS_SECTION: &str = "Flashcards";
/// The practice quiz is due this many days before the exam.
const QUIZ_DAYS: i64 = 3;
const QUIZ_MINUTES: i64 = 45;
pub(crate) const QUIZ_PREFIX: &str = "Practice quiz: ";
/// The title Study gives the session tasks it makes.
const SESSION_PREFIX: &str = "Study for ";
/// Sessions are placed this many days ahead, today included.
const SESSION_DAYS: u64 = 14;
const SKIPPED_NOTES: &str = "encrypted notes skipped";
const SKIPPED_EVENTS: &str = "encrypted events skipped";

pub(in crate::routes::ai) fn tools() -> Vec<Tool> {
    [
        (
            LECTURE_CARDS,
            "In lecture notes changed in the last week, find lines that define a term (\"Osmosis: water moving across a membrane\") and propose them as flashcards (term :: definition) in the note's Flashcards section. At most 10 a note a run.",
        ),
        (
            EXAM_PRACTICE,
            "For each exam in the next 3 days (an event called an exam, final or midterm, or a Study exam), propose a 45-minute practice quiz task due 3 days before it.",
        ),
        (
            BOOK_SESSIONS,
            "Find times in the next 2 weeks for Study's study sessions and practice quizzes that have none, as Autoplan would, and propose them.",
        ),
    ]
    .into_iter()
    .map(|(name, description)| Tool {
        name: name.to_string(),
        description: description.to_string(),
        input_schema: json!({ "type": "object", "properties": {} }),
        write: true,
        server: None,
        remote_name: None,
        extension: None,
    })
    .collect()
}

pub(crate) async fn scan(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    name: &str,
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    match name {
        LECTURE_CARDS => lecture_cards(pool, by, saves, ws).await,
        EXAM_PRACTICE => exam_practice(pool, by, saves, ws).await,
        BOOK_SESSIONS => book_sessions(pool, by, saves, ws).await,
        _ => Ok(Err(format!("{name} is not a Study agent's pass."))),
    }
}

/// SQL: whether the action `a` is of any workflow of run $2's agent, or of
/// the run's workflow when it has no agent.
pub(crate) const SAME_AGENT: &str = "EXISTS (SELECT 1 FROM ai_runs hr \
     JOIN workflows hw ON hw.id = hr.workflow_id, \
     ai_runs r JOIN workflows w ON w.id = r.workflow_id \
     WHERE hr.id = a.ai_run_id AND r.id = $2 AND (hw.id = w.id OR hw.agent_id = w.agent_id))";

/// What run `run`'s agent proposed before with `tool`: each action's
/// status and arguments, from any workflow of the agent, or of the run's
/// workflow when it has no agent.
pub(crate) async fn earlier(
    conn: &mut PgConnection,
    account: Uuid,
    run: Uuid,
    tool: &str,
) -> Result<Vec<(String, Value)>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT a.status, a.arguments FROM ai_actions a WHERE a.account_id = $1 AND a.tool = $3 \
         AND {SAME_AGENT}"
    ))
    .bind(account)
    .bind(run)
    .bind(tool)
    .fetch_all(conn)
    .await
}

/// One of the workspace's own tools by name.
pub(in crate::routes::ai) async fn own_tool(
    conn: &mut PgConnection,
    account: Uuid,
    name: &str,
) -> Result<Option<Tool>, ApiError> {
    Ok(toolbox::own_tools(conn, account)
        .await?
        .into_iter()
        .find(|tool| tool.name == name))
}

/// The reply with the count of sealed records skipped, when there were any.
pub(crate) fn with_skipped(reply: String, skipped: i64, what: &str) -> String {
    if skipped > 0 {
        format!("{reply} {skipped} {what}.")
    } else {
        reply
    }
}

/// Words of `text` in lower case, split at anything but letters and digits.
fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// Whether `word` is `target` or one slip from it (a letter added, missing,
/// changed or two swapped). Only targets of 4 letters or more allow a slip.
pub(crate) fn near(word: &str, target: &str) -> bool {
    if word == target {
        return true;
    }
    let a: Vec<char> = word.chars().collect();
    let b: Vec<char> = target.chars().collect();
    if b.len() < 4 || a.len().abs_diff(b.len()) > 1 {
        return false;
    }
    // Optimal string alignment distance.
    let mut d = vec![vec![0usize; b.len() + 1]; a.len() + 1];
    for (i, row) in d.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in d[0].iter_mut().enumerate() {
        *cell = j;
    }
    for i in 1..=a.len() {
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            d[i][j] = (d[i - 1][j] + 1)
                .min(d[i][j - 1] + 1)
                .min(d[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                d[i][j] = d[i][j].min(d[i - 2][j - 2] + 1);
            }
        }
    }
    d[a.len()][b.len()] <= 1
}

/// Words after "final" that make it something other than an exam.
const NOT_FINAL_AFTER: &[&str] = &[
    "draft",
    "cut",
    "version",
    "fantasy",
    "call",
    "payment",
    "notice",
    "boarding",
    "deadline",
    "submission",
    "presentation",
    "round",
    "match",
    "game",
    "episode",
    "fitting",
    "walkthrough",
    "inspection",
    "interview",
    "edit",
    "proofs",
    "invoice",
];
/// Words before "final" that make it a match.
const NOT_FINAL_BEFORE: &[&str] = &["semi", "quarter", "grand", "cup"];

/// Whether an event's title reads as an exam: "Exam", "BIOL1001 Final",
/// "Midterm", "mid-sem", with one slip allowed ("exma", "midtrem").
/// "Test" and "quiz" are left out: a quiz needs no practice quiz, and
/// "test" names too many other things.
pub(crate) fn is_exam_title(title: &str) -> bool {
    let w = words(title);
    for (i, word) in w.iter().enumerate() {
        let next = w.get(i + 1).map(String::as_str).unwrap_or_default();
        let prev = i.checked_sub(1).map(|p| w[p].as_str()).unwrap_or_default();
        if word == "mid" && matches!(next, "term" | "terms" | "sem" | "semester") {
            return true;
        }
        if word == "finale" || word == "finally" {
            continue;
        }
        if near(word, "final") || near(word, "finals") {
            if NOT_FINAL_AFTER.contains(&next) || NOT_FINAL_BEFORE.contains(&prev) {
                continue;
            }
            return true;
        }
        if ["midterm", "midterms", "midsem", "midsemester"]
            .iter()
            .any(|t| near(word, t))
        {
            if next.starts_with("election") {
                continue;
            }
            return true;
        }
        if ["exam", "exams", "examination", "examinations"]
            .iter()
            .any(|t| near(word, t))
        {
            return true;
        }
    }
    false
}

/// Whether a title or folder name reads as lectures: "Lecture 4",
/// "Lec 3", "lec3", "Tutorial 2", "Class notes", with one slip allowed in
/// "lecture" ("lectrue"). "Lecturer" is a person, not a lecture.
fn names_lectures(text: &str) -> bool {
    let w = words(text);
    for (i, word) in w.iter().enumerate() {
        let next = w.get(i + 1).map(String::as_str).unwrap_or_default();
        let numbered = !next.is_empty() && next.chars().all(|c| c.is_ascii_digit());
        if word.starts_with("lecturer") {
            continue;
        }
        if near(word, "lecture") || near(word, "lectures") {
            return true;
        }
        if matches!(
            word.as_str(),
            "lec" | "lect" | "tut" | "tutorial" | "seminar"
        ) && numbered
        {
            return true;
        }
        if let Some(number) = word.strip_prefix("lec")
            && !number.is_empty()
            && number.chars().all(|c| c.is_ascii_digit())
        {
            return true;
        }
        if word == "class" && next == "notes" {
            return true;
        }
    }
    false
}

/// Whether a note's text tags it as a lecture: `#lecture` or `#lectures`,
/// or a `tags:` line of its front matter naming either.
fn tagged_lecture(body: &str) -> bool {
    let is_tag = |t: &str| matches!(t, "lecture" | "lectures");
    let inline = body.split_whitespace().any(|token| {
        token
            .strip_prefix('#')
            .map(|t| t.trim_end_matches(|c: char| !c.is_alphanumeric()))
            .is_some_and(|t| is_tag(&t.to_lowercase()))
    });
    let front = body
        .strip_prefix("---\n")
        .and_then(|rest| rest.split_once("\n---").map(|(head, _)| head))
        .is_some_and(|head| {
            head.lines()
                .filter_map(|l| l.trim().strip_prefix("tags:"))
                .any(|tags| words(tags).iter().any(|t| is_tag(t)))
        });
    inline || front
}

/// Whether a note is a lecture note, by its title, its folder or its tags.
pub(crate) fn is_lecture(title: &str, folder: Option<&str>, body: &str) -> bool {
    names_lectures(title) || folder.is_some_and(names_lectures) || tagged_lecture(body)
}

/// Words that label a note's details rather than name a term.
const NOT_TERMS: &[&str] = &[
    "date",
    "time",
    "when",
    "where",
    "location",
    "room",
    "lecturer",
    "teacher",
    "professor",
    "tutor",
    "speaker",
    "week",
    "topic",
    "topics",
    "reading",
    "readings",
    "due",
    "tags",
    "source",
    "sources",
    "link",
    "links",
    "notes",
    "note",
    "agenda",
    "attendees",
    "todo",
    "course",
    "unit",
    "module",
    "slides",
    "recording",
    "homework",
    "assignment",
    "summary",
    "question",
    "questions",
    "answer",
    "example",
    "examples",
    "e.g",
    "eg",
    "i.e",
    "ie",
    "nb",
    "see",
    "page",
    "pages",
    "chapter",
    "section",
    "next",
    "today",
];

/// Phrases that join a term to its definition, besides punctuation.
const JOINS: &[&str] = &[
    ": ",
    " — ",
    " – ",
    " - ",
    " = ",
    " is defined as ",
    " refers to ",
    " means ",
];

/// A line's text without its list marker, or None for a checkbox.
fn without_marker(line: &str) -> Option<&str> {
    let t = line.trim();
    let t = ["- ", "* ", "+ "]
        .iter()
        .find_map(|m| t.strip_prefix(m))
        .unwrap_or_else(|| {
            let digits = t.chars().take_while(char::is_ascii_digit).count();
            match t[digits..]
                .strip_prefix(". ")
                .or(t[digits..].strip_prefix(") "))
            {
                Some(rest) if digits > 0 => rest,
                _ => t,
            }
        });
    let lower = t.to_ascii_lowercase();
    (!(lower.starts_with("[ ]") || lower.starts_with("[x]"))).then_some(t.trim())
}

/// The flashcard `term :: definition` a lecture note's line defines, if it
/// defines one: "Osmosis: water moving across a membrane", "**ATP** -
/// the cell's energy carrier", "Entropy is defined as disorder in a
/// system". The term is 1 to 5 words, the definition 3 or more.
pub(crate) fn card(line: &str) -> Option<String> {
    let text = without_marker(line)?;
    if text.starts_with(['#', '>', '|', '!'])
        || text.contains("::")
        || text.contains("{{")
        || text.contains("://")
        || text.chars().count() > 300
    {
        return None;
    }
    let (at, join) = JOINS
        .iter()
        .filter_map(|j| text.find(j).map(|at| (at, *j)))
        .min_by_key(|(at, _)| *at)?;
    let term = text[..at].trim().trim_matches(['*', '_', '`']).trim();
    let definition = text[at + join.len()..]
        .trim()
        .trim_start_matches(['*', '_'])
        .trim();
    let term_words = term.split_whitespace().count();
    if !(1..=5).contains(&term_words)
        || term.chars().count() > 60
        || term.ends_with('?')
        || term.starts_with(|c: char| c.is_ascii_digit())
        || !term.chars().any(char::is_alphabetic)
        || NOT_TERMS.contains(&term.to_lowercase().as_str())
        || definition.split_whitespace().count() < 3
        || definition.ends_with(':')
    {
        return None;
    }
    Some(format!("{term} :: {definition}"))
}

/// A note's lines outside front matter and code blocks.
fn prose_lines(body: &str) -> Vec<&str> {
    let body = body
        .strip_prefix("---\n")
        .and_then(|rest| rest.split_once("\n---\n").map(|(_, tail)| tail))
        .unwrap_or(body);
    let mut fence: Option<char> = None;
    let mut out = Vec::new();
    for line in body.lines() {
        let t = line.trim_start();
        if t.starts_with("```") || t.starts_with("~~~") {
            let mark = t.chars().next();
            fence = match fence {
                None => mark,
                Some(open) if Some(open) == mark => None,
                open => open,
            };
            continue;
        }
        if fence.is_none() {
            out.push(line);
        }
    }
    out
}

/// The fronts of the cards a note already holds, in lower case.
fn fronts(body: &str) -> HashSet<String> {
    prose_lines(body)
        .into_iter()
        .filter_map(|l| {
            without_marker(l)?
                .split_once(" :: ")
                .map(|(f, _)| f.trim().to_lowercase())
        })
        .collect()
}

/// G39 Study: drafts flashcards from the lecture notes changed in the last
/// week, as `term :: definition` items in each note's Flashcards section,
/// which Study's Cards tab reads as cards.
async fn lecture_cards(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    let (run, _, account) = by;
    let now = time::now();
    let since = now - TimeDelta::days(LECTURE_DAYS);
    let mut conn = pool.acquire().await?;
    let skipped: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pages WHERE account_id = $1 AND kind = 'page' \
         AND archived_at IS NULL AND ciphertext IS NOT NULL AND updated_at > $2",
    )
    .bind(account)
    .bind(since)
    .fetch_one(&mut *conn)
    .await?;
    let notes = sqlx::query(
        "SELECT p.id, p.title, p.body, f.title AS folder FROM pages p \
         LEFT JOIN pages f ON f.id = p.parent_id AND f.account_id = p.account_id \
         WHERE p.account_id = $1 AND p.kind = 'page' AND p.archived_at IS NULL \
         AND NOT p.template AND NOT p.draft AND p.ciphertext IS NULL \
         AND p.updated_at > $2 AND p.updated_at <= $3 ORDER BY p.updated_at DESC LIMIT $4",
    )
    .bind(account)
    .bind(since)
    .bind(now - TimeDelta::minutes(SETTLE_MINUTES))
    .bind(NOTES_READ)
    .fetch_all(&mut *conn)
    .await?;
    let asked: HashSet<(String, String)> = earlier(&mut conn, account, run, "notes_upsert")
        .await?
        .into_iter()
        .flat_map(|(_, args)| {
            let id = args["id"].as_str().unwrap_or_default().to_string();
            args["entries"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(|e| (id.clone(), e.to_string()))
                .collect::<Vec<_>>()
        })
        .collect();
    let Some(upsert) = own_tool(&mut conn, account, "notes_upsert").await? else {
        return Ok(Err("Notes can't be changed here.".to_string()));
    };
    drop(conn);
    let (mut cards, mut lectures) = (0, 0);
    for row in &notes {
        let id: Uuid = row.try_get("id")?;
        let title: String = row.try_get("title")?;
        let body: String = row.try_get("body")?;
        let folder: Option<String> = row.try_get("folder")?;
        if !is_lecture(&title, folder.as_deref(), &body) {
            continue;
        }
        let mut have = fronts(&body);
        let mut entries = Vec::new();
        for line in prose_lines(&body) {
            let Some(card) = card(line) else {
                continue;
            };
            let front = card.split(" :: ").next().unwrap_or_default().to_lowercase();
            if asked.contains(&(id.to_string(), card.clone())) || !have.insert(front) {
                continue;
            }
            entries.push(card);
            if entries.len() == CARDS_A_NOTE {
                break;
            }
        }
        if entries.is_empty() {
            continue;
        }
        let count = entries.len();
        let mut args = Map::new();
        args.insert("id".into(), json!(id.to_string()));
        args.insert("section".into(), json!(CARDS_SECTION));
        args.insert("entries".into(), json!(entries));
        if fixed_step::record(pool, pool.acquire().await?, by, &upsert, args, saves, ws)
            .await?
            .is_ok()
        {
            cards += count;
            lectures += 1;
        }
    }
    let reply = match (cards, lectures) {
        (0, _) => "No new cards in lecture notes.".to_string(),
        (1, _) => "1 draft card from 1 lecture note.".to_string(),
        (n, 1) => format!("{n} draft cards from 1 lecture note."),
        (n, m) => format!("{n} draft cards from {m} lecture notes."),
    };
    Ok(Ok(with_skipped(reply, skipped, SKIPPED_NOTES)))
}

/// The data of a Study record in `collection`, when the server can read it.
async fn study_record(
    conn: &mut PgConnection,
    account: Uuid,
    collection: &str,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    let Ok(id) = Uuid::parse_str(id) else {
        return Ok(None);
    };
    let data: Option<Option<String>> = sqlx::query_scalar(
        "SELECT data FROM extension_records WHERE account_id = $1 AND id = $2 \
         AND extension_id = 'study' AND collection = $3 \
         AND (ciphertext IS NULL OR ciphertext = '')",
    )
    .bind(account)
    .bind(id)
    .bind(collection)
    .fetch_optional(&mut *conn)
    .await?;
    let key = encryption::key()?;
    Ok(data
        .flatten()
        .filter(|d| !d.is_empty())
        .and_then(|d| key.decrypt(&d).ok())
        .and_then(|clear| serde_json::from_str(&clear).ok()))
}

/// What the course of the assessment `exam` is called.
async fn course(
    conn: &mut PgConnection,
    account: Uuid,
    exam: &Value,
) -> Result<Option<String>, ApiError> {
    let id = exam["course_id"].as_str().unwrap_or_default();
    let course = study_record(conn, account, "courses", id).await?;
    Ok(course.and_then(|course| task_source::name(course["name"].as_str()?)))
}

/// The practice quiz task's notes, which name the exam and its day.
fn quiz_notes(exam: &str, day: NaiveDate) -> String {
    format!("For {exam} on {}.", day.format("%A %-d %B"))
}

/// G39 Study: for each exam 1 to 3 days away, a practice quiz task due 3
/// days before it, or today when that has passed. An exam is an event
/// whose title reads as one, or the event of a Study assessment of kind
/// exam; the task links that assessment.
async fn exam_practice(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    let (run, _, account) = by;
    let now = time::now();
    let today = time::today(ws.zone);
    let mut conn = pool.acquire().await?;
    let events = sqlx::query(
        "SELECT title, starts_at, all_day, timezone, extension_id, record_id, ciphertext IS NOT NULL AS sealed \
         FROM calendar_events WHERE account_id = $1 AND starts_at >= $2 AND starts_at < $3 \
         ORDER BY starts_at, id",
    )
    .bind(account)
    .bind(now - TimeDelta::days(2))
    .bind(now + TimeDelta::days(QUIZ_DAYS + 2))
    .fetch_all(&mut *conn)
    .await?;
    let asked: HashSet<(String, String)> = earlier(&mut conn, account, run, "tasks_create")
        .await?
        .into_iter()
        .map(|(_, a)| {
            (
                a["title"].as_str().unwrap_or_default().to_string(),
                a["notes"].as_str().unwrap_or_default().to_string(),
            )
        })
        .collect();
    let Some(create) = own_tool(&mut conn, account, "tasks_create").await? else {
        return Ok(Err("Tasks can't be added here.".to_string()));
    };
    let (mut proposed, mut skipped) = (0, 0);
    for event in &events {
        let starts_at: NaiveDateTime = event.try_get("starts_at")?;
        let timezone: Option<String> = event.try_get("timezone")?;
        let day = recurrence::first_day(
            starts_at,
            event.try_get("all_day")?,
            timezone.as_deref(),
            ws.zone,
        );
        if !(1..=QUIZ_DAYS).contains(&(day - today).num_days()) {
            continue;
        }
        if event.try_get::<bool, _>("sealed")? {
            skipped += 1;
            continue;
        }
        let title: String = event.try_get("title")?;
        let record: Option<String> =
            event
                .try_get::<Option<String>, _>("record_id")?
                .filter(|_| {
                    event
                        .try_get::<Option<String>, _>("extension_id")
                        .ok()
                        .flatten()
                        .as_deref()
                        == Some("study")
                });
        let linked = match &record {
            Some(id) => study_record(&mut conn, account, "assessments", id).await?,
            None => None,
        };
        let exam_kind = linked.as_ref().is_some_and(|a| a["kind"] == json!("exam"));
        if !exam_kind && !is_exam_title(&title) {
            continue;
        }
        let name = linked
            .as_ref()
            .and_then(|a| a["title"].as_str())
            .unwrap_or(&title)
            .trim()
            .to_string();
        let task_title = format!("{QUIZ_PREFIX}{name}");
        let notes = quiz_notes(&name, day);
        if asked.contains(&(task_title.clone(), notes.clone())) {
            continue;
        }
        let mut args = Map::new();
        args.insert("title".into(), json!(task_title));
        args.insert("notes".into(), json!(notes));
        let due = (day - TimeDelta::days(QUIZ_DAYS)).max(today);
        args.insert("due_on".into(), json!(due.to_string()));
        args.insert("duration_minutes".into(), json!(QUIZ_MINUTES));
        let record = record.filter(|id| tasks::valid_ref(&format!("study/{id}")));
        if let Some(id) = &record {
            args.insert("record_refs".into(), json!([format!("study/{id}")]));
        }
        let source = match (record, &linked) {
            (Some(id), Some(exam)) => Some(Box::new(TaskSource {
                extension: Some("study".into()),
                name: "study".into(),
                place: course(&mut conn, account, exam).await?,
                record_id: Some(id),
                ..TaskSource::default()
            })),
            _ => None,
        };
        if tasks::open_twin(&mut conn, account, &args, &[])
            .await?
            .is_some()
        {
            continue;
        }
        let own = pool.acquire().await?;
        if fixed_step::record_from(pool, own, by, &create, args, saves, ws, source)
            .await?
            .is_ok()
        {
            proposed += 1;
        }
    }
    let reply = match proposed {
        0 => "No exams in the next 3 days need a practice quiz.".to_string(),
        1 => "1 practice quiz before an exam.".to_string(),
        n => format!("{n} practice quizzes before exams."),
    };
    Ok(Ok(with_skipped(reply, skipped, SKIPPED_EVENTS)))
}

/// G39 Study (C7): places the member's open study sessions and practice
/// quizzes that have no time in the next 2 weeks, with Autoplan's
/// scheduler, and proposes each time. Times this agent proposed that still
/// wait are kept, so two runs never offer one slot twice.
async fn book_sessions(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    let (run, user, account) = by;
    let today = time::today(ws.zone);
    let mut conn = pool.acquire().await?;
    let before = earlier(&mut conn, account, run, "tasks_update").await?;
    let asked: HashSet<Uuid> = before
        .iter()
        .filter_map(|(_, a)| Uuid::parse_str(a["id"].as_str()?).ok())
        .collect();
    let waiting: Vec<(Uuid, NaiveDateTime)> = before
        .iter()
        .filter(|(status, _)| status == "proposed")
        .filter_map(|(_, a)| {
            let id = Uuid::parse_str(a["id"].as_str()?).ok()?;
            Some((id, time::parse_time(a["scheduled_at"].as_str()?, ws.zone)?))
        })
        .collect();
    let candidates: Vec<Uuid> = sqlx::query_scalar(
        "SELECT t.id FROM tasks t WHERE t.account_id = $1 \
         AND (t.assignee_id = $2 OR t.assignee_id IS NULL) AND t.completed_at IS NULL \
         AND t.status NOT IN ('done', 'wont_do') AND t.paused_at IS NULL \
         AND t.scheduled_at IS NULL \
         AND (t.due_on IS NULL OR t.due_on >= $3) AND NOT (t.id = ANY($4)) \
         AND (starts_with(t.title, $5) OR (starts_with(t.title, $6) \
           AND EXISTS (SELECT 1 FROM unnest(t.record_refs) r WHERE r LIKE 'study/%'))) \
         ORDER BY t.due_on NULLS LAST, t.id LIMIT 50",
    )
    .bind(account)
    .bind(user)
    .bind(today)
    .bind(asked.iter().copied().collect::<Vec<_>>())
    .bind(QUIZ_PREFIX)
    .bind(SESSION_PREFIX)
    .fetch_all(&mut *conn)
    .await?;
    if candidates.is_empty() {
        return Ok(Ok("No study sessions to book.".to_string()));
    }
    let Some(update) = own_tool(&mut conn, account, "tasks_update").await? else {
        return Ok(Err("Tasks can't be changed here.".to_string()));
    };
    let stored = preferences::of_member(&mut conn, account, user).await?;
    let ids: Vec<Uuid> = candidates
        .iter()
        .copied()
        .chain(waiting.iter().map(|(id, _)| *id))
        .collect();
    let to = today + Days::new(SESSION_DAYS - 1);
    let plan = tasks::plan(
        &mut conn,
        ws,
        &stored,
        today,
        to,
        user,
        Some(Only {
            ids: &ids,
            replan: false,
        }),
        &waiting,
    )
    .await?;
    drop(conn);
    let mut booked = 0;
    for (task, slot) in &plan.placed {
        if !candidates.contains(&task.id) {
            continue;
        }
        let mut args = Map::new();
        args.insert("id".into(), json!(task.id.to_string()));
        args.insert(
            "scheduled_at".into(),
            json!(
                time::local(ws.zone, *slot)
                    .format("%Y-%m-%dT%H:%M")
                    .to_string()
            ),
        );
        args.insert("duration_minutes".into(), json!(plan.minutes(task, ws)));
        if fixed_step::record(pool, pool.acquire().await?, by, &update, args, saves, ws)
            .await?
            .is_ok()
        {
            booked += 1;
        }
    }
    Ok(Ok(match booked {
        0 => "No free time for study sessions in the next 2 weeks.".to_string(),
        1 => "Found a time for 1 study session.".to_string(),
        n => format!("Found times for {n} study sessions."),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exam_titles_are_read_through_slips_and_other_finals_are_not() {
        let cases = [
            ("Exam", true),
            ("BIOL1001 Final", true),
            ("final exam", true),
            ("Finals week", true),
            ("Midterm", true),
            ("mid-term", true),
            ("Mid term · CHEM1101", true),
            ("midsem", true),
            ("Mid-semester exam", true),
            ("exma", true),
            ("Midtrem", true),
            ("fianl", true),
            ("Examination: Organic chemistry", true),
            ("History exams", true),
            ("Final draft due", false),
            ("Season finale", false),
            ("Semi final", false),
            ("Final presentation", false),
            ("Finally free", false),
            ("Midterm elections", false),
            ("Team lunch", false),
            ("Example walkthrough", false),
            ("Finance meeting", false),
            ("Chemistry test", false),
            ("Weekly quiz", false),
        ];
        for (title, want) in cases {
            assert_eq!(is_exam_title(title), want, "{title}");
        }
    }

    #[test]
    fn lecture_notes_are_known_by_title_folder_or_tag() {
        let cases: [(&str, Option<&str>, &str, bool); 14] = [
            ("Lecture 4: Cell division", None, "", true),
            ("BIOL1001 lectures", None, "", true),
            ("Lec 3", None, "", true),
            ("lec3 enzymes", None, "", true),
            ("Lectrue 5", None, "", true),
            ("Tutorial 2", None, "", true),
            ("Class notes", None, "", true),
            ("Week 3", Some("Lecture notes"), "", true),
            ("Enzymes", None, "Notes from today #lecture", true),
            (
                "Enzymes",
                None,
                "---\ntags: [biology, lectures]\n---\nText",
                true,
            ),
            ("Lecturer office hours", None, "", false),
            ("Selection criteria", None, "", false),
            ("Godot tutorials", None, "", false),
            ("Groceries", Some("Home"), "#shopping", false),
        ];
        for (title, folder, body, want) in cases {
            assert_eq!(
                is_lecture(title, folder, body),
                want,
                "{title} {folder:?} {body}"
            );
        }
    }

    #[test]
    fn definition_lines_become_cards_and_other_lines_do_not() {
        let cases = [
            (
                "Osmosis: water moving across a membrane",
                Some("Osmosis :: water moving across a membrane"),
            ),
            (
                "- **ATP** - the energy carrier of the cell",
                Some("ATP :: the energy carrier of the cell"),
            ),
            (
                "* Entropy is defined as the disorder of a system",
                Some("Entropy :: the disorder of a system"),
            ),
            (
                "1. Mitosis — division into two identical cells",
                Some("Mitosis :: division into two identical cells"),
            ),
            (
                "Ohm's law = voltage equals current times resistance",
                Some("Ohm's law :: voltage equals current times resistance"),
            ),
            (
                "Homeostasis refers to keeping a steady inner state",
                Some("Homeostasis :: keeping a steady inner state"),
            ),
            ("Date: Monday 3 March in room 4", None),
            ("Reading: chapter 4 and chapter 5", None),
            ("What is osmosis? Water moving across", None),
            ("Osmosis :: already a card", None),
            ("- [ ] Revise: water moving across a membrane", None),
            ("## Osmosis: the basics of it", None),
            ("Slides: https://example.com/slides/4 are here", None),
            ("10:30 - start of the second half", None),
            ("Osmosis: water moves", None),
            ("Three main types of tissue:", None),
            (
                "The cell membrane controls what enters and leaves the cell",
                None,
            ),
        ];
        for (line, want) in cases {
            assert_eq!(card(line).as_deref(), want, "{line}");
        }
    }

    #[test]
    fn cards_skip_code_front_matter_and_terms_the_note_already_has() {
        let body = "---\ntags: [lecture]\n---\nOsmosis: water moving across a membrane\n```\nKey: value in some code here\n```\n- Osmosis :: water moving across";
        let found: Vec<String> = prose_lines(body).into_iter().filter_map(card).collect();
        assert_eq!(found, ["Osmosis :: water moving across a membrane"]);
        assert!(fronts(body).contains("osmosis"));
    }

    #[test]
    fn every_study_pack_runs_a_study_pass() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../community/agents/study");
        let mut seen = 0;
        for entry in std::fs::read_dir(root).unwrap() {
            let pack: Value =
                serde_json::from_str(&std::fs::read_to_string(entry.unwrap().path()).unwrap())
                    .unwrap();
            for workflow in pack["workflows"].as_array().unwrap() {
                assert!(SCANS.contains(&workflow["tool"].as_str().unwrap()));
                seen += 1;
            }
        }
        assert_eq!(seen, SCANS.len());
    }
}
