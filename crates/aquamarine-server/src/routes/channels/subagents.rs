//! Messages to one subagent of an outside agent. Such a message is an ordinary
//! one to the session that runs the subagent, which is asked to pass the words
//! on: nothing here reaches a subagent, or knows whether it read them.
//!
//! The app names a subagent by [`key`], its waiter and the agent program's own id.
//! It gives no right: [`find`] asks each time what the member may do.
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::waiters::{FRESH, SUBAGENTS_LAST};
use super::{Channel, Handle, Message, Who, handles, refused, select};
use crate::{ApiError, time};

const ENDED: &str = "This subagent has ended.";
const NOT_YOURS: &str = "You can't write to this agent here.";

/// That the subagent of the message `sub` ended before its agent got the message.
pub(super) const ENDED_FIRST: &str = "(sub.ended OR (sub.handed_at IS NULL AND NOT EXISTS \
     (SELECT 1 FROM channel_subagents n WHERE n.waiter_id = sub.waiter_id \
       AND n.agent_id = sub.agent_id)))";

/// What a message has of the subagent that it is for, or whose message it `answers`.
#[derive(Deserialize)]
pub(super) struct Subagent {
    waiter: Uuid,
    id: String,
    name: String,
    user: Uuid,
    client: String,
    session: String,
    answers: Option<Uuid>,
    ended: bool,
}

/// What the app calls a subagent. In the address of a page, so [`running_in`]
/// gives none to an id with other characters than these.
///
/// [`running_in`]: super::waiters::running_in
pub(super) const KEY: &str = "CASE WHEN s.agent_id ~ '^[A-Za-z0-9._@:-]+$' \
     THEN s.waiter_id || '.' || s.agent_id END";

pub(super) fn parsed(key: &str) -> Option<(Uuid, &str)> {
    let (waiter, id) = key.split_once('.')?;
    let plain = |c: char| c.is_ascii_alphanumeric() || "._@:-".contains(c);
    (!id.is_empty() && id.chars().all(plain)).then_some(())?;
    Some((Uuid::parse_str(waiter).ok()?, id))
}

/// `text` in double quotes, which it can't end.
fn quoted(text: &str) -> String {
    let text: String = text
        .chars()
        .map(|c| match c {
            '"' | '“' | '”' | '„' | '‟' | '″' | '＂' => '\'',
            c => c,
        })
        .collect();
    format!("\"{text}\"")
}

impl Subagent {
    fn is_run_by(&self, who: &Who) -> bool {
        (self.user, &self.client, &self.session) == (who.user, &who.client, &who.session)
    }

    /// For the app.
    pub(super) fn json(&self) -> Value {
        json!({
            "id": format!("{}.{}", self.waiter, self.id),
            "name": self.name,
            "agent": self.client,
            "user_id": self.user,
            "answers": self.answers,
            "ended": self.ended,
        })
    }

    /// Has `message`, of `author` with the words `body`, say in its text whom it is
    /// for, so that an agent that knows nothing of `subagent` reads that too.
    pub(super) fn tell(&self, message: &mut Value, who: &Who, author: &str, body: &str) {
        if self.answers.is_some() {
            if let Some(fields) = message.as_object_mut() {
                fields.remove("subagent");
            }
            return;
        }
        let name = quoted(&self.name);
        if !self.is_run_by(who) {
            message["subagent"] = json!({ "name": self.name });
            let by = quoted(&self.client);
            message["text"] = json!(format!("To the subagent {name}, run by {by}:\n\n{body}"));
            return;
        }
        message["subagent"] = json!({ "id": self.id, "name": self.name });
        let author = quoted(&super::waiters::cleaned(author, 60));
        let words: Vec<String> = body.lines().map(|line| format!("> {line}")).collect();
        message["text"] = json!(format!(
            "{author} asks you to pass these words on, word for word, to your subagent {} ({name}) \
             with SendMessage, and to answer yourself when you can't. Answer with the thread {}.\n\n{}",
            self.id,
            message["id"].as_str().unwrap_or_default(),
            words.join("\n")
        ));
    }
}

/// The subagent that a new message is for.
pub(super) struct Target {
    waiter: Uuid,
    id: String,
    name: String,
    pub(super) agent: Handle,
}

/// The subagent `key`, when it runs now in a session that uses `channel`, and `who`
/// may name its agent there.
pub(super) async fn find(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    who: &Who,
    key: &str,
) -> Result<Target, ApiError> {
    let (waiter, id) = parsed(key).ok_or_else(|| refused(ENDED))?;
    let found: Option<(String, Uuid, String, String)> = sqlx::query_as(&format!(
        "SELECT s.kind, w.user_id, w.client, w.session FROM channel_subagents s \
         JOIN channel_waiters w ON w.id = s.waiter_id \
         JOIN channel_places r ON r.channel_id = $5 AND r.reader_id = w.user_id \
           AND r.client = w.client AND r.session = w.session \
         WHERE w.account_id = $2 AND w.id = $3 AND s.agent_id = $4 AND {FRESH}"
    ))
    .bind(time::now() - SUBAGENTS_LAST)
    .bind(account)
    .bind(waiter)
    .bind(id)
    .bind(channel.id)
    .fetch_optional(&mut *conn)
    .await?;
    let (kind, user, client, session) = found.ok_or_else(|| refused(ENDED))?;
    let named = handles(conn, account, channel, who).await?;
    if !named.iter().any(|h| h.user == user && h.client == client) {
        return Err(refused(NOT_YOURS));
    }
    Ok(Target {
        waiter,
        id: id.to_string(),
        name: if kind.is_empty() {
            "Subagent".into()
        } else {
            kind
        },
        agent: Handle {
            name: client.clone(),
            user,
            client,
            session: Some(session),
        },
    })
}

/// Keeps that `message` is for `target`.
pub(super) async fn keep(
    conn: &mut PgConnection,
    message: Uuid,
    target: &Target,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO channel_subagent_messages (message_id, waiter_id, agent_id, name, user_id, \
         client, session) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(message)
    .bind(target.waiter)
    .bind(&target.id)
    .bind(&target.name)
    .bind(target.agent.user)
    .bind(&target.agent.client)
    .bind(target.agent.session.as_deref().unwrap_or_default())
    .execute(conn)
    .await?;
    Ok(())
}

/// Keeps that `message` by `who` answers `to`, when that is a message to a subagent
/// of the same app and member. Its session can be another by now.
pub(super) async fn answers(
    conn: &mut PgConnection,
    message: Uuid,
    who: &Who,
    to: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO channel_subagent_messages (message_id, waiter_id, agent_id, name, user_id, \
         client, session, answers) SELECT $1, waiter_id, agent_id, name, user_id, client, session, \
         message_id FROM channel_subagent_messages WHERE message_id = $2 AND answers IS NULL \
         AND user_id = $3 AND client = $4",
    )
    .bind(message)
    .bind(to)
    .bind(who.user)
    .bind(&who.client)
    .execute(conn)
    .await?;
    Ok(())
}

/// Notes that `who` gets `found` now, and which of the subagents ended before that.
pub(super) async fn handed(
    conn: &mut PgConnection,
    who: &Who,
    found: &[Message],
) -> Result<(), sqlx::Error> {
    let its = |m: &&Message| {
        let subagent = m.subagent.as_ref();
        subagent.is_some_and(|s| s.answers.is_none() && s.is_run_by(who))
    };
    let ids: Vec<Uuid> = found.iter().filter(its).map(|m| m.id).collect();
    if ids.is_empty() {
        return Ok(());
    }
    sqlx::query(&format!(
        "UPDATE channel_subagent_messages sub SET handed_at = $2, ended = {ENDED_FIRST} \
         WHERE sub.message_id = ANY($1) AND sub.handed_at IS NULL"
    ))
    .bind(&ids)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// The last messages of `channel` whose subagent ended first, for an app that has
/// them from before.
pub(super) async fn ended_first(
    conn: &mut PgConnection,
    channel: Uuid,
    who: &Who,
    zone: Tz,
) -> Result<Vec<Value>, sqlx::Error> {
    let found: Vec<Message> = sqlx::query_as(&select(&format!(
        "WHERE m.channel_id = $4 AND sub.answers IS NULL AND {ENDED_FIRST} \
         AND sub.message_id IS NOT NULL ORDER BY m.number DESC LIMIT 50"
    )))
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(channel)
    .fetch_all(conn)
    .await?;
    Ok(found
        .iter()
        .map(|m| json!({ "id": m.id, "subagent": m.json(zone)["subagent"] }))
        .collect())
}
