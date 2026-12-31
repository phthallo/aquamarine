//! What asks the member by itself, and the one limit for all of it: two cards
//! a day and six in seven days, in the member's time zone and over all their
//! workspaces. [`take`] is the only way to a place. What takes one:
//!
//! - the moments of `aquamarine_core::moments`, which `look.rs` finds, or the
//!   member's device where records are end-to-end encrypted;
//! - questions about the member and about rules (`ai/member_questions.rs`);
//! - the Goal keeper's question and suggestions (`goal_keeper.rs`);
//! - what the nightly looks at notes propose (`ai/line_changes.rs`);
//! - the offers of Auto, of a tool and of new instructions (`ai/auto_offer.rs`,
//!   `ai/tool_offer.rs`, `ai/self_tuning.rs`);
//! - the questions that an extension offers by itself, which the app asks for.
//!
//! Questions about work that the member started, and messages that wait for a
//! reply, take none.
//!
//! `GET /asks` answers which kinds are paused and, where the device looks,
//! which cards wait. `POST /asks` takes places for a device, `POST
//! /asks/:id/answer` and `/dismiss` decide on a card, `DELETE
//! /asks/:id/decision` takes that back, and `DELETE /asks/pauses/:kind` ends a
//! pause.
pub(crate) mod look;

use std::collections::HashMap;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection};
use uuid::Uuid;

use super::ai::{asks_words, member_questions};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, preferences, time};

const PER_DAY: usize = 2;
const PER_WEEK: usize = 6;
const PAUSE_DAYS: i64 = 7;
const LONGEST_PAUSE_DAYS: i64 = 56;
/// The moments that a device may ask for at once.
const SENT: usize = 50;
/// The days that a card of an encrypted workspace waits. Its own last day
/// would tell the server the date it is about.
const SEALED_DAYS: i64 = 14;

/// The kinds with a switch and a pause of their own.
pub(crate) const KINDS: [&str; 3] = ["dates", "people", "periods"];
pub(crate) const YOU: &str = "you";
pub(crate) const OTHER: &str = "other";

pub struct AsksController;

impl Controller for AsksController {
    const PATH: &'static str = "asks";
    // The cards are the member's own, as in `needs`.
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/asks", get(index).post(claim))
        .route("/asks/{id}/answer", post(answer))
        .route("/asks/{id}/dismiss", post(dismiss))
        .route("/asks/{id}/decision", delete(undo))
        .route("/asks/pauses/{kind}", delete(resume))
}

/// Something that wants to ask.
#[derive(Default)]
pub(crate) struct Ask<'a> {
    pub(crate) kind: &'a str,
    pub(crate) key: &'a str,
    /// Not asked once the one with this key was decided on.
    pub(crate) after: Option<&'a str>,
    pub(crate) card: Option<&'a Value>,
    pub(crate) until: Option<NaiveDate>,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Taken {
    Yes(Uuid),
    /// It was asked before.
    Before,
    /// No place is left today or this week.
    Full,
}

impl Taken {
    pub(crate) fn yes(&self) -> bool {
        matches!(self, Self::Yes(_))
    }
}

/// Whether the member has a place left for an ask of `kind`. For who asks a
/// model first; the place itself is [`take`]n once there is something to ask.
pub(crate) async fn room(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    kind: &str,
    zone: Tz,
    now: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    // A date can't wait, so what comes before the day's look for dates, such as
    // a nightly look at notes, leaves a place for one.
    let looked: Option<NaiveDate> = sqlx::query_scalar(
        "SELECT asks_checked_on FROM memberships WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?
    .flatten();
    let early = looked.is_none_or(|day| day < time::date_in(now, zone));
    let leaves = usize::from(early && !KINDS.contains(&kind));
    let asked: Vec<NaiveDateTime> =
        sqlx::query_scalar("SELECT created_at FROM asks WHERE user_id = $1 AND created_at > $2")
            .bind(user)
            .bind(now - TimeDelta::days(8))
            .fetch_all(conn)
            .await?;
    Ok(fits(&asked, leaves, zone, now))
}

/// Whether there is a place besides those it `leaves`.
fn fits(asked: &[NaiveDateTime], leaves: usize, zone: Tz, now: NaiveDateTime) -> bool {
    let today = time::date_in(now, zone);
    let since = |day: NaiveDate| {
        let later = |at: &&NaiveDateTime| time::date_in(**at, zone) >= day;
        asked.iter().filter(later).count()
    };
    since(today) + leaves < PER_DAY && since(today - TimeDelta::days(6)) + leaves < PER_WEEK
}

/// Takes a place for `ask`, once for each member and key: two devices, or a
/// job that runs twice, get one between them.
pub(crate) async fn take(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    zone: Tz,
    now: NaiveDateTime,
    ask: Ask<'_>,
) -> Result<Taken, sqlx::Error> {
    let mut tx = conn.begin().await?;
    // The limit is for all workspaces of the member, so all wait for this.
    sqlx::query("SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    let known: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT key, outcome FROM asks WHERE account_id = $1 AND user_id = $2 AND key = ANY($3)",
    )
    .bind(account)
    .bind(user)
    .bind([Some(ask.key), ask.after])
    .fetch_all(&mut *tx)
    .await?;
    let before = known.iter().any(|(key, outcome)| {
        key == ask.key || matches!(outcome.as_deref(), Some("answered" | "dismissed"))
    });
    if before {
        return Ok(Taken::Before);
    }
    if !room(&mut tx, (account, user), ask.kind, zone, now).await? {
        return Ok(Taken::Full);
    }
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO asks (id, account_id, user_id, kind, key, card, until, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(id)
    .bind(account)
    .bind(user)
    .bind(ask.kind)
    .bind(ask.key)
    .bind(ask.card)
    .bind(ask.until)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Taken::Yes(id))
}

/// Takes a place for a card that is kept elsewhere, by a `key` of its own. In
/// the member's zone, which who asks may not know.
pub(crate) async fn take_other(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    key: &str,
) -> Result<bool, sqlx::Error> {
    let zone = time::zone_of(&preferences::of_member(conn, account, user).await?);
    let ask = Ask {
        kind: OTHER,
        key,
        ..Ask::default()
    };
    let taken = take(conn, (account, user), zone, time::now(), ask).await?;
    Ok(taken != Taken::Full)
}

/// Whether [`take_other`] would find a place now.
pub(crate) async fn room_for_other(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<bool, sqlx::Error> {
    let zone = time::zone_of(&preferences::of_member(conn, account, user).await?);
    room(conn, (account, user), OTHER, zone, time::now()).await
}

/// Gives a place back that something took and then had no use for.
pub(crate) async fn give_back(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    key: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM asks WHERE account_id = $1 AND user_id = $2 AND key = $3")
        .bind(account)
        .bind(user)
        .bind(key)
        .execute(conn)
        .await?;
    Ok(())
}

/// The end of the pause that dismissals in a row brought: a week after the
/// second, and twice as long after each further pair. `decided`: when each
/// card of the kind was decided on, and whether it was dismissed.
pub(crate) fn pause_end(mut decided: Vec<(NaiveDateTime, bool)>) -> Option<NaiveDateTime> {
    decided.sort_unstable_by_key(|(at, _)| std::cmp::Reverse(*at));
    let row: Vec<NaiveDateTime> = decided
        .into_iter()
        .take_while(|(_, dismissed)| *dismissed)
        .map(|(at, _)| at)
        .collect();
    let pairs = row.len() / 2;
    // The dismissal that made the latest pair: the newest, or the one before
    // it while the next pair has only one.
    let last = row.get(row.len() % 2).filter(|_| pairs > 0)?;
    let doubled = u32::try_from(pairs - 1).unwrap_or(u32::MAX).min(3);
    let days = (PAUSE_DAYS << doubled).min(LONGEST_PAUSE_DAYS);
    Some(*last + TimeDelta::days(days))
}

/// The kinds that are paused at `now`, each until when. Over on the day that
/// "Paused until" names, as the one look of that day comes in the morning.
pub(crate) async fn pauses(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    zone: Tz,
    now: NaiveDateTime,
) -> Result<HashMap<String, NaiveDateTime>, sqlx::Error> {
    let rows: Vec<(String, NaiveDateTime, bool)> = sqlx::query_as(
        "SELECT kind, decided_at, outcome = 'dismissed' FROM asks \
         WHERE account_id = $1 AND user_id = $2 AND NOT forgiven AND kind = ANY($3) \
           AND outcome IN ('answered', 'dismissed') AND decided_at IS NOT NULL",
    )
    .bind(account)
    .bind(user)
    .bind(KINDS)
    .fetch_all(&mut *conn)
    .await?;
    let mut by: HashMap<String, Vec<(NaiveDateTime, bool)>> = HashMap::new();
    for (kind, at, dismissed) in rows {
        by.entry(kind).or_default().push((at, dismissed));
    }
    let mut paused: HashMap<String, NaiveDateTime> = by
        .into_iter()
        .filter_map(|(kind, decided)| Some((kind, pause_end(decided)?)))
        .collect();
    if let Some(until) = member_questions::paused_until(conn, user).await? {
        paused.insert(YOU.into(), until);
    }
    let today = time::date_in(now, zone);
    paused.retain(|_, until| time::date_in(*until, zone) > today);
    Ok(paused)
}

/// Whether the switch of `kind` is on.
pub(crate) fn on(preferences: &Value, kind: &str) -> bool {
    preferences::get(preferences, &format!("asks_{kind}")) != json!(false)
}

/// Whether the device looks for moments, as the server can't read all that it
/// needs: once anything of the workspace is end-to-end encrypted.
pub(crate) async fn sealed(conn: &mut PgConnection, account: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM extension_installs i, jsonb_each(COALESCE(i.encrypted_collections, '{}')) c \
         WHERE i.account_id = $1 AND c.value <> 'null'::jsonb)",
    )
    .bind(account)
    .fetch_one(conn)
    .await
}

/// The cards that the server drew and that wait, by `asks` row `k`. The
/// statement binds the account and the member as `$1` and `$2`.
pub(crate) fn waiting_sql(today: NaiveDate) -> String {
    format!(
        "k.account_id = $1 AND k.user_id = $2 AND k.card IS NOT NULL AND k.outcome IS NULL \
         AND k.until >= '{today}'::date AND NOT EXISTS (SELECT 1 FROM memberships m \
           WHERE m.account_id = $1 AND m.user_id = $2 \
           AND m.preferences ->> ('asks_' || k.kind) = 'false')"
    )
}

/// Once a collection of the workspace is end-to-end encrypted, the server
/// keeps no words of the cards. The device draws those that still wait.
pub(crate) async fn forget_text(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE asks SET card = NULL WHERE account_id = $1 AND card IS NOT NULL")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    sqlx::query("UPDATE ai_runs SET reply = NULL WHERE account_id = $1 AND context ? $2")
        .bind(account)
        .bind(asks_words::CONTEXT)
        .execute(conn)
        .await?;
    Ok(())
}

/// Forgets what a member who leaves was asked.
pub(crate) async fn forget_member(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM asks WHERE account_id = $1 AND user_id = $2")
        .bind(account)
        .bind(user)
        .execute(conn)
        .await?;
    Ok(())
}

/// The cards that wait and that the device draws.
async fn open(
    conn: &mut PgConnection,
    ctx: &Ctx<AsksController>,
) -> Result<Vec<Value>, sqlx::Error> {
    let rows: Vec<(Uuid, String, String, NaiveDateTime)> = sqlx::query_as(
        "SELECT id, kind, key, created_at FROM asks WHERE account_id = $1 AND user_id = $2 \
         AND card IS NULL AND outcome IS NULL AND kind = ANY($3) AND created_at > $4 \
         ORDER BY created_at, id",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(KINDS)
    .bind(time::now() - TimeDelta::days(SEALED_DAYS))
    .fetch_all(conn)
    .await?;
    let shown = rows
        .into_iter()
        .filter(|(_, kind, ..)| on(&ctx.account.preferences, kind));
    Ok(shown
        .map(|(id, kind, key, at)| {
            json!({ "id": id.to_string(), "kind": kind, "key": key, "at": time::json(at, ctx.zone) })
        })
        .collect())
}

async fn index(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let paused = pauses(
        &mut conn,
        ctx.account.id,
        ctx.user.id,
        ctx.zone,
        time::now(),
    )
    .await?;
    let paused: HashMap<String, String> = paused
        .into_iter()
        .map(|(kind, until)| (kind, time::date_in(until, ctx.zone).to_string()))
        .collect();
    let device = sealed(&mut conn, ctx.account.id).await?;
    let open = if device {
        open(&mut conn, &ctx).await?
    } else {
        Vec::new()
    };
    Ok(Json(
        json!({ "paused": paused, "device": device, "open": open }),
    ))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    moments: Vec<Asked>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Asked {
    kind: String,
    key: String,
    after: Option<String>,
}

/// Whether `key` has only what a key may have: a word, ids, numbers and dates.
fn is_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 200
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b":-_".contains(&b))
}

/// Takes places for what a device found, in the order sent, while there are
/// some. Moments only where the device looks. A question that an extension
/// offers (`other`) is one that the app shows once it has a place; `taken` has
/// the keys that have one.
async fn claim(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let sent: Sent = params.parse()?;
    let fits = |a: &Asked| {
        is_key(&a.key)
            && a.after.as_deref().is_none_or(is_key)
            && match a.kind.as_str() {
                OTHER => a.key.starts_with("offer:"),
                kind => KINDS.contains(&kind),
            }
    };
    if sent.moments.len() > SENT || !sent.moments.iter().all(fits) {
        return Err(params::invalid(&["Moments are not valid".into()]));
    }
    let now = time::now();
    let (account, user) = (ctx.account.id, ctx.user.id);
    let mut conn = state.pool.acquire().await?;
    let paused = pauses(&mut conn, account, user, ctx.zone, now).await?;
    let device = sealed(&mut conn, account).await?;
    let asleep = preferences::get(&ctx.account.preferences, "background_paused") == json!(true);
    let mut taken = Vec::new();
    let mut new = false;
    for asked in &sent.moments {
        let moment = asked.kind != OTHER;
        let quiet = !device
            || asleep
            || paused.contains_key(&asked.kind)
            || !on(&ctx.account.preferences, &asked.kind);
        if moment && quiet {
            continue;
        }
        let ask = Ask {
            kind: &asked.kind,
            key: &asked.key,
            after: asked.after.as_deref(),
            ..Ask::default()
        };
        match take(&mut conn, (account, user), ctx.zone, now, ask).await? {
            Taken::Yes(_) => {
                new = true;
                taken.push(&asked.key);
            }
            Taken::Before => taken.push(&asked.key),
            Taken::Full => {}
        }
    }
    if new {
        member_questions::tell(&mut conn, account, user).await?;
    }
    let open = if device {
        open(&mut conn, &ctx).await?
    } else {
        Vec::new()
    };
    Ok(Json(json!({ "taken": taken, "open": open })))
}

async fn answer(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    decide(&ctx, &state, &id, "answered").await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Answers `paused`: until when the card's kind is, if this made a pause.
async fn dismiss(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let kind = decide(&ctx, &state, &id, "dismissed").await?;
    let mut conn = state.pool.acquire().await?;
    let paused = pauses(
        &mut conn,
        ctx.account.id,
        ctx.user.id,
        ctx.zone,
        time::now(),
    )
    .await?;
    let until = paused.get(&kind).map(|at| time::date_in(*at, ctx.zone));
    Ok(Json(json!({ "paused": until })))
}

/// Marks a card before its answer makes anything, so that a second device
/// makes nothing. Answers the card's kind.
async fn decide(
    ctx: &Ctx<AsksController>,
    state: &AppState,
    id: &str,
    outcome: &str,
) -> Result<String, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    let kind: Option<String> = sqlx::query_scalar(
        "UPDATE asks SET outcome = $4, decided_at = $5 \
         WHERE id = $1 AND account_id = $2 AND user_id = $3 AND kind = ANY($6) AND outcome IS NULL \
         RETURNING kind",
    )
    .bind(id)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(outcome)
    .bind(time::now())
    .bind(KINDS)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(kind) = kind else {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "This question was already answered or dismissed.",
        ));
    };
    member_questions::tell(&mut tx, ctx.account.id, ctx.user.id).await?;
    tx.commit().await?;
    Ok(kind)
}

/// The card waits again. It takes no second place.
async fn undo(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "UPDATE asks SET outcome = NULL, decided_at = NULL \
         WHERE id = $1 AND account_id = $2 AND user_id = $3 AND outcome <> 'withdrawn'",
    )
    .bind(id)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .execute(&mut *tx)
    .await?;
    member_questions::tell(&mut tx, ctx.account.id, ctx.user.id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Ends the pause of a kind, as its switch is turned on again.
async fn resume(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
    Path(kind): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut conn = state.pool.acquire().await?;
    if kind == YOU {
        member_questions::forgive(&mut conn, ctx.user.id).await?;
    }
    sqlx::query(
        "UPDATE asks SET forgiven = true \
         WHERE account_id = $1 AND user_id = $2 AND kind = $3 AND outcome = 'dismissed'",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(&kind)
    .execute(&mut *conn)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(day: &str, hour: u32) -> NaiveDateTime {
        let day: NaiveDate = day.parse().unwrap();
        day.and_hms_opt(hour, 0, 0).unwrap()
    }

    #[test]
    fn two_a_day_and_six_a_week_in_the_members_zone() {
        let zone = Tz::Pacific__Auckland;
        // 1 January there from 11:00 UTC on 31 December, in summer time.
        let two = [at("2026-12-31", 12), at("2026-12-31", 20)];
        assert!(!fits(&two, 0, zone, at("2027-01-01", 10)));
        assert!(fits(&two, 0, zone, at("2027-01-01", 11)));
        let days = ["2027-01-01", "2027-01-02", "2027-01-03"];
        let six: Vec<_> = days
            .iter()
            .flat_map(|day| [at(day, 1), at(day, 2)])
            .collect();
        assert!(!fits(&six, 0, zone, at("2027-01-05", 1)));
        assert!(!fits(&six, 0, zone, at("2027-01-07", 1)));
        assert!(fits(&six, 0, zone, at("2027-01-08", 1)));
    }

    #[test]
    fn what_comes_first_leaves_a_place_for_a_date() {
        let one = [at("2027-01-01", 1)];
        assert!(fits(&one, 0, Tz::UTC, at("2027-01-01", 2)));
        assert!(!fits(&one, 1, Tz::UTC, at("2027-01-01", 2)));
    }

    #[test]
    fn a_key_has_no_words_of_a_record() {
        assert!(is_key("birthday:0b5e1c1e-0000-4000-8000-000000000000:2027"));
        assert!(!is_key("birthday:Maya Torres:2027"));
        assert!(!is_key(""));
    }
}
