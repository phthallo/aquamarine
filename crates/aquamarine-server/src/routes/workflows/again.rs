//! "Try again" on a failed run: what started that run, read back from it, so
//! that the new one is given the same. Everything else is the workflow's own,
//! as it is now.
use chrono::{NaiveDateTime, TimeDelta};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    Allows, CALL_PREFIX, CHANGED_NOTES, CHANGES_SAID, CHANNEL, HANDOFF_PREFIX, HELD_SCOPES,
    PRESENCE_SAID, PROVIDERS, Reach, asked_by, full_access, reach_by,
};
use crate::ApiError;
use crate::changes::{EXTENSION_RECORD, Writer};
use crate::routes::ai::workspace::handoff::HandOff;
use crate::routes::ai::workspace::in_place::{self, InPlace};
use crate::routes::ai::{agent, meeting_notes};
use crate::routes::channels::own::{self, Wake};
use crate::routes::workflow_sessions as sessions;
use crate::routes::workflow_starts;

/// A record that started a run: its kind, what happened to it and its id.
type Record = (String, String, Uuid);

const DELETED: &str = "deleted";

/// What the failed run was started with.
#[derive(PartialEq)]
pub(super) struct Again {
    /// The id the client picked for the new run.
    pub(super) run: Option<Uuid>,
    context: Value,
    prompt: String,
    pub(super) started_by: Option<String>,
    /// When the first run that failed was started.
    first_at: NaiveDateTime,
    session: Option<Uuid>,
    /// The records that started it, without those that are gone, or all of
    /// them when `gone` says so.
    pub(super) records: Vec<Record>,
    /// Why there is nothing left to run for.
    pub(super) gone: Option<String>,
    /// What a presence start or an outside client's input put in the prompt.
    pub(super) said: Option<String>,
    pub(super) handoff: Option<HandOff>,
    pub(super) in_place: Option<InPlace>,
    pub(super) wake: Option<Wake>,
}

impl Again {
    /// Of the run `failed` of `account`, which `runs::may_repeat` let through.
    pub(super) async fn of(
        conn: &mut PgConnection,
        account: Uuid,
        failed: Uuid,
        run: Option<Uuid>,
    ) -> Result<Self, ApiError> {
        type Row = (
            Value,
            Option<String>,
            String,
            Option<Uuid>,
            NaiveDateTime,
            Option<Uuid>,
        );
        let (context, started_by, prompt, agent, first_at, session): Row = sqlx::query_as(
            "SELECT r.context, r.started_by, r.prompt, w.agent_id, \
             COALESCE((SELECT f.created_at FROM ai_runs f \
               WHERE f.id = (r.context ->> 'retry_of')::uuid), r.created_at), r.session_id \
             FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
             WHERE r.id = $1 AND r.account_id = $2",
        )
        .bind(failed)
        .bind(account)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(ApiError::not_found)?;
        let all = started_for(&context, started_by.as_deref(), &prompt);
        let (here, mut gone) = still_here(conn, account, &all).await?;
        if all.is_empty() && emptied(&context, started_by.as_deref(), &prompt) {
            gone = Some(
                "What started this run was removed when your notes became end-to-end encrypted."
                    .into(),
            );
        }
        let mut handoff = HandOff::of(&context);
        if let Some(handoff) = &mut handoff {
            handoff.outside = agent::handed_on(conn, account, &context, handoff.task).await?;
        }
        let mut in_place = None;
        if let (Some(was), None) = (InPlace::of(&context), &gone) {
            match in_place::read(conn, account, was).await? {
                Ok(now) if now.edit || now.selected_in(&prompt) => in_place = Some(now),
                Err(why) if why.status().as_u16() != 422 => return Err(why),
                _ => gone = Some("The text that this run was asked about has changed.".into()),
            }
        }
        let mut wake = None;
        if let Some(prompt) = own::said_in(&prompt).filter(|_| context.get("channel").is_some()) {
            let to = &context["channel"];
            let by = to["agent"].as_str().and_then(|id| Uuid::parse_str(id).ok());
            let by = by.filter(|by| agent == Some(*by));
            match by {
                Some(by) if own::acting(conn, account, by).await?.is_some() => {
                    wake = Some(Wake {
                        agent: by,
                        prompt: prompt.to_string(),
                        by_member: to["by_member"] == json!(true),
                    });
                }
                _ => gone = Some("This agent doesn't work in channels any more.".into()),
            }
        }
        let said = match started_by.as_deref().and_then(asked_by) {
            Some(_) => block(&prompt, "<outside_input client=\"", "\n</outside_input>"),
            None if context.get("presence").is_some() => {
                block(&prompt, PRESENCE_SAID, "\n</presence>")
            }
            None => None,
        };
        Ok(Self {
            run,
            started_by,
            first_at,
            session,
            records: if gone.is_some() { all } else { here },
            gone,
            said,
            handoff,
            in_place,
            wake,
            prompt,
            context,
        })
    }

    pub(super) fn has(&self, key: &str) -> Option<&Value> {
        self.context.get(key)
    }

    /// For a run that ends at once because of `gone`: what started it, so that
    /// it can be tried again itself once that is back.
    pub(super) fn keep(&self, prompt: &mut String, context: &mut Value) {
        prompt.clone_from(&self.prompt);
        for key in ["handoff", "in_place", "channel"] {
            if let Some(kept) = self.has(key) {
                context[key] = kept.clone();
            }
        }
    }

    fn on(&self, key: &str) -> bool {
        self.has(key) == Some(&json!(true))
    }

    /// The client whose ask held the run to its access, if one did.
    pub(super) fn limited_by(&self) -> Option<&str> {
        let by = self.started_by.as_deref().and_then(asked_by);
        by.filter(|_| self.limited())
    }

    /// Whether an outside client sent the run text.
    pub(super) fn has_input(&self) -> bool {
        self.said.is_some() && self.started_by.as_deref().and_then(asked_by).is_some()
    }

    fn limited(&self) -> bool {
        self.has("budget") == Some(&json!("limited"))
    }

    /// The projects and notes it runs for that a project start keeps apart.
    pub(super) fn changed_notes(&self) -> Vec<Uuid> {
        match self.has(CHANGED_NOTES) {
            Some(_) => self.records.iter().map(|(.., id)| *id).collect(),
            None => Vec::new(),
        }
    }

    /// What the run was held to by the one before it, which added a tag or
    /// left a plan.
    pub(super) fn allows(&self) -> Allows {
        let held = self.started_by.as_deref() == Some("agent") || self.on_session();
        Allows {
            fetches: !held || self.on("fetches"),
            saves: !held || self.on("saves"),
        }
    }

    fn on_session(&self) -> bool {
        self.has("session").is_some()
    }

    /// Why the changes of a session's run wait.
    pub(super) fn wait_reason(&self) -> Option<String> {
        self.on_session()
            .then(|| sessions::wait_reason(&self.context))
    }

    /// The session's run that failed, with its plan as it is now.
    pub(super) async fn session(
        &self,
        conn: &mut PgConnection,
        account: Uuid,
    ) -> Result<Option<sessions::Next>, ApiError> {
        match self.session.filter(|_| self.on_session()) {
            Some(id) => sessions::same(conn, account, id, &self.context).await,
            None => Ok(None),
        }
    }

    /// What the run may reach now. Who started it still counts: text that a
    /// client with limited access wrote gets no more than that client has,
    /// unless the member has given it full access since. One that lost its
    /// full access since holds the run to what it may do itself.
    pub(super) async fn reach(
        &self,
        conn: &mut PgConnection,
        account: Uuid,
        workflow: Uuid,
        user: Uuid,
    ) -> Result<Reach, ApiError> {
        let Some(started_by) = self.started_by.as_deref() else {
            return Ok(Reach::Full);
        };
        if started_by == CHANNEL || started_by.starts_with(HANDOFF_PREFIX) {
            return Ok(Reach::Full);
        }
        let trusted = full_access(conn, workflow, user).await?;
        let by = self.has("started_by_client").unwrap_or(&Value::Null);
        let client = by["id"].as_str().and_then(|id| Uuid::parse_str(id).ok());
        let limited = |client: Option<Uuid>, scopes: Vec<String>| Reach::Limited {
            client: client.unwrap_or(Uuid::nil()),
            scopes,
            own: false,
        };
        if self.limited() {
            let provider = by["name"]
                .as_str()
                .filter(|_| client.is_none() && !started_by.starts_with(CALL_PREFIX))
                .map(|name| {
                    let known = PROVIDERS.iter().find(|(_, shown)| *shown == name);
                    known.map_or(name, |(key, _)| key).to_string()
                });
            if let Some(provider) = provider {
                return Ok(match trusted.providers.contains(&provider) {
                    true => Reach::Full,
                    false => Reach::Synced { provider },
                });
            }
            if !self.has_input() && client.is_some_and(|id| trusted.clients.contains(&id)) {
                return Ok(Reach::Full);
            }
            let held = self.has(HELD_SCOPES).or(self.has("limited_to"));
            let held = held.and_then(Value::as_array).into_iter().flatten();
            let scopes = held.filter_map(Value::as_str).map(str::to_string).collect();
            return Ok(limited(client, scopes));
        }
        if let Some(client) = client.filter(|id| !trusted.clients.contains(id)) {
            let scopes: Option<Option<Vec<String>>> =
                sqlx::query_scalar("SELECT scopes FROM sessions WHERE id = $1")
                    .bind(client)
                    .fetch_optional(&mut *conn)
                    .await?;
            return Ok(match scopes {
                Some(None) => Reach::Full,
                scopes => limited(Some(client), scopes.flatten().unwrap_or_default()),
            });
        }
        // Several started it, or a provider: the run names none of them.
        if !matches!(started_by, "sync" | "mixed") {
            return Ok(Reach::Full);
        }
        type Maker = (
            Option<String>,
            Option<String>,
            Option<Uuid>,
            Option<Uuid>,
            Option<Vec<String>>,
        );
        let ids: Vec<Uuid> = self.records.iter().map(|(.., id)| *id).collect();
        let makers: Vec<Maker> = sqlx::query_as(
            "SELECT DISTINCT origin, client, writer_id, writer_identity_id, writer_scopes \
             FROM changes WHERE account_id = $1 AND record_id = ANY($2) \
             AND created_at BETWEEN $3 AND $4 AND origin IS DISTINCT FROM 'agent'",
        )
        .bind(account)
        .bind(&ids)
        .bind(self.first_at - TimeDelta::days(1))
        .bind(self.first_at)
        .fetch_all(&mut *conn)
        .await?;
        let mut held: Option<Reach> = None;
        for (origin, name, id, identity, scopes) in makers {
            let writer = id.zip(identity).map(|(id, identity)| Writer {
                id,
                identity,
                scopes,
                app: false,
                call: None,
            });
            let one = reach_by(
                origin.as_deref(),
                name.as_deref(),
                writer.as_ref(),
                &trusted,
            );
            held = match (held, one) {
                (held, Reach::Full) => held,
                (None, one) => Some(one),
                (Some(held), one) if held == one => Some(held),
                (Some(held), one) => {
                    let (a, b) = (held.scopes(), one.scopes());
                    let both = crate::auth::common(&a.unwrap_or_default(), &b.unwrap_or_default());
                    Some(limited(None, both))
                }
            };
        }
        Ok(held.unwrap_or(Reach::Full))
    }
}

/// The part of `prompt` from `from` up to and with `to`.
fn block(prompt: &str, from: &str, to: &str) -> Option<String> {
    let rest = &prompt[prompt.find(from)?..];
    Some(rest[..rest.find(to)? + to.len()].to_string())
}

/// Whether the prompt said what started the run, and encrypting the notes
/// emptied it (`extension_encryptions::redact_ai_history`).
fn emptied(context: &Value, started_by: Option<&str>, prompt: &str) -> bool {
    let told = ["reached", "presence", "session", meeting_notes::CONTEXT];
    prompt.is_empty() && (started_by.is_some() || told.iter().any(|key| context.get(key).is_some()))
}

/// The records that a run was started for, as its row tells them.
fn started_for(context: &Value, started_by: Option<&str>, prompt: &str) -> Vec<Record> {
    let one = |kind: &str, id| vec![(kind.to_string(), String::new(), id)];
    if let Some(handoff) = HandOff::of(context) {
        return one("Task", handoff.task);
    }
    if let Some(asked) = InPlace::of(context) {
        return one("Page", asked.page_id);
    }
    let changed = started_by.is_some_and(|by| by != CHANNEL && asked_by(by).is_none());
    let has = |key: &str| context.get(key).is_some();
    // The member's own text can hold the same words, so only where the server
    // wrote a list. A session's plan, which a model wrote, follows that list.
    if !changed && !has("reached") && !has(meeting_notes::CONTEXT) {
        return Vec::new();
    }
    let list = prompt
        .split_once(CHANGES_SAID)
        .and_then(|(_, rest)| rest.split_once("<changed_records>\n"))
        .and_then(|(_, rest)| rest.split_once("\n</changed_records>"));
    let lines = list.map_or("", |(list, _)| list).lines();
    lines
        .filter_map(|line| {
            let [kind, id, action] = line.split(' ').collect::<Vec<_>>()[..] else {
                return None;
            };
            Some((kind.into(), action.into(), Uuid::parse_str(id).ok()?))
        })
        .collect()
}

/// Why a run with this row can't be tried again for what started it.
pub(super) async fn gone(
    conn: &mut PgConnection,
    account: Uuid,
    context: &Value,
    started_by: Option<&str>,
    prompt: &str,
) -> Result<Option<String>, sqlx::Error> {
    let records = started_for(context, started_by, prompt);
    Ok(still_here(conn, account, &records).await?.1)
}

/// Those of `records` that a run can still be given, and when none is left,
/// why. One whose deletion started the run is expected to be gone. A note in
/// the archive starts nothing (`sift`).
async fn still_here(
    conn: &mut PgConnection,
    account: Uuid,
    records: &[Record],
) -> Result<(Vec<Record>, Option<String>), sqlx::Error> {
    let kinds: Vec<&str> = records
        .iter()
        .map(|(kind, ..)| kind.split(':').next().unwrap_or_default())
        .collect();
    let ids: Vec<Uuid> = records.iter().map(|(.., id)| *id).collect();
    let found: Vec<(Uuid, bool)> = sqlx::query_as(&format!(
        "SELECT r.id, false FROM unnest($2::text[], $3::uuid[]) r(kind, id) WHERE CASE r.kind \
         WHEN 'Task' THEN EXISTS (SELECT 1 FROM tasks t WHERE t.id = r.id AND t.account_id = $1) \
         WHEN 'CalendarEvent' THEN EXISTS (SELECT 1 FROM calendar_events e \
           WHERE e.id = r.id AND e.account_id = $1) \
         WHEN '{}' THEN EXISTS (SELECT 1 FROM projects p WHERE p.id = r.id AND p.account_id = $1) \
         WHEN '{EXTENSION_RECORD}' THEN EXISTS (SELECT 1 FROM extension_records x \
           WHERE x.id = r.id AND x.account_id = $1) ELSE false END \
         UNION ALL SELECT p.id, p.archived_at IS NOT NULL FROM pages p \
         WHERE p.account_id = $1 AND p.id = ANY($3)",
        workflow_starts::PROJECT
    ))
    .bind(account)
    .bind(&kinds)
    .bind(&ids)
    .fetch_all(conn)
    .await?;
    let here: Vec<Record> = records
        .iter()
        .filter(|(_, action, id)| action == DELETED || found.contains(&(*id, false)))
        .cloned()
        .collect();
    if records.is_empty() || !here.is_empty() {
        return Ok((here, None));
    }
    let noun = match kinds.iter().all(|kind| kind == &kinds[0]) {
        true => noun(kinds[0]),
        false => "record",
    };
    let (noun, were) = match records.len() {
        1 => (noun.to_string(), "was"),
        _ => (format!("{noun}s"), "were"),
    };
    let what = match found.len() == records.len() {
        true => "archived",
        false => DELETED,
    };
    let gone = format!("The {noun} that started this run {were} {what}.");
    Ok((here, Some(gone)))
}

/// What the app calls a record of a kind in `changes.record_type`.
pub(crate) fn noun(kind: &str) -> &'static str {
    match kind {
        "Task" => "task",
        "CalendarEvent" => "event",
        "Page" => "note",
        "Project" => "project",
        "Routine" => "routine",
        _ => "record",
    }
}
