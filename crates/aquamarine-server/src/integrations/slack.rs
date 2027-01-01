//! Slack (`Integrations::Slack::Client` and `Sync`): messages the user
//! reacts to with the capture emoji become tasks, a slash command captures
//! text, and finishing a captured task can reply in its thread.
use axum::http::HeaderMap;
use chrono::{NaiveDate, TimeZone};
use serde_json::Value;
use sqlx::{PgPool, Row};

use super::{
    Body, BoxFut, Connection, Error, Link, OAuth, Provider, Pushed, Revoke, api, header_text,
    hmac_sha256, mark_outside, payload_text, request, truncate,
};
use crate::changes::Changes;
use crate::routes::captures;
use crate::routes::connections::credentials;
use crate::routes::tasks::{self, Stored, Ws};
use crate::{auth, params, time};

const TITLE_LENGTH: usize = 140;
const UNREACHABLE: &str = "Slack could not be reached.";
/// Starts the message of an answer that names no error of Slack's.
const ANSWERED: &str = "Slack answered";

/// Which token a Web API call uses.
enum Token {
    Bot,
    User,
}

/// One Web API call; an answer without `ok` is slack-ruby-client's
/// `SlackError`, whose message is Slack's error code.
async fn call(
    connection: &Connection,
    token: Token,
    method: &str,
    form: Vec<(&str, String)>,
) -> Result<Value, Error> {
    let token = match token {
        Token::Bot => connection.access(),
        Token::User => connection
            .secondary_token
            .clone()
            .filter(|t| !params::blank(t))
            .unwrap_or_else(|| connection.access()),
    };
    let form = form.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
    let answer = request(
        "POST",
        format!(
            "{}/{method}",
            api("AQUAMARINE_SLACK_API_URL", "https://slack.com/api")
        ),
        Some(token),
        Body::Form(form),
        UNREACHABLE,
    )
    .await?;
    if answer.body.get("ok") == Some(&Value::Bool(true)) {
        return Ok(answer.body);
    }
    let error = answer
        .body
        .get("error")
        .filter(|v| !v.is_null())
        .map(params::to_s)
        .unwrap_or_else(|| format!("{ANSWERED} {}", answer.status));
    // With this status, Slack did nothing.
    Err(match answer.wait.filter(|_| answer.status == 429) {
        Some(wait) => Error::Wait(error, wait),
        None => Error::Provider(error),
    })
}

/// Whether Slack refused a call without doing anything: not when its answer
/// was lost, nor with the two errors that Slack documents as possibly partly
/// done.
fn refused(message: &str) -> bool {
    message != UNREACHABLE
        && !message.starts_with(ANSWERED)
        && !["internal_error", "fatal_error"].contains(&message)
}

/// `Client#reactions(limit: 100)`: items the user reacted to, newest
/// first, following the pages until there are enough.
async fn reactions(connection: &Connection, limit: usize) -> Result<Vec<Value>, Error> {
    let mut items: Vec<Value> = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut form = vec![
            ("limit", limit.min(100).to_string()),
            ("full", "true".into()),
        ];
        if let Some(cursor) = &cursor {
            form.push(("cursor", cursor.clone()));
        }
        let page = call(connection, Token::User, "reactions.list", form).await?;
        if let Some(found) = page.get("items").and_then(Value::as_array) {
            items.extend(found.iter().cloned());
        }
        if items.len() >= limit {
            break;
        }
        cursor = page
            .get("response_metadata")
            .and_then(|m| m.get("next_cursor"))
            .and_then(Value::as_str)
            .filter(|c| !c.is_empty())
            .map(str::to_string);
        if cursor.is_none() {
            break;
        }
    }
    items.truncate(limit);
    Ok(items)
}

/// `Client#message`.
async fn message(connection: &Connection, channel: &str, ts: &str) -> Result<Option<Value>, Error> {
    let history = call(
        connection,
        Token::Bot,
        "conversations.history",
        vec![
            ("channel", channel.into()),
            ("latest", ts.into()),
            ("oldest", ts.into()),
            ("inclusive", "true".into()),
            ("limit", "1".into()),
        ],
    )
    .await?;
    Ok(history
        .get("messages")
        .and_then(Value::as_array)
        .and_then(|m| m.first())
        .cloned())
}

/// `Client#permalink`: `None` when Slack refuses.
async fn permalink(
    connection: &Connection,
    channel: &str,
    ts: &str,
) -> Result<Option<String>, Error> {
    let answer = call(
        connection,
        Token::Bot,
        "chat.getPermalink",
        vec![("channel", channel.into()), ("message_ts", ts.into())],
    )
    .await;
    match answer {
        Ok(body) => Ok(body
            .get("permalink")
            .filter(|v| !v.is_null())
            .map(params::to_s)),
        // A refusal is rescued; a transport error is not.
        Err(Error::Provider(message)) if message != UNREACHABLE => Ok(None),
        Err(Error::Wait(..)) => Ok(None),
        Err(error) => Err(error),
    }
}

/// `Client#post`.
async fn post(
    connection: &Connection,
    channel: &str,
    text: &str,
    thread_ts: Option<&str>,
) -> Result<(), Error> {
    let mut form = vec![("channel", channel.to_string()), ("text", text.to_string())];
    if let Some(ts) = thread_ts {
        form.push(("thread_ts", ts.to_string()));
    }
    call(connection, Token::Bot, "chat.postMessage", form).await?;
    Ok(())
}

/// The capture emoji without colons.
fn emoji(connection: &Connection) -> String {
    let value = connection.setting("emoji");
    let text = if value.is_null() {
        String::new()
    } else {
        params::to_s(&value)
    };
    text.replace(':', "")
}

/// `Sync#pull`: each message the user marked with the capture emoji
/// becomes a task.
async fn pull(pool: &PgPool, ws: &Ws, connection: &Connection) -> Result<(), Error> {
    let emoji = emoji(connection);
    for item in reactions(connection, 100).await? {
        if item.get("type").and_then(Value::as_str) != Some("message") {
            continue;
        }
        let Some(message) = item.get("message") else {
            continue;
        };
        let marked = message
            .get("reactions")
            .and_then(Value::as_array)
            .is_some_and(|r| {
                r.iter()
                    .any(|r| r.get("name").and_then(Value::as_str) == Some(emoji.as_str()))
            });
        if !marked {
            continue;
        }
        let channel = item
            .get("channel")
            .filter(|v| !v.is_null())
            .map(params::to_s)
            .unwrap_or_default();
        capture_message(pool, ws, connection, &channel, message).await?;
    }
    let cursor = connection.sync_cursor.clone();
    connection.mark_synced(pool, cursor.as_deref()).await?;
    Ok(())
}

/// `Sync#push`: finishing a captured task replies in its thread when
/// `reply_on_done` is on.
async fn push(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    pushed: &Pushed,
) -> Result<(), Error> {
    if pushed.record_type != "Task" || pushed.action != "updated" || !pushed.status_changed {
        return Ok(());
    }
    let mut conn = pool.acquire().await?;
    let Ok(task) = tasks::find(&mut conn, ws, &pushed.record_id.to_string()).await else {
        return Ok(());
    };
    if !task.done() || !params::boolean(&connection.setting("reply_on_done")).unwrap_or(false) {
        return Ok(());
    }
    let Some(link) = Link::for_record(&mut conn, connection.id, "Task", task.id).await? else {
        return Ok(());
    };
    let (channel, ts) = match link.external_id.split_once(':') {
        Some((channel, ts)) => (channel.to_string(), Some(ts.to_string())),
        None => (link.external_id.clone(), None),
    };
    // Slack posts a repeated message again, so the change is kept before the
    // reply goes: when the answer is lost, a retry doesn't send it twice, also
    // when the task was done again in between.
    let change = pushed.change_id.to_string();
    let before: Option<Option<String>> = sqlx::query_scalar(
        "UPDATE sync_links l SET external_version = $2, pushed_at = $3, updated_at = $3 \
         FROM (SELECT id, external_version FROM sync_links WHERE id = $1 FOR UPDATE) before \
         WHERE l.id = before.id \
         AND (before.external_version IS NULL OR before.external_version < $2) \
         RETURNING before.external_version",
    )
    .bind(link.id)
    .bind(&change)
    .bind(time::now())
    .fetch_optional(&mut *conn)
    .await?;
    let Some(before) = before else {
        return Ok(());
    };
    let title = task.f.title.clone().unwrap_or_default();
    let sent = post(
        connection,
        &channel,
        &format!("Done: {title}"),
        ts.as_deref(),
    )
    .await;
    let refused = match &sent {
        Err(Error::Provider(message)) => refused(message),
        Err(Error::Wait(..)) => true,
        _ => false,
    };
    if refused {
        // Unless a later change was kept meanwhile.
        sqlx::query(
            "UPDATE sync_links SET external_version = $2 WHERE id = $1 AND external_version = $3",
        )
        .bind(link.id)
        .bind(&before)
        .bind(&change)
        .execute(&mut *conn)
        .await?;
    }
    sent
}

/// Everyone in the Slack team sends events here; only the person who
/// connected this workspace captures into it.
fn from_connector(settings: &Value, payload: &Value) -> bool {
    let actor = payload
        .pointer("/command/user_id")
        .or_else(|| payload.pointer("/event/user"))
        .and_then(Value::as_str)
        .filter(|a| !a.is_empty());
    actor.is_some() && actor == settings.get("user_id").and_then(Value::as_str)
}

/// `Sync#handle_event`: a slash command or a reaction from the Events API.
async fn handle_event(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    payload: &Value,
) -> Result<(), Error> {
    if !from_connector(&connection.settings, payload) {
        return Ok(());
    }
    match payload.get("type").and_then(Value::as_str) {
        Some("slash_command") => {
            let text = payload
                .get("command")
                .and_then(|c| c.get("text"))
                .filter(|v| !v.is_null())
                .map(params::to_s)
                .unwrap_or_default();
            if params::blank(&text) {
                return Ok(());
            }
            captures::run(pool, ws, &text, "api", &connection.provider).await?;
            Ok(())
        }
        Some("event_callback") => {
            let event = payload.get("event").cloned().unwrap_or(Value::Null);
            let item = event.get("item").cloned().unwrap_or(Value::Null);
            let field = |value: &Value, key: &str| {
                value.get(key).filter(|v| !v.is_null()).map(params::to_s)
            };
            let wanted = field(&event, "type").as_deref() == Some("reaction_added")
                && field(&event, "reaction") == Some(emoji(connection))
                && field(&item, "type").as_deref() == Some("message");
            if !wanted {
                return Ok(());
            }
            let channel = field(&item, "channel").unwrap_or_default();
            let ts = field(&item, "ts").unwrap_or_default();
            if let Some(found) = message(connection, &channel, &ts).await? {
                capture_message(pool, ws, connection, &channel, &found).await?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

/// `Sync#capture_message`: one task per message, linked so it is captured
/// once.
async fn capture_message(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    channel: &str,
    message: &Value,
) -> Result<(), Error> {
    let Some(ts) = message
        .get("ts")
        .filter(|v| !v.is_null() && **v != Value::Bool(false))
        .map(params::to_s)
    else {
        return Ok(());
    };
    let external_id = format!("{channel}:{ts}");
    let mut conn = pool.acquire().await?;
    if Link::by_external(&mut conn, connection.id, &external_id)
        .await?
        .is_some()
    {
        return Ok(());
    }
    drop(conn);
    let text = message
        .get("text")
        .filter(|v| !v.is_null())
        .map(params::to_s)
        .unwrap_or_default();
    let text = params::strip(&aquamarine_core::untrusted::clean(&text)).to_string();
    if text.is_empty() {
        return Ok(());
    }
    let permalink = permalink(connection, channel, &ts).await?;
    let notes = match permalink {
        Some(link) => format!("{text}\n\n{link}"),
        None => text.clone(),
    };
    save_capture(pool, ws, connection, &external_id, &text, notes).await
}

pub(super) async fn save_capture(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    external_id: &str,
    text: &str,
    notes: String,
) -> Result<(), Error> {
    let mut task = Stored::new();
    task.f.title = Some(truncate(text, TITLE_LENGTH));
    task.f.notes = Some(notes);
    let mut tx = pool.begin().await?;
    let mut changes = Changes::new(ws.account_id);
    changes.skip_sync(&connection.provider);
    let saved = tasks::insert(&mut tx, &mut changes, ws, task, None).await?;
    Link::create(&mut tx, connection, "Task", saved.id, external_id, true).await?;
    mark_outside(&mut tx, connection, "Task", saved.id).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(())
}

/// `Sync#post_daily_plan`: the day's open scheduled root tasks, by time,
/// to the plan channel.
pub(super) async fn post_daily_plan(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    date: NaiveDate,
) -> Result<(), Error> {
    let channel_value = connection.setting("plan_channel");
    let channel = if channel_value.is_null() {
        String::new()
    } else {
        params::to_s(&channel_value)
    };
    if params::blank(&channel) {
        return Ok(());
    }
    let (from, to) = tasks::day_range(date, ws.zone);
    let rows = sqlx::query(
        "SELECT title, scheduled_at FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
         AND scheduled_at BETWEEN $2 AND $3 AND status NOT IN ('done', 'wont_do') \
         ORDER BY scheduled_at",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await?;
    let mut lines = Vec::with_capacity(rows.len());
    for row in rows {
        let title: Option<String> = row.try_get("title")?;
        let at: chrono::NaiveDateTime = row.try_get("scheduled_at")?;
        let local = ws.zone.from_utc_datetime(&at);
        lines.push(format!(
            "• {} {}",
            local.format("%H:%M"),
            title.unwrap_or_default()
        ));
    }
    if lines.is_empty() {
        return Ok(());
    }
    let text = format!(
        "Plan for {}:\n{}",
        date.format("%A %-d %B"),
        lines.join("\n")
    );
    post(connection, &channel, &text, None).await
}

/// Ruby's `String#to_i`: leading blanks, a sign and digits; anything
/// else reads as 0.
fn ruby_to_i(text: &str) -> i128 {
    let text = text.trim_start();
    let (negative, digits) = match text.as_bytes().first() {
        Some(b'-') => (true, &text[1..]),
        Some(b'+') => (false, &text[1..]),
        _ => (false, text),
    };
    let value = digits
        .bytes()
        .take_while(u8::is_ascii_digit)
        .fold(0i128, |n, d| {
            n.saturating_mul(10).saturating_add(i128::from(d - b'0'))
        });
    if negative { -value } else { value }
}

/// `SlackEventsController#verify_signature`: the signing secret's
/// HMAC-SHA256 of `v0:<timestamp>:<body>`, sent within five minutes.
fn signed(headers: &HeaderMap, body: &[u8]) -> bool {
    let Some(secret) = credentials(KEY).and_then(|c| c.signing_secret) else {
        return false;
    };
    let timestamp = String::from_utf8_lossy(header_text(headers, "x-slack-request-timestamp"));
    if params::blank(&timestamp)
        || (i128::from(chrono::Utc::now().timestamp()) - ruby_to_i(&timestamp)).abs() > 300
    {
        return false;
    }
    let digest = hmac_sha256(&secret, &[b"v0:", timestamp.as_bytes(), b":", body]);
    let expected = format!("v0={}", auth::hex(&digest));
    auth::constant_time_eq(
        expected.as_bytes(),
        header_text(headers, "x-slack-signature"),
    )
}

pub(super) const KEY: &str = "slack";

const OAUTH: OAuth = OAuth {
    authorize: "https://slack.com/oauth/v2/authorize",
    token: "https://slack.com/api/oauth.v2.access",
    revoke: Revoke::Bearer("https://slack.com/api/auth.revoke"),
    authorize_params: &[
        (
            "scope",
            "chat:write,chat:write.public,commands,reactions:read,channels:history,channels:read,im:history",
        ),
        ("user_scope", "reactions:read"),
    ],
    redirect: true,
    pkce: false,
    grant_type: false,
    ok_field: true,
    team: true,
    label: "Slack",
};

pub(crate) struct Slack;

impl Provider for Slack {
    fn key(&self) -> &'static str {
        KEY
    }

    fn oauth(&self) -> &'static OAuth {
        &OAUTH
    }

    fn verify<'a>(
        &'a self,
        _pool: &'a PgPool,
        headers: &'a HeaderMap,
        body: &'a [u8],
    ) -> BoxFut<'a, Result<bool, sqlx::Error>> {
        Box::pin(async move { Ok(signed(headers, body)) })
    }

    fn pull<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
    ) -> BoxFut<'a, Result<(), Error>> {
        Box::pin(async move { pull(pool, ws, &connection).await })
    }

    fn push<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
        pushed: &'a Pushed,
    ) -> BoxFut<'a, Result<(), Error>> {
        Box::pin(async move { push(pool, ws, &connection, pushed).await })
    }

    fn recipients<'a>(
        &'a self,
        pool: &'a PgPool,
        payload: &'a Value,
    ) -> BoxFut<'a, Result<Vec<Connection>, sqlx::Error>> {
        Box::pin(async move {
            let team = payload_text(payload.get("team_id"))
                .or_else(|| payload_text(payload.get("command").and_then(|c| c.get("team_id"))));
            Connection::all(
                pool,
                "provider = 'slack' AND external_account_id = $1",
                &[team],
            )
            .await
        })
    }

    fn handle_event<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
        payload: &'a Value,
    ) -> BoxFut<'a, Result<(), Error>> {
        Box::pin(async move { handle_event(pool, ws, &connection, payload).await })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::from_connector;

    #[test]
    fn only_the_connecting_user_captures() {
        let settings = json!({ "user_id": "U1" });
        let command =
            |user: &str| json!({ "type": "slash_command", "command": { "user_id": user } });
        let reaction = |user: &str| json!({ "type": "event_callback", "event": { "user": user } });
        assert!(from_connector(&settings, &command("U1")));
        assert!(from_connector(&settings, &reaction("U1")));
        assert!(!from_connector(&settings, &command("U2")));
        assert!(!from_connector(&settings, &reaction("U2")));
        assert!(!from_connector(
            &settings,
            &json!({ "type": "event_callback", "event": {} })
        ));
        assert!(!from_connector(&json!({}), &command("")));
    }
}
