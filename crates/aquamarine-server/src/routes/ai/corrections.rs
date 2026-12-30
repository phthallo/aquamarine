//! What a member refused of the assistant's proposals, and what of a new one
//! was refused before. Rows of `suggestion_decisions`, which the note
//! suggestions write too: a dismissed or undone change ([`keep`]), a value that
//! the member replaced before accepting ([`edited`], [`accepted`]), and rules
//! ([`Scope`]) that they said yes to (`member_questions.rs`). Every surface asks
//! [`refused`] before it saves a proposal. What counts as the same is
//! `aquamarine_core::corrections`, which the app uses for note suggestions.
//!
//! No row has words of something that is end-to-end encrypted. The app keeps
//! and checks those itself.
//!
//! `/corrections` lists them for the app, which alone sees them.
use aquamarine_core::corrections::{self as core, CHANGE, Data, Proposed, Refused, Scope, Subject};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::actions::Action;
use super::extension_tools::Declared;
use super::toolbox::{self, Tool};
use super::workspace::versions;
use super::{agent, existing_records, sources};
use crate::auth::{Controller, Ctx, Rule, hex};
use crate::routes::tasks::DIFFERS_FROM;
use crate::routes::{identity, sealed};
use crate::{ApiError, AppState, preferences, time};

/// A value that was changed on a card that still waits.
const EDITED: &str = "edited";
/// A rule that the member was asked about and that doesn't hold.
const ASKED: &str = "asked";
const DISMISSED: &str = "dismissed";

/// The refusals about no note that are kept of a member, and those that a
/// proposal is held against.
const KEPT: i64 = 1_000;
const READ: i64 = 3_000;
/// The newest ones that are searched for a rule, each against every other.
const SEARCHED: i64 = 300;
/// The characters of a value that are kept. Of a longer one a digest says
/// whether another is the same.
const VALUE_CHARS: usize = 500;
/// How many refusals alike make a rule worth a question.
const ALIKE: usize = 3;

/// Arguments that say nothing about what the change does.
const ASIDE: [&str; 10] = [
    "id",
    "reason",
    "goal",
    "confirm",
    "confirm_takedown",
    "timezone",
    DIFFERS_FROM,
    toolbox::REPLACES,
    existing_records::SEPARATE,
    sources::ABOUT,
];
const TIMES: [&str; 6] = [
    "scheduled_at",
    "starts_at",
    "ends_at",
    "snoozed_until",
    "finish_by",
    "expires_at",
];
/// Values that are of one record, which make no rule for others.
const OWN: [&str; 16] = [
    "title",
    "name",
    "body",
    "text",
    "notes",
    "description",
    "line",
    "after",
    "heading",
    "entries",
    "due_on",
    "original_date",
    "source_anchor",
    "page_id",
    "kind",
    "recurrence",
];

pub struct CorrectionsController;

/// In `data` of a refused change that was about an item of a connected
/// service, which `sources` knows by its own key.
const ITEM: &str = "item";

/// Only the app itself. Nobody else learns that a member refused anything.
impl Controller for CorrectionsController {
    const PATH: &'static str = "corrections";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/corrections", get(index))
        .route("/corrections/{id}", delete(destroy))
}

fn own(ctx: &Ctx<CorrectionsController>) -> Result<(), ApiError> {
    if ctx.session.app() && crate::changes::current_made_for().is_none() {
        return Ok(());
    }
    Err(ApiError::forbidden(
        "only the app itself can list corrections",
    ))
}

/// Everything but the values of a note's lines, which the note shows.
const LISTED: &str = "account_id = $1 AND user_id = $2 AND kind <> 'value' \
     AND decision IN ('dismissed', 'undone')";

#[derive(FromRow)]
struct Listed {
    id: Uuid,
    page_id: Option<Uuid>,
    kind: String,
    decision: String,
    data: Option<Value>,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    created_at: NaiveDateTime,
}

/// `GET /corrections`: what the member refused in this workspace, the rules
/// first and then the newest.
async fn index(
    ctx: Ctx<CorrectionsController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    own(&ctx)?;
    let rows: Vec<Listed> = sqlx::query_as(&format!(
        "SELECT id, page_id, kind, decision, data, ciphertext, key_version, created_at \
         FROM suggestion_decisions WHERE {LISTED} \
         ORDER BY COALESCE(data ? 'rule', false) DESC, created_at DESC, id LIMIT {KEPT}"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_all(&state.pool)
    .await?;
    let json = |row: Listed| {
        json!({
            "id": row.id,
            "page_id": row.page_id,
            "kind": row.kind,
            "decision": row.decision,
            "data": row.data,
            "ciphertext": row.ciphertext,
            "key_version": row.key_version,
            "created_at": time::json(row.created_at, ctx.zone),
        })
    };
    Ok(Json(rows.into_iter().map(json).collect()))
}

/// `DELETE /corrections/:id`: it is no longer refused. A rule that is taken out
/// was asked about, so it isn't asked about again.
async fn destroy(
    ctx: Ctx<CorrectionsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    own(&ctx)?;
    let mut tx = state.pool.begin().await?;
    let mut gone = 0;
    for sql in [
        format!(
            "UPDATE suggestion_decisions SET decision = '{ASKED}' WHERE {LISTED} AND id = $3 AND data ? 'rule'"
        ),
        format!("DELETE FROM suggestion_decisions WHERE {LISTED} AND id = $3"),
    ] {
        let done = sqlx::query(&sql)
            .bind(ctx.account.id)
            .bind(ctx.user.id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        gone += done.rows_affected();
    }
    if gone == 0 {
        return Err(ApiError::not_found());
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The tool of a change.
pub(super) struct Of<'a> {
    /// As the change has it.
    action: String,
    extension: Option<&'a Declared>,
    remote: bool,
}

impl<'a> Of<'a> {
    pub(super) fn tool(tool: &'a Tool) -> Self {
        Self {
            action: tool.action_tool(),
            extension: tool.extension.as_ref(),
            remote: tool.server.is_some(),
        }
    }
}

/// The zone that the member's times are in, whichever a run was shown.
async fn zone(conn: &mut PgConnection, (account, user): (Uuid, Uuid)) -> Result<Tz, sqlx::Error> {
    let (workspace, member): (Value, Value) = sqlx::query_as(
        "SELECT a.preferences, COALESCE((SELECT m.preferences FROM memberships m \
           WHERE m.account_id = a.id AND m.user_id = $2), '{}') FROM accounts a WHERE a.id = $1",
    )
    .bind(account)
    .bind(user)
    .fetch_one(conn)
    .await?;
    Ok(time::zone_of(&preferences::merge(&workspace, &member)))
}

/// A proposal as it is held against the refusals, and stored as one.
pub(super) struct Told {
    pub(super) of: Proposed,
    page: Option<Uuid>,
}

/// A value as it is compared: a time in the zone `home`, read in `from` when it
/// names none, and a long text by its start and a digest of it all.
fn value(key: &str, value: &Value, (from, home): (Tz, Tz)) -> Value {
    let Some(text) = value.as_str() else {
        let all = value.to_string();
        return match all.chars().count() > VALUE_CHARS {
            true => json!({ "digest": hex(&Sha256::digest(all.as_bytes())) }),
            false => value.clone(),
        };
    };
    if TIMES.contains(&key) {
        let day = text.len() == 10;
        let at = time::parse_time(text, from).filter(|_| !day);
        return at.map_or_else(
            || json!(text),
            |at| json!(time::wall(at, home).format("%Y-%m-%dT%H:%M").to_string()),
        );
    }
    if text.chars().count() <= VALUE_CHARS {
        return json!(text);
    }
    let start: String = text.chars().take(VALUE_CHARS).collect();
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    json!({ "start": start, "digest": hex(&Sha256::digest(words.as_bytes())) })
}

fn id_in(args: &Map<String, Value>, key: &str) -> Option<Uuid> {
    args.get(key)
        .and_then(Value::as_str)
        .and_then(|id| Uuid::parse_str(id.trim()).ok())
}

/// What a change of `tool` with these `args` proposes. None for one that a
/// refusal is kept of elsewhere: an answer to a question, an offer about a
/// workflow, and what a browser task found.
pub(super) async fn told(
    conn: &mut PgConnection,
    by: (Uuid, Uuid),
    tool: Of<'_>,
    args: &Map<String, Value>,
    summary: &str,
) -> Result<Option<Told>, ApiError> {
    let account = by.0;
    let (family, verb) = tool.action.split_once('_').unwrap_or((&tool.action, ""));
    let own = !tool.remote && tool.extension.is_none();
    let records = [
        "tasks", "events", "notes", "projects", "tags", "routines", "facts",
    ];
    let elsewhere = [super::browser::results::TOOL, super::fact_doubts::TOOL];
    if own && (!records.contains(&family) || elsewhere.contains(&tool.action.as_str())) {
        return Ok(None);
    }
    // A step of a routine is of that run only, which the change doesn't name.
    if own && family == "routines" && verb != "create" {
        return Ok(None);
    }
    let home = zone(conn, by).await?;
    // A new event's times are in its own zone.
    let named = args.get("timezone").and_then(Value::as_str);
    let from = named.and_then(|zone| zone.parse().ok()).unwrap_or(home);
    let text = |key: &str| {
        let text = args.get(key).and_then(Value::as_str).map(str::trim);
        text.filter(|text| !text.is_empty()).map(str::to_string)
    };
    let fields = args.iter().filter(|(key, _)| {
        !ASIDE.contains(&key.as_str()) && !versions::READ_ARGS.contains(&key.as_str())
    });
    let mut fields: Map<String, Value> = fields
        .map(|(key, one)| (key.clone(), value(key, one, (from, home))))
        .collect();
    fields.remove(agent::DRAFT);
    let title = text("title").or_else(|| text("name"));
    let mut told = Proposed {
        kind: CHANGE.to_string(),
        text: title.clone().unwrap_or_default(),
        key: tool.action.clone(),
        ..Proposed::default()
    };
    let mut page = None;
    let creates = match tool.extension {
        Some(declared) => declared.creates(),
        None => own && verb == "create",
    };
    match (tool.extension, family) {
        (Some(declared), _) => {
            let place = &declared.install.extension_id;
            told.of = format!("{place}/{}", declared.collection());
            if let Some(id) = id_in(args, "id") {
                let merges = identity::standing(conn, account).await?;
                let record = format!("{place}/{id}");
                told.about.record = Some(merges.link(&record).into_owned());
                // Its summary names it.
                let named = summary.split_once('“').and_then(|(_, s)| s.split_once('”'));
                told.about.title = named.map(|(name, _)| name.to_string());
            }
        }
        (None, "facts") if own => {
            told.of = "fact".to_string();
            told.about.record = text("ref");
            told.about.title = Some(text("name").unwrap_or_else(|| "you".into()));
            let mut said = [text("value"), text("with")];
            // Either of two that say the same can be the one that goes.
            if tool.action == super::fact_tidy::MERGE {
                said.sort_unstable();
            }
            fields = Map::from_iter([(verb.to_string(), json!(said))]);
        }
        (None, _) if own => {
            told.of = family.trim_end_matches('s').to_string();
            told.about.record = id_in(args, "id").map(|id| format!("aquamarine/{}-{id}", told.of));
            if let Some(day) = text("date").filter(|_| told.about.record.is_none()) {
                told.about.record = Some(format!("aquamarine/daily-{day}"));
                told.about.title = Some(day);
                fields.remove("date");
            }
            if let Some(id) = id_in(args, "id") {
                let sql = match family {
                    "tasks" => "SELECT title::text FROM tasks",
                    "events" => "SELECT title::text FROM calendar_events",
                    "projects" => "SELECT name::text FROM projects",
                    _ => "SELECT title::text FROM pages",
                };
                told.about.title =
                    sqlx::query_scalar(&format!("{sql} WHERE account_id = $1 AND id = $2"))
                        .bind(account)
                        .bind(id)
                        .fetch_optional(&mut *conn)
                        .await?;
            }
        }
        _ => {}
    }
    if creates {
        let at = |key: &str| {
            let at = fields.get(key).and_then(Value::as_str)?;
            Some((
                at.get(..10)?.to_string(),
                at.get(11..16).map(str::to_string),
            ))
        };
        let person = told.of == "people/people";
        match family {
            "tasks" | "events" if own => {
                told.kind.clone_from(&told.of);
                let when = match family {
                    "events" => at("starts_at"),
                    _ => at("scheduled_at").or_else(|| at("due_on")),
                };
                (told.about.day, told.about.time) =
                    when.map_or((None, None), |(d, t)| (Some(d), t));
                told.about.title = title;
                page = id_in(args, "page_id");
            }
            _ if person || family == "notes" && own => {
                told.kind = if person { "person" } else { "note" }.to_string();
                told.about.names = title.map(|title| vec![title]);
            }
            // Its name says what it is: another value makes it no other thing,
            // but another day or another record that it names does.
            _ => {
                told.about.title.clone_from(&title);
                let tells = |value: &Value| {
                    let text = value.as_str();
                    let day = text.and_then(|text| text.get(..10));
                    let mut named = value.as_array().into_iter().flatten().chain([value]);
                    day.is_some_and(|day| day.parse::<NaiveDate>().is_ok())
                        || named.any(|one| record_of(one.as_str()).is_some())
                };
                if title.is_some() {
                    fields.retain(|key, one| key == "title" || key == "name" || tells(one));
                }
            }
        }
    }
    if fields.is_empty() {
        fields.insert("change".into(), json!(verb));
    }
    // The key of a suggestion stands for its words too.
    let named = told.about.names.as_ref().and_then(|names| names.first());
    if let Some(name) = told.about.title.as_ref().or(named) {
        told.key = format!("{}|{}", told.key, name.to_lowercase());
    }
    told.fields = fields;
    Ok(Some(Told { of: told, page }))
}

/// Whether the member refused the proposal `told` before, wherever that was.
/// `news`: it is about something new in a connected service, so what they
/// refused about an item of one says nothing about it, unless it is a rule.
pub(super) async fn refused(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    told: &Told,
    news: bool,
) -> Result<bool, ApiError> {
    // A link, a note or a person that is there was refused for the words of one
    // note only.
    let rows: Vec<(String, Value)> = sqlx::query_as(&format!(
        "SELECT kind, data FROM suggestion_decisions WHERE account_id = $1 AND user_id = $2 \
           AND data IS NOT NULL AND decision IN ('dismissed', 'undone') \
           AND kind IN ('task', 'event', 'note', 'person', 'change') \
           AND (kind NOT IN ('note', 'person') OR data #>> '{{about,record}}' IS NULL) \
           AND NOT ($3 AND data ? '{ITEM}') \
         ORDER BY data ? 'rule' DESC, created_at DESC, id LIMIT {READ}"
    ))
    .bind(account)
    .bind(user)
    .bind(news)
    .fetch_all(&mut *conn)
    .await?;
    if rows.is_empty() {
        return Ok(false);
    }
    let merges = identity::standing(conn, account).await?;
    let rows: Vec<Refused> = rows
        .into_iter()
        .map(|(kind, data)| {
            let mut data: Option<Data> = serde_json::from_value(data).ok();
            let about = data.as_mut().and_then(|data| data.about.as_mut());
            if let Some(record) = about.and_then(|about| about.record.as_mut()) {
                *record = merges.link(record).into_owned();
            }
            Refused { kind, data }
        })
        .collect();
    let mut of = told.of.clone();
    if let Some(record) = &mut of.about.record {
        *record = merges.link(record).into_owned();
    }
    Ok(core::refused(&[], &rows, &of, &[]))
}

/// [`refused`] of a change that a pass without a model would propose.
pub(super) async fn was_refused(
    conn: &mut PgConnection,
    by: (Uuid, Uuid),
    (tool, args, summary): (&Tool, &Value, &str),
) -> Result<bool, ApiError> {
    let args = args.as_object().cloned().unwrap_or_default();
    match told(conn, by, Of::tool(tool), &args, summary).await? {
        Some(told) => refused(conn, by, &told, false).await,
        None => Ok(false),
    }
}

/// What a run says of the proposals it left out, for the end of its answer.
pub(super) fn left_out(count: usize) -> String {
    match count {
        0 => String::new(),
        1 => "Left out 1 suggestion that you refused before.".to_string(),
        n => format!("Left out {n} suggestions that you refused before."),
    }
}

struct Row<'a> {
    kind: &'a str,
    decision: &'a str,
    data: &'a Data,
    page: Option<Uuid>,
    action: Option<Uuid>,
}

/// The record that `reference` ends with the id of.
pub(crate) fn record_of(reference: Option<&str>) -> Option<Uuid> {
    let reference = reference?;
    let id = reference.get(reference.len().checked_sub(36)?..)?;
    Uuid::parse_str(id).ok()
}

async fn insert(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    row: Row<'_>,
) -> Result<Uuid, ApiError> {
    // An encrypted note's rows are sealed, and this one the server reads.
    let notes = sealed::current_version(conn, account, "pages").await?;
    let page = row.page.filter(|_| notes.is_none());
    let about = row
        .data
        .about
        .as_ref()
        .and_then(|about| about.record.as_deref());
    // A rule about a project goes with it.
    let value = row.data.rule.and(row.data.fields.values().next());
    let record = record_of(about).or_else(|| record_of(value.and_then(Value::as_str)));
    let id = sqlx::query_scalar(
        "INSERT INTO suggestion_decisions (account_id, user_id, page_id, kind, decision, data, \
           action_id, record_id, created_at, updated_at) \
         VALUES ($1, $2, (SELECT id FROM pages WHERE id = $3 AND account_id = $1), $4, $5, $6, \
           $7, $8, $9, $9) RETURNING id",
    )
    .bind(account)
    .bind(user)
    .bind(page)
    .bind(row.kind)
    .bind(row.decision)
    .bind(serde_json::to_value(row.data).map_err(|_| ApiError::internal())?)
    .bind(row.action)
    .bind(record)
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await?;
    trim(conn, (account, user)).await?;
    Ok(id)
}

/// Drops the oldest of what a member refused about no note, but for the rules,
/// and the values they replaced on cards that went without being accepted.
pub(crate) async fn trim(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "DELETE FROM suggestion_decisions WHERE id IN (SELECT id FROM suggestion_decisions \
           WHERE account_id = $1 AND user_id = $2 AND page_id IS NULL \
             AND NOT COALESCE(data ? 'rule', false) \
           ORDER BY created_at DESC, id DESC OFFSET {KEPT}) \
         OR account_id = $1 AND user_id = $2 AND decision = '{EDITED}' AND NOT EXISTS \
           (SELECT 1 FROM ai_actions a WHERE a.id = action_id AND a.status = 'proposed')"
    ))
    .bind(account)
    .bind(user)
    .execute(conn)
    .await?;
    Ok(())
}

/// What `action` proposes, as the card showed it before the member changed it.
async fn proposed(
    conn: &mut PgConnection,
    account: Uuid,
    action: &Action,
) -> Result<Option<Told>, ApiError> {
    let Some(mut args) = action.arguments.as_object().cloned() else {
        return Ok(None);
    };
    let remote = action.remote();
    let tool = match remote {
        true => None,
        false => toolbox::workspace_tool(conn, account, &action.tool, false, true).await?,
    };
    if !remote && tool.is_none() {
        return Ok(None);
    }
    let tool = Of {
        action: action.tool.clone(),
        extension: tool.as_ref().and_then(|tool| tool.extension.as_ref()),
        remote,
    };
    let edits: Vec<Value> = sqlx::query_scalar(
        "SELECT data -> 'fields' FROM suggestion_decisions WHERE action_id = $1 AND decision = $2",
    )
    .bind(action.id)
    .bind(EDITED)
    .fetch_all(&mut *conn)
    .await?;
    for (key, old) in edits.iter().filter_map(Value::as_object).flatten() {
        args.insert(key.clone(), old.clone());
    }
    told(
        conn,
        (account, action.user_id),
        tool,
        &args,
        action.summary(),
    )
    .await
}

/// After the member dismissed `action` or took it back. Never for one that says
/// something end-to-end encrypted.
pub(super) async fn keep(
    conn: &mut PgConnection,
    account: Uuid,
    action: &Action,
) -> Result<(), ApiError> {
    // The skip of a moved date says nothing without the new event, so a move is
    // not told from its halves.
    if action.other_half().is_some() {
        return Ok(());
    }
    let told = proposed(conn, account, action).await?;
    sqlx::query("DELETE FROM suggestion_decisions WHERE action_id = $1 AND decision = $2")
        .bind(action.id)
        .bind(EDITED)
        .execute(&mut *conn)
        .await?;
    let Some(Told { of, page }) = told else {
        return Ok(());
    };
    let data = Data {
        key: of.key,
        text: action.summary().to_string(),
        about: Some(of.about),
        fields: of.fields,
        of: of.of,
        rule: None,
    };
    let row = Row {
        kind: &of.kind,
        decision: DISMISSED,
        data: &data,
        page,
        action: Some(action.id),
    };
    let id = insert(conn, (account, action.user_id), row).await?;
    sqlx::query(&format!(
        "UPDATE suggestion_decisions SET data = data || '{{\"{ITEM}\": true}}' WHERE id = $1 \
         AND EXISTS (SELECT 1 FROM handled_items WHERE ai_action_id = $2 AND seen <> '{{}}')"
    ))
    .bind(id)
    .bind(action.id)
    .execute(conn)
    .await?;
    Ok(())
}

/// After Undo of a dismissal.
pub(super) async fn unkeep(conn: &mut PgConnection, action: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM suggestion_decisions WHERE action_id = $1")
        .bind(action)
        .execute(conn)
        .await?;
    Ok(())
}

/// Before the member's `args` take the place of those of `action`, which still
/// waits: keeps each value that they replace, to count once it is accepted.
pub(super) async fn edited(
    conn: &mut PgConnection,
    account: Uuid,
    action: &Action,
    args: &Map<String, Value>,
) -> Result<(), ApiError> {
    let Some(Told { of, page }) = proposed(conn, account, action).await? else {
        return Ok(());
    };
    let had: Vec<String> = sqlx::query_scalar(
        "SELECT jsonb_object_keys(data -> 'fields') FROM suggestion_decisions \
         WHERE action_id = $1 AND decision = $2",
    )
    .bind(action.id)
    .bind(EDITED)
    .fetch_all(&mut *conn)
    .await?;
    let home = zone(conn, (account, action.user_id)).await?;
    let same = |key: &str, one: &Value, other: &Value| {
        value(key, one, (home, home)) == value(key, other, (home, home))
    };
    let old = action.arguments.as_object();
    for (key, before) in old.into_iter().flatten() {
        let now = args.get(key).unwrap_or(&Value::Null);
        if ASIDE.contains(&key.as_str()) || had.contains(key) || same(key, before, now) {
            continue;
        }
        let names = of.about.names.as_ref().and_then(|names| names.first());
        let about = Subject {
            record: of.about.record.clone(),
            title: of.about.title.as_ref().or(names).cloned(),
            ..Subject::default()
        };
        let data = Data {
            key: of.key.clone(),
            text: about.title.clone().unwrap_or_default(),
            about: Some(about),
            fields: Map::from_iter([(key.clone(), value(key, before, (home, home)))]),
            of: of.of.clone(),
            rule: None,
        };
        let row = Row {
            kind: CHANGE,
            decision: EDITED,
            data: &data,
            page,
            action: Some(action.id),
        };
        insert(conn, (account, action.user_id), row).await?;
    }
    Ok(())
}

/// After `action` was accepted: the values that the member replaced on its card
/// are refused for its record. One that they put back is not.
pub(super) async fn accepted(
    conn: &mut PgConnection,
    account: Uuid,
    action: &Action,
) -> Result<(), ApiError> {
    let rows: Vec<(Uuid, Value)> = sqlx::query_as(
        "SELECT id, data FROM suggestion_decisions WHERE action_id = $1 AND decision = $2",
    )
    .bind(action.id)
    .bind(EDITED)
    .fetch_all(&mut *conn)
    .await?;
    if rows.is_empty() {
        return Ok(());
    }
    let home = zone(conn, (account, action.user_id)).await?;
    for (id, data) in rows {
        let mut data: Data = serde_json::from_value(data).map_err(|_| ApiError::internal())?;
        let put_back = data.fields.iter().all(|(key, old)| {
            let now = action.arguments.get(key).unwrap_or(&Value::Null);
            *old == value(key, now, (home, home))
        });
        if put_back {
            sqlx::query("DELETE FROM suggestion_decisions WHERE id = $1")
                .bind(id)
                .execute(&mut *conn)
                .await?;
            continue;
        }
        if let (Some(about), Some(made)) = (&mut data.about, action.created_id())
            && about.record.is_none()
        {
            let of = match data.of.split_once('/') {
                Some((extension, _)) => format!("{extension}/{made}"),
                None => format!("aquamarine/{}-{made}", data.of),
            };
            about.record = Some(of);
        }
        let about = data
            .about
            .as_ref()
            .and_then(|about| about.record.as_deref());
        sqlx::query(
            "UPDATE suggestion_decisions SET decision = $2, data = $3, record_id = $4, \
               updated_at = $5 WHERE id = $1",
        )
        .bind(id)
        .bind(DISMISSED)
        .bind(serde_json::to_value(&data).map_err(|_| ApiError::internal())?)
        .bind(record_of(about))
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// After a member said that a fact with this `key` isn't right: whom it is
/// about, their name, its relation and its value. A change that would put the
/// value on the record is refused with it.
pub(crate) async fn fact_hidden(
    conn: &mut PgConnection,
    by: (Uuid, Uuid),
    key: &str,
    (subject, name, relation, said): (&str, &str, &str, &str),
) -> Result<(), ApiError> {
    let of = match subject.split_once('/') {
        Some(("people", _)) => "people/people",
        Some(("aquamarine", _)) => "project",
        _ => "",
    };
    let field = if relation == "works_at" {
        "company"
    } else {
        relation
    };
    let data = Data {
        key: format!("fact|{key}"),
        text: name.to_string(),
        about: Some(Subject {
            record: Some(subject.to_string()),
            title: Some(name.to_string()),
            ..Subject::default()
        }),
        fields: Map::from_iter([(field.to_string(), json!(said))]),
        of: of.to_string(),
        rule: None,
    };
    fact_shown(conn, by.0, key).await?;
    let row = Row {
        kind: CHANGE,
        decision: DISMISSED,
        data: &data,
        page: None,
        action: None,
    };
    insert(conn, by, row).await?;
    Ok(())
}

/// After Undo of "Not right".
pub(crate) async fn fact_shown(
    conn: &mut PgConnection,
    account: Uuid,
    key: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM suggestion_decisions WHERE account_id = $1 AND page_id IS NULL \
         AND data ->> 'key' = $2",
    )
    .bind(account)
    .bind(format!("fact|{key}"))
    .execute(conn)
    .await?;
    Ok(())
}

/// Forgets what was refused about the records of `collection`, once they are
/// end-to-end encrypted. With the notes goes all that is on no note, as any of it
/// can quote one. What is on a note is sealed with the note's other decisions.
pub(crate) async fn forget_collection(
    conn: &mut PgConnection,
    account: Uuid,
    (extension, collection): (&str, &str),
) -> Result<(), sqlx::Error> {
    if collection == "pages" {
        sqlx::query("DELETE FROM suggestion_decisions WHERE account_id = $1 AND page_id IS NULL")
            .bind(account)
            .execute(conn)
            .await?;
        return Ok(());
    }
    let of = match collection {
        "calendar_events" => "event".to_string(),
        _ => format!("{extension}/{collection}"),
    };
    // Those of facts name whom a fact is about, or who leads a project.
    if collection == "people" {
        sqlx::query(
            "DELETE FROM suggestion_decisions WHERE account_id = $1 \
             AND (data ->> 'of' = 'fact' OR starts_with(data ->> 'key', 'fact|')) \
             AND COALESCE(data #>> '{about,record}', '') NOT IN ('me', 'user/' || user_id)",
        )
        .bind(account)
        .execute(&mut *conn)
        .await?;
    }
    // Suggestions of a note about these are the note's words.
    sqlx::query("DELETE FROM suggestion_decisions WHERE account_id = $1 AND data ->> 'of' = $2")
        .bind(account)
        .bind(of)
        .execute(conn)
        .await?;
    Ok(())
}

/// The reference of a question about the rule `id`.
pub(super) const RULE: &str = "correction/";

/// A rule to ask about: the question, and the rule as it would be kept.
struct Candidate {
    kind: String,
    data: Data,
}

/// Whether the question about one is a question about the other.
fn same_rule(a: &Data, b: &Data) -> bool {
    let p = |data: &Data| Proposed {
        kind: CHANGE.into(),
        about: data.about.clone().unwrap_or_default(),
        fields: data.fields.clone(),
        of: data.of.clone(),
        ..Proposed::default()
    };
    let row = |data: &Data| Refused {
        kind: CHANGE.into(),
        data: Some(data.clone()),
    };
    a.rule == b.rule && core::refused(&[row(a)], &[], &p(b), &[])
}

/// The rules that at least [`ALIKE`] of the refusals agree on, the newest first.
fn candidates(rows: &[(String, Data)]) -> Vec<Candidate> {
    let mut found = Vec::new();
    for (at, (kind, data)) in rows.iter().enumerate() {
        let Some(about) = &data.about else { continue };
        let rest = || rows[at..].iter().filter(|(_, other)| other.of == data.of);
        let subject = |data: &Data| {
            let about = data.about.clone().unwrap_or_default();
            about
                .record
                .or(about.title.map(|title| title.to_lowercase()))
        };
        let distinct = |mut of: Vec<Option<String>>| {
            of.sort_unstable();
            of.dedup();
            of.len() >= ALIKE
        };
        let rule = |rule: Scope, about: Option<Subject>, fields| Candidate {
            kind: kind.clone(),
            data: Data {
                about,
                fields,
                of: data.of.clone(),
                rule: Some(rule),
                ..Data::default()
            },
        };
        if kind == "task" || kind == "event" {
            let days = rest().filter_map(|(other, data)| {
                let old = data.about.as_ref()?;
                let title = |about: &Subject| about.title.clone().unwrap_or_default();
                let (one, two) = (title(about), title(old));
                let same = core::says_same(&one, &two);
                (other == kind && same).then(|| old.day.clone())
            });
            if distinct(days.collect()) {
                let about = Subject {
                    title: about.title.clone(),
                    ..Subject::default()
                };
                found.push(rule(Scope::Title, Some(about), Map::new()));
            }
        }
        // What is not right of the member themselves is no record of a kind.
        if about.record.is_some() && !data.of.is_empty() {
            let same = |other: &Data| {
                other
                    .about
                    .as_ref()
                    .is_some_and(|o| o.record == about.record)
            };
            let changes = rest().filter(|(_, other)| same(other));
            let changes = changes.map(|(_, other)| Some(json!(other.fields).to_string()));
            if distinct(changes.collect()) {
                let about = Subject {
                    record: about.record.clone(),
                    title: about.title.clone(),
                    ..Subject::default()
                };
                found.push(rule(Scope::Record, Some(about), Map::new()));
            }
        }
        for (key, value) in &data.fields {
            if OWN.contains(&key.as_str())
                || TIMES.contains(&key.as_str())
                || !(value.is_string() || value.is_array() || key == "priority")
                || key == "change"
                || ["", "fact"].contains(&data.of.as_str())
            {
                continue;
            }
            let has = |other: &Data| {
                let theirs = other.fields.get(key);
                theirs.is_some_and(|theirs| core::same_value(theirs, value))
            };
            let subjects = rest().filter(|(_, other)| has(other));
            if distinct(subjects.map(|(_, other)| subject(other)).collect()) {
                let fields = Map::from_iter([(key.clone(), value.clone())]);
                found.push(rule(Scope::Value, None, fields));
            }
        }
    }
    found
}

/// The rule in full, as a question. None when what it names is gone.
async fn question(
    conn: &mut PgConnection,
    account: Uuid,
    Candidate { data, .. }: &Candidate,
) -> Result<Option<String>, sqlx::Error> {
    let title = data.about.as_ref().and_then(|about| about.title.as_deref());
    let quoted = title.map(toolbox::quoted);
    let one = match data.of.as_str() {
        "task" => "task",
        "event" => "event",
        "note" => "note",
        "project" => "project",
        "tag" => "tag",
        "routine" => "routine",
        "people/people" => "person",
        _ => "record",
    };
    let many = if one == "person" {
        "people".to_string()
    } else {
        format!("{one}s")
    };
    Ok(match data.rule {
        Some(Scope::Title) => quoted.map(|title| format!("Never suggest the {one} {title} again?")),
        Some(Scope::Record) if data.of == "fact" => {
            title.map(|title| format!("Never suggest a tidy-up of the facts about {title} again?"))
        }
        Some(Scope::Record) => {
            quoted.map(|title| format!("Never suggest a change to the {one} {title} again?"))
        }
        _ => {
            let Some((key, value)) = data.fields.iter().next() else {
                return Ok(None);
            };
            let words = key.trim_end_matches("_id").replace('_', " ");
            let shown = match (key.as_str(), record_of(value.as_str())) {
                ("project_id", Some(id)) => {
                    sqlx::query_scalar(
                        "SELECT name::text FROM projects WHERE account_id = $1 AND id = $2",
                    )
                    .bind(account)
                    .bind(id)
                    .fetch_optional(conn)
                    .await?
                }
                (_, Some(_)) => None,
                _ => Some(match value {
                    Value::String(text) => text.clone(),
                    Value::Array(items) => {
                        let items = items.iter().map(crate::params::to_s);
                        items.collect::<Vec<_>>().join(", ")
                    }
                    other => other.to_string(),
                }),
            };
            let shown = shown.filter(|shown| !shown.is_empty() && shown.chars().count() <= 80);
            shown.map(|shown| {
                format!(
                    "Never suggest the {words} {} for {many} again?",
                    toolbox::quoted(&shown)
                )
            })
        }
    })
}

/// Keeps a rule that the member was never asked about as one that doesn't hold,
/// and answers its reference with the question.
pub(super) async fn rule_to_ask(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
) -> Result<Option<(String, String)>, ApiError> {
    let rows: Vec<(String, Value)> = sqlx::query_as(&format!(
        "SELECT kind, data FROM suggestion_decisions WHERE account_id = $1 AND user_id = $2 \
           AND data IS NOT NULL AND (decision IN ('dismissed', 'undone') OR decision = $3) \
           AND kind IN ('task', 'event', 'change') \
         ORDER BY data ? 'rule' DESC, created_at DESC, id LIMIT {SEARCHED}"
    ))
    .bind(account)
    .bind(user)
    .bind(ASKED)
    .fetch_all(&mut *conn)
    .await?;
    let rows = rows.into_iter().filter_map(|(kind, data)| {
        let mut data: Data = serde_json::from_value(data).ok()?;
        // A note's suggestion doesn't say which records it is for.
        if data.of.is_empty() && kind != CHANGE {
            data.of.clone_from(&kind);
        }
        Some((kind, data))
    });
    let (rules, rows): (Vec<_>, Vec<_>) = rows.partition(|(_, data)| data.rule.is_some());
    for mut candidate in candidates(&rows) {
        let known = |(_, rule): &(String, Data)| {
            same_rule(rule, &candidate.data) || same_rule(&candidate.data, rule)
        };
        if rules.iter().any(known) {
            continue;
        }
        let Some(question) = question(conn, account, &candidate).await? else {
            continue;
        };
        if super::member_questions::sensitive(&question) {
            continue;
        }
        let said = question.trim_end_matches('?');
        candidate.data.text = said.to_string();
        let row = Row {
            kind: &candidate.kind,
            decision: ASKED,
            data: &candidate.data,
            page: None,
            action: None,
        };
        let id = insert(conn, (account, user), row).await?;
        return Ok(Some((format!("{RULE}{id}"), question)));
    }
    Ok(None)
}

/// Whether the rule `reference` is still there. It goes with its record.
pub(super) async fn is_there(
    conn: &mut PgConnection,
    account: Uuid,
    reference: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM suggestion_decisions WHERE account_id = $1 AND id = $2)",
    )
    .bind(account)
    .bind(record_of(Some(reference)))
    .fetch_one(conn)
    .await
}

/// Has the rule `reference` hold, or not.
pub(super) async fn set_rule(
    conn: &mut PgConnection,
    account: Uuid,
    reference: &str,
    holds: bool,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE suggestion_decisions SET decision = $3, updated_at = $4 \
         WHERE account_id = $1 AND id = $2 AND data ? 'rule'",
    )
    .bind(account)
    .bind(record_of(Some(reference)))
    .bind(if holds { DISMISSED } else { ASKED })
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// Forgets the rule of a question that was taken back before the member decided
/// on it, so that it can be asked again.
pub(super) async fn withdraw(
    conn: &mut PgConnection,
    account: Uuid,
    references: &[String],
) -> Result<(), sqlx::Error> {
    let ids: Vec<Uuid> = references
        .iter()
        .filter(|of| of.starts_with(RULE))
        .filter_map(|of| record_of(Some(of)))
        .collect();
    sqlx::query(
        "DELETE FROM suggestion_decisions WHERE account_id = $1 AND id = ANY($2) AND decision = $3",
    )
    .bind(account)
    .bind(ids)
    .bind(ASKED)
    .execute(conn)
    .await?;
    Ok(())
}
