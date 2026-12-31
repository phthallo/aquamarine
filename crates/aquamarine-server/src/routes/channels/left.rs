//! "Since you left": what agents did in a channel between a member's last visit and
//! this one, for the lines above the first message that is newer. A visit is known
//! by the reads the app marks: it ends once none came for [`AWAY`].
use chrono::{NaiveDateTime, TimeDelta};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::{Channel, Who, chat_numbers, claims, questions};
use crate::time;

/// After this long without a read the member has left. For as long after they came
/// back every window and device still hears of what came in between.
pub(super) const AWAY: TimeDelta = TimeDelta::minutes(30);
/// The lines of each kind.
const LINES: i64 = 3;

#[derive(FromRow)]
struct Line {
    kind: String,
    agent: String,
    user_id: Uuid,
    /// Whom an outside agent works for.
    member: Option<String>,
    thread: Uuid,
    /// The question, or the task's title.
    text: String,
    /// The message it is about, for a question.
    number: Option<i64>,
    /// Since when finished work waits for this member, on a card.
    waits_since: Option<NaiveDateTime>,
    /// How many there are of its kind.
    of: i64,
}

/// When the member was last here before this visit.
async fn left_at(
    conn: &mut PgConnection,
    channel: Uuid,
    who: &Who,
) -> Result<Option<NaiveDateTime>, sqlx::Error> {
    let left: Option<Option<NaiveDateTime>> = sqlx::query_scalar(
        "SELECT CASE WHEN used_at <= $3 THEN used_at WHEN back_at > $3 THEN left_at END \
         FROM channel_places WHERE channel_id = $1 AND reader_id = $2 AND client = '' \
         AND session = ''",
    )
    .bind(channel)
    .bind(who.user)
    .bind(time::now() - AWAY)
    .fetch_optional(conn)
    .await?;
    Ok(left.flatten())
}

/// The questions asked since `at` that still wait for a member, the longest waiting
/// first. One that the orchestrator has first is none yet.
async fn asked(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    at: NaiveDateTime,
) -> Result<Vec<Line>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT 'asked' AS kind, \
           CASE WHEN m.author_kind = 'agent' THEN m.author_name ELSE m.client END AS agent, \
           m.author_id AS user_id, \
           CASE WHEN m.author_kind = 'client' THEN m.author_name END AS member, COALESCE(m.thread_id, m.id) AS thread, q.question AS text, \
           m.number, NULL::timestamp AS waits_since, count(*) OVER () AS of \
         FROM {} WHERE q.account_id = $1 AND q.changed_at > $3 AND m.channel_id = $2 \
         AND q.kind = 'question' AND q.asked_at > $3 AND {} = 'waiting' AND (q.for_client = '' \
           OR q.asked_at <= $4) \
         ORDER BY q.asked_at, m.number LIMIT {LINES}",
        questions::FROM,
        questions::state()
    ))
    .bind(account)
    .bind(channel.id)
    .bind(at)
    .bind(time::now() - questions::FIRST_FOR)
    .fetch_all(conn)
    .await
}

/// The tasks that agents finished since `at`, then those that they started and still
/// work on, the newest first. Each task counts by its last claim: one that was
/// reopened, or sent back after its check, isn't finished.
async fn worked(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    who: &Who,
    at: NaiveDateTime,
) -> Result<Vec<Line>, sqlx::Error> {
    sqlx::query_as(&format!(
        "WITH last AS (SELECT DISTINCT ON (task_id) {}, created_at FROM task_claims \
             WHERE account_id = $1 AND project_id IS NOT DISTINCT FROM $2 \
             AND (created_at > $3 OR ended_at > $3) ORDER BY task_id, created_at DESC), \
           work AS (SELECT CASE WHEN c.end_reason = 'finished' \
                 AND (t.status = 'done' OR b.state IN ('checking', 'yours')) THEN 'finished' \
               WHEN c.end_reason IS NULL AND c.expires_at > $5 THEN 'started' END AS kind, \
               c.*, COALESCE(c.ended_at, c.created_at) AS happened_at, t.title, \
               CASE WHEN b.state = 'yours' AND b.for_id = $4 THEN b.changed_at END AS waits_since \
             FROM last c JOIN tasks t ON t.id = c.task_id AND t.account_id = $1 \
             LEFT JOIN task_briefs b ON b.task_id = c.task_id AND b.state <> 'ended'), \
           ranked AS (SELECT *, count(*) OVER (PARTITION BY kind) AS of, row_number() OVER \
               (PARTITION BY kind ORDER BY happened_at DESC, task_id) AS nth \
             FROM work WHERE kind IS NOT NULL) \
         SELECT kind, CASE WHEN client = '' THEN holder_name ELSE client END AS agent, \
           holder_id AS user_id, CASE WHEN client <> '' THEN holder_name END AS member, \
           task_id AS thread, title AS text, NULL::bigint AS number, waits_since, of \
         FROM ranked WHERE nth <= {LINES} ORDER BY kind, nth",
        claims::COLUMNS
    ))
    .bind(account)
    .bind(channel.project)
    .bind(at)
    .bind(who.user)
    .bind(time::now())
    .fetch_all(conn)
    .await
}

/// What the lines say, or null when there is nothing to say: when the member left
/// (`at`), the number of the chat's `first` newer message, the `lines` and how many
/// `more` there are.
pub(super) async fn since(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    who: &Who,
    zone: chrono_tz::Tz,
) -> Result<Value, sqlx::Error> {
    let Some(at) = left_at(conn, channel.id, who).await? else {
        return Ok(Value::Null);
    };
    let mut lines = asked(conn, account, channel, at).await?;
    lines.extend(worked(conn, account, channel, who, at).await?);
    if lines.is_empty() {
        return Ok(Value::Null);
    }
    let seen: Option<i64> = sqlx::query_scalar(
        "SELECT number FROM channel_messages WHERE channel_id = $1 AND created_at <= $2 \
         ORDER BY number DESC LIMIT 1",
    )
    .bind(channel.id)
    .bind(at)
    .fetch_optional(&mut *conn)
    .await?;
    let first = chat_numbers(conn, channel.id, seen.unwrap_or(0), ">", "ASC", 1).await?;
    let first = first.first().copied();
    if let [only] = &lines[..]
        && only.of == 1
        && right_under(conn, channel.id, only, first).await?
    {
        return Ok(Value::Null);
    }
    let more: i64 = lines
        .chunk_by(|a, b| a.kind == b.kind)
        .map(|kind| kind[0].of - i64::try_from(kind.len()).unwrap_or(0))
        .sum();
    let lines: Vec<Value> = lines
        .iter()
        .map(|line| {
            json!({
                "kind": line.kind,
                "agent": line.agent,
                "user_id": line.user_id,
                "member": line.member,
                "thread": line.thread,
                "text": line.text,
            })
        })
        .collect();
    Ok(json!({ "at": time::json(at, zone), "first": first, "lines": lines, "more": more }))
}

/// Whether what `line` says stands right under it anyway: the question's message, or
/// the card of the finished work, which is under the last message before it.
async fn right_under(
    conn: &mut PgConnection,
    channel: Uuid,
    line: &Line,
    first: Option<i64>,
) -> Result<bool, sqlx::Error> {
    if line.number.is_some() {
        return Ok(line.number == first);
    }
    let Some(waits_since) = line.waits_since else {
        return Ok(false);
    };
    let Some(first) = first else {
        return Ok(true);
    };
    sqlx::query_scalar(
        "SELECT created_at > $3 FROM channel_messages WHERE channel_id = $1 AND number = $2",
    )
    .bind(channel)
    .bind(first)
    .bind(waits_since)
    .fetch_one(conn)
    .await
}
