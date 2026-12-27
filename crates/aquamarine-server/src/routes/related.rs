//! `GET /related?ref=task:<id>` or `?ref=event:<id>`: up to 3 notes
//! related to a task or event, for Resurfacing's strip on Today (G33).
//! Plain rules, no model, so it works with AI off: notes the item links or
//! that link it, notes that share its people, notes of its project, then
//! notes matching its title's words. Answers nothing unless the member
//! added Resurfacing and its workflow isn't Off.
use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use chrono::NaiveDateTime;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::about::{self, Field, Kind};
use super::identity;
use crate::auth::{Controller, Ctx, Rule};
use crate::{ApiError, AppState};

pub struct RelatedController;

impl Controller for RelatedController {
    const PATH: &'static str = "related";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/related", get(index))
}

/// The standing agent whose strip this is.
pub(crate) const SLUG: &str = "resurfacing";
/// The most notes shown.
pub(crate) const LIMIT: usize = 3;

const LINKED: i64 = 100;
const SAME_PERSON: i64 = 30;
const SAME_PROJECT: i64 = 20;
const TITLE_WORDS: i64 = 12;
const BODY_WORDS: i64 = 6;
/// A body matching fewer of the title's words than this is chance.
const BODY_WORDS_MIN: usize = 2;
/// `ts_rank_cd` below this is a passing mention.
const BODY_RANK_MIN: f32 = 0.1;

/// What a note is ranked against: a task or an event.
#[derive(Debug, Default)]
pub(crate) struct Item {
    pub(crate) own_ref: String,
    pub(crate) title: String,
    pub(crate) notes: Vec<Uuid>,
    pub(crate) people: Vec<String>,
    /// Its project's reference.
    pub(crate) project: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Related {
    pub(crate) id: Uuid,
    /// None for an end-to-end encrypted note: the device names it.
    pub(crate) title: Option<String>,
    pub(crate) score: i64,
    pub(crate) updated_at: NaiveDateTime,
}

#[derive(Deserialize)]
struct Sent {
    #[serde(rename = "ref")]
    item: String,
}

async fn index(
    ctx: Ctx<RelatedController>,
    State(state): State<AppState>,
    Query(sent): Query<Sent>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    if !on(&mut conn, ctx.account.id, ctx.user.id).await? {
        return Ok(Json(json!({ "on": false, "notes": [] })));
    }
    let Some(item) = item(&mut conn, ctx.account.id, &sent.item).await? else {
        return Err(ApiError::not_found());
    };
    let notes: Vec<Value> = rank(&mut conn, ctx.account.id, &item)
        .await?
        .into_iter()
        .map(|n| json!({ "id": n.id, "title": n.title }))
        .collect();
    Ok(Json(json!({ "on": true, "notes": notes })))
}

/// Whether member `user` added Resurfacing and its workflow isn't Off.
pub(crate) async fn on(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM users u JOIN workflows w ON w.agent_id = u.id \
         WHERE u.is_agent AND u.account_id = $1 AND u.owner_id = $2 AND u.agent_slug = $3 \
         AND w.enabled)",
    )
    .bind(account)
    .bind(user)
    .bind(SLUG)
    .fetch_one(conn)
    .await
}

/// The notes in `aquamarine/note-<id>` refs.
pub(crate) fn note_refs<'a>(refs: impl Iterator<Item = &'a str>) -> Vec<Uuid> {
    refs.filter_map(|r| r.trim().strip_prefix("aquamarine/note-"))
        .filter_map(|id| Uuid::parse_str(id).ok())
        .collect()
}

fn people_refs<'a>(refs: impl Iterator<Item = &'a str>) -> Vec<String> {
    refs.map(str::trim)
        .filter(|r| r.starts_with("people/"))
        .map(String::from)
        .collect()
}

/// The task or event `sent` (`task:<id>`, `event:<id>`) names, if it is in
/// workspace `account`.
pub(crate) async fn item(
    conn: &mut PgConnection,
    account: Uuid,
    sent: &str,
) -> Result<Option<Item>, ApiError> {
    let Some((kind, id)) = sent.split_once(':') else {
        return Ok(None);
    };
    let Ok(id) = Uuid::parse_str(id) else {
        return Ok(None);
    };
    let of = match kind {
        "task" => Kind::Task,
        "event" => Kind::Event,
        _ => return Ok(None),
    };
    let Some(holder) = about::held(conn, account, of, id).await? else {
        return Ok(None);
    };
    let refs = || holder.held.iter().map(|held| held.reference.as_str());
    Ok(Some(Item {
        own_ref: format!("aquamarine/{kind}-{id}"),
        notes: note_refs(refs()),
        people: people_refs(refs()),
        // A project the text only mentions isn't the item's own.
        project: holder
            .held
            .iter()
            .find(|held| held.field == Field::Project)
            .map(|held| held.reference.clone()),
        title: holder.title,
    }))
}

/// SQL for the notes a strip may show: not archived, a template, a daily
/// note or a folder.
const SHOWN: &str = "p.account_id = $1 AND p.archived_at IS NULL AND NOT p.template \
     AND p.note_date IS NULL AND p.kind IN ('page', 'canvas')";

/// The title's words as an OR query, and how many there are. Stop words
/// are dropped by the `english` configuration.
async fn words(conn: &mut PgConnection, title: &str) -> Result<(String, usize), sqlx::Error> {
    let lexemes: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT lexeme FROM unnest(to_tsvector('english', $1)) ORDER BY lexeme",
    )
    .bind(title)
    .fetch_all(conn)
    .await?;
    let query = lexemes
        .iter()
        .map(|l| format!("'{}'", l.replace('\'', "''")))
        .collect::<Vec<_>>()
        .join(" | ");
    Ok((query, lexemes.len()))
}

/// At most [`LIMIT`] notes for `item`, best first, newest first on a tie.
pub(crate) async fn rank(
    conn: &mut PgConnection,
    account: Uuid,
    item: &Item,
) -> Result<Vec<Related>, sqlx::Error> {
    let mut found: HashMap<Uuid, Related> = HashMap::new();
    let mut add = |row: &sqlx::postgres::PgRow, score: i64| -> Result<(), sqlx::Error> {
        let id: Uuid = row.try_get("id")?;
        let sealed: bool = row.try_get("sealed")?;
        let entry = found.entry(id).or_insert(Related {
            id,
            title: (!sealed).then(|| row.get::<String, _>("title")),
            score: 0,
            updated_at: row.try_get("updated_at")?,
        });
        entry.score += score;
        Ok(())
    };
    let columns = "p.id, p.title, p.ciphertext IS NOT NULL AS sealed, p.updated_at";
    let mut linked = about::notes_holding(conn, account, &item.own_ref).await?;
    linked.extend(&item.notes);
    let of_project = match &item.project {
        Some(project) => about::notes_holding(conn, account, project).await?,
        None => Vec::new(),
    };
    for (ids, score) in [(linked, LINKED), (of_project, SAME_PROJECT)] {
        for row in sqlx::query(&format!(
            "SELECT {columns} FROM pages p WHERE {SHOWN} AND p.id = ANY($2)"
        ))
        .bind(account)
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?
        {
            add(&row, score)?;
        }
    }
    if !item.people.is_empty() {
        let merges = identity::standing(conn, account).await?;
        let people: Vec<String> = item.people.iter().flat_map(|r| merges.links(r)).collect();
        for row in sqlx::query(&format!(
            "SELECT {columns}, p.record_refs FROM pages p \
             WHERE {SHOWN} AND p.record_refs && $2::varchar[]"
        ))
        .bind(account)
        .bind(&people)
        .fetch_all(&mut *conn)
        .await?
        {
            let mut refs: Vec<String> = row.try_get("record_refs")?;
            identity::follow_refs(&merges, &mut refs);
            let shared = refs.iter().filter(|r| item.people.contains(r)).count();
            add(&row, SAME_PERSON * shared as i64)?;
        }
    }
    let (query, count) = words(conn, &item.title).await?;
    if count > 0 {
        // A sealed note's title and body are not readable here.
        for row in sqlx::query(&format!(
            "SELECT {columns}, to_tsvector('english', p.title) @@ to_tsquery('english', $2) AS in_title, \
             ts_rank_cd(to_tsvector('english', p.body), to_tsquery('english', $2)) AS body_rank, \
             (SELECT count(DISTINCT w) FROM unnest(tsvector_to_array(to_tsvector('english', p.body))) w \
              WHERE w = ANY(tsvector_to_array(to_tsvector('english', $3)))) AS body_words \
             FROM pages p WHERE {SHOWN} AND p.ciphertext IS NULL \
             AND to_tsvector('english', p.title || ' ' || p.body) @@ to_tsquery('english', $2) \
             LIMIT 200"
        ))
        .bind(account)
        .bind(&query)
        .bind(&item.title)
        .fetch_all(&mut *conn)
        .await?
        {
            let in_title: bool = row.try_get("in_title")?;
            let body_rank: f32 = row.try_get("body_rank")?;
            let body_words: i64 = row.try_get("body_words")?;
            if in_title {
                add(&row, TITLE_WORDS)?;
            } else if body_rank >= BODY_RANK_MIN
                && body_words as usize >= BODY_WORDS_MIN.min(count)
            {
                add(&row, BODY_WORDS)?;
            }
        }
    }
    Ok(best(found.into_values().collect()))
}

/// The [`LIMIT`] best, newest first on a tie.
fn best(mut notes: Vec<Related>) -> Vec<Related> {
    notes.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then(b.updated_at.cmp(&a.updated_at))
            .then(a.id.cmp(&b.id))
    });
    notes.truncate(LIMIT);
    notes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refs_split_into_notes_and_people() {
        let note = Uuid::new_v4();
        let refs = format!("people/p1, aquamarine/note-{note},aquamarine/note-bad, recipes/r1");
        assert_eq!(note_refs(refs.split(',')), vec![note]);
        assert_eq!(people_refs(refs.split(',')), vec!["people/p1".to_string()]);
    }

    #[test]
    fn three_best_show_newest_first_on_a_tie() {
        let at = |m: u32| {
            chrono::NaiveDate::from_ymd_opt(2026, 12, 20)
                .unwrap()
                .and_hms_opt(9, m, 0)
                .unwrap()
        };
        let note = |score, minute| Related {
            id: Uuid::new_v4(),
            title: Some(format!("{score}@{minute}")),
            score,
            updated_at: at(minute),
        };
        let shown = best(vec![
            note(6, 1),
            note(100, 1),
            note(30, 1),
            note(30, 5),
            note(12, 9),
        ]);
        let titles: Vec<_> = shown.iter().map(|n| n.title.clone().unwrap()).collect();
        assert_eq!(titles, ["100@1", "30@5", "30@1"]);
    }
}
