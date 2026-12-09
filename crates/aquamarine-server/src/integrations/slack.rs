//! Slack (`Integrations::Slack::Client` and `Sync`): messages the user
//! reacts to with the capture emoji become tasks, a slash command captures
//! text, and finishing a captured task can reply in its thread.
use chrono::{NaiveDate, TimeZone};
use serde_json::Value;
use sqlx::{PgPool, Row};

use super::{Body, Connection, Error, Link, Pushed, request, truncate};
use crate::changes::Changes;
use crate::params;
use crate::routes::captures;
use crate::routes::tasks::{self, Stored, Ws};

const TITLE_LENGTH: usize = 140;
const UNREACHABLE: &str = "Slack could not be reached.";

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
        format!("https://slack.com/api/{method}"),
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
        .unwrap_or_else(|| format!("Slack answered {}", answer.status));
    Err(Error::Provider(error))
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
pub(super) async fn pull(pool: &PgPool, ws: &Ws, connection: &Connection) -> Result<(), Error> {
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
pub(super) async fn push(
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
    let title = task.f.title.clone().unwrap_or_default();
    post(
        connection,
        &channel,
        &format!("Done: {title}"),
        ts.as_deref(),
    )
    .await?;
    Link::touch(&mut conn, link.id, false, None).await?;
    Ok(())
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
pub(super) async fn handle_event(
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
    let text = params::strip(&text).to_string();
    if text.is_empty() {
        return Ok(());
    }
    let permalink = permalink(connection, channel, &ts).await?;
    let notes = match permalink {
        Some(link) => format!("{text}\n\n{link}"),
        None => text.clone(),
    };
    let mut task = Stored::new();
    task.f.title = Some(truncate(&text, TITLE_LENGTH));
    task.f.notes = Some(notes);
    let mut tx = pool.begin().await?;
    let mut changes = Changes::new(ws.account_id);
    changes.skip_sync(&connection.provider);
    let saved = tasks::insert(&mut tx, &mut changes, ws, task, None).await?;
    Link::create(&mut tx, connection, "Task", saved.id, &external_id, true).await?;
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
         AND scheduled_at BETWEEN $2 AND $3 AND status <> 'done' ORDER BY scheduled_at",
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
