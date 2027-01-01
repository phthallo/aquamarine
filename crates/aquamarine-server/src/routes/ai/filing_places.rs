//! Where a capture run may file an entry: the folders it fits and the notes
//! near it, by [`aquamarine_core::folder_habits`]. Worked out again for each
//! entry and kept nowhere but in the run. Of end-to-end encrypted notes the
//! app works it out and sends the titles alone (`folder_habits.ts`).
use aquamarine_core::folder_habits::{Filing, Folder, HEAD_CHARS, Habits, Note, Opened, PATTERNS};
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::agent::{data_text, files};
use super::runs::RunsController;
use crate::auth::Ctx;
use crate::routes::sealed;
use crate::{ApiError, AppState, time};

/// The notes read for one entry, those changed last.
const NOTES_READ: i64 = 5_000;
/// How long ago a filing still tells where the member wants such entries.
const FILED_DAYS: i64 = 90;
const FILINGS: i64 = 200;

pub(super) fn router() -> Router<AppState> {
    Router::new().route("/ai/filings", get(index))
}

/// An entry that a run filed as a new note in a folder: its note, its stamp
/// there and the folder. The run keeps no text of any of them.
type Filed = (String, String, String);

/// The member's latest filings. The folder is the one of the run's answer, not
/// where the note is now.
async fn filed(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    now: NaiveDateTime,
) -> Result<Vec<Filed>, sqlx::Error> {
    sqlx::query_as(
        "SELECT r.context->>'journal_page_id', b->>'anchor', b->>'destination_id' \
         FROM ai_runs r, jsonb_array_elements(r.blocks) b \
         WHERE r.user_id = $1 AND r.account_id = $2 AND r.created_at > $3 \
         AND r.blocks @> '[{\"type\": \"filing\", \"kind\": \"note\"}]' \
         AND b->>'type' = 'filing' AND b->>'kind' = 'note' AND b->>'destination_id' IS NOT NULL \
         AND b->>'anchor' IS NOT NULL AND r.context->>'journal_page_id' IS NOT NULL \
         ORDER BY r.created_at DESC LIMIT $4",
    )
    .bind(user)
    .bind(account)
    .bind(now - TimeDelta::days(FILED_DAYS))
    .bind(FILINGS)
    .fetch_all(&mut *conn)
    .await
}

/// `GET /ai/filings`: the member's latest filings, ids and stamps only, for an
/// app that works out the folders of encrypted notes itself.
async fn index(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let rows = filed(&mut conn, (ctx.account.id, ctx.user.id), time::now()).await?;
    let filing = |(page, anchor, folder): &Filed| json!({ "page_id": page, "anchor": anchor, "folder_id": folder });
    Ok(Json(rows.iter().map(filing).collect()))
}

/// The entry a run reads, and whose it is.
pub(super) struct Entry<'r> {
    pub(super) account: Uuid,
    pub(super) user: Uuid,
    pub(super) text: &'r str,
    pub(super) context: &'r Map<String, Value>,
    pub(super) zone: Tz,
}

impl Entry<'_> {
    fn today(&self) -> NaiveDate {
        let written = self.context.get("written_at").and_then(Value::as_str);
        let at = written.and_then(|at| time::parse_time(at, self.zone));
        time::date_in(at.unwrap_or_else(time::now), self.zone)
    }
}

/// The workspace's folders and notes, or none where they are encrypted.
async fn opened(conn: &mut PgConnection, entry: &Entry<'_>) -> Result<Option<Opened>, ApiError> {
    let account = entry.account;
    if sealed::current_version(conn, account, "pages")
        .await?
        .is_some()
    {
        return Ok(None);
    }
    let now = time::now();
    let folders: Vec<(Uuid, String, Option<Uuid>)> = sqlx::query_as(
        "SELECT id, title, parent_id FROM pages WHERE account_id = $1 \
         AND kind IN ('folder', 'section') AND archived_at IS NULL",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let rows = sqlx::query(
        "SELECT p.id, p.title, p.parent_id, p.kind = 'canvas' AS canvas, p.template OR p.draft AS apart, \
         p.archived_at IS NOT NULL AS undone, CASE WHEN p.kind = 'page' THEN left(COALESCE(p.body, ''), $2) ELSE '' END AS head, \
         CASE WHEN p.kind = 'page' THEN right(COALESCE(p.body, ''), 200) ELSE '' END AS tail, \
         ARRAY(SELECT t.name FROM taggings g JOIN tags t ON t.id = g.tag_id \
           WHERE g.taggable_type = 'Page' AND g.taggable_id = p.id)::text[] AS tags \
         FROM pages p WHERE p.account_id = $1 AND p.kind IN ('page', 'canvas') AND p.ciphertext IS NULL \
         AND (p.archived_at IS NULL OR (p.archived_at > $3 AND p.archived_at < p.created_at + interval '1 day')) \
         ORDER BY p.edited_at DESC, p.id LIMIT $4",
    )
    .bind(account)
    .bind(i32::try_from(HEAD_CHARS).unwrap_or(i32::MAX))
    .bind(now - TimeDelta::days(FILED_DAYS))
    .bind(NOTES_READ)
    .fetch_all(&mut *conn)
    .await?;
    let id = |id: Uuid| id.to_string();
    let mut notes = Vec::with_capacity(rows.len());
    for row in &rows {
        notes.push(Note {
            id: id(row.try_get("id")?),
            title: row.try_get("title")?,
            head: row.try_get("head")?,
            tail: row.try_get("tail")?,
            folder: row.try_get::<Option<Uuid>, _>("parent_id")?.map(id),
            tags: row.try_get("tags")?,
            canvas: row.try_get("canvas")?,
            apart: row.try_get("apart")?,
            undone: row.try_get("undone")?,
        });
    }
    let filed = filed(conn, (account, entry.user), now).await?;
    let pages: Vec<Uuid> = filed.iter().filter_map(|f| f.0.parse().ok()).collect();
    let titles: std::collections::HashMap<Uuid, String> =
        sqlx::query_as("SELECT id, title FROM pages WHERE account_id = $1 AND id = ANY($2)")
            .bind(account)
            .bind(&pages)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    let filings = filed.into_iter().filter_map(|(page, anchor, folder)| {
        let day = titles.get(&page.parse().ok()?)?.clone();
        Some(Filing {
            day,
            anchor,
            folder,
        })
    });
    Ok(Some(Opened {
        entry: entry.text.to_string(),
        today: Some(entry.today()),
        from: entry
            .context
            .get("journal_page_id")
            .and_then(Value::as_str)
            .map(str::to_string),
        filings: filings.collect(),
        folders: folders
            .into_iter()
            .map(|(folder, title, parent)| Folder {
                id: id(folder),
                title,
                parent: parent.map(id),
            })
            .collect(),
        notes,
    }))
}

/// Ranks in a thread of its own: it reads some thousand notes.
async fn worked_out<T: Send + 'static>(
    opened: Opened,
    find: impl FnOnce(&Habits) -> T + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(move || find(&Habits::new(&opened)))
        .await
        .map_err(|_| ApiError::internal())
}

/// The `<destinations>` part of a capture run's message: what the app sent, or
/// for notes that the server can read, what it works out itself.
pub(super) async fn block(
    conn: &mut PgConnection,
    entry: &Entry<'_>,
) -> Result<Option<String>, ApiError> {
    if !files(entry.context) {
        return Ok(None);
    }
    let sent = super::workspace::array(entry.context.get("destinations"));
    if !sent.is_empty() {
        return Ok(listing(&sent));
    }
    let Some(opened) = opened(conn, entry).await? else {
        return Ok(None);
    };
    let places = worked_out(opened, |habits| json!(habits.places(false))).await?;
    Ok(listing(&super::workspace::array(Some(&places))))
}

/// One line for each place. Every name in it is the member's text, so each is
/// a JSON string that can't end the block.
pub(super) fn listing(places: &[Value]) -> Option<String> {
    let by_id = |id: &Value| places.iter().find(|d| !id.is_null() && d["id"] == *id);
    let lines: Vec<String> = places
        .iter()
        .map(|place| {
            let mut path = Vec::new();
            let mut at = Some(place);
            // A parent chain the app sent may loop.
            while let Some(d) = at.filter(|_| path.len() < 8) {
                path.push(d["title"].as_str().unwrap_or_default());
                at = by_id(&d["parent_id"]);
            }
            path.reverse();
            format!(
                "- {} (id: {}){}",
                data_text(&path.join(" / ")),
                place["id"].as_str().unwrap_or_default(),
                profile(place)
            )
        })
        .collect();
    (!lines.is_empty()).then(|| format!("<destinations>\n{}\n</destinations>", lines.join("\n")))
}

fn profile(place: &Value) -> String {
    let Some(notes) = place["notes"].as_u64() else {
        return String::new();
    };
    let s = if notes == 1 { "" } else { "s" };
    let mut out = format!(", a folder of {notes} note{s}");
    if let Some(canvases) = place["canvases"].as_u64() {
        out += &format!(", canvases among them: {canvases}");
    }
    if let Some(pattern) = place["pattern"].as_str() {
        out += &format!(", titles made as {}", data_text(pattern));
    }
    for (key, name) in [
        ("tags", "tags"),
        ("properties", "properties"),
        ("newest", "newest"),
    ] {
        let values: Vec<String> = place[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(data_text)
            .collect();
        if !values.is_empty() {
            out += &format!(", {name}: {}", values.join(", "));
        }
    }
    out
}

/// What the app may say of a folder whose notes are encrypted: how many it
/// has, one of the fixed patterns and two titles, each on one line.
pub(super) fn permitted(sent: &Value, title: impl Fn(&str) -> String) -> Map<String, Value> {
    let mut kept = Map::new();
    let Some(notes) = sent["notes"].as_u64() else {
        return kept;
    };
    kept.insert("notes".into(), json!(notes));
    if let Some(pattern) = sent["pattern"].as_str().filter(|p| PATTERNS.contains(p)) {
        kept.insert("pattern".into(), json!(pattern));
    }
    let newest = sent["newest"].as_array().into_iter().flatten();
    let newest: Vec<String> = newest
        .filter_map(Value::as_str)
        .take(2)
        .map(title)
        .collect();
    if !newest.is_empty() {
        kept.insert("newest".into(), json!(newest));
    }
    kept
}

/// Adds to the `filing` block of a new note the folder when the model named
/// none, and what other notes there have: the nearest one, the title and the
/// tags. The app does this itself for encrypted notes.
pub(super) async fn settle(
    conn: &mut PgConnection,
    entry: &Entry<'_>,
    block: &mut Value,
) -> Result<(), ApiError> {
    if block["kind"] != "note" {
        return Ok(());
    }
    let Some(opened) = opened(conn, entry).await? else {
        return Ok(());
    };
    let chosen = block["destination_id"].as_str().map(str::to_string);
    let title = block["title"].as_str().unwrap_or_default().to_string();
    let settled = worked_out(opened, move |habits| {
        habits.settle(chosen.as_deref(), &title)
    })
    .await?;
    block["destination_id"] = json!(settled.folder);
    let mut habits = json!(settled);
    if let Some(habits) = habits.as_object_mut() {
        habits.remove("folder");
        if !habits.is_empty() {
            block["habits"] = json!(habits);
        }
    }
    Ok(())
}
