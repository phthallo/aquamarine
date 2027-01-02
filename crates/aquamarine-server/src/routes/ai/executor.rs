//! `Ai::Executor`: applies, and undoes, a change the assistant proposed. A
//! workspace change records what it replaced before it runs, so undo puts
//! that back; a third-party server's change cannot be undone from here.
use std::collections::BTreeSet;

use aquamarine_core::api::tasks::Status;
use aquamarine_core::markdown::escaped;
use aquamarine_core::note_agents::link_task;
use axum::http::StatusCode;
use chrono::{NaiveDate, NaiveDateTime, TimeZone};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::actions::reply::{Before, Claim};
use super::actions::service_text::kept;
use super::actions::{
    Action, ActionStatus, BEING_SAVED, SEALED_PAGE_UNDO, VALID, forget_page_undo,
    forget_sealed_note, forget_sealed_record, forget_sealed_text, saved,
};
use super::browser::results::TOOL as RESULTS;
use super::catalog::Service;
use super::extension_tools;
use super::line_changes::REMOVE;
use super::origins;
use super::saved_views;
use super::toolbox::{RESULT_LIMIT, Tool, adds_to_note, quoted, seals_note, workspace_tool};
use super::workspace::versions::Overwrite;
use super::workspace::{self, SealedEvent, Writes};
use super::{
    existing_records, internal, mail, meeting_notes, merges, moved_dates, own_collections, servers,
    service_jobs, sources,
};
use crate::auth::Session;
use crate::changes::Changes;
use crate::key_ring::KeySource;
use crate::meaning::Asked;
use crate::params::{self, Params};
use crate::queue::boxed;
use crate::reminders::{self, Choice};
use crate::routes::goal_keeper;
use crate::routes::journal;
use crate::routes::pages::publications::Publisher;
use crate::routes::pages::{
    Earlier, Restored, announce, archive_page, canvas, create_sealed, find_or_create_daily, lock,
    replace_sealed, restore_page, restore_sealed, save_page,
};
use crate::routes::sealed;
use crate::routes::tasks::{self, Ws};
use crate::routes::{calendar, projects};
use crate::webhooks::Events;
use crate::{ApiError, tags, time};

mod failed;
mod fields;

pub(super) enum Failure {
    /// `Ai::Executor::Refused`: answered 409 with the action unchanged.
    Refused(String),
    Api(ApiError),
}

impl From<ApiError> for Failure {
    fn from(error: ApiError) -> Self {
        Self::Api(error)
    }
}

impl From<sqlx::Error> for Failure {
    fn from(error: sqlx::Error) -> Self {
        Self::Api(error.into())
    }
}

fn refused(message: &str) -> Failure {
    Failure::Refused(message.into())
}

/// `apply!` of a workspace change. A change of another service goes through
/// `claim_remote`. `sealed`: the event text of an events_create, encrypted
/// by the app.
pub(super) async fn apply(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
    sealed: Option<SealedEvent>,
    by: &Publisher<'_>,
) -> Result<Events, Failure> {
    if let Some(refusal) = action.decided() {
        return Err(Failure::Refused(refusal));
    }
    if matches!(action.tool.as_str(), "notes_publish" | "notes_unpublish") {
        return apply_publication(conn, action, by).await;
    }
    // As `PATCH /workflows/:id`, which answers only a full session.
    if action.tool == super::auto_offer::TOOL && !by.full_session {
        return Err(Failure::Refused(
            "Change a workflow's level from the app, signed in.".into(),
        ));
    }
    let under_top = put_under_top(conn, action, ws).await?;
    let action = under_top.as_ref().unwrap_or(action);
    refuse_twin(conn, action, ws).await?;
    // It stays, with the reason, where the collection changed since.
    if own_collections::named(&action.tool) {
        let call = (action.tool.as_str(), &action.arguments);
        if let Some(why) = own_collections::not_now(conn, ws, action.user_id, call).await? {
            return Err(Failure::Refused(why));
        }
    }
    let applied = apply_workspace(conn, action, ws, sealed, None, Overwrite::Unchecked).await?;
    Ok(applied.0)
}

/// The change with the top task as the new task's parent, saved so that its
/// card says so, when the parent became a subtask after it was proposed.
async fn put_under_top(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
) -> Result<Option<Action>, Failure> {
    let parent = action.arguments.get("parent_id").and_then(Value::as_str);
    let Some(parent) = parent
        .filter(|_| action.tool == "tasks_create")
        .and_then(|id| Uuid::parse_str(id.trim()).ok())
    else {
        return Ok(None);
    };
    let top = tasks::top_parent(conn, ws.account_id, parent).await?;
    if top == parent {
        return Ok(None);
    }
    sqlx::query(
        "UPDATE ai_actions SET arguments = jsonb_set(arguments, '{parent_id}', $2) WHERE id = $1",
    )
    .bind(action.id)
    .bind(json!(top))
    .execute(&mut *conn)
    .await?;
    Ok(Some(super::actions::reload(conn, action.id).await?))
}

/// A task made after this change was proposed, by hand, by a note
/// suggestion or by another waiting change, may have its title now. A
/// record added to an extension since may be the one this change adds.
pub(super) async fn refuse_twin(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
) -> Result<(), Failure> {
    if action.remote() {
        return Ok(());
    }
    if let Some(args) = action.arguments.as_object()
        && let Some(declared) = extension_tools::declared(conn, ws.account_id)
            .await?
            .into_iter()
            .find(|declared| declared.name == action.tool)
        && let Some(existing) =
            existing_records::added_since(conn, ws.account_id, &declared, args, action.id).await?
    {
        return Err(Failure::Refused(existing.refusal()));
    }
    if let Some(why) = meeting_notes::taken(conn, ws, action).await? {
        return Err(Failure::Refused(why.into()));
    }
    let view = (action.tool.as_str(), &action.arguments);
    if let Some(why) = saved_views::refusal(conn, ws.account_id, action.user_id, view).await? {
        return Err(Failure::Refused(why));
    }
    if let Some(why) = service_jobs::taken(conn, ws.account_id, action).await? {
        return Err(Failure::Refused(why.into()));
    }
    let goal = (action.goal.as_ref(), &action.arguments);
    if let Some(why) = goal_keeper::taken(conn, ws.account_id, ws.zone, goal).await? {
        return Err(Failure::Refused(why.into()));
    }
    let Some(args) = action
        .arguments
        .as_object()
        .filter(|_| action.tool == "tasks_create")
    else {
        return Ok(());
    };
    let apart = sources::tasks_apart(conn, ws.account_id, action).await?;
    match tasks::open_twin(conn, ws.account_id, args, &apart).await? {
        Some(id) => Err(Failure::Refused(format!(
            "Task {id} with this title is already open."
        ))),
        None => Ok(()),
    }
}

/// A capture run's change, saved as the agent makes it, with its undo
/// record. The agent keeps remote changes and publications for the user.
/// Answers the tool's reply, which tells the model of a failure that the
/// change of a keyed run does not keep; `None` for a record that was gone.
pub(super) async fn apply_now(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
    overwrite: Overwrite,
) -> Result<(Events, Option<workspace::Reply>), Failure> {
    if let Some(refusal) = action.decided() {
        return Err(Failure::Refused(refusal));
    }
    refuse_twin(conn, action, ws).await?;
    // An edit of another change can have paired it since it was proposed.
    moved_dates::part(conn, &[action.id]).await?;
    apply_workspace(conn, action, ws, None, None, overwrite).await
}

/// The workspace change of a workflow's fixed step, saved as its run makes
/// it, under the action's row lock. Only `fixed_step::save_now` calls this,
/// for a tool its own rule lets through.
pub(super) async fn apply_fixed(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
) -> Result<Events, Failure> {
    if let Some(refusal) = action.decided() {
        return Err(Failure::Refused(refusal));
    }
    let applied = apply_workspace(conn, action, ws, None, None, Overwrite::Unchecked).await?;
    Ok(applied.0)
}

/// A publication is not in the change list, so it has no undo record.
async fn apply_publication(
    conn: &mut PgConnection,
    action: &Action,
    by: &Publisher<'_>,
) -> Result<Events, Failure> {
    let args = action.arguments.as_object().cloned().unwrap_or_default();
    sqlx::query("SAVEPOINT executor")
        .execute(&mut *conn)
        .await?;
    match workspace::change_publication(conn, by, &action.tool, &args).await {
        Ok((body, events)) => {
            sqlx::query("RELEASE SAVEPOINT executor")
                .execute(&mut *conn)
                .await?;
            finish(conn, action.id, Some(body), None, None).await?;
            Ok(events)
        }
        Err(error) if error.status().is_client_error() => {
            sqlx::query("ROLLBACK TO SAVEPOINT executor")
                .execute(&mut *conn)
                .await?;
            let reply = workspace::reply(Err(error))?;
            let message = boxed(|| failed::sentence(conn, action, &reply.text)).await?;
            let message: String = message.chars().take(500).collect();
            finish(conn, action.id, None, None, Some(&message)).await?;
            Ok(Events::new(by.account_id))
        }
        Err(error) => Err(error.into()),
    }
}

/// `apply!` of an MCP client's change, which is never remote, with the
/// tool's own answer (`response`); `None` when a record it reads first is
/// gone. `session` is the client's, whose token may carry keys.
pub(super) async fn apply_for_client(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
    session: &Session,
) -> Result<(Events, Option<workspace::Reply>), Failure> {
    apply_workspace(conn, action, ws, None, Some(session), read_by(session)).await
}

/// How a client's overwrites are checked: only a token that may read notes
/// is shown the text it has not read.
fn read_by(session: &Session) -> Overwrite {
    Overwrite::Checked {
        shows: session.allows("read:notes"),
        fitted: false,
    }
}

/// `McpWorkspace#call_encrypted`: a write run without the usual undo
/// snapshot, which would keep end-to-end encrypted text in plain. A failed
/// write leaves nothing behind. Answers what the app's Undo puts back
/// ([`sealed_undo`]).
pub(super) async fn run_unlogged(
    conn: &mut PgConnection,
    ws: &Ws,
    user: Uuid,
    session: &Session,
    tool: &Tool,
    args: &Map<String, Value>,
) -> Result<(Events, workspace::Reply, Option<Value>), ApiError> {
    sqlx::query("SAVEPOINT executor")
        .execute(&mut *conn)
        .await?;
    let mut writes = writes_by(ws.account_id, user, Some(session), None, None);
    writes.overwrite = read_by(session);
    let mut before = None;
    let reply = match daily_note(conn, ws, Some(session), &mut writes, tool, args).await? {
        Ok(dated) => {
            let made_daily = dated.as_ref().is_some_and(|(_, created)| *created);
            let args = dated.as_ref().map_or(args, |(args, _)| args);
            let id = args.get("id").map(params::to_s).unwrap_or_default();
            before = match made_daily {
                true => Some(json!({ "kind": "archive_page", "id": id })),
                false => sealed_before(conn, ws, tool, &id).await?,
            };
            run(conn, ws, Some(session), true, &mut writes, tool, args).await?
        }
        Err(refusal) => refusal,
    };
    if reply.error {
        sqlx::query("ROLLBACK TO SAVEPOINT executor")
            .execute(&mut *conn)
            .await?;
        return Ok((Events::new(ws.account_id), reply, None));
    }
    sqlx::query("RELEASE SAVEPOINT executor")
        .execute(&mut *conn)
        .await?;
    let maker = writes.changes.maker();
    let mut events = writes.changes.save(&mut *conn).await?;
    for page in writes.announce {
        events.extend(announce(conn, ws.account_id, page, &maker).await?);
    }
    let undo = sealed_undo(conn, ws, tool, before, &reply).await?;
    Ok((events, reply, undo))
}

/// What a client's write to the encrypted note `id` replaces, read before it
/// runs: the note's ciphertext, or where it was. `None` for a create and for
/// a tool that keeps nothing.
async fn sealed_before(
    conn: &mut PgConnection,
    ws: &Ws,
    tool: &Tool,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    if tool.extension.is_some() || !tool.name.starts_with("notes_") || id.is_empty() {
        return Ok(None);
    }
    let page = match workspace::note_for_update(conn, ws.account_id, id).await {
        Ok(page) => page,
        // The tool says so itself.
        Err(error) if error.status() == StatusCode::NOT_FOUND => return Ok(None),
        Err(error) => return Err(error),
    };
    if tool.name == "notes_archive" {
        return snapshot(conn, ws, None, &tool.name, id).await;
    }
    let row = sqlx::query(
        "SELECT ciphertext, key_version, category, note_date, parent_id, position, updated_at \
         FROM pages WHERE id = $1",
    )
    .bind(page)
    .fetch_one(&mut *conn)
    .await?;
    if tool.name == "notes_move" {
        let parent: Option<Uuid> = row.try_get("parent_id")?;
        return Ok(Some(
            json!({ "kind": "page", "id": page.to_string(), "attrs": {
            "parent_id": parent.map(|p| p.to_string()),
            "position": row.try_get::<Option<i32>, _>("position")?,
        } }),
        ));
    }
    let Some(ciphertext) = row.try_get::<Option<String>, _>("ciphertext")? else {
        return Ok(None);
    };
    let names = tags::names(conn, "Page", &[page]).await?.remove(&page);
    Ok(Some(json!({
        "kind": SEALED_PAGE_UNDO,
        "id": page.to_string(),
        "ciphertext": ciphertext,
        "key_version": row.try_get::<Option<i32>, _>("key_version")?,
        "category": row.try_get::<Option<String>, _>("category")?,
        "date": row.try_get::<Option<String>, _>("note_date")?,
        "tag_names": names.unwrap_or_default(),
        "updated_at": time::utc_micros_text(row.try_get("updated_at")?),
    })))
}

/// The undo of a client's write that was saved, from what [`sealed_before`]
/// read. It holds no text but the earlier ciphertext, which the server can't
/// read and the app puts back without a key.
async fn sealed_undo(
    conn: &mut PgConnection,
    ws: &Ws,
    tool: &Tool,
    before: Option<Value>,
    reply: &workspace::Reply,
) -> Result<Option<Value>, ApiError> {
    if tool.extension.is_some() {
        return Ok(None);
    }
    let undo = before.or_else(|| created(&tool.name, reply.structured.as_ref()));
    let Some(Value::Object(mut undo)) = undo else {
        return Ok(None);
    };
    if undo.get("kind") != Some(&json!(SEALED_PAGE_UNDO)) {
        let digest = stamp(conn, ws, &Value::Object(undo.clone())).await?;
        undo.insert("stamp".into(), json!(digest));
        return Ok(Some(Value::Object(undo)));
    }
    let page = undo.get("id").and_then(Value::as_str);
    let page = page.and_then(|id| Uuid::parse_str(id).ok());
    let saved: Option<NaiveDateTime> =
        sqlx::query_scalar("SELECT updated_at FROM pages WHERE id = $1")
            .bind(page)
            .fetch_optional(&mut *conn)
            .await?;
    let (Some(page), Some(saved)) = (page, saved.map(time::utc_micros_text)) else {
        return Ok(None);
    };
    // Nothing was written, so what an earlier change keeps still holds.
    if undo.get("updated_at") == Some(&json!(saved)) {
        return Ok(None);
    }
    undo.insert("updated_at".into(), json!(saved));
    forget_page_undo(conn, ws.account_id, page).await?;
    Ok(Some(Value::Object(undo)))
}

/// The writes of one change, marked with who makes it. MCP clients pass
/// their session, and `client` names the one whose suggestion the member
/// accepted; without either the change is the app's own AI's, and
/// `workflow` names the workflow whose run made it. The task a change makes
/// is marked with the client's or the workflow's name.
fn writes_by(
    account: Uuid,
    user: Uuid,
    session: Option<&Session>,
    client: Option<&str>,
    workflow: Option<&str>,
) -> Writes {
    let mut writes = Writes::of(account, user);
    match (session, client) {
        (None, Some(client)) => {
            writes.changes.by_mcp_client(client);
            writes.author = Some(tasks::Creator::Client(client.to_string()));
        }
        (Some(session), _) => {
            writes.changes.by_mcp_client(session.client_name());
            writes.author = session
                .agent_name("MCP client")
                .map(|name| tasks::Creator::Client(name.to_string()));
        }
        (None, None) => {
            writes.changes.by_agent();
            writes.author = workflow.map(|name| tasks::Creator::Workflow(name.to_string()));
        }
    }
    writes
}

/// For a `notes_append` or `notes_upsert` that names its note by `date`:
/// the arguments with
/// the id of that day's daily note, and whether the note was made now
/// because it was missing. `None` for any other call; `Err` is the tool's
/// failure. `session`: a caller whose token may carry the pages keys,
/// without which an end-to-end encrypted workspace is refused.
async fn daily_note(
    conn: &mut PgConnection,
    ws: &Ws,
    session: Option<&Session>,
    writes: &mut Writes,
    tool: &Tool,
    args: &Map<String, Value>,
) -> Result<Result<Option<(Map<String, Value>, bool)>, workspace::Reply>, ApiError> {
    if tool.extension.is_some() || !adds_to_note(&tool.name) {
        return Ok(Ok(None));
    }
    let day = match workspace::daily_date(args, ws.zone) {
        Ok(None) => return Ok(Ok(None)),
        Ok(Some(day)) => day,
        Err(message) => return Ok(Err(workspace::failure(message, Map::new()))),
    };
    let keys = match session {
        Some(session) => {
            sealed::keys(conn, KeySource::Token(session), ws.account_id, "pages").await?
        }
        None => None,
    };
    let changes = &mut writes.changes;
    match find_or_create_daily(conn, ws.account_id, day, keys.as_ref(), changes).await {
        Ok((id, created)) => {
            let mut args = args.clone();
            args.insert("id".into(), json!(id.to_string()));
            Ok(Ok(Some((args, created))))
        }
        Err(error) => workspace::reply(Err(error)).map(Err),
    }
}

/// A workspace or extension tool run now. `unlogged`: nothing keeps a copy
/// of what the tool reads, so a workspace tool may open sealed notes and
/// events with the session's keys.
async fn run(
    conn: &mut PgConnection,
    ws: &Ws,
    session: Option<&Session>,
    unlogged: bool,
    writes: &mut Writes,
    tool: &Tool,
    args: &Map<String, Value>,
) -> Result<workspace::Reply, ApiError> {
    match &tool.extension {
        Some(declared) => {
            extension_tools::run(
                conn,
                ws.account_id,
                ws.zone,
                session.map(KeySource::Token),
                &mut writes.changes,
                declared,
                args,
            )
            .await
        }
        None => {
            let keys_from = session.filter(|_| unlogged).map(KeySource::Token);
            workspace::run(conn, ws, keys_from, writes, &tool.name, args, &Asked::Off).await
        }
    }
}

async fn apply_workspace(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
    sealed: Option<SealedEvent>,
    session: Option<&Session>,
    overwrite: Overwrite,
) -> Result<(Events, Option<workspace::Reply>), Failure> {
    let account = ws.account_id;
    let name = action.tool.as_str();
    let key_ring = session.is_some_and(|s| s.token_secret().is_some());
    let app = session.is_none();
    let Some(tool) = workspace_tool(conn, account, name, key_ring, app).await? else {
        return Err(Failure::Refused(format!("Unknown tool {name}.")));
    };
    let mut args = tool.sent_args(&action.arguments);
    // Not in the tool's schema: the agent adds it, the model never sends it.
    if name == "notes_create"
        && action.arguments.get(super::agent::DRAFT) == Some(&Value::Bool(true))
    {
        args.insert(super::agent::DRAFT.into(), Value::Bool(true));
    }
    // Nor is the zone that `keep_zone` stored.
    if name == "events_create"
        && let Some(zone) = action.arguments.get("timezone")
    {
        args.insert("timezone".into(), zone.clone());
    }
    // Nor is a line's removal, which `line_changes` proposes.
    if name == super::rule_passes::REPLACE_LINE
        && action.arguments.get(REMOVE) == Some(&Value::Bool(true))
    {
        args.insert(REMOVE.into(), Value::Bool(true));
    }
    // The event may skip other dates by now than when the run read it.
    if let Some(create) = action.moved_with {
        let Some(skips) = moved_dates::skips(conn, ws, create).await? else {
            return Err(refused(moved_dates::DATE_GONE));
        };
        args.insert("excluded_dates".into(), skips);
    } else if name == "events_update"
        && let Some(run) = action.ai_run_id
    {
        moved_dates::keep_accepted(conn, ws, run, &mut args).await?;
    }
    // Nor is what each value of its records is for.
    if name == own_collections::CHANGE
        && let Some(columns) = action.arguments.get(own_collections::COLUMNS)
    {
        args.insert(own_collections::COLUMNS.into(), columns.clone());
    }
    let sealed_write = tool
        .extension
        .as_ref()
        .filter(|declared| declared.sealed_write() && !key_ring);
    if let Some(declared) = sealed_write {
        let Some(sealed) = sealed else {
            return Err(Failure::Refused(format!(
                "{} is end-to-end encrypted. Accept this change in the Aquamarine app, which encrypts it.",
                declared.install.name
            )));
        };
        if declared.updates()
            && extension_tools::changed_since_sealed(
                conn, account, ws.zone, declared, &args, &sealed,
            )
            .await?
        {
            return Err(refused(
                "This record changed since your device read it. Read it again and retry.",
            ));
        }
        // Applied or failed, the change is decided, so its text goes.
        let done = apply_logged(
            conn,
            action,
            ws,
            session,
            overwrite,
            &tool,
            &args,
            Some(&sealed),
        )
        .await?;
        forget_sealed_record(conn, action, &declared.sealed_summary()).await?;
        return Ok(done);
    }
    // Only the app's own changes: an MCP client's write to encrypted notes
    // runs unlogged with the client's keys and never comes here.
    if app && tool.extension.is_none() && seals_note(conn, account, name).await? {
        let Some(sealed) = sealed else {
            return Err(refused(
                "Your notes are end-to-end encrypted. Accept this change in the Aquamarine app, which encrypts it.",
            ));
        };
        let events = apply_sealed_note(conn, action, ws, &args, &sealed).await?;
        return Ok((events, None));
    }
    let sealed = sealed.filter(|_| name == "events_create");
    // This server holds no key ring, so an encrypted calendar always needs
    // the app to encrypt the event.
    if name == "events_create"
        && sealed.is_none()
        && sealed::current_version(conn, account, "calendar_events")
            .await?
            .is_some()
    {
        return Err(refused(
            "Your calendar is end-to-end encrypted. Accept this event in the Aquamarine app, which encrypts it.",
        ));
    }
    let done = apply_logged(
        conn,
        action,
        ws,
        session,
        overwrite,
        &tool,
        &args,
        sealed.as_ref(),
    )
    .await?;
    if sealed.is_some() && done.1.is_some() {
        forget_sealed_text(conn, action).await?;
        // Again: that wrote back the arguments `finish` trimmed for a failed
        // change of a keyed run.
        super::actions::forget_keyed(conn, &[action.id]).await?;
    }
    Ok(done)
}

const DAILY_NOTE_GONE: &str = "That day's note no longer exists. Read the day's note again.";

/// A note write in a workspace whose notes are end-to-end encrypted, saved
/// as the page the app sealed. The server
/// cannot read `sealed`, so it checks only that the page is the one the
/// change names. Applied or failed, the change then keeps none of its text.
/// A refusal the app can retry leaves the change waiting with its text.
async fn apply_sealed_note(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
    args: &Map<String, Value>,
    sealed: &SealedEvent,
) -> Result<Events, Failure> {
    let account = ws.account_id;
    let sent = &sealed.page;
    let named = args
        .get("id")
        .filter(|id| params::present(id))
        .map(params::to_s);
    // A browser task's results name the canvas they go on, or make one.
    let new_canvas = action.tool == RESULTS && named.is_none();
    let creates = action.tool == "notes_create" || new_canvas;
    // An append that names its note by `date`: the app finds or makes that
    // day's note, whose title the server cannot read.
    let daily = !creates && named.is_none();
    // A workflow's new note with no folder named goes in the "System" folder,
    // whose title only the device can read, so the device names it.
    let filed = creates
        && action.workflow_name.is_some()
        && !args.get("parent_id").is_some_and(params::present)
        && !args
            .get("kind")
            .is_some_and(|kind| kind == "folder" || kind == "section");
    let unprocessable = |message: &str| Failure::Api(params::invalid(&[message.to_string()]));
    if creates && !sent.created {
        return Err(unprocessable("Sealed must be a new page for a new note"));
    }
    if let Some(named) = &named
        && (sent.created || Uuid::parse_str(named).ok() != Some(sealed.id))
    {
        return Err(unprocessable("Sealed is not the note this change adds to"));
    }
    let mut written = Map::new();
    written.insert("ciphertext".into(), json!(sealed.ciphertext));
    written.insert("key_version".into(), json!(sealed.key_version));
    written.insert("category".into(), json!(sent.category));
    written.insert("date".into(), json!(sent.date));
    if let Some(names) = &sent.tag_names {
        written.insert("tag_names".into(), json!(names));
    }
    let written = Params(written);
    let mut attrs = Map::new();
    if creates {
        for key in ["parent_id", "kind", "template", super::agent::DRAFT] {
            if let Some(value) = args.get(key).filter(|v| params::present(v)) {
                attrs.insert(key.into(), value.clone());
            }
        }
    }
    if new_canvas {
        attrs.insert("kind".into(), json!(canvas::KIND));
    }
    if let Some(parent) = sent
        .parent_id
        .as_deref()
        .filter(|_| sent.created && (filed || !creates))
    {
        match workspace::find_id(conn, "pages", account, parent).await {
            Ok(parent) => attrs.insert("parent_id".into(), json!(parent.to_string())),
            Err(error) if error.status() == StatusCode::NOT_FOUND => {
                return Err(unprocessable("Parent is not a page of this workspace"));
            }
            Err(error) => return Err(error.into()),
        };
    }
    let folder = sent
        .folder
        .as_ref()
        .filter(|_| (daily || filed) && sent.created && sent.parent_id.is_none());
    if let Some(folder) = folder {
        attrs.insert("parent_id".into(), json!(folder.id.to_string()));
    }
    let base = match sent.base_updated_at.as_deref() {
        _ if sent.created => None,
        Some(base) => Some(time::parse_time(base, ws.zone).ok_or_else(params::bad_request)?),
        None => return Err(params::bad_request().into()),
    };
    sqlx::query("SAVEPOINT executor")
        .execute(&mut *conn)
        .await?;
    let mut changes = Changes::new(account);
    match action.suggested_by() {
        Some(client) => changes.by_mcp_client(client),
        None => changes.by_agent(),
    }
    changes.made_by_run(action.ai_run_id);
    let id = sealed.id.to_string();
    let saved = match base {
        None => {
            let made = match folder {
                Some(folder) => {
                    create_sealed(
                        conn,
                        account,
                        &mut changes,
                        folder.id,
                        &Params(Map::from_iter([("kind".into(), json!("folder"))])),
                        &Params(Map::from_iter([
                            ("ciphertext".into(), json!(folder.ciphertext)),
                            ("key_version".into(), json!(folder.key_version)),
                        ])),
                    )
                    .await
                }
                None => Ok(()),
            };
            match made {
                Ok(()) => {
                    create_sealed(
                        conn,
                        account,
                        &mut changes,
                        sealed.id,
                        &Params(attrs),
                        &written,
                    )
                    .await
                }
                Err(error) => Err(error),
            }
            .map(|()| Some(json!({ "kind": "archive_page", "id": id })))
        }
        Some(base) => {
            replace_sealed(
                conn,
                account,
                &mut changes,
                sealed.id,
                base,
                daily,
                &written,
            )
            .await
            .map(|was| {
                // Undo puts the earlier ciphertext back. The server
                // cannot read it, and it is deleted when Undo ends.
                Some(json!({
                    "kind": SEALED_PAGE_UNDO,
                    "id": id,
                    "ciphertext": was.ciphertext?,
                    "key_version": was.key_version?,
                    "category": was.category,
                    "date": was.date,
                    "tag_names": was.tag_names,
                    "updated_at": time::utc_micros_text(was.updated_at),
                }))
            })
        }
    };
    let mut undo = match saved {
        Ok(undo) => undo,
        Err(error) => {
            sqlx::query("ROLLBACK TO SAVEPOINT executor")
                .execute(&mut *conn)
                .await?;
            return match error.status() {
                // The device read the day's note and it is gone since, so
                // it finds or makes the note again and retries.
                StatusCode::NOT_FOUND if daily => Err(Failure::Refused(DAILY_NOTE_GONE.into())),
                // The note, or the folder a new note goes in, is gone.
                StatusCode::NOT_FOUND => {
                    let why = boxed(|| failed::sentence(conn, action, "not found")).await?;
                    finish(conn, action.id, None, None, Some(&why)).await?;
                    forget_sealed_note(conn, action.id, None).await?;
                    Ok(Events::new(account))
                }
                StatusCode::CONFLICT => Err(Failure::Refused(
                    error
                        .body()
                        .get("error")
                        .map(params::to_s)
                        .unwrap_or_default(),
                )),
                _ => Err(error.into()),
            };
        }
    };
    sqlx::query("RELEASE SAVEPOINT executor")
        .execute(&mut *conn)
        .await?;
    let events = changes.save(&mut *conn).await?;
    if let Some(Value::Object(fields)) = undo.as_mut().filter(|undo| undo["kind"] == "archive_page")
    {
        let digest = stamp(conn, ws, &Value::Object(fields.clone())).await?;
        fields.insert("stamp".into(), json!(digest));
    }
    // An earlier change to this note can no longer be undone: the note was
    // saved since. Its kept ciphertext goes now, not when its day is up.
    forget_page_undo(conn, account, sealed.id).await?;
    finish(conn, action.id, None, undo, None).await?;
    forget_sealed_note(conn, action.id, Some(sealed.id)).await?;
    Ok(events)
}

/// The run with its undo record, and the action marked applied or failed.
#[allow(clippy::too_many_arguments)]
async fn apply_logged(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
    session: Option<&Session>,
    overwrite: Overwrite,
    tool: &Tool,
    args: &Map<String, Value>,
    sealed: Option<&SealedEvent>,
) -> Result<(Events, Option<workspace::Reply>), Failure> {
    let account = ws.account_id;
    sqlx::query("SAVEPOINT executor")
        .execute(&mut *conn)
        .await?;
    let mut writes = writes_by(
        account,
        action.user_id,
        session,
        action.suggested_by(),
        action.workflow_name.as_deref(),
    );
    writes.run = action.ai_run_id;
    writes.by_run = action.saved_by_run;
    writes.changes.made_by_run(action.ai_run_id);
    writes.overwrite = overwrite;
    writes.source = action.source.as_ref().map(|source| source.0.clone());
    let ran = run_workspace(conn, ws, session, &mut writes, tool, args, sealed).await;
    let (reply, undo) = match ran {
        Ok(Some(done)) => done,
        Ok(None) => {
            sqlx::query("ROLLBACK TO SAVEPOINT executor")
                .execute(&mut *conn)
                .await?;
            let why = boxed(|| failed::sentence(conn, action, "not found")).await?;
            finish(conn, action.id, None, None, Some(&why)).await?;
            return Ok((Events::new(account), None));
        }
        Err(error) => return Err(error.into()),
    };
    if reply.error {
        sqlx::query("ROLLBACK TO SAVEPOINT executor")
            .execute(&mut *conn)
            .await?;
        // The text of the note that an outdated change would replace goes to
        // its caller only.
        let kept = match reply.text.split_once('\n') {
            Some((why, _)) if reply.outdated => why,
            _ => &reply.text,
        };
        let error = boxed(|| failed::sentence(conn, action, kept)).await?;
        let error: String = error.chars().take(500).collect();
        finish(conn, action.id, None, None, Some(&error)).await?;
        return Ok((Events::new(account), Some(reply)));
    }
    sqlx::query("RELEASE SAVEPOINT executor")
        .execute(&mut *conn)
        .await?;
    if let Some(run) = action.ai_run_id
        && tool.extension.is_none()
        && ["tasks_create", "events_create"].contains(&tool.name.as_str())
    {
        let event = (tool.name == "events_create")
            .then_some(reply.structured.as_ref())
            .flatten()
            .and_then(|event| Uuid::parse_str(event["id"].as_str()?).ok());
        boxed(|| journal::made_by_run(conn, account, run, event)).await?;
    }
    let maker = writes.changes.maker();
    let mut events = writes.changes.save(&mut *conn).await?;
    for page in writes.announce {
        events.extend(announce(conn, account, page, &maker).await?);
    }
    finish(conn, action.id, reply.structured.clone(), undo, None).await?;
    if let (Some(_), Some(run)) = (&action.source, action.ai_run_id) {
        boxed(|| origins::link_replies(conn, run)).await?;
    }
    Ok((events, Some(reply)))
}

/// The tool run with its undo record; `None` when a record it reads first is
/// gone, which Rails answers by failing the action.
async fn run_workspace(
    conn: &mut PgConnection,
    ws: &Ws,
    session: Option<&Session>,
    writes: &mut Writes,
    tool: &Tool,
    args: &Map<String, Value>,
    sealed: Option<&SealedEvent>,
) -> Result<Option<(workspace::Reply, Option<Value>)>, ApiError> {
    let name = tool.name.as_str();
    let dated = match daily_note(conn, ws, None, writes, tool, args).await? {
        Ok(dated) => dated,
        Err(refusal) => return Ok(Some((refusal, None))),
    };
    let made_daily = dated.as_ref().is_some_and(|(_, created)| *created);
    let args = dated.as_ref().map_or(args, |(args, _)| args);
    let id_key = if name == "notes_draft_answer" {
        "page_id"
    } else {
        "id"
    };
    let id = args.get(id_key).map(params::to_s).unwrap_or_default();
    let closes =
        name == "tasks_complete" || (name == "tasks_update" && tasks::closes(args.get("status")));
    if closes || name == "tasks_update" {
        tasks::lock_for_move(conn, ws, &id, args.get("parent_id"), closes).await?;
    }
    let before = match &tool.extension {
        Some(declared) => {
            let keys_from = session.map(KeySource::Token);
            extension_tools::snapshot(conn, ws.account_id, ws.zone, keys_from, declared, &id).await
        }
        // The append made the note, so its undo removes the note, as the
        // undo of `notes_create` does.
        None if made_daily => Ok(Some(json!({ "kind": "archive_page", "id": id }))),
        None => snapshot(conn, ws, writes.user, name, &id).await,
    };
    let before = match before {
        Ok(before) => before,
        Err(error) if error.status() == StatusCode::NOT_FOUND => return Ok(None),
        Err(error) => return Err(error),
    };
    let started = time::now();
    // The note words a new task is made from; the task has no such field.
    let source = (name == "tasks_create")
        .then(|| args.get("source_text").and_then(Value::as_str))
        .flatten()
        .map(str::to_string);
    let without_source;
    let args = if source.is_some() {
        without_source = {
            let mut rest = args.clone();
            rest.remove("source_text");
            rest
        };
        &without_source
    } else {
        args
    };
    let reply = match (sealed, &tool.extension) {
        (Some(sealed), Some(declared)) if declared.updates() => {
            extension_tools::update_sealed(
                conn,
                ws.account_id,
                ws.zone,
                &mut writes.changes,
                declared,
                args,
                sealed,
            )
            .await?
        }
        (Some(sealed), Some(declared)) => {
            extension_tools::create_sealed(
                conn,
                ws.account_id,
                ws.zone,
                &mut writes.changes,
                declared,
                args,
                sealed,
            )
            .await?
        }
        (Some(sealed), None) => {
            workspace::create_sealed_event(conn, ws, writes, args, sealed).await?
        }
        (None, _) => run(conn, ws, session, false, writes, tool, args).await?,
    };
    if reply.error {
        return Ok(Some((reply, None)));
    }
    // A sealed record's update or delete keeps no snapshot, so it has no undo.
    let made = match &tool.extension {
        Some(declared) if declared.creates() => "create",
        Some(_) => "",
        None => name,
    };
    let mut undo = before
        .or_else(|| writes.undo.take())
        .or_else(|| created(made, reply.structured.as_ref()));
    if closes && let Some(Value::Object(fields)) = undo.as_mut() {
        let spawned = spawned_ids(conn, ws, &id, started).await?;
        fields.insert("spawned".into(), json!(texts(&spawned)));
    }
    if let Some(Value::Object(fields)) = undo.as_mut() {
        let digest = stamp(conn, ws, &Value::Object(fields.clone())).await?;
        fields.insert("stamp".into(), json!(digest));
        if let Some(undo) = undo.as_mut().filter(|_| digest.is_some()) {
            fields::mark(conn, ws, undo).await?;
        }
    }
    // Undo gives the task back and stops the run the handoff started if it
    // has not begun; one that has begun goes on.
    if name == workspace::handoff::TOOL
        && let (Some(Value::Object(fields)), Some(run)) = (
            undo.as_mut(),
            reply.structured.as_ref().and_then(|r| r.get("run_id")),
        )
    {
        fields.insert("run".into(), run.clone());
    }
    if name == "meetings_tasks" {
        undo = meeting_links(conn, ws.account_id, writes, args, reply.structured.as_ref()).await?;
    }
    // What a run suggests from a meeting's note changes no line of the note.
    if let (Some(words), Some(Value::Object(fields))) = (source.as_deref(), undo.as_mut())
        && !meeting_notes::is_for(conn, writes.run).await?
    {
        let title = args.get("title").map(params::to_s).unwrap_or_default();
        let task_id = field(&Value::Object(fields.clone()), "id");
        if let Some(line) = link_line(
            conn,
            ws.account_id,
            &mut writes.changes,
            args,
            words,
            &task_id,
            &title,
        )
        .await?
        {
            fields.insert("line".into(), line);
        }
    }
    Ok(Some((reply, undo)))
}

/// Links each task a `meetings_tasks` run made in its note, where the
/// task's title occurs once, and answers the undo that removes the tasks and
/// the links; `None` when the run made none.
pub(super) async fn meeting_links(
    conn: &mut PgConnection,
    account: Uuid,
    writes: &mut Writes,
    args: &Map<String, Value>,
    result: Option<&Value>,
) -> Result<Option<Value>, ApiError> {
    let made = result
        .and_then(|r| r.get("created"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut ids = Vec::new();
    let mut lines = Vec::new();
    for task in &made {
        let (id, title) = (field(task, "id"), field(task, "title"));
        if let Some(line) = link_line(
            conn,
            account,
            &mut writes.changes,
            args,
            &title,
            &id,
            &title,
        )
        .await?
        {
            lines.push(line);
        }
        ids.push(id);
    }
    Ok((!ids.is_empty()).then(|| json!({ "kind": "destroy_tasks", "ids": ids, "lines": lines })))
}

/// Ends a change as applied, or as failed with `error`.
async fn finish(
    conn: &mut PgConnection,
    id: Uuid,
    result: Option<Value>,
    undo: Option<Value>,
    error: Option<&str>,
) -> Result<(), ApiError> {
    let status = match error {
        Some(_) => ActionStatus::Failed,
        None => ActionStatus::Applied,
    };
    if status == ActionStatus::Applied {
        sources::recorded(conn, id, result.as_ref()).await?;
    }
    let now = time::now();
    let done = sqlx::query(&format!(
        "UPDATE ai_actions SET status = $2, error = $3, result = COALESCE($4, result), \
         undo = COALESCE($5, undo), \
         applied_at = CASE WHEN $2 = 'applied' THEN $6 ELSE applied_at END, updated_at = $6 \
         WHERE id = $1 AND {VALID}"
    ))
    .bind(id)
    .bind(status.as_str())
    .bind(error)
    .bind(result)
    .bind(undo)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    saved(&done)?;
    if status == ActionStatus::Failed {
        super::actions::forget_keyed(conn, &[id]).await?;
    }
    Ok(())
}

/// What the member sees while nobody knows whether `service` made a change.
pub(super) fn not_confirmed(service: &str) -> String {
    format!(
        "{service} didn’t confirm this change. If it’s already there, dismiss it. If not, accept it again."
    )
}

/// A change of another service, marked on its row as being saved.
pub(super) struct Claimed {
    action: Uuid,
    server: servers::Stored,
    tool: String,
    arguments: Value,
    /// Its `send_started_at`, which no other call of the change has.
    at: NaiveDateTime,
    before: Before,
    /// The run whose change the member accepted.
    accepted: Option<Uuid>,
}

/// Marks `action`, locked in `conn`'s transaction, as being saved. Once that
/// is committed, `call_claimed` calls the service. A mark that a crash or a
/// restart left ends as one of a message does (`reply::Claim`). `again`: the
/// member repeats a call after seeing that its result is not known.
pub(super) async fn claim_remote(
    conn: &mut PgConnection,
    action: &Action,
    accepted: Option<Uuid>,
    again: bool,
) -> Result<Claimed, Failure> {
    if let Some(refusal) = action.decided() {
        return Err(Failure::Refused(refusal));
    }
    match action.claim() {
        Claim::Sending => return Err(refused(BEING_SAVED)),
        Claim::Unconfirmed if !again => return Err(Failure::Refused(action.not_confirmed())),
        _ => {}
    }
    let (server_id, remote_name) = action
        .tool
        .split_once("__")
        .map_or((action.tool.as_str(), ""), |(s, r)| (s, r));
    let loaded = match action.remote_mcp_server_id {
        Some(id) => servers::load(conn, id).await?,
        None => None,
    };
    let Some((server, _)) = loaded
        .filter(|(server, owner)| server.id.to_string() == server_id && *owner == action.user_id)
    else {
        return Err(refused("The server for this change was removed."));
    };
    if !server.enabled {
        return Err(Failure::Refused(format!(
            "{} is turned off.",
            server.name()
        )));
    }
    let at = time::now();
    let marked = sqlx::query(&format!(
        "UPDATE ai_actions SET send_started_at = $2, error = NULL, updated_at = $2 \
         WHERE id = $1 AND {VALID}"
    ))
    .bind(action.id)
    .bind(at)
    .execute(&mut *conn)
    .await?;
    saved(&marked)?;
    Ok(Claimed {
        action: action.id,
        tool: remote_name.to_string(),
        arguments: action.arguments.clone(),
        server,
        at,
        before: action.before(),
        accepted,
    })
}

/// Calls the service of a committed claim, holding no connection meanwhile,
/// and writes how it ended. A result nobody knows leaves the change waiting
/// with its mark, so that nothing repeats the call unasked.
pub(super) async fn call_claimed(pool: &PgPool, claimed: Claimed) -> Result<(), ApiError> {
    let pool = pool.clone();
    // Its own task: a client that goes away does not stop the outcome from
    // being written.
    tokio::spawn(async move {
        let Claimed { server, tool, .. } = &claimed;
        let called = match servers::call(&pool, server, tool, claimed.arguments.clone()).await {
            Ok(called) => called,
            Err(error) => {
                claimed.before.put_back(&pool, claimed.action, claimed.at).await?;
                return Err(error);
            }
        };
        if let Err(failed) = &called
            && failed.unknown
        {
            tracing::warn!(action = %claimed.action, error = %failed.message, "a service did not confirm a change");
            sqlx::query(
                "UPDATE ai_actions SET error = $3, updated_at = $4 \
                 WHERE id = $1 AND send_started_at = $2 AND status = 'proposed'",
            )
            .bind(claimed.action)
            .bind(claimed.at)
            .bind(not_confirmed(server.name()))
            .bind(time::now())
            .execute(&pool)
            .await?;
            return Ok(());
        }
        let called = called.map_err(|failed| failed.message);
        let called = match server.reached().is_some_and(Service::mail) {
            true => mail::answer(server, called)
                .map(|text| (text, false))
                .map_err(|failed| failed.message),
            false => called,
        };
        let shortened = |text: &str| servers::first(text, 500);
        let (error, answer) = match called {
            Ok((text, false)) => (None, Some(text)),
            Ok((text, true)) => {
                let error = failed::answered(server.name(), &text);
                (Some(shortened(&error)), Some(text))
            }
            Err(message) => (Some(shortened(&message)), None),
        };
        let status = match error {
            Some(_) => ActionStatus::Failed,
            None => ActionStatus::Applied,
        };
        let result =
            answer.map(|text| json!({ "text": servers::first(kept(tool, &text), RESULT_LIMIT) }));
        let now = time::now();
        let mut conn = pool.acquire().await?;
        // Whatever happened to the change meanwhile, one that was made is
        // recorded as made. A refusal says nothing of an earlier call that
        // was not confirmed, so that one's mark comes back.
        sqlx::query(
            "UPDATE ai_actions SET \
             status = CASE WHEN status = 'proposed' OR $3 = 'applied' THEN $3 ELSE status END, \
             result = COALESCE($4, result), error = $5, \
             applied_at = CASE WHEN $4 IS NULL THEN applied_at ELSE $6 END, \
             send_started_at = $7, updated_at = $6 \
             WHERE id = $1 AND send_started_at = $2",
        )
        .bind(claimed.action)
        .bind(claimed.at)
        .bind(status.as_str())
        .bind(result)
        .bind(error)
        .bind(now)
        .bind(claimed.before.mark.filter(|_| status == ActionStatus::Failed))
        .execute(&mut *conn)
        .await?;
        // The change is made and recorded, so a failure here is not the
        // member's to see.
        if let Err(error) = super::auto_offer::after_accept(&mut conn, claimed.accepted).await {
            tracing::error!(action = %claimed.action, error = %error.body(), "the offer to run on Auto could not be checked");
        }
        Ok(())
    })
    .await
    .map_err(|_| ApiError::internal())?
}

/// `snapshot`: what a change will replace, read before it runs; `None` for
/// a create, whose undo depends on the id it makes.
async fn snapshot(
    conn: &mut PgConnection,
    ws: &Ws,
    user: Option<Uuid>,
    name: &str,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    let account = ws.account_id;
    Ok(Some(match name {
        RESULTS if id.is_empty() => return Ok(None),
        RESULTS
        | "notes_update"
        | "notes_append"
        | "notes_upsert"
        | "notes_replace_section"
        | super::rule_passes::REPLACE_LINE
        | workspace::in_place::INSERT_AFTER
        | "notes_move"
        | "notes_add_card"
        | "notes_edit_canvas"
        | "notes_draft_answer" => {
            let page = workspace::note_for_update(conn, account, id).await?;
            json!({ "kind": "page", "id": page.to_string(), "attrs": page_attrs(conn, page).await? })
        }
        "notes_archive" => {
            let page = workspace::note_for_update(conn, account, id).await?;
            let children: Vec<Uuid> = sqlx::query_scalar(
                "SELECT c.id FROM pages p JOIN pages c ON c.parent_id = p.id \
                 WHERE p.id = $1 AND p.kind <> 'page' AND c.archived_at IS NULL \
                 ORDER BY c.position, c.created_at",
            )
            .bind(page)
            .fetch_all(&mut *conn)
            .await?;
            json!({ "kind": "unarchive", "id": page.to_string(), "children": texts(&children) })
        }
        "projects_update" | "projects_archive" => {
            let project = projects::find(conn, account, id).await?;
            json!({
                "kind": "project",
                "id": project.id.to_string(),
                "attrs": project_attrs(&project),
            })
        }
        "tasks_update"
        | "tasks_complete"
        | "tasks_reopen"
        | "tasks_pause"
        | "tasks_resume"
        | "tasks_unschedule"
        | workspace::handoff::TOOL => {
            // Locked until the change is saved, so the undo puts back what
            // the change wrote over.
            let task = tasks::find_for_update(conn, ws, id).await?;
            json!({ "kind": "task", "id": task.id.to_string(), "attrs": task_attrs(conn, &task).await? })
        }
        "events_update" => {
            let event = workspace::find_id(conn, "calendar_events", account, id).await?;
            json!({ "kind": "event", "id": event.to_string(), "reminder_user": user,
                "attrs": event_attrs(conn, event, user).await? })
        }
        "events_delete" => {
            let event = workspace::find_id(conn, "calendar_events", account, id).await?;
            let links = sqlx::query(
                "SELECT connection_id, external_id, external_version, pushed_at, pulled_at \
                 FROM sync_links WHERE record_type = 'CalendarEvent' AND record_id = $1 \
                 ORDER BY created_at, id",
            )
            .bind(event)
            .fetch_all(&mut *conn)
            .await?
            .iter()
            .map(|row| {
                Ok(json!({
                    "connection_id": row.try_get::<Uuid, _>("connection_id")?.to_string(),
                    "external_id": row.try_get::<String, _>("external_id")?,
                    "external_version": row.try_get::<Option<String>, _>("external_version")?,
                    "pushed_at": row.try_get::<Option<NaiveDateTime>, _>("pushed_at")?.map(time::utc_micros_text),
                    "pulled_at": row.try_get::<Option<NaiveDateTime>, _>("pulled_at")?.map(time::utc_micros_text),
                }))
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()?;
            // Deleting a repeating event deletes the events that replace
            // single occurrences of it, so undo needs them too.
            let replaced: Vec<Uuid> = sqlx::query_scalar(
                "SELECT id FROM calendar_events WHERE account_id = $1 AND series_id = $2 \
                 ORDER BY starts_at, id",
            )
            .bind(account)
            .bind(event)
            .fetch_all(&mut *conn)
            .await?;
            let mut occurrences = Vec::with_capacity(replaced.len());
            for id in replaced {
                let mut attrs = event_attrs(conn, id, None).await?;
                attrs["id"] = Value::String(id.to_string());
                occurrences.push(attrs);
            }
            json!({
                "kind": "recreate_event",
                "was": event,
                "attrs": event_attrs(conn, event, None).await?,
                "links": links,
                "occurrences": occurrences,
            })
        }
        _ => return Ok(None),
    }))
}

fn read_at(value: &Value) -> Option<NaiveDateTime> {
    value
        .as_str()
        .and_then(|s| NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.fZ").ok())
}

async fn tag_names(
    conn: &mut PgConnection,
    record_type: &str,
    id: Uuid,
) -> Result<String, sqlx::Error> {
    Ok(tags::names(conn, record_type, &[id])
        .await?
        .remove(&id)
        .unwrap_or_default()
        .join(", "))
}

/// `PAGE_ATTRS` and `tag_names`.
pub(super) async fn page_attrs(conn: &mut PgConnection, id: Uuid) -> Result<Value, sqlx::Error> {
    let row =
        sqlx::query("SELECT title, body, parent_id, position, favorite FROM pages WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *conn)
            .await?;
    Ok(json!({
        "title": row.try_get::<Option<String>, _>("title")?,
        "body": row.try_get::<Option<String>, _>("body")?,
        "parent_id": row.try_get::<Option<Uuid>, _>("parent_id")?.map(|p| p.to_string()),
        "position": row.try_get::<Option<i32>, _>("position")?,
        "favorite": row.try_get::<bool, _>("favorite")?,
        "tag_names": tag_names(conn, "Page", id).await?,
    }))
}

/// `TASK_ATTRS` and `tag_names`.
pub(super) async fn task_attrs(
    conn: &mut PgConnection,
    task: &tasks::Stored,
) -> Result<Value, sqlx::Error> {
    let f = &task.f;
    Ok(json!({
        "title": f.title,
        "notes": f.notes,
        "priority": f.priority,
        "due_on": f.due_on.map(|d| d.format("%Y-%m-%d").to_string()),
        "scheduled_at": f.scheduled_at.map(time::utc_micros_text),
        "time_id": f.time_id,
        "other_times": Some(&f.other_times).filter(|times| !times.is_empty()),
        "duration_minutes": f.duration_minutes,
        "reminder_minutes": f.reminder_minutes,
        "assignee_id": f.assignee_id.map(|a| a.to_string()),
        "snoozed_until": f.snoozed_until.map(time::utc_micros_text),
        "blocked_by": f.blocked_by.iter().map(Uuid::to_string).collect::<Vec<_>>(),
        "project_id": f.project_id.map(|p| p.to_string()),
        "page_id": f.page_id.map(|p| p.to_string()),
        "source_anchor": f.source_anchor,
        "parent_id": f.parent_id.map(|p| p.to_string()),
        "status": f.status,
        "completed_at": f.completed_at.map(time::utc_micros_text),
        "paused_at": f.paused_at.map(time::utc_micros_text),
        "board_column": f.board_column,
        "record_refs": f.record_refs,
        "source": f.source,
        "tag_names": tag_names(conn, "Task", task.id).await?,
    }))
}

fn project_attrs(project: &projects::Stored) -> Value {
    json!({
        "name": project.name,
        "color": project.color,
        "keyword": project.keyword,
        "other_names": project.other_names,
        "page_id": project.page_id.map(|p| p.to_string()),
        "archived_at": project.archived_at.map(time::utc_micros_text),
    })
}

/// `EVENT_ATTRS` and `tag_names`, as event params, with the reminder that
/// `user` chose.
async fn event_attrs(
    conn: &mut PgConnection,
    id: Uuid,
    user: Option<Uuid>,
) -> Result<Value, sqlx::Error> {
    let row = sqlx::query(
        "SELECT title, starts_at, ends_at, all_day, location, meeting_url, description, \
         record_refs, source, task_id, recurrence, excluded_dates, timezone, series_id, \
         original_date, outside_text_from(account_id, id) AS outside_from \
         FROM calendar_events WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    let refs: String = row.try_get("record_refs")?;
    let mut attrs = json!({
        "id": id,
        "title": row.try_get::<String, _>("title")?,
        "starts_at": time::utc_micros_text(row.try_get("starts_at")?),
        "ends_at": time::utc_micros_text(row.try_get("ends_at")?),
        "all_day": row.try_get::<bool, _>("all_day")?,
        "location": row.try_get::<Option<String>, _>("location")?,
        "meeting_url": row.try_get::<Option<String>, _>("meeting_url")?,
        "description": row.try_get::<Option<String>, _>("description")?,
        "record_refs": refs.split(',').filter(|r| !r.is_empty()).collect::<Vec<_>>(),
        "source": row.try_get::<String, _>("source")?,
        "task_id": row.try_get::<Option<Uuid>, _>("task_id")?.map(|t| t.to_string()),
        "recurrence": row.try_get::<Option<String>, _>("recurrence")?,
        "excluded_dates": row.try_get::<String, _>("excluded_dates")?,
        "timezone": row.try_get::<Option<String>, _>("timezone")?,
        "series_id": row.try_get::<Option<Uuid>, _>("series_id")?.map(|s| s.to_string()),
        "original_date": row
            .try_get::<Option<chrono::NaiveDate>, _>("original_date")?
            .map(|d| d.to_string()),
        "outside_from": row.try_get::<Option<Uuid>, _>("outside_from")?.map(|c| c.to_string()),
        "tag_names": tag_names(conn, "CalendarEvent", id).await?,
    });
    if let Some(user) = user {
        attrs["reminder"] = Value::Null;
        reminders::show_choices(conn, user, [&mut attrs]).await?;
    }
    attrs.as_object_mut().map(|attrs| attrs.remove("id"));
    Ok(attrs)
}

/// `spawned_ids`: the next occurrence a repeating task made when it was
/// completed.
async fn spawned_ids(
    conn: &mut PgConnection,
    ws: &Ws,
    id: &str,
    started: NaiveDateTime,
) -> Result<Vec<Uuid>, ApiError> {
    let task = tasks::find(conn, ws, id).await?;
    Ok(sqlx::query_scalar(
        "SELECT id FROM tasks WHERE account_id = $1 AND spawned_from_id = $2 AND created_at >= $3",
    )
    .bind(ws.account_id)
    .bind(task.id)
    .bind(started)
    .fetch_all(&mut *conn)
    .await?)
}

/// `created`: the undo of a create.
fn created(name: &str, result: Option<&Value>) -> Option<Value> {
    let id = result
        .and_then(|r| r.get("id"))
        .cloned()
        .unwrap_or(Value::Null);
    let kind = match name {
        "notes_create" | "notes_restore" | RESULTS => "archive_page",
        "projects_create" => "destroy_project",
        "tasks_create" => "destroy_task",
        "events_create" => "destroy_event",
        "create" => "destroy_extension_record",
        _ => return None,
    };
    Some(json!({ "kind": kind, "id": id }))
}

/// The Markdown of a link to a task, as the app writes it for a task
/// suggestion (`referenceMarkdown` in the client).
fn task_link(title: &str, task_id: &str) -> String {
    let label = title
        .split(['\n', '\r'])
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        "[{}](aquamarine:aquamarine/task-{task_id})",
        escaped(label.trim())
    )
}

/// Where `words` start in `body`, when they occur exactly once.
fn once(body: &str, words: &str) -> Option<usize> {
    if words.trim().is_empty() {
        return None;
    }
    let mut found = body.match_indices(words).map(|(at, _)| at);
    let at = found.next()?;
    found.next().is_none().then_some(at)
}

/// The body of a plaintext note; `None` for a sealed, archived or missing one.
async fn plain_body(
    conn: &mut PgConnection,
    account: Uuid,
    page_id: &str,
) -> Result<Option<String>, ApiError> {
    let Ok(id) = Uuid::parse_str(page_id) else {
        return Ok(None);
    };
    let body: Option<Option<String>> = sqlx::query_scalar(
        "SELECT body FROM pages WHERE account_id = $1 AND id = $2 AND ciphertext IS NULL AND archived_at IS NULL",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(body.flatten())
}

/// What is wrong with a proposed task's `source_text`, checked when the
/// model proposes it so that it can quote the note again. An encrypted note
/// can't be read here, so its words are only checked when the task is made.
pub(super) async fn source_problem(
    conn: &mut PgConnection,
    account: Uuid,
    args: &Map<String, Value>,
) -> Result<Option<&'static str>, ApiError> {
    let Some(words) = args.get("source_text").and_then(Value::as_str) else {
        return Ok(None);
    };
    let Some(page_id) = args
        .get("page_id")
        .map(params::to_s)
        .filter(|id| !id.is_empty())
    else {
        return Ok(Some(
            "source_text needs page_id, the note the words are in.",
        ));
    };
    let Some(body) = plain_body(conn, account, &page_id).await? else {
        return Ok(None);
    };
    Ok(match body.matches(words).count() {
        _ if words.trim().is_empty() => {
            Some("source_text is empty. Copy the note's words, or leave source_text out.")
        }
        0 => Some(
            "source_text isn't in the note word for word. Copy it exactly from the note, or leave it out.",
        ),
        1 => None,
        _ => Some(
            "source_text occurs more than once in the note. Quote more of the line so it occurs once, or leave it out.",
        ),
    })
}

/// Why the change `name` with `args` would nest tasks deeper than the app
/// shows, checked when it is proposed so that the model can correct it.
pub(super) async fn depth_problem(
    conn: &mut PgConnection,
    account: Uuid,
    name: &str,
    args: &Map<String, Value>,
) -> Result<Option<&'static str>, ApiError> {
    let text = |key: &str| args.get(key).map(params::to_s).unwrap_or_default();
    let id = |key: &str| Uuid::parse_str(text(key).trim()).ok();
    let task = match name {
        merges::TASKS_MERGE => {
            return Ok(match (id("id"), id("from")) {
                (Some(into), Some(from)) => {
                    merges::depth_problem(conn, account, into, from).await?
                }
                _ => None,
            });
        }
        "tasks_create" => None,
        "tasks_update" => id("id"),
        _ => return Ok(None),
    };
    let named = json!(text("parent_id"));
    let Some(parent) = id("parent_id").or(super::actions::references(&named).pop()) else {
        return Ok(None);
    };
    // The parent can be a change that has still to make its task.
    let nested: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM ai_actions WHERE id = $1 AND account_id = $2 \
         AND btrim(arguments->>'parent_id') <> '')",
    )
    .bind(parent)
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    if nested {
        return Ok(Some(tasks::UNDER_SUBTASK));
    }
    Ok(tasks::depth_problem(conn, account, task, parent).await?)
}

/// Links the new task at `words` in the note that `args` name (see
/// [`link_task`]) and returns what its undo needs. Only a plaintext note
/// holding the words once changes; the task is made either way. A journal
/// entry gets no words that its writer didn't write, so no link goes after it.
async fn link_line(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    args: &Map<String, Value>,
    words: &str,
    task_id: &str,
    title: &str,
) -> Result<Option<Value>, ApiError> {
    let page_id = &args.get("page_id").map(params::to_s).unwrap_or_default();
    lock(conn, account, page_id).await?;
    let Some(body) = plain_body(conn, account, page_id).await? else {
        return Ok(None);
    };
    let Some(at) = once(&body, words) else {
        return Ok(None);
    };
    let link = task_link(title, task_id);
    let Some(linked) = link_task(&body, at..at + words.len(), title, &link) else {
        return Ok(None);
    };
    if linked.words.is_empty() && args.get("source_anchor").is_some_and(params::present) {
        return Ok(None);
    }
    // A canvas is JSON, which some links would break.
    if canvas::problem(&body).is_none() && canvas::problem(&linked.body).is_some() {
        return Ok(None);
    }
    let mut attrs = Map::new();
    attrs.insert("body".into(), json!(linked.body));
    save_page(conn, account, changes, None, Some(page_id), &Params(attrs)).await?;
    Ok(Some(
        json!({ "page_id": page_id, "words": linked.words, "link": linked.link }),
    ))
}

/// Puts the words back where `link_line` linked them, if the link is still
/// there once; an edited note keeps the link. `undo` has locked the note.
async fn unlink_line(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    line: &Value,
) -> Result<(), ApiError> {
    let (page_id, words, link) = (
        field(line, "page_id"),
        field(line, "words"),
        field(line, "link"),
    );
    let Some(body) = plain_body(conn, account, &page_id).await? else {
        return Ok(());
    };
    let Some(at) = once(&body, &link) else {
        return Ok(());
    };
    let next = format!("{}{words}{}", &body[..at], &body[at + link.len()..]);
    let mut attrs = Map::new();
    attrs.insert("body".into(), json!(next));
    save_page(conn, account, changes, None, Some(&page_id), &Params(attrs)).await?;
    Ok(())
}

fn texts(ids: &[Uuid]) -> Vec<String> {
    ids.iter().map(Uuid::to_string).collect()
}

fn uuids(value: Option<&Value>) -> Vec<Uuid> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().and_then(|s| Uuid::parse_str(s).ok()))
        .collect()
}

/// The tasks that undoing `undo` deletes; every task under them goes too.
fn removed(undo: &Value) -> Vec<Uuid> {
    match undo.get("kind").and_then(Value::as_str) {
        Some("task") => uuids(undo.get("spawned")),
        Some("destroy_task") => Uuid::parse_str(&field(undo, "id")).into_iter().collect(),
        Some("destroy_tasks") => uuids(undo.get("ids")),
        _ => Vec::new(),
    }
}

/// What tells one state of a record from another.
#[derive(Clone, Copy, PartialEq)]
enum By {
    /// When it was last saved.
    Saved,
    /// What it holds, which an edit that was undone leaves as it was.
    Contents,
}

/// What a row holds that isn't an edit of it: when it was saved, its place in
/// a list, ids that change when a deleted event comes back, and what the
/// server keeps for itself.
const NOT_CONTENTS: &[&str] = &[
    "id",
    "created_at",
    "updated_at",
    "edited_at",
    "edited_by",
    "archived_at",
    "position",
    "series_id",
    "facts_edited_at",
    "facts_tries",
    "facts_retry_at",
    "estimated_minutes",
    "reminded_at",
    "reminded_for",
    "outside_from",
    "untrusted",
    // Encrypted at rest, each time in another way.
    "data",
];

/// What `edited_at` of a page leaves out too.
const NOT_PAGE_CONTENTS: &[&str] = &["parent_id", "favorite", "draft", "template"];

/// `stamp`: a digest of every record undo would write, taken right after the
/// change, so undo can tell whether anyone edited them since. Tags are
/// included on their own because a tag edit leaves `updated_at` alone.
/// `None` when the record is gone.
async fn stamp(conn: &mut PgConnection, ws: &Ws, undo: &Value) -> Result<Option<String>, ApiError> {
    let records = if undo.get("kind").and_then(Value::as_str) == Some(merges::MANY) {
        // Each part that keeps a stamp; one whose record is gone makes the
        // whole undo gone.
        let mut all = Vec::new();
        for step in undo["steps"].as_array().into_iter().flatten() {
            if !stamped_kind(step) {
                continue;
            }
            match Box::pin(stamp_records(conn, ws, step, By::Saved)).await? {
                Some(records) => all.extend(records),
                None => return Ok(None),
            }
        }
        all
    } else {
        match stamp_records(conn, ws, undo, By::Saved).await? {
            Some(records) => records,
            None => return Ok(None),
        }
    };
    Ok(Some(fields::digest(&json!(records))))
}

/// Whether [`stamp_records`] stamps an undo of this kind.
fn stamped_kind(undo: &Value) -> bool {
    matches!(
        undo.get("kind").and_then(Value::as_str),
        Some(
            "page"
                | "unarchive"
                | "archive_page"
                | "task"
                | "destroy_task"
                | "project"
                | "destroy_project"
                | "event"
                | "destroy_event"
                | "extension_record"
                | "destroy_extension_record"
        )
    )
}

/// The records [`stamp`] digests for one undo, first the one it names; `None`
/// when it keeps no stamp or its record is gone.
async fn stamp_records(
    conn: &mut PgConnection,
    ws: &Ws,
    undo: &Value,
    by: By,
) -> Result<Option<Vec<Value>>, ApiError> {
    let (table, record_type) = match undo.get("kind").and_then(Value::as_str) {
        Some("page" | "unarchive" | "archive_page") => ("pages", "Page"),
        Some("task" | "destroy_task") => ("tasks", "Task"),
        Some("project" | "destroy_project") => ("projects", "Project"),
        Some("event" | "destroy_event") => ("calendar_events", "CalendarEvent"),
        Some("extension_record" | "destroy_extension_record") => {
            ("extension_records", crate::changes::EXTENSION_RECORD)
        }
        _ => return Ok(None),
    };
    let Some(id) = undo
        .get("id")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        return Ok(None);
    };
    // Undoing a created page removes it, so only an edit of its content
    // stops that: moving it into a folder does not.
    let content_only = undo.get("kind").and_then(Value::as_str) == Some("archive_page");
    let first = if content_only {
        stamped_content(conn, ws, id, by).await?
    } else {
        stamped(conn, ws, table, record_type, &[id], by)
            .await?
            .pop()
    };
    let Some(mut first) = first else {
        return Ok(None);
    };
    if by == By::Contents && table == "extension_records" {
        // Not readable once it is encrypted or its extension is gone.
        let held = extension_tools::present(conn, ws.account_id, ws.zone, &id.to_string()).await;
        match held {
            Ok((payload, _)) => first = json!([first, payload]),
            Err(error) if error.status().is_client_error() => {}
            Err(error) => return Err(error),
        }
    }
    let mut records = vec![first];
    if undo.get("kind").and_then(Value::as_str) == Some("unarchive") {
        let children = uuids(undo.get("children"));
        records.extend(stamped(conn, ws, "pages", "Page", &children, by).await?);
    }
    let spawned = uuids(undo.get("spawned"));
    if !spawned.is_empty() {
        records.extend(stamped(conn, ws, "tasks", "Task", &spawned, by).await?);
    }
    let below = tasks::below(conn, ws.account_id, &removed(undo)).await?;
    records.extend(stamped(conn, ws, "tasks", "Task", &below, by).await?);
    // Deleted with the repeating event.
    if undo.get("kind").and_then(Value::as_str) == Some("destroy_event") {
        let replaced: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM calendar_events WHERE account_id = $1 AND series_id = $2",
        )
        .bind(ws.account_id)
        .bind(id)
        .fetch_all(&mut *conn)
        .await?;
        records.extend(stamped(conn, ws, table, record_type, &replaced, by).await?);
    }
    // A member's own reminder leaves the event's row as it is.
    if let Ok(user) = Uuid::parse_str(&field(undo, "reminder_user")) {
        let mut own = json!({ "id": id });
        reminders::show_choices(conn, user, [&mut own]).await?;
        if by == By::Contents {
            own.as_object_mut().map(|own| own.remove("id"));
        }
        records.push(own);
    }
    Ok(Some(records))
}

/// SQL for a digest of what row `r` holds but the columns in `$3`, and of
/// whether it is archived.
const HELD: &str = "encode(sha256(convert_to(concat(to_jsonb(r) - $3::text[], \
     to_jsonb(r) ->> 'archived_at' IS NULL), 'UTF8')), 'hex')";

/// `[id, updated_at.iso8601(6), parent_id, tag_names]` for each record found,
/// ordered by id, or what it holds and its tags. The rows stay locked, so an
/// undo that compared them writes back over nothing saved since.
async fn stamped(
    conn: &mut PgConnection,
    ws: &Ws,
    table: &'static str,
    record_type: &str,
    ids: &[Uuid],
    by: By,
) -> Result<Vec<Value>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let parent = if matches!(table, "calendar_events" | "extension_records" | "projects") {
        "NULL::uuid"
    } else {
        "parent_id"
    };
    let rows = sqlx::query(&format!(
        "SELECT id, updated_at, {parent} AS parent_id, {HELD} AS held FROM {table} r \
         WHERE account_id = $1 AND id = ANY($2) ORDER BY id FOR UPDATE"
    ))
    .bind(ws.account_id)
    .bind(ids)
    .bind(NOT_CONTENTS)
    .fetch_all(&mut *conn)
    .await?;
    let found: Vec<Uuid> = rows
        .iter()
        .map(|r| r.try_get("id"))
        .collect::<Result<_, _>>()?;
    let mut names = tags::names(conn, record_type, &found).await?;
    rows.iter()
        .map(|row| {
            let id: Uuid = row.try_get("id")?;
            let at: NaiveDateTime = row.try_get("updated_at")?;
            let tags = names.remove(&id).unwrap_or_default().join(", ");
            if by == By::Contents {
                return Ok(json!([row.try_get::<String, _>("held")?, tags]));
            }
            Ok(json!([
                id.to_string(),
                iso8601(at, ws.zone),
                row.try_get::<Option<Uuid>, _>("parent_id")?
                    .map(|p| p.to_string()),
                tags,
            ]))
        })
        .collect()
}

/// `[id, edited_at.iso8601(6), tag_names]` for a page: what changes when its
/// content does, leaving out its folder, position and `updated_at`. Locked
/// as `stamped` locks.
async fn stamped_content(
    conn: &mut PgConnection,
    ws: &Ws,
    id: Uuid,
    by: By,
) -> Result<Option<Value>, sqlx::Error> {
    let Some(row) = sqlx::query(&format!(
        "SELECT edited_at, {HELD} AS held FROM pages r \
         WHERE account_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(ws.account_id)
    .bind(id)
    .bind([NOT_CONTENTS, NOT_PAGE_CONTENTS].concat())
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };
    let at: NaiveDateTime = row.try_get("edited_at")?;
    let mut names = tags::names(conn, "Page", &[id]).await?;
    let tags = names.remove(&id).unwrap_or_default().join(", ");
    if by == By::Contents {
        return Ok(Some(json!([row.try_get::<String, _>("held")?, tags])));
    }
    Ok(Some(json!([id.to_string(), iso8601(at, ws.zone), tags])))
}

/// `iso8601(6)` in the workspace's zone.
fn iso8601(at: NaiveDateTime, zone: Tz) -> String {
    let local = zone.from_utc_datetime(&at);
    if zone == Tz::UTC {
        local.format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string()
    } else {
        local.format("%Y-%m-%dT%H:%M:%S%.6f%:z").to_string()
    }
}

/// Adds to `notes` each note that undoing `undo` changes.
fn notes_changed(undo: &Value, notes: &mut BTreeSet<Uuid>) {
    let id = |value: &Value, key: &str| Uuid::parse_str(&field(value, key)).ok();
    match undo.get("kind").and_then(Value::as_str) {
        Some(merges::MANY) => {
            for step in undo["steps"].as_array().into_iter().flatten() {
                notes_changed(step, notes);
            }
        }
        Some("page" | "unarchive" | "archive_page") => {
            notes.extend(id(undo, "id"));
            notes.extend(uuids(undo.get("children")));
        }
        Some("destroy_task") => notes.extend(undo.get("line").and_then(|l| id(l, "page_id"))),
        Some("destroy_tasks") => {
            let lines = undo.get("lines").and_then(Value::as_array);
            notes.extend(lines.into_iter().flatten().filter_map(|l| id(l, "page_id")));
        }
        _ => {}
    }
}

/// Adds to `changed` each task that undoing `undo` changes, and to `parents`
/// each one it puts a task under or links a task to.
fn tasks_changed(undo: &Value, changed: &mut Vec<Uuid>, parents: &mut Vec<Uuid>) {
    let id = |value: &Value, key: &str| Uuid::parse_str(&field(value, key)).ok();
    changed.extend(removed(undo));
    match undo.get("kind").and_then(Value::as_str) {
        Some(merges::MANY) => {
            for step in undo["steps"].as_array().into_iter().flatten() {
                tasks_changed(step, changed, parents);
            }
        }
        Some("task") => {
            changed.extend(id(undo, "id"));
            parents.extend(id(&undo["attrs"], "parent_id"));
        }
        _ => {
            if let Some((links, waiting)) = merges::recreates(undo) {
                parents.extend(links);
                changed.extend(waiting);
            }
        }
    }
}

/// Locks the notes and tasks that undoing `undos` changes, each in id order, so
/// that two members' undos don't each wait for the other's.
pub(super) async fn lock_undone(
    conn: &mut PgConnection,
    ws: &Ws,
    undos: &[Value],
) -> Result<(), ApiError> {
    let mut notes = BTreeSet::new();
    let (mut changed, mut parents, mut gone) = (Vec::new(), Vec::new(), Vec::new());
    for undo in undos {
        notes_changed(undo, &mut notes);
        tasks_changed(undo, &mut changed, &mut parents);
        gone.extend(removed(undo));
    }
    for note in notes {
        lock(conn, ws.account_id, &note.to_string()).await?;
    }
    if !changed.is_empty() {
        let locks = tasks::Locks {
            changed: &changed,
            parents: &parents,
            removed: &gone,
            ..Default::default()
        };
        tasks::lock_with_parents(conn, ws.account_id, locks).await?;
    }
    Ok(())
}

/// The refusal of an undo that would lose an edit made since. It names the
/// subtask that the undo would delete, where that is why: one under a task of
/// `undo` that the change didn't make, or one copied with it and edited since `at`.
async fn edited_since(
    conn: &mut PgConnection,
    account: Uuid,
    undo: &Value,
    at: Option<NaiveDateTime>,
) -> Result<Failure, sqlx::Error> {
    let made = removed(undo);
    let below = tasks::below(conn, account, &made).await?;
    let copied = undo["kind"] == "task";
    let title: Option<Option<String>> = sqlx::query_scalar(
        "SELECT title FROM tasks WHERE id = ANY($1) AND id <> ALL($2) \
         AND (NOT $3 OR updated_at > $4) ORDER BY updated_at DESC, id LIMIT 1",
    )
    .bind(&below)
    .bind(&made)
    .bind(copied)
    .bind(at)
    .fetch_optional(conn)
    .await?;
    Ok(match title {
        Some(title) => Failure::Refused(format!(
            "The subtask {} was added or edited after the change, so undo would lose it.",
            quoted(&title.unwrap_or_default())
        )),
        None => refused(tasks::EDITED_SINCE),
    })
}

/// `undo!`. A refusal or failure leaves the whole transaction to roll back.
/// Also answers the fields it left alone, as they were edited since
/// ([`fields::narrow`]).
pub(super) async fn undo(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
) -> Result<(Events, Vec<String>), Failure> {
    match take_back(conn, action, ws).await {
        Err(Failure::Refused(why)) if why == tasks::EDITED_SINCE => {
            let undo = action.undo.clone().unwrap_or_default();
            Err(edited_since(conn, ws.account_id, &undo, action.applied_at).await?)
        }
        done => done,
    }
}

async fn take_back(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
) -> Result<(Events, Vec<String>), Failure> {
    if !action.undoable() {
        return Err(refused("This change cannot be undone."));
    }
    let mut undo = action.undo.clone().unwrap_or_default();
    let kept_ciphertext = undo["kind"] == SEALED_PAGE_UNDO;
    // The job that deletes the kept ciphertext runs once a minute.
    if kept_ciphertext && action.undo_expired() {
        return Err(refused("This change cannot be undone."));
    }
    hold_own_collections(conn, ws.account_id, std::slice::from_ref(&undo)).await?;
    lock_undone(conn, ws, std::slice::from_ref(&undo)).await?;
    let mut left = Vec::new();
    let mut reverts = true;
    if let Some(expected) = undo.get("stamp").filter(|s| !s.is_null()) {
        let Some(current) = stamp(conn, ws, &undo).await? else {
            return Err(gone());
        };
        if expected.as_str() != Some(current.as_str()) {
            let (narrowed, kept) = match super::note_edits::taken_back(conn, action, &undo).await? {
                Some(lines) => (Some(lines), Vec::new()),
                None => fields::narrow(conn, ws, &undo).await?,
            };
            if narrowed.is_none() && !kept.is_empty() {
                return Err(refused(tasks::EDITED_SINCE));
            }
            left = kept;
            reverts = narrowed.is_some();
            undo = narrowed.unwrap_or(undo);
        }
    }
    let mut changes = Changes::new(ws.account_id);
    changes.by_undo();
    let mut announced = Vec::new();
    let of_collection = matches!(
        undo["kind"].as_str(),
        Some(own_collections::UNDO_CREATE | own_collections::UNDO_CHANGE)
    );
    let reverted = match reverts {
        true if undo["kind"] == saved_views::UNDO => {
            saved_views::revert(conn, &mut changes, ws.account_id, &undo)
                .await
                .map(|kept| left = kept)
        }
        true if of_collection => {
            let account = ws.account_id;
            let by = (action.user_id, action.applied_at);
            boxed(|| own_collections::revert(conn, account, by, &mut changes, &undo))
                .await
                .map(|kept| left = kept)
        }
        true => revert(conn, ws, &mut changes, &mut announced, &undo).await,
        false => Ok(()),
    };
    match reverted {
        Ok(()) => {}
        Err(Failure::Api(error)) if error.status() == StatusCode::NOT_FOUND => return Err(gone()),
        Err(Failure::Api(error)) if error.status() == StatusCode::UNPROCESSABLE_ENTITY => {
            let message = error
                .body()
                .get("error")
                .map(params::to_s)
                .unwrap_or_default();
            return Err(Failure::Refused(format!("Undo failed: {message}")));
        }
        Err(failure) => return Err(failure),
    }
    super::actions::set_status(conn, action.id, ActionStatus::Undone)
        .await
        .map_err(|error| match error.status() {
            StatusCode::UNPROCESSABLE_ENTITY => refused("Undo failed: Ai run can't be blank"),
            _ => Failure::Api(error),
        })?;
    super::left_off::put_back(conn, action.id, &mut changes).await?;
    super::old_instructions::keep(conn, action).await?;
    crate::routes::workflow_levels::step_down(conn, action.id).await?;
    if kept_ciphertext {
        sqlx::query("UPDATE ai_actions SET undo = NULL WHERE id = $1")
            .bind(action.id)
            .execute(&mut *conn)
            .await?;
    }
    super::actions::forget_keyed(conn, &[action.id]).await?;
    let maker = changes.maker();
    let mut events = changes.save(&mut *conn).await?;
    for page in announced {
        events.extend(announce(conn, ws.account_id, page, &maker).await?);
    }
    Ok((events, left))
}

/// Locks the own collections that undoing `undos` changes, or whose records it
/// changes, before the records: a change of a collection's fields locks them in
/// that order. All of them for a write where one's fields change.
pub(super) async fn hold_own_collections(
    conn: &mut PgConnection,
    account: Uuid,
    undos: &[Value],
) -> Result<(), sqlx::Error> {
    let steps = |undo: &'_ Value| undo["steps"].as_array().cloned().unwrap_or_default();
    let steps: Vec<Value> = undos.iter().flat_map(steps).collect();
    // A deleted record has no row to tell its collection.
    let deleted_from: Vec<&str> = undos
        .iter()
        .chain(&steps)
        .filter_map(|undo| undo["extension_id"].as_str())
        .collect();
    let ids: Vec<Uuid> = undos
        .iter()
        .chain(&steps)
        .filter(|undo| {
            matches!(
                undo["kind"].as_str(),
                Some("extension_record" | "destroy_extension_record")
            )
        })
        .filter_map(|undo| Uuid::parse_str(undo["id"].as_str()?).ok())
        .collect();
    let changed: Vec<&str> = undos
        .iter()
        .filter(|undo| {
            undo["kind"] == own_collections::UNDO_CREATE
                || undo["kind"] == own_collections::UNDO_CHANGE
        })
        .filter_map(|undo| undo["id"].as_str())
        .collect();
    if ids.is_empty() && deleted_from.is_empty() && changed.is_empty() {
        return Ok(());
    }
    let lock = if changed.is_empty() {
        "SHARE"
    } else {
        "UPDATE"
    };
    sqlx::query(&format!(
        "SELECT 1 FROM extension_installs WHERE account_id = $1 \
         AND starts_with(extension_id, 'own-') AND (extension_id = ANY($3) \
         OR extension_id = ANY($4) OR extension_id IN \
         (SELECT extension_id FROM extension_records WHERE account_id = $1 AND id = ANY($2))) \
         ORDER BY id FOR {lock}"
    ))
    .bind(account)
    .bind(&ids)
    .bind(&deleted_from)
    .bind(&changed)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// [`hold_own_collections`] for the collections that `tools` write to, and for
/// `changed`, whose fields change.
pub(super) async fn hold_tools_collections(
    conn: &mut PgConnection,
    account: Uuid,
    tools: &[&str],
    changed: &[String],
) -> Result<(), sqlx::Error> {
    if changed.is_empty() && !tools.iter().any(|tool| tool.starts_with("own_")) {
        return Ok(());
    }
    let lock = if changed.is_empty() {
        "SHARE"
    } else {
        "UPDATE"
    };
    sqlx::query(&format!(
        "SELECT 1 FROM extension_installs WHERE account_id = $1 \
         AND starts_with(extension_id, 'own-') AND (extension_id = ANY($3) \
         OR EXISTS (SELECT 1 FROM unnest($2::text[]) tool \
         WHERE starts_with(tool, replace(extension_id, '-', '_') || '_'))) ORDER BY id FOR {lock}"
    ))
    .bind(account)
    .bind(tools)
    .bind(changed)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The state of each task that undoing `undo` deletes.
pub(super) async fn task_stamps(
    conn: &mut PgConnection,
    ws: &Ws,
    undo: &Value,
) -> Result<Vec<Value>, sqlx::Error> {
    stamped(conn, ws, "tasks", "Task", &removed(undo), By::Saved).await
}

/// Takes back what [`meeting_links`] answered an undo for, of a change that
/// is no action. Its `stamps` are the [`task_stamps`] right after the change.
pub(super) async fn undo_meeting_tasks(
    conn: &mut PgConnection,
    ws: &Ws,
    changes: &mut Changes,
    undo: &Value,
) -> Result<(), Failure> {
    lock_undone(conn, ws, std::slice::from_ref(undo)).await?;
    let made = undo["stamps"].as_array().map_or(&[][..], Vec::as_slice);
    let now = task_stamps(conn, ws, undo).await?;
    if now.iter().any(|task| !made.contains(task)) {
        return Err(refused(tasks::EDITED_SINCE));
    }
    match revert(conn, ws, changes, &mut Vec::new(), undo).await {
        Err(Failure::Refused(why)) if why == tasks::EDITED_SINCE => {
            Err(edited_since(conn, ws.account_id, undo, None).await?)
        }
        done => done,
    }
}

fn gone() -> Failure {
    refused("What this change touched no longer exists.")
}

fn field(undo: &Value, key: &str) -> String {
    undo.get(key).map(params::to_s).unwrap_or_default()
}

async fn revert(
    conn: &mut PgConnection,
    ws: &Ws,
    changes: &mut Changes,
    announced: &mut Vec<Uuid>,
    undo: &Value,
) -> Result<(), Failure> {
    let account = ws.account_id;
    let id = field(undo, "id");
    let attrs = undo
        .get("attrs")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    match undo.get("kind").and_then(Value::as_str) {
        Some("page") => {
            save_page(conn, account, changes, None, Some(&id), &Params(attrs)).await?;
        }
        // The Reviewer's hold: the set waits in Needs you again.
        Some(super::reviewer::RELEASE) => {
            super::reviewer::release(conn, account, &id).await?;
        }
        Some("unarchive") => {
            let (page, back_online) = restore_page(conn, account, changes, None, &id, None).await?;
            if back_online {
                announced.push(page);
            }
            let children: Vec<Uuid> = sqlx::query_scalar(
                "SELECT id FROM pages WHERE account_id = $1 AND id = ANY($2) ORDER BY id",
            )
            .bind(account)
            .bind(uuids(undo.get("children")))
            .fetch_all(&mut *conn)
            .await?;
            for child in children {
                let mut moved = Map::new();
                moved.insert("parent_id".into(), json!(page.to_string()));
                save_page(
                    conn,
                    account,
                    changes,
                    None,
                    Some(&child.to_string()),
                    &Params(moved),
                )
                .await?;
            }
        }
        Some("archive_page") => {
            let (page, taken_down) = archive_page(conn, account, changes, None, &id, false).await?;
            if taken_down {
                announced.push(page);
            }
        }
        Some(SEALED_PAGE_UNDO) => {
            // `forget_page_undo_text` deleted it when a device saved the note.
            if undo.get("ciphertext").is_none() {
                return Err(refused(tasks::EDITED_SINCE));
            }
            let kept = (
                Uuid::parse_str(&id).ok(),
                undo.get("updated_at").and_then(read_at),
                undo.get("ciphertext").and_then(Value::as_str),
                undo.get("key_version")
                    .and_then(Value::as_i64)
                    .and_then(|version| i32::try_from(version).ok()),
            );
            let (Some(page), Some(saved_at), Some(ciphertext), Some(key_version)) = kept else {
                return Err(refused("This change cannot be undone."));
            };
            let text = |key: &str| undo.get(key).and_then(Value::as_str).map(str::to_string);
            let earlier = Earlier {
                ciphertext,
                key_version,
                category: text("category"),
                date: text("date"),
                tag_names: undo
                    .get("tag_names")
                    .and_then(Value::as_array)
                    .map(|names| {
                        names
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    }),
            };
            let restored = restore_sealed(conn, account, changes, page, saved_at, earlier).await?;
            match restored {
                Restored::Done => {}
                Restored::Edited => return Err(refused(tasks::EDITED_SINCE)),
                Restored::Rekeyed => {
                    return Err(refused(
                        "The notes moved to a new key after the change, so it can no longer be undone.",
                    ));
                }
            }
        }
        Some("task") => {
            let before = tasks::find_for_update(conn, ws, &id).await?;
            let mut task = before.clone();
            put_task_attrs(&mut task.f, &attrs);
            if task.f.parent_id != before.f.parent_id
                && let Some(parent) = task.f.parent_id
            {
                task.f.parent_id = tasks::parent_after_undo(conn, account, task.id, parent).await?;
            }
            let names = tags::split(&attrs.get("tag_names").map(params::to_s).unwrap_or_default());
            tasks::save(conn, changes, ws, &before, task, Some(names)).await?;
            let spawned: Vec<Uuid> =
                sqlx::query_scalar("SELECT id FROM tasks WHERE account_id = $1 AND id = ANY($2)")
                    .bind(account)
                    .bind(uuids(undo.get("spawned")))
                    .fetch_all(&mut *conn)
                    .await?;
            for task in spawned {
                tasks::destroy_task(conn, changes, task).await?;
            }
            if let Some(run) = undo
                .get("run")
                .and_then(Value::as_str)
                .and_then(|r| Uuid::parse_str(r).ok())
            {
                super::agent::cancel_queued(conn, run).await?;
            }
        }
        Some("destroy_task") => {
            let task = tasks::find(conn, ws, &id).await?;
            tasks::destroy_task(conn, changes, task.id).await?;
            if let Some(line) = undo.get("line") {
                unlink_line(conn, account, changes, line).await?;
            }
        }
        Some("destroy_tasks") => {
            // This kind has no stamp.
            let made = removed(undo);
            let below = tasks::below(conn, account, &made).await?;
            if below.iter().any(|id| !made.contains(id)) {
                return Err(refused(tasks::EDITED_SINCE));
            }
            let kept: Vec<Uuid> =
                sqlx::query_scalar("SELECT id FROM tasks WHERE account_id = $1 AND id = ANY($2)")
                    .bind(account)
                    .bind(made)
                    .fetch_all(&mut *conn)
                    .await?;
            for task in kept {
                tasks::destroy_task(conn, changes, task).await?;
            }
            for line in undo
                .get("lines")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                unlink_line(conn, account, changes, line).await?;
            }
        }
        Some("project") => {
            let before = projects::find_for_update(conn, account, &id).await?;
            let mut project = before.clone();
            let text = |key: &str| attrs.get(key).and_then(Value::as_str).map(str::to_string);
            project.name = text("name");
            project.color = text("color");
            project.keyword = text("keyword");
            project.other_names = aquamarine_core::identity::other_names(&undo["attrs"])
                .map(str::to_string)
                .collect();
            project.page_id = text("page_id").and_then(|p| Uuid::parse_str(&p).ok());
            project.archived_at = attrs.get("archived_at").and_then(read_at);
            projects::save(conn, changes, &before, project).await?;
        }
        Some("destroy_project") => {
            let project = projects::find(conn, account, &id).await?;
            let used: bool =
                sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM tasks WHERE project_id = $1)")
                    .bind(project.id)
                    .fetch_one(&mut *conn)
                    .await?;
            if used {
                return Err(refused(
                    "Tasks were put in this project since, so undo would take them out of it.",
                ));
            }
            projects::delete(conn, changes, project.id).await?;
        }
        Some("event") => {
            let params = event_params(&attrs);
            let reminder = Choice::sent(&params)?;
            calendar::update_event(conn, changes, account, ws.zone, &id, &params, None).await?;
            // The member's whose assistant made the change, whoever undoes it.
            if let (Ok(user), Ok(event)) = (
                Uuid::parse_str(&field(undo, "reminder_user")),
                Uuid::parse_str(&id),
            ) {
                Choice::keep(reminder, conn, (account, user), event).await?;
            }
        }
        Some("destroy_event") => {
            calendar::destroy_event(conn, changes, account, ws.zone, &id, None).await?;
        }
        Some("recreate_event") => recreate_event(conn, ws, changes, undo, &attrs).await?,
        Some(super::self_tuning::UNDO) => {
            super::self_tuning::revert(conn, ws, undo).await?;
        }
        Some(super::auto_offer::UNDO) => {
            super::auto_offer::revert(conn, ws, undo).await?;
        }
        Some(super::tool_offer::UNDO) => {
            super::tool_offer::revert(conn, undo).await?;
        }
        Some(super::old_instructions::UNDO) => {
            if !super::old_instructions::revert(conn, undo).await? {
                return Err(refused(tasks::EDITED_SINCE));
            }
        }
        Some(super::fact_tidy::UNDO) => {
            if !super::fact_tidy::revert(conn, account, undo).await? {
                return Err(refused(tasks::EDITED_SINCE));
            }
        }
        Some(super::fact_doubts::UNDO) => {
            if !super::fact_doubts::revert(conn, account, undo).await? {
                return Err(refused(tasks::EDITED_SINCE));
            }
        }
        // A merge's parts, last first.
        Some(merges::MANY) => {
            for step in undo["steps"].as_array().into_iter().flatten().rev() {
                Box::pin(revert(conn, ws, changes, announced, step)).await?;
            }
        }
        _ => {
            if merges::revert(conn, account, changes, undo).await? {
                return Ok(());
            }
            if !extension_tools::revert(conn, account, ws.zone, changes, undo).await? {
                return Err(refused("This change cannot be undone."));
            }
        }
    }
    Ok(())
}

/// The snapshot as event params; `source` and `task_id` are kept apart.
fn event_params(attrs: &Map<String, Value>) -> Params {
    let mut params = attrs.clone();
    params.remove("source");
    params.remove("task_id");
    params.remove("outside_from");
    Params(params)
}

/// Marks the event that was made again from `attrs` as holding a service's
/// text, if the deleted one did.
async fn keep_outside_from(
    conn: &mut PgConnection,
    event: Uuid,
    attrs: &Map<String, Value>,
) -> Result<(), sqlx::Error> {
    let from = attrs
        .get("outside_from")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok());
    if from.is_some() {
        sqlx::query("UPDATE calendar_events SET outside_from = $2 WHERE id = $1")
            .bind(event)
            .bind(from)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

fn put_task_attrs(f: &mut tasks::Fields, attrs: &Map<String, Value>) {
    let text = |key: &str| attrs.get(key).and_then(Value::as_str).map(str::to_string);
    let int = |key: &str| attrs.get(key).and_then(Value::as_i64);
    let id = |key: &str| text(key).and_then(|s| Uuid::parse_str(&s).ok());
    let at = |key: &str| attrs.get(key).and_then(read_at);
    f.title = text("title");
    f.notes = text("notes");
    f.priority = int("priority");
    f.due_on = text("due_on").and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok());
    f.scheduled_at = at("scheduled_at");
    f.duration_minutes = int("duration_minutes");
    // An undo saved before a task could have several times leaves them.
    if let Some(times) = attrs.get("other_times") {
        f.other_times = serde_json::from_value(times.clone()).unwrap_or_default();
        f.time_id = id("time_id");
    }
    // An undo saved before reminders existed leaves the reminder as it is.
    if attrs.contains_key("reminder_minutes") {
        f.reminder_minutes = int("reminder_minutes");
    }
    // Likewise for an undo saved before assignees.
    if attrs.contains_key("assignee_id") {
        f.assignee_id = id("assignee_id");
    }
    // Likewise for an undo saved before snoozes and blockers.
    if attrs.contains_key("snoozed_until") {
        f.snoozed_until = at("snoozed_until");
    }
    if let Some(ids) = attrs.get("blocked_by").and_then(Value::as_array) {
        f.blocked_by = ids
            .iter()
            .filter_map(|v| v.as_str().and_then(|s| Uuid::parse_str(s).ok()))
            .collect();
    }
    f.project_id = id("project_id");
    f.page_id = id("page_id");
    f.source_anchor = text("source_anchor");
    f.parent_id = id("parent_id");
    if let Some(status) = text("status").as_deref().and_then(Status::parse) {
        f.status = status;
    }
    f.completed_at = at("completed_at");
    f.paused_at = at("paused_at");
    f.board_column = int("board_column");
    f.record_refs = attrs
        .get("record_refs")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(params::to_s)
        .collect();
    // An undo saved before sources existed leaves it as it is.
    if let Some(source) = attrs.get("source") {
        f.source = serde_json::from_value(source.clone()).unwrap_or_default();
    }
}

/// `recreate_event`: puts a deleted event back and re-points its sync links
/// at it, so the next pull updates it instead of importing a second copy. A
/// link a pull already re-attached to a new copy means the event is back.
async fn recreate_event(
    conn: &mut PgConnection,
    ws: &Ws,
    changes: &mut Changes,
    undo: &Value,
    attrs: &Map<String, Value>,
) -> Result<(), Failure> {
    let kept = |attrs: &Map<String, Value>| {
        (
            attrs
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("aquamarine")
                .to_string(),
            attrs
                .get("task_id")
                .and_then(Value::as_str)
                .and_then(|s| Uuid::parse_str(s).ok()),
        )
    };
    let event = calendar::create_event(
        conn,
        changes,
        ws.account_id,
        ws.zone,
        &event_params(attrs),
        Some(kept(attrs)),
        None,
    )
    .await?;
    let id_of = |event: &Value| {
        event
            .get("id")
            .and_then(Value::as_str)
            .and_then(|s| Uuid::parse_str(s).ok())
            .ok_or_else(|| internal("the recreated event has no id"))
    };
    let event = id_of(&event)?;
    keep_outside_from(conn, event, attrs).await?;
    if let Ok(was) = Uuid::parse_str(&field(undo, "was")) {
        reminders::take_over(conn, ws.account_id, &[was], event).await?;
        follow_event(conn, ws.account_id, was, event).await?;
    }
    // The events that replaced single occurrences come back under the
    // recreated event's id; one the delete kept only points at it again.
    for occurrence in undo
        .get("occurrences")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
    {
        let text = |key: &str| occurrence.get(key).and_then(Value::as_str);
        let was = text("id").and_then(|s| Uuid::parse_str(s).ok());
        let date =
            text("original_date").and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok());
        if let (Some(was), Some(date)) = (was, date)
            && calendar::replace_occurrence(conn, changes, ws.account_id, was, event, date).await?
        {
            continue;
        }
        let mut params = event_params(occurrence);
        params.0.remove("id");
        params
            .0
            .insert("series_id".into(), Value::String(event.to_string()));
        let made = calendar::create_event(
            conn,
            changes,
            ws.account_id,
            ws.zone,
            &params,
            Some(kept(occurrence)),
            None,
        )
        .await?;
        let made = id_of(&made)?;
        keep_outside_from(conn, made, occurrence).await?;
        reminders::take_over(conn, ws.account_id, was.as_slice(), made).await?;
        if let Some(was) = was {
            follow_event(conn, ws.account_id, was, made).await?;
        }
    }
    for link in undo
        .get("links")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let connection = link
            .get("connection_id")
            .and_then(Value::as_str)
            .and_then(|s| Uuid::parse_str(s).ok());
        let external = link
            .get("external_id")
            .map(params::to_s)
            .unwrap_or_default();
        let Some(connection) = connection else {
            continue;
        };
        let existing: Option<(Uuid, String, Uuid)> = sqlx::query_as(
            "SELECT id, record_type, record_id FROM sync_links \
             WHERE account_id = $1 AND connection_id = $2 AND external_id = $3",
        )
        .bind(ws.account_id)
        .bind(connection)
        .bind(&external)
        .fetch_optional(&mut *conn)
        .await?;
        let now = time::now();
        let version = link.get("external_version").and_then(Value::as_str);
        let pushed = link.get("pushed_at").and_then(read_at);
        let pulled = link.get("pulled_at").and_then(read_at);
        match existing {
            Some((id, record_type, record_id)) => {
                if record_exists(conn, &record_type, record_id).await? {
                    return Err(refused("Sync already brought this event back."));
                }
                sqlx::query(
                    "UPDATE sync_links SET record_type = 'CalendarEvent', record_id = $2, \
                     external_version = $3, pushed_at = $4, pulled_at = $5, updated_at = $6 \
                     WHERE id = $1",
                )
                .bind(id)
                .bind(event)
                .bind(version)
                .bind(pushed)
                .bind(pulled)
                .bind(now)
                .execute(&mut *conn)
                .await?;
            }
            None => {
                sqlx::query(
                    "INSERT INTO sync_links (account_id, connection_id, external_id, record_type, \
                     record_id, external_version, pushed_at, pulled_at, created_at, updated_at) \
                     VALUES ($1, $2, $3, 'CalendarEvent', $4, $5, $6, $7, $8, $8)",
                )
                .bind(ws.account_id)
                .bind(connection)
                .bind(&external)
                .bind(event)
                .bind(version)
                .bind(pushed)
                .bind(pulled)
                .bind(now)
                .execute(&mut *conn)
                .await?;
            }
        }
    }
    Ok(())
}

/// Points the undo of every earlier change of event `was`, which comes back as
/// `now`, or of an occurrence of it, at `now`.
async fn follow_event(
    conn: &mut PgConnection,
    account: Uuid,
    was: Uuid,
    now: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_actions SET undo = jsonb_set(undo, CASE WHEN undo ->> 'id' = $2 \
           THEN '{id}'::text[] ELSE '{attrs,series_id}' END, to_jsonb($3::text)) \
         WHERE account_id = $1 AND status = 'applied' \
         AND undo ->> 'kind' IN ('event', 'destroy_event') \
         AND (undo ->> 'id' = $2 OR undo #>> '{attrs,series_id}' = $2)",
    )
    .bind(account)
    .bind(was.to_string())
    .bind(now.to_string())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// `link.record.present?` for the record types sync links point at.
async fn record_exists(
    conn: &mut PgConnection,
    record_type: &str,
    id: Uuid,
) -> Result<bool, sqlx::Error> {
    let table = match record_type {
        "CalendarEvent" => "calendar_events",
        "Task" => "tasks",
        "Page" => "pages",
        _ => return Ok(false),
    };
    sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM {table} WHERE id = $1)"
    ))
    .bind(id)
    .fetch_one(&mut *conn)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stored_times_read_back_exactly() {
        let at = NaiveDate::from_ymd_opt(2026, 11, 13)
            .unwrap()
            .and_hms_micro_opt(9, 30, 5, 123_456)
            .unwrap();
        assert_eq!(read_at(&json!(time::utc_micros_text(at))), Some(at));
    }

    #[test]
    fn a_task_link_reads_as_the_title() {
        use aquamarine_core::markdown::{RenderOptions, render_html};
        for (title, shown) in [
            ("Fix __init__.py and snake_case", None),
            ("Say *2 [x]* `now` ~~soon~~", None),
            (r"Open C:\new\[old]", None),
            ("Mark ==this==", None),
            (
                "Ask <b>Q&amp;A</b>",
                Some("Ask &lt;b&gt;Q&amp;amp;A&lt;/b&gt;"),
            ),
        ] {
            let html = render_html(&task_link(title, "t1"), &RenderOptions::default());
            let shown = shown.unwrap_or(title);
            assert!(html.contains(&format!(">{shown}</a>")), "{title:?}: {html}");
        }
    }

    #[test]
    fn stamp_times_follow_rails_iso8601() {
        let at = NaiveDate::from_ymd_opt(2026, 11, 13)
            .unwrap()
            .and_hms_micro_opt(9, 30, 5, 120_000)
            .unwrap();
        assert_eq!(iso8601(at, Tz::UTC), "2026-11-13T09:30:05.120000Z");
        assert_eq!(
            iso8601(at, chrono_tz::Australia::Sydney),
            "2026-11-13T20:30:05.120000+11:00"
        );
    }
}
