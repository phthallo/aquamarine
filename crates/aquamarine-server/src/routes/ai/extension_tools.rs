//! The tools installed extensions declare (`McpWorkspace.extension_tools`
//! and `run_extension`), their summary line (`Ai::Summary.extension`), and
//! what `Ai::Executor` keeps to undo them.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use axum::http::StatusCode;
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::executor::Failure;
use super::record_changes::{self, Effect};
use super::toolbox::{Tool, quoted};
use super::workspace::{self, Reply, SealedEvent};
use crate::changes::{Changes, EXTENSION_RECORD};
use crate::json_schema::ruby_to_s;
use crate::key_ring::{KeySource, Keys};
use crate::routes::extension_records::{self, LIST_LIMIT, Narrow, Records};
use crate::routes::extensions::{self, Install};
use crate::routes::identity::{self, deleted::bring_back};
use crate::{ApiError, encryption, params, tags};

/// `ExtensionInstall::READ_ACTIONS`.
const READ_ACTIONS: &[&str] = &["list", "get"];

/// One tool an install declares, under its MCP name.
#[derive(Clone)]
pub(super) struct Declared {
    pub(super) name: String,
    pub(super) install: Install,
    tool: Value,
}

impl Tool {
    /// Whether the call deletes a record. An extension names its tools as
    /// it likes, so its tool is judged by the action.
    pub(super) fn deletes(&self) -> bool {
        self.name.ends_with("_delete")
            || self
                .extension
                .as_ref()
                .is_some_and(|declared| declared.action() == "delete")
    }
}

impl Declared {
    fn field(&self, key: &str) -> String {
        self.tool.get(key).map(ruby_to_s).unwrap_or_default()
    }

    fn action(&self) -> String {
        self.field("action")
    }

    pub(super) fn collection(&self) -> String {
        self.field("collection")
    }

    /// The tool's own name, such as "import".
    pub(super) fn tool_name(&self) -> String {
        self.field("name")
    }

    pub(super) fn description(&self) -> String {
        self.field("description")
    }

    /// `McpWorkspace.extension_scope`.
    pub(super) fn scope(&self) -> &'static str {
        if READ_ACTIONS.contains(&self.action().as_str()) {
            "read:extensions"
        } else {
            "write:extensions"
        }
    }

    /// `scope` narrowed to this tool's extension, which the broad scope
    /// covers too.
    pub(super) fn extension_scope(&self) -> String {
        crate::auth::extension_scope(self.scope(), &self.install.extension_id)
    }

    pub(super) fn write(&self) -> bool {
        !self.scope().starts_with("read:")
    }

    pub(super) fn encrypted(&self) -> bool {
        self.install.encrypted(&self.collection())
    }

    /// A create in an end-to-end encrypted collection, which the app seals
    /// when the change is accepted.
    pub(super) fn sealed_create(&self) -> bool {
        self.encrypted()
            && self.action() == "create"
            && !self.install.waits_for_key(&self.collection())
    }

    /// A create, or an update a device run proposed, in an end-to-end
    /// encrypted collection: the app seals the whole record on accept.
    pub(super) fn sealed_write(&self) -> bool {
        self.encrypted() && matches!(self.action().as_str(), "create" | "update")
    }

    pub(super) fn updates(&self) -> bool {
        self.action() == "update"
    }

    pub(super) fn creates(&self) -> bool {
        self.action() == "create"
    }

    /// The extension's tool that changes a record of this one's collection.
    pub(super) fn updated_by(&self) -> Option<String> {
        let collection = json!(self.collection());
        self.install
            .tools()
            .iter()
            .find(|tool| tool["action"] == "update" && tool["collection"] == collection)
            .map(|tool| extensions::tool_name(&self.install.extension_id, tool))
    }

    /// A `list` or `get` tool.
    pub(super) fn reads(&self) -> bool {
        READ_ACTIONS.contains(&self.action().as_str())
    }

    /// The summary of a decided change to an end-to-end encrypted record,
    /// as `redact_ai_history` words it.
    pub(super) fn sealed_summary(&self) -> String {
        format!(
            "{}: {} (end-to-end encrypted record)",
            self.install.name,
            self.tool_name().replace('_', " ")
        )
    }

    /// `McpWorkspace.extension_input`.
    pub(super) fn input(&self) -> Value {
        let id = json!({ "type": "string", "description": "The record's id" });
        let schema = self
            .install
            .schema_for(&self.collection())
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let tags = json!({ "type": "array", "items": { "type": "string" }, "description": "Tag names, shared with pages and tasks; replaces the record's tags" });
        match self.action().as_str() {
            "list" => json!({ "properties": {
                "query": { "type": "string", "description": "Text any field or tag contains" },
                "filter": { "type": "object", "description": "Keep records whose fields contain these values; a list matches when it holds every item" },
                "tag": { "type": "string", "description": "Keep records with this tag" },
                "limit": { "type": "integer", "minimum": 1, "maximum": LIST_LIMIT },
                "offset": { "type": "integer", "minimum": 0, "description": "Matching records to skip, for the next page" },
            } }),
            "get" | "delete" => json!({ "properties": { "id": id }, "required": ["id"] }),
            "create" => {
                let mut schema = schema;
                let mut properties = match schema.remove("properties") {
                    Some(Value::Object(declared)) => declared,
                    _ => Map::new(),
                };
                properties.insert("tags".into(), tags);
                schema.insert("properties".into(), Value::Object(properties));
                Value::Object(schema)
            }
            "update" => {
                let mut schema = schema;
                schema.remove("required");
                let mut properties = Map::new();
                properties.insert("id".into(), id);
                if let Some(Value::Object(declared)) = schema.get("properties") {
                    properties.extend(declared.clone());
                }
                properties.insert("tags".into(), tags);
                schema.insert("properties".into(), Value::Object(properties));
                schema.insert("required".into(), json!(["id"]));
                Value::Object(schema)
            }
            _ => json!({}),
        }
    }
}

/// `McpWorkspace.extension_tools`: by MCP name, a later install's tool
/// taking the place of an earlier one of the same name.
pub(super) async fn declared(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<Vec<Declared>, ApiError> {
    let mut out: Vec<Declared> = Vec::new();
    for install in extensions::all(conn, account).await? {
        for tool in install.tools() {
            let declared = Declared {
                name: extensions::tool_name(&install.extension_id, tool),
                install: install.clone(),
                tool: tool.clone(),
            };
            match out.iter_mut().find(|d| d.name == declared.name) {
                Some(slot) => *slot = declared,
                None => out.push(declared),
            }
        }
    }
    Ok(out)
}

/// `install.records(collection)` with the keys of `keys_from`: an MCP
/// client's aqm_ token, or a keyed workflow run's copies for a read.
async fn records(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    keys_from: Option<KeySource<'_>>,
    install: Install,
    collection: String,
) -> Result<Records, ApiError> {
    let keys = match keys_from {
        Some(source) => {
            Keys::from_source(conn, source, account, &install.extension_id, &collection).await?
        }
        None => None,
    };
    let mut records = Records {
        account_id: account,
        zone,
        install,
        collection,
        keys,
        at_rest: encryption::key()?.clone(),
        merges: Arc::new(identity::standing(conn, account).await?),
    };
    extension_records::hold(conn, &mut records).await?;
    Ok(records)
}

async fn records_of(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    keys_from: Option<KeySource<'_>>,
    declared: &Declared,
) -> Result<Records, ApiError> {
    let install = declared.install.clone();
    records(
        conn,
        account,
        zone,
        keys_from,
        install,
        declared.collection(),
    )
    .await
}

/// The record `id` of `install`'s `collection` as a `get` tool answers it,
/// or none when the collection holds no such record. Never opens a sealed
/// record: this read carries no keys.
pub(super) async fn context_record(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    install: Install,
    collection: String,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    let records = match records(conn, account, zone, None, install, collection).await {
        Err(error) if error.status() == StatusCode::NOT_FOUND => return Ok(None),
        found => found?,
    };
    match extension_records::find(conn, &records, Some(id)).await {
        Ok(record) => Ok(Some(workspace::without_ciphertext(&record.json(&records)?))),
        Err(error) if error.status() == StatusCode::NOT_FOUND => Ok(None),
        Err(error) => Err(error),
    }
}

/// `McpWorkspace#run_extension`, answered as `run` answers it.
#[allow(clippy::too_many_arguments)]
pub(super) async fn run(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    keys_from: Option<KeySource<'_>>,
    changes: &mut Changes,
    declared: &Declared,
    args: &Map<String, Value>,
) -> Result<Reply, ApiError> {
    workspace::reply(execute(conn, account, zone, keys_from, changes, declared, args).await)
}

async fn execute(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    keys_from: Option<KeySource<'_>>,
    changes: &mut Changes,
    declared: &Declared,
    args: &Map<String, Value>,
) -> Result<Value, ApiError> {
    let records = records_of(conn, account, zone, keys_from, declared).await?;
    // A token that carries keys reaches only the collections it has keys for.
    let encrypted = declared.encrypted();
    let holds = encrypted && records.sealing_version().is_some();
    if records.install.waits_for_key(&records.collection) {
        return Err(ApiError::forbidden(records.install.waiting()));
    }
    if (encrypted || records.keys.is_some()) && !holds {
        return Err(ApiError::forbidden(format!(
            "this token does not carry the key for {}'s {}",
            records.install.extension_id, records.collection
        )));
    }
    let id = args.get("id").map(params::to_s);
    let mut data = args.clone();
    data.remove("id");
    let names = data.remove("tags").map(|t| tag_names(&t));
    Ok(match declared.action().as_str() {
        "list" => {
            let needle = args
                .get("query")
                .map(|q| params::strip(&ruby_to_s(q)).to_lowercase())
                .filter(|n| !n.is_empty());
            let filter = args.get("filter").filter(|f| params::present(f)).cloned();
            let tag = args
                .get("tag")
                .map(|t| tags::normalize(&params::to_s(t)))
                .filter(|t| !t.is_empty());
            let limit = match args.get("limit") {
                None | Some(Value::Null | Value::Bool(false)) => LIST_LIMIT,
                Some(value) => workspace::to_i(value),
            };
            let offset = args.get("offset").map_or(0, workspace::to_i);
            let narrow = Narrow {
                needle,
                filter,
                tag,
                merged: false,
                stored: false,
            };
            Value::Array(extension_records::search(conn, &records, narrow, limit, offset).await?)
        }
        "get" => {
            let id = id.as_deref().map(|id| records.merges.kept(id));
            extension_records::find(conn, &records, id)
                .await?
                .json(&records)?
        }
        "create" => {
            let record = extension_records::create(conn, &records, changes, data, None).await?;
            extension_records::retag(conn, &records, changes, record, names)
                .await?
                .json(&records)?
        }
        "update" => {
            let record = extension_records::find(conn, &records, id.as_deref()).await?;
            // Read again once it is locked: the data is written back whole.
            identity::refuse_hidden(conn, account, EXTENSION_RECORD, record.id).await?;
            let record = extension_records::find(conn, &records, id.as_deref()).await?;
            let before = record.payload(&records)?;
            let payload = record.changed(&records, &before, data);
            let record =
                extension_records::save(conn, &records, changes, record, &before, payload).await?;
            extension_records::retag(conn, &records, changes, record, names)
                .await?
                .json(&records)?
        }
        "delete" => {
            let record = extension_records::find(conn, &records, id.as_deref()).await?;
            extension_records::destroy(conn, &records, changes, record.id, &[]).await?;
            json!({ "deleted": args.get("id") })
        }
        _ => Value::Null,
    })
}

/// A proposed create the app sealed on accept: stored as its ciphertext,
/// with the tags the tool was given. The proposal's plain data is checked
/// against the collection's schema, as a plain create would be, since the
/// ciphertext cannot be.
#[allow(clippy::too_many_arguments)]
pub(super) async fn create_sealed(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    changes: &mut Changes,
    declared: &Declared,
    args: &Map<String, Value>,
    sealed: &SealedEvent,
) -> Result<Reply, ApiError> {
    let created = async {
        let records = records_of(conn, account, zone, None, declared).await?;
        let mut data = args.clone();
        data.remove("id");
        data.remove("tags");
        let problems = extension_records::data_problems(&records, &data);
        if !problems.is_empty() {
            return Err(params::invalid(&problems));
        }
        let record = extension_records::create_sealed(
            conn,
            &records,
            changes,
            sealed.id,
            &sealed.ciphertext,
            i64::from(sealed.key_version),
        )
        .await?;
        let names = args.get("tags").map(tag_names);
        extension_records::retag(conn, &records, changes, record, names)
            .await?
            .json(&records)
    };
    workspace::reply(created.await)
}

/// Whether the record a sealed update names was saved after the device read
/// it (`base_updated_at`), so that the device must merge it again. A record
/// that is gone is not: the update then fails as not found.
pub(super) async fn changed_since_sealed(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    declared: &Declared,
    args: &Map<String, Value>,
    sealed: &SealedEvent,
) -> Result<bool, ApiError> {
    let records = records_of(conn, account, zone, None, declared).await?;
    let id = args.get("id").map(params::to_s);
    let record = match extension_records::find(conn, &records, id.as_deref()).await {
        Ok(record) => record,
        Err(error) if error.status().as_u16() == 404 => return Ok(false),
        Err(error) => return Err(error),
    };
    let base = sealed
        .page
        .base_updated_at
        .as_deref()
        .and_then(|base| crate::time::parse_time(base, zone))
        .ok_or_else(params::bad_request)?;
    let millis = |at: chrono::NaiveDateTime| at.and_utc().timestamp_millis();
    Ok(millis(record.updated_at) != millis(base))
}

/// A proposed update the app sealed on accept: the record it names, with its
/// data replaced by the ciphertext of the record merged on the device.
#[allow(clippy::too_many_arguments)]
pub(super) async fn update_sealed(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    changes: &mut Changes,
    declared: &Declared,
    args: &Map<String, Value>,
    sealed: &SealedEvent,
) -> Result<Reply, ApiError> {
    let updated = async {
        let records = records_of(conn, account, zone, None, declared).await?;
        let id = args.get("id").map(params::to_s);
        let record = extension_records::find(conn, &records, id.as_deref()).await?;
        if record.id != sealed.id {
            return Err(params::invalid(&[
                "Sealed is not the record this change updates".to_string(),
            ]));
        }
        // `changed_since_sealed` checked the base without a lock.
        let base = sealed
            .page
            .base_updated_at
            .as_deref()
            .and_then(|base| crate::time::parse_time(base, zone));
        let record = extension_records::save_sealed(
            conn,
            &records,
            changes,
            record,
            &sealed.ciphertext,
            i64::from(sealed.key_version),
            base,
        )
        .await?;
        let names = args.get("tags").map(tag_names);
        extension_records::retag(conn, &records, changes, record, names)
            .await?
            .json(&records)
    };
    // A record saved since the device read it leaves the change waiting,
    // where a failure would drop it.
    match updated.await {
        Err(error) if error.status() == axum::http::StatusCode::CONFLICT => Err(error),
        updated => workspace::reply(updated),
    }
}

/// `Ai::Summary.extension`: the record's name or title when it names
/// one, or who and what a People interaction is about, else the first name,
/// title or text the tool was given. An update names the record and what
/// changes in it (`record_changes`).
pub(super) async fn summary(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    keys_from: Option<KeySource<'_>>,
    declared: &Declared,
    args: &Map<String, Value>,
) -> Result<String, ApiError> {
    if declared.updates() {
        let (summary, _) = update_summary(conn, account, zone, declared, args).await?;
        return Ok(summary);
    }
    let truthy = |v: &&Value| !matches!(v, Value::Null | Value::Bool(false));
    let mut label: Option<Value> = None;
    let mut data = Value::Object(args.clone());
    if args.get("id").is_some_and(params::present) {
        let records = records_of(conn, account, zone, keys_from, declared).await?;
        let id = args.get("id").map(params::to_s);
        let found = match extension_records::find(conn, &records, id.as_deref()).await {
            Ok(record) => Some(record),
            Err(error) if error.status().as_u16() == 404 => None,
            Err(error) => return Err(error),
        };
        if let Some(record) = found.filter(|r| r.readable(&records)) {
            let payload = record.followed(&records)?;
            label = payload
                .get("name")
                .filter(truthy)
                .or_else(|| payload.get("title").filter(truthy))
                .cloned();
            data = payload;
        }
    }
    // The summary of an encrypted record keeps none of its text.
    if label.is_none() && declared.install.extension_id == "people" && !declared.encrypted() {
        let told = match declared.collection().as_str() {
            "interactions" => {
                workspace::people_pages::interaction_label(conn, account, &data).await?
            }
            "gifts" | "debts" => workspace::people_pages::owned_label(conn, account, &data).await?,
            _ => None,
        };
        label = told.map(Value::String);
    }
    let label = label.or_else(|| {
        args.get("name")
            .filter(truthy)
            .or_else(|| args.get("title").filter(truthy))
            .or_else(|| {
                args.iter()
                    .filter(|(key, _)| *key != "id")
                    .map(|(_, v)| v)
                    .find(|v| v.as_str().is_some_and(|s| !params::blank(s)))
            })
            .cloned()
    });
    let shown = label
        .filter(params::present)
        .map(|l| format!(" {}", quoted(&params::to_s(&l))))
        .unwrap_or_default();
    let text = format!(
        "{}: {}{shown}",
        declared.install.name,
        declared.tool_name().replace('_', " ")
    );
    Ok(text.chars().take(300).collect())
}

/// The summary of an update: the record, then each field that changes with
/// its new value. An end-to-end encrypted record's says neither.
pub(super) async fn update_summary(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    declared: &Declared,
    args: &Map<String, Value>,
) -> Result<(String, Effect), ApiError> {
    if declared.encrypted() {
        return Ok((declared.sealed_summary(), Effect::Unknown));
    }
    let records = records_of(conn, account, zone, None, declared).await?;
    let id = args.get("id").map(params::to_s);
    let found = match extension_records::find(conn, &records, id.as_deref()).await {
        Ok(record) if record.sealed() => {
            return Ok((declared.sealed_summary(), Effect::Unknown));
        }
        Ok(record) => {
            let data = record.followed(&records)?;
            Some((data.as_object().cloned().unwrap_or_default(), record.tags))
        }
        Err(error) if error.status().as_u16() == 404 => None,
        Err(error) => return Err(error),
    };
    let known = found.is_some();
    let (mut before, saved_tags) = found.unwrap_or_default();
    let people: Vec<_> = if declared.install.extension_id == "people" {
        workspace::task_agents::people(conn, account).await?
    } else {
        Vec::new()
    };
    let names: HashMap<String, String> = people
        .into_iter()
        .filter_map(|person| Some((person.id, person.names.into_iter().next()?)))
        .collect();
    let text = |key: &str| {
        let text = before.get(key)?.as_str()?;
        (!params::blank(text)).then(|| text.to_string())
    };
    let mut name = text("name").or_else(|| text("title"));
    if name.is_none() && declared.collection() == "interactions" && !names.is_empty() {
        // Who and when. Its own words would leave no room for the change.
        let about = json!({ "date": before.get("date"), "person_ids": before.get("person_ids") });
        name = workspace::people_pages::interaction_label(conn, account, &about).await?;
    }
    if declared.install.extension_id == "people" && declared.collection() == "gifts" {
        let gift = Value::Object(before.clone());
        name = workspace::people_pages::owned_label(conn, account, &gift)
            .await?
            .or(name);
    }
    let name = name
        .or_else(|| names.get(before.get("person_id")?.as_str()?).cloned())
        .or_else(|| text("front"))
        .or_else(|| text("reason"));

    let mut args = Value::Object(args.clone());
    records.merges.follow("", &mut args);
    let mut args = args.as_object().cloned().unwrap_or_default();
    if let Some(tags) = args.get_mut("tags") {
        *tags = json!(tag_names(tags));
        before.insert("tags".into(), json!(saved_tags));
    }
    let schema = declared.install.schema_for(&records.collection);
    let words = record_changes::Words {
        fields: schema.map_or(&Value::Null, |schema| &schema["properties"]),
        names: &names,
        zone,
    };
    let (line, effect) = record_changes::line(name.as_deref(), &before, &args, &words);
    let summary = format!(
        "{}: {} {}",
        declared.install.name,
        declared.tool_name().replace('_', " "),
        quoted(&line)
    );
    Ok((summary, if known { effect } else { Effect::Unknown }))
}

/// `extension_snapshot`: a record's data before an update or delete. A
/// deleted record comes back under its old id, so records that point at it
/// still resolve. An end-to-end encrypted record stays out of the undo log.
pub(super) async fn snapshot(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    keys_from: Option<KeySource<'_>>,
    declared: &Declared,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    let action = declared.action();
    if action != "update" && action != "delete" {
        return Ok(None);
    }
    let records = records_of(conn, account, zone, keys_from, declared).await?;
    let record = extension_records::find(conn, &records, Some(id)).await?;
    if record.sealed() {
        return Ok(None);
    }
    let payload = record.payload(&records)?;
    let id = record.id.to_string();
    Ok(Some(if action == "update" {
        json!({ "kind": "extension_record", "id": id, "payload": payload, "tags": record.tags })
    } else {
        let mut undo = json!({
            "kind": "recreate_extension_record",
            "id": id,
            "payload": payload,
            "tags": record.tags,
            "extension_id": record.extension_id,
            "collection": record.collection,
        });
        // What an own collection keeps of removed fields comes back too.
        let hidden = record.hidden(&records)?;
        if !hidden.is_empty() {
            undo["hidden"] = Value::Object(hidden);
        }
        undo
    }))
}

/// The data and tags of a record as they are now, for its undo.
pub(super) async fn present(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    id: &str,
) -> Result<(Value, Vec<String>), ApiError> {
    let (_, extension_id, collection) = located(conn, account, id).await?;
    let records = declared_records(conn, account, zone, &extension_id, collection).await?;
    let record = extension_records::find(conn, &records, Some(id)).await?;
    Ok((record.payload(&records)?, record.tags))
}

/// A `tags` argument, a list or comma-separated text, as tag names.
fn tag_names(value: &Value) -> Vec<String> {
    match value {
        Value::Array(items) => {
            tags::split(&items.iter().map(params::to_s).collect::<Vec<_>>().join(","))
        }
        other => tags::split(&params::to_s(other)),
    }
}

/// `revert` of the extension record kinds; `false` for any other kind.
pub(super) async fn revert(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    changes: &mut Changes,
    undo: &Value,
) -> Result<bool, Failure> {
    let text = |key: &str| undo.get(key).map(params::to_s).unwrap_or_default();
    let payload = undo
        .get("payload")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let names = undo.get("tags").map(tag_names);
    match undo.get("kind").and_then(Value::as_str) {
        Some("extension_record") => {
            let (id, extension_id, collection) = located(conn, account, &text("id")).await?;
            let records = declared_records(conn, account, zone, &extension_id, collection).await?;
            let record = extension_records::find(conn, &records, Some(&id.to_string())).await?;
            let before = record.payload(&records)?;
            let mut payload = known(&records, payload);
            if let Some(shape) = records.install.shape() {
                // A field that neither the record before the change nor the
                // change had was removed then, and is back.
                let set = undo["after"].as_object().into_iter().flatten();
                let set = set.filter_map(|(name, _)| name.strip_prefix("data."));
                let had: Vec<&str> = payload.keys().map(String::as_str).chain(set).collect();
                let had: HashSet<&str> = had.into_iter().map(|id| shape.now(id)).collect();
                let mut back = before.as_object().cloned().unwrap_or_default();
                back.retain(|field, _| !had.contains(field.as_str()));
                payload.extend(back);
            }
            let record =
                extension_records::save(conn, &records, changes, record, &before, payload).await?;
            extension_records::retag(conn, &records, changes, record, names).await?;
        }
        Some("destroy_extension_record") => {
            let (id, extension_id, collection) = located(conn, account, &text("id")).await?;
            let records = declared_records(conn, account, zone, &extension_id, collection).await?;
            extension_records::destroy(conn, &records, changes, id, &[]).await?;
        }
        Some("recreate_extension_record") => {
            let id = Uuid::parse_str(&text("id")).map_err(|_| ApiError::not_found())?;
            let exists: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM extension_records WHERE account_id = $1 AND id = $2)",
            )
            .bind(account)
            .bind(id)
            .fetch_one(&mut *conn)
            .await?;
            if exists {
                return Err(Failure::Refused("This record was already put back.".into()));
            }
            let records = declared_records(
                conn,
                account,
                zone,
                &text("extension_id"),
                text("collection"),
            )
            .await?;
            // A field that was put back since is no longer hidden.
            let mut data = undo["hidden"].as_object().cloned().unwrap_or_default();
            if let Some(shape) = records.install.shape() {
                data.retain(|field, _| shape.kind(field).is_ok());
            }
            data.extend(known(&records, payload));
            let hidden = &undo["hidden"];
            let made = Some(id);
            let record =
                extension_records::create_over(conn, &records, changes, hidden, data, made).await?;
            bring_back(conn, &records, changes, id).await?;
            extension_records::retag(conn, &records, changes, record, names).await?;
        }
        _ => return Ok(false),
    }
    Ok(true)
}

/// `data` without the fields that an own collection forgot since.
fn known(records: &Records, mut data: Map<String, Value>) -> Map<String, Value> {
    if let Some(shape) = records.install.shape() {
        data.retain(|field, _| shape.knows(field));
    }
    data
}

/// `account.extension_records.find(id)`: the record's id, extension and
/// collection.
async fn located(
    conn: &mut PgConnection,
    account: Uuid,
    id: &str,
) -> Result<(Uuid, String, String), ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    sqlx::query_as(
        "SELECT id, extension_id, collection FROM extension_records \
         WHERE account_id = $1 AND id = $2",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// The collection a record undo writes to, or the validation error Rails
/// gives once its install or collection is gone.
async fn declared_records(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    extension_id: &str,
    collection: String,
) -> Result<Records, ApiError> {
    let install = extensions::find(conn, account, extension_id)
        .await?
        .filter(|i| i.collection(&collection))
        .ok_or_else(|| {
            params::invalid(&[format!("Collection is not declared by {extension_id}")])
        })?;
    records(conn, account, zone, None, install, collection).await
}
