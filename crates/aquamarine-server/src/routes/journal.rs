//! `POST /journal`: adds one entry to the Journal section of a note, as the
//! capture chat does (`note_write::journal` and `meetingNote` in
//! `clients/app/src/capture.ts`), for a client that holds only the entry.
//! The answer doesn't say which note it went to, as the token may not read.
use aquamarine_core::note_write::{derived_fields, journal};
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta, Timelike};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::ai::runs::{self, WrittenEntry};
use super::related::note_refs;
use super::{calendar, client_ids, pages};
use crate::auth::{Controller, Ctx, Rule, Storage};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub struct JournalController;

impl Controller for JournalController {
    const PATH: &'static str = "journal";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::All(&["write:notes"]);
    const STORAGE: Storage = Storage::SealedWhen("pages");
    const CAPTURE_WRITE: bool = true;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/journal", post(create))
}

const MAX_TEXT: usize = 20_000;

/// The longest tag name, as `tags.rs` checks it.
const MAX_TAG: usize = 40;

/// How long an entry's row is kept, and so how old an entry may be: a later
/// repeat could not be told from a new entry.
pub(crate) const KEPT: TimeDelta = TimeDelta::days(90);

/// Entries written per hour, for each member in each workspace, with room
/// for what a phone kept while offline.
const RATE: i64 = 60;
const RATE_WINDOW: TimeDelta = TimeDelta::hours(1);

struct Entry {
    id: Uuid,
    text: String,
    written_at: NaiveDateTime,
    /// The AI reads the entry, as it reads what the member writes in the app.
    read: bool,
    /// The text was shared from another app.
    shared: bool,
}

/// The lock that orders everything written to a member's `journal_entries`.
pub(super) fn lock_name(account: Uuid, user: Uuid) -> String {
    format!("journal:{account}:{user}")
}

fn entry(params: &Params, now: NaiveDateTime, zone: Tz) -> Result<Entry, ApiError> {
    let id = client_ids::requested(params)?.ok_or_else(params::bad_request)?;
    let text = params
        .get("text")
        .and_then(Value::as_str)
        // A text column refuses NUL, which a JSON string can carry.
        .filter(|text| !params::blank(text) && !text.contains('\0'))
        .ok_or_else(params::bad_request)?;
    if text.chars().count() > MAX_TEXT {
        return Err(params::invalid(&[format!(
            "Text is too long (maximum is {MAX_TEXT} characters)"
        )]));
    }
    // Said here as the note's save says only "Name is too long".
    if derived_fields(text)
        .tags
        .iter()
        .any(|tag| tag.chars().count() > MAX_TAG)
    {
        return Err(params::invalid(&[format!(
            "A tag is too long (maximum is {MAX_TAG} characters)"
        )]));
    }
    let written_at = params
        .get("written_at")
        .filter(|at| !at.is_null())
        .ok_or_else(params::bad_request)?
        .as_str()
        .and_then(|at| time::parse_time(at, zone))
        .ok_or_else(|| params::invalid(&["Written at must be an ISO 8601 time".to_string()]))?
        // The device's clock can be ahead.
        .min(now);
    if written_at < now - KEPT {
        return Err(params::invalid(&[format!(
            "Written at must be in the last {} days",
            KEPT.num_days()
        )]));
    }
    let flag = |key| {
        params
            .get(key)
            .and_then(params::boolean)
            .unwrap_or_default()
    };
    Ok(Entry {
        id,
        text: text.to_string(),
        written_at,
        read: flag("read"),
        shared: flag("shared"),
    })
}

/// `id`, which the device picks, makes a repeat add nothing and answer 200.
/// With `read`, which spends the member's model key and saves what the AI
/// makes of the entry, the token must be a full one or the capture box's.
async fn create(
    ctx: Ctx<JournalController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let entry = entry(&params, time::now(), ctx.zone)?;
    if entry.read && !ctx.session.full() && !ctx.session.capture() {
        return Err(ApiError::forbidden(
            "Only a full token can have the AI read an entry.",
        ));
    }
    let earlier = match add(&ctx, &state, &entry).await {
        Err(error) if error.deadlock() => pages::once_more(add(&ctx, &state, &entry).await),
        done => done,
    }?;
    let status = if earlier.is_some() {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((
        status,
        Json(json!({
            "id": entry.id.to_string(),
            "repeat": earlier.is_some(),
            "written": earlier != Some(Earlier::Taken),
        })),
    ))
}

/// What came of an entry that this server knew already.
#[derive(PartialEq)]
enum Earlier {
    Written,
    /// The app took it and writes the line.
    Taken,
}

/// Writes the entry, or answers what came of it earlier. The note, the
/// entry's row and its AI run commit together.
async fn add(
    ctx: &Ctx<JournalController>,
    state: &AppState,
    entry: &Entry,
) -> Result<Option<Earlier>, ApiError> {
    let (account, user) = (ctx.account.id, ctx.user.id);
    let mut tx = state.pool.begin().await?;
    // One at a time for each member, so two can't both be the last allowed.
    client_ids::xact_lock(&mut tx, &lock_name(account, user)).await?;
    let (written, recent): (Option<bool>, i64) = sqlx::query_as(
        "SELECT bool_or(anchor IS NOT NULL) FILTER (WHERE id = $3), \
         count(*) FILTER (WHERE created_at > $4 AND anchor IS NOT NULL) \
         FROM journal_entries WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .bind(entry.id)
    .bind(time::now() - RATE_WINDOW)
    .fetch_one(&mut *tx)
    .await?;
    match written {
        Some(true) => return Ok(Some(Earlier::Written)),
        Some(false) => return Ok(Some(Earlier::Taken)),
        None => {}
    }
    if recent >= RATE {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many entries. Try again in an hour.",
        ));
    }
    pages::refuse_sealed(&mut tx, account).await?;
    let at = time::wall(entry.written_at, ctx.zone);
    let mut changes = Changes::new(account);
    let meeting = if at.date() == time::today(ctx.zone) {
        meeting_note(&mut tx, account, entry.written_at, ctx.zone).await?
    } else {
        None
    };
    let page = match meeting {
        Some(page) => page,
        None => daily_note(&mut tx, account, at.date(), &mut changes).await?,
    };
    let author = author(&mut tx, account, user).await?;
    let mut anchor = String::new();
    pages::change_body(&mut tx, account, &mut changes, page, |body| {
        let line = journal::entry(clock(at), &entry.text, body, author.as_deref());
        anchor = journal::anchor(&line).unwrap_or_default().to_string();
        // A repeating meeting has one note, and stamps have no date.
        if meeting.is_some() {
            journal::with_entry(body, &line)
        } else {
            journal::with_entry_by_stamp(body, &line)
        }
    })
    .await?;
    let run = if entry.read {
        let written = WrittenEntry {
            text: &entry.text,
            at: entry.written_at,
            page,
            anchor: &anchor,
            shared: entry.shared,
        };
        runs::of_entry(&mut tx, state, ctx, written).await?
    } else {
        None
    };
    sqlx::query(
        "INSERT INTO journal_entries \
         (account_id, user_id, id, page_id, anchor, written_at, created_at, ai_run_id) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(account)
    .bind(user)
    .bind(entry.id)
    .bind(page)
    .bind(&anchor)
    .bind(entry.written_at)
    .bind(time::now())
    .bind(run)
    .execute(&mut *tx)
    .await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(None)
}

pub(crate) fn clock(at: NaiveDateTime) -> journal::Clock {
    journal::Clock {
        hour: at.hour(),
        minute: at.minute(),
        second: at.second(),
    }
}

/// The name an entry by `user` is signed with: none unless someone else
/// could have written it.
pub(crate) async fn author(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT u.name FROM users u WHERE u.id = $2 \
         AND (SELECT count(*) FROM memberships WHERE account_id = $1) > 1",
    )
    .bind(account)
    .bind(user)
    .fetch_optional(conn)
    .await
}

/// The daily note for `day`, made when missing. A day whose only note is
/// archived answers 409, as the app refuses it (`dailyPageFor` in
/// `store/daily.ts`), and the caller's transaction drops the note made here.
async fn daily_note(
    conn: &mut PgConnection,
    account: Uuid,
    day: NaiveDate,
    changes: &mut Changes,
) -> Result<Uuid, ApiError> {
    let (page, made) = pages::find_or_create_daily(conn, account, day, None, changes).await?;
    if made && pages::archived_note(conn, account, &day.to_string()).await? {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format!("The note for {day} is archived."),
        ));
    }
    Ok(page)
}

/// The one note linked from the one meeting on at `at`, which takes the
/// entry in place of the daily note. Its row is locked, so it can't be
/// archived before the entry is in it.
async fn meeting_note(
    conn: &mut PgConnection,
    account: Uuid,
    at: NaiveDateTime,
    zone: Tz,
) -> Result<Option<Uuid>, sqlx::Error> {
    let Some(refs) = calendar::meeting_refs(conn, account, at, zone).await? else {
        return Ok(None);
    };
    let notes: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages WHERE account_id = $1 AND id = ANY($2) AND kind = 'page' \
         AND NOT template AND archived_at IS NULL AND ciphertext IS NULL \
         ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .bind(note_refs(refs.split(',')))
    .fetch_all(conn)
    .await?;
    Ok(match notes[..] {
        [note] => Some(note),
        _ => None,
    })
}
