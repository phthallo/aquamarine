//! Resurfacing's rule pass (WP 7.7, G33): before an event, a "Related"
//! line in its note's Prep section naming up to 3 related notes. No model,
//! so it runs with AI off. The strip on Today reads `GET /related`.
use chrono::TimeDelta;
use serde_json::{Map, Value, json};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use super::super::fixed_step;
use super::super::toolbox::{self, Tool};
use crate::routes::related;
use crate::routes::tasks::Ws;
use crate::{ApiError, time};

pub(crate) const RESURFACE: &str = "resurface_notes";

pub(crate) const SCANS: &[&str] = &[RESURFACE];

/// Events starting this soon get their line; the pack starts 30 min before.
const AHEAD_MINUTES: i64 = 35;
/// What the line starts with, and how a note already given one is known.
const LINE_START: &str = "Related: ";

pub(in crate::routes::ai) fn tools() -> Vec<Tool> {
    vec![Tool {
        name: RESURFACE.to_string(),
        description: "For each event starting in the next 35 minutes that has a note, add a line naming up to 3 related notes to the note's Prep section.".to_string(),
        input_schema: json!({ "type": "object", "properties": {} }),
        write: true,
        server: None,
        remote_name: None,
        extension: None,
    }]
}

pub(crate) async fn scan(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    name: &str,
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    match name {
        RESURFACE => resurface(pool, by, saves, ws).await,
        _ => Ok(Err(format!("{name} is not Resurfacing's pass."))),
    }
}

/// The Prep heading `body` has, as written, such as `## Prep`.
fn prep_heading(body: &str) -> Option<&str> {
    body.lines().map(str::trim_end).find(|line| {
        let text = line.trim_start_matches('#');
        line.starts_with('#')
            && line.len() - text.len() <= 6
            && text.starts_with(' ')
            && text.trim().eq_ignore_ascii_case("prep")
    })
}

/// The Markdown to append: the line, under the note's Prep heading when it
/// has one. None when the note already has a Related line.
fn addition(body: &str, titles: &[String]) -> Option<String> {
    if titles.is_empty() || body.lines().any(|l| l.trim_start().starts_with(LINE_START)) {
        return None;
    }
    let links: Vec<String> = titles
        .iter()
        .map(|t| format!("[[{}]]", t.replace(['[', ']'], "")))
        .collect();
    let line = format!("{LINE_START}{}", links.join(", "));
    Some(match prep_heading(body) {
        Some(heading) => format!("{heading}\n{line}"),
        None => line,
    })
}

async fn resurface(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    let (_, _, account) = by;
    let now = time::now();
    let mut conn = pool.acquire().await?;
    let events: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM calendar_events WHERE account_id = $1 AND NOT all_day \
         AND ciphertext IS NULL AND starts_at > $2 AND starts_at <= $3 ORDER BY starts_at LIMIT 20",
    )
    .bind(account)
    .bind(now)
    .bind(now + TimeDelta::minutes(AHEAD_MINUTES))
    .fetch_all(&mut *conn)
    .await?;
    let Some(append) = toolbox::own_tools(&mut conn, account)
        .await?
        .into_iter()
        .find(|t| t.name == "notes_append")
    else {
        return Ok(Err("Notes can't be changed here.".to_string()));
    };
    let mut added = 0;
    for event in events {
        let Some(item) = related::item(&mut conn, account, &format!("event:{event}")).await? else {
            continue;
        };
        // The event's own note, the newest when it has several.
        let Some(note) = sqlx::query(
            "SELECT id, body FROM pages WHERE account_id = $1 AND archived_at IS NULL \
             AND ciphertext IS NULL AND (id = ANY($2) OR $3 = ANY(record_refs)) \
             ORDER BY updated_at DESC LIMIT 1",
        )
        .bind(account)
        .bind(&item.notes)
        .bind(&item.own_ref)
        .fetch_optional(&mut *conn)
        .await?
        else {
            continue;
        };
        let (note, body): (Uuid, String) = (note.try_get("id")?, note.try_get("body")?);
        let titles: Vec<String> = related::rank(&mut conn, account, &item)
            .await?
            .into_iter()
            .filter(|n| n.id != note)
            .filter_map(|n| n.title.filter(|t| !t.trim().is_empty()))
            .collect();
        let Some(text) = addition(&body, &titles) else {
            continue;
        };
        let mut args = Map::new();
        args.insert("id".into(), Value::String(note.to_string()));
        args.insert("text".into(), Value::String(text));
        if fixed_step::record(pool, pool.acquire().await?, by, &append, args, saves, ws)
            .await?
            .is_ok()
        {
            added += 1;
        }
    }
    Ok(Ok(match added {
        0 => "No event notes to add to.".to_string(),
        1 => "Related notes added to 1 event note.".to_string(),
        n => format!("Related notes added to {n} event notes."),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_goes_under_the_notes_own_prep_heading_once() {
        let titles = vec!["Venue options".to_string(), "Floor [plan]".to_string()];
        assert_eq!(
            addition("# Walkthrough\n\n### Prep\n- bring keys\n", &titles).as_deref(),
            Some("### Prep\nRelated: [[Venue options]], [[Floor plan]]")
        );
        assert_eq!(
            addition("Agenda\n", &titles).as_deref(),
            Some("Related: [[Venue options]], [[Floor plan]]")
        );
        assert_eq!(addition("## Prep\nRelated: [[Old]]\n", &titles), None);
        assert_eq!(addition("## Prep\n", &[]), None);
        assert_eq!(
            prep_heading("## Preparation\n#Prep\n## Prep"),
            Some("## Prep")
        );
    }

    #[test]
    fn every_resurfacing_pack_runs_this_pass() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../community/agents/people/resurfacing.json"
        );
        let pack: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        for workflow in pack["workflows"].as_array().unwrap() {
            assert!(SCANS.contains(&workflow["tool"].as_str().unwrap()));
        }
    }
}
