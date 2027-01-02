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

use super::ai::runs::{self, Consent, WrittenEntry};
use super::related::note_refs;
use super::{calendar, client_ids, pages, sealed};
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
    Router::new()
        .route("/journal", post(create))
        .route("/journal/check", post(check))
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
    /// What the member agreed to in a workspace whose notes are encrypted.
    consent: Option<Consent>,
}

impl Entry {
    /// `line`: the note that has the entry's line, and the line's stamp.
    fn to_read<'a>(&'a self, line: Option<(Uuid, &'a str)>) -> WrittenEntry<'a> {
        WrittenEntry {
            text: &self.text,
            at: self.written_at,
            line,
            shared: self.shared,
        }
    }

    async fn save(
        &self,
        conn: &mut PgConnection,
        ctx: &Ctx<JournalController>,
        line: Option<(Uuid, &str)>,
        run: Option<Uuid>,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO journal_entries \
             (account_id, user_id, id, page_id, anchor, written_at, created_at, ai_run_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(ctx.account.id)
        .bind(ctx.user.id)
        .bind(self.id)
        .bind(line.map(|(page, _)| page))
        .bind(line.map(|(_, anchor)| anchor))
        .bind(self.written_at)
        .bind(time::now())
        .bind(run)
        .execute(conn)
        .await?;
        Ok(())
    }
}

fn consent(params: &Params) -> Option<Consent> {
    Some(Consent {
        host: params.get("host")?.as_str()?.to_string(),
        terms: params.get("terms")?.as_i64()?,
    })
}

/// Reading spends the member's model key and saves what the AI makes of the
/// entry, so the token must be a full one or the capture box's.
fn may_read(ctx: &Ctx<JournalController>) -> Result<(), ApiError> {
    if ctx.session.full() || ctx.session.capture() {
        return Ok(());
    }
    Err(ApiError::forbidden(
        "Only a full token can have the AI read an entry.",
    ))
}

/// `POST /journal/check`: whether the member's AI would read an entry sent
/// with this `host` and `terms`. The phone asks before it sends the text of an
/// encrypted workspace's entry.
async fn check(
    ctx: Ctx<JournalController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    may_read(&ctx)?;
    let consent = consent(&params).ok_or_else(params::bad_request)?;
    let mut conn = state.pool.acquire().await?;
    let provider = runs::agreed(&mut conn, &ctx.user, &consent).await?;
    Ok(Json(json!({ "reads": provider.is_some() })))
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
        consent: consent(params),
    })
}

/// `id`, which the device picks, makes a repeat add nothing and answer 200.
/// `reading` says that the AI got the text and that the app writes the line, as
/// notes are encrypted.
async fn create(
    ctx: Ctx<JournalController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let entry = entry(&params, time::now(), ctx.zone)?;
    if entry.read {
        may_read(&ctx)?;
    }
    let (repeat, came_of) = match add(&ctx, &state, &entry).await {
        Err(error) if error.deadlock() => pages::once_more(add(&ctx, &state, &entry).await),
        done => done,
    }?;
    let status = if repeat {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((
        status,
        Json(json!({
            "id": entry.id.to_string(),
            "repeat": repeat,
            "written": came_of == CameOf::Written,
            "reading": came_of == CameOf::Reading,
        })),
    ))
}

#[derive(PartialEq)]
enum CameOf {
    Written,
    /// The app took it and writes the line.
    Taken,
    /// The AI reads it, or has. The app writes the line.
    Reading,
}

/// Writes the entry or only has the AI read it, and answers whether it was
/// known already and what came of it. The note, the entry's row and its AI run
/// commit together.
async fn add(
    ctx: &Ctx<JournalController>,
    state: &AppState,
    entry: &Entry,
) -> Result<(bool, CameOf), ApiError> {
    let (account, user) = (ctx.account.id, ctx.user.id);
    let mut tx = state.pool.begin().await?;
    // One at a time for each member, so two can't both be the last allowed.
    client_ids::xact_lock(&mut tx, &lock_name(account, user)).await?;
    // An entry that only the app had has no `written_at`, and doesn't count.
    let (written, reading, recent): (Option<bool>, Option<bool>, i64) = sqlx::query_as(
        "SELECT bool_or(anchor IS NOT NULL) FILTER (WHERE id = $3), \
         bool_or(ai_run_id IS NOT NULL) FILTER (WHERE id = $3), \
         count(*) FILTER (WHERE created_at > $4 AND written_at IS NOT NULL) \
         FROM journal_entries WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .bind(entry.id)
    .bind(time::now() - RATE_WINDOW)
    .fetch_one(&mut *tx)
    .await?;
    match (written, reading) {
        (Some(true), _) => return Ok((true, CameOf::Written)),
        (_, Some(true)) => return Ok((true, CameOf::Reading)),
        (Some(false), _) => return Ok((true, CameOf::Taken)),
        (None, _) => {}
    }
    if recent >= RATE {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many entries. Try again in an hour.",
        ));
    }
    if entry.read
        && let Some(consent) = &entry.consent
        && sealed::current_version(&mut tx, account, "pages")
            .await?
            .is_some()
    {
        let to_read = entry.to_read(None);
        let run = runs::of_sealed_entry(&mut tx, state, ctx, to_read, consent).await?;
        entry.save(&mut tx, ctx, None, Some(run)).await?;
        tx.commit().await?;
        return Ok((false, CameOf::Reading));
    }
    pages::refuse_sealed(&mut tx, account).await?;
    let mut changes = Changes::new(account);
    let (page, anchor) = write(
        &mut tx,
        (account, user),
        ctx.zone,
        &mut changes,
        entry.written_at,
        &entry.text,
    )
    .await?;
    let line = Some((page, anchor.as_str()));
    let run = if entry.read {
        runs::of_entry(&mut tx, state, ctx, entry.to_read(line)).await?
    } else {
        None
    };
    entry.save(&mut tx, ctx, line, run).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((false, CameOf::Written))
}

/// Adds `text`, written at `written_at`, to the note of the meeting that is on
/// or to the daily note, and answers that note and the line's stamp.
pub(super) async fn write(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    zone: Tz,
    changes: &mut Changes,
    written_at: NaiveDateTime,
    text: &str,
) -> Result<(Uuid, String), ApiError> {
    let at = time::wall(written_at, zone);
    let meeting = if at.date() == time::today(zone) {
        meeting_note(conn, account, written_at, zone).await?
    } else {
        None
    };
    let page = match meeting {
        Some(page) => page,
        None => daily_note(conn, account, at.date(), changes).await?,
    };
    let author = author(conn, account, user).await?;
    let mut anchor = String::new();
    pages::change_body(conn, account, changes, page, |body| {
        let line = journal::entry(clock(at), text, body, author.as_deref());
        anchor = journal::anchor(&line).unwrap_or_default().to_string();
        // A repeating meeting has one note, and stamps have no date.
        if meeting.is_some() {
            journal::with_entry(body, &line)
        } else {
            journal::with_entry_by_stamp(body, &line, &at.date().to_string())
        }
    })
    .await?;
    Ok((page, anchor))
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

/// Keeps whether the AI read the entry stamped `anchor` in `page`, which
/// Capture made something from, and how many tasks its checkbox lines became.
/// Once the AI read one of the entries with that stamp, that stays.
pub(crate) async fn captured(
    conn: &mut PgConnection,
    (page, anchor): (Uuid, &str),
    ai_read: bool,
    tasks: usize,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO journal_captures AS c (page_id, anchor, ai_read, tasks) \
         VALUES ($1, $2, $3, $4) ON CONFLICT (page_id, anchor) DO UPDATE \
         SET ai_read = c.ai_read OR excluded.ai_read, tasks = c.tasks + excluded.tasks",
    )
    .bind(page)
    .bind(anchor)
    .bind(ai_read)
    .bind(i32::try_from(tasks).unwrap_or(i32::MAX))
    .execute(conn)
    .await?;
    Ok(())
}

/// The same for tasks that the app made from an entry and says, with
/// `entry_read: false`, that the AI doesn't read.
pub(crate) async fn captured_unread(
    conn: &mut PgConnection,
    params: &Params,
    entry: (Option<Uuid>, Option<&str>),
    tasks: usize,
) -> Result<(), sqlx::Error> {
    match entry {
        (Some(page), Some(anchor)) if params.get("entry_read") == Some(&json!(false)) => {
            captured(conn, (page, anchor), false, tasks).await
        }
        _ => Ok(()),
    }
}

/// After the capture run `run` made a task, or `event`: the AI read the run's
/// entry, and the event links to it.
pub(crate) async fn made_by_run(
    conn: &mut PgConnection,
    account: Uuid,
    run: Uuid,
    event: Option<Uuid>,
) -> Result<(), sqlx::Error> {
    // The note can be deleted since the run began.
    let entry: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT p.id, r.context ->> 'journal_anchor' FROM ai_runs r JOIN pages p \
         ON p.account_id = r.account_id AND p.id::text = r.context ->> 'journal_page_id' \
         WHERE r.id = $1 AND r.account_id = $2 AND r.context ->> 'capture' = 'true' \
         AND r.context ->> 'journal_anchor' IS NOT NULL",
    )
    .bind(run)
    .bind(account)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((page, anchor)) = entry else {
        return Ok(());
    };
    captured(conn, (page, &anchor), true, 0).await?;
    if let Some(event) = event {
        sqlx::query(
            "UPDATE calendar_events SET page_id = $3, source_anchor = $4 \
             WHERE id = $1 AND account_id = $2 AND page_id IS NULL",
        )
        .bind(event)
        .bind(account)
        .bind(page)
        .bind(&anchor)
        .execute(conn)
        .await?;
    }
    Ok(())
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
