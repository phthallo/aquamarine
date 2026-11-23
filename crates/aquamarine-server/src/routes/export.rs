//! `GET /settings/export` and `POST /settings/import`
//! (`Api::V1::Settings::ExportsController` and `ImportsController`): the
//! workspace as a JSON file or its notes as an Obsidian vault zip, and notes
//! brought in from a vault zip or Markdown files. Any member may use both.
use std::collections::HashMap;
use std::io::{Cursor, Read};

use axum::Router;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, FromRequest, Request, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::pages::vault::{self, Counts};
use crate::auth::{Controller, Ctx, READ_SCOPES, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, tags, time};

pub struct ExportsController;

impl Controller for ExportsController {
    const PATH: &'static str = "settings/exports";
    /// `ApiScope::READ` as a list: every read scope, not any one.
    const READ: Rule = Rule::All(READ_SCOPES);
    const WRITE: Rule = Rule::Refused;
}

pub struct ImportsController;

impl Controller for ImportsController {
    const PATH: &'static str = "settings/imports";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::All(&["write:notes"]);
}

/// Rails takes uploads of any size; this server holds one in memory.
const MAX_UPLOAD_BYTES: usize = 256 * 1024 * 1024;
const MAX_ENTRIES: usize = 5_000;
const MAX_NOTE_BYTES: u64 = 2 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/export", get(export))
        .route("/settings/export.json", get(export_json))
        .route("/settings/export.zip", get(export_zip))
        .route(
            "/settings/import",
            post(import).layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES)),
        )
}

// ---------------------------------------------------------------------------
// Export

/// `GET /settings/export`: JSON unless `format=zip` or an `Accept` of
/// application/zip asks for the vault (`request.format.zip?`).
async fn export(
    ctx: Ctx<ExportsController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    let format = request.uri().query().and_then(|q| {
        form_urlencoded::parse(q.as_bytes())
            .filter(|(k, _)| k == "format")
            .last()
            .map(|(_, v)| v.into_owned())
    });
    let zip = match format {
        Some(format) => format == "zip",
        None => accepts_zip(
            request
                .headers()
                .get(header::ACCEPT)
                .and_then(|v| v.to_str().ok()),
        ),
    };
    send(ctx, state, zip).await
}

async fn export_json(
    ctx: Ctx<ExportsController>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    send(ctx, state, false).await
}

async fn export_zip(
    ctx: Ctx<ExportsController>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    send(ctx, state, true).await
}

/// `request.format` from `Accept`: ignored when it looks like a browser's
/// (`*/*` among other types), else the first type of the highest quality.
fn accepts_zip(accept: Option<&str>) -> bool {
    let Some(accept) = accept.filter(|a| !a.trim().is_empty()) else {
        return false;
    };
    let types: Vec<(&str, f32)> = accept
        .split(',')
        .map(|entry| {
            let mut parts = entry.split(';').map(str::trim);
            let media = parts.next().unwrap_or("");
            let q = parts
                .find_map(|p| p.strip_prefix("q="))
                .and_then(|q| q.parse().ok())
                .unwrap_or(1.0);
            (media, q)
        })
        .collect();
    if types.len() > 1 && types.iter().any(|(media, _)| *media == "*/*") {
        return false;
    }
    let best = types
        .iter()
        .fold(None::<(&str, f32)>, |best, &(media, q)| match best {
            Some((_, top)) if top >= q => best,
            _ => Some((media, q)),
        });
    best.is_some_and(|(media, _)| media == "application/zip")
}

async fn send(
    ctx: Ctx<ExportsController>,
    state: AppState,
    zip: bool,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let today = time::today(ctx.zone);
    let name = parameterize(&ctx.account.name);
    let (body, filename, content_type) = if zip {
        let bytes = vault::export_zip(&mut conn, ctx.account.id, ctx.zone).await?;
        (
            bytes,
            format!("{name}-notes-{today}.zip"),
            "application/zip",
        )
    } else {
        let export = export_json_value(&mut conn, &ctx).await?;
        let text = serde_json::to_string_pretty(&export).map_err(|_| internal())?;
        (
            text.into_bytes(),
            format!("aquamarine-{name}-{today}.json"),
            "application/json",
        )
    };
    // `send_data`: the name is ASCII already, so both forms are the same.
    let disposition = format!("attachment; filename=\"{filename}\"; filename*=UTF-8''{filename}");
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type.to_string()),
            (header::CONTENT_DISPOSITION, disposition),
            (
                header::HeaderName::from_static("content-transfer-encoding"),
                "binary".to_string(),
            ),
        ],
        body,
    )
        .into_response())
}

fn internal() -> ApiError {
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
}

/// `String#parameterize`: transliterated to ASCII, runs of anything but
/// letters, digits, `-` and `_` as one `-`, no `-` at either end,
/// lowercase.
fn parameterize(text: &str) -> String {
    let mut ascii = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii() {
            ascii.push(c);
        } else {
            ascii.push_str(transliterate(c));
        }
    }
    let mut out = String::with_capacity(ascii.len());
    for c in ascii.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

/// `I18n.transliterate` for one character with the default approximations;
/// "?" for any it has none for.
fn transliterate(c: char) -> &'static str {
    match c {
        'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' | 'Ā' | 'Ă' | 'Ą' => "A",
        'Æ' => "AE",
        'Ç' | 'Ć' | 'Ĉ' | 'Ċ' | 'Č' => "C",
        'È' | 'É' | 'Ê' | 'Ë' | 'Ē' | 'Ĕ' | 'Ė' | 'Ę' | 'Ě' => "E",
        'Ì' | 'Í' | 'Î' | 'Ï' | 'Ĩ' | 'Ī' | 'Ĭ' | 'Į' | 'İ' => "I",
        'Ð' | 'Ď' | 'Đ' => "D",
        'Ñ' | 'Ń' | 'Ņ' | 'Ň' => "N",
        'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' | 'Ō' | 'Ŏ' | 'Ő' | 'Ǫ' | 'Ǭ' => "O",
        '×' => "x",
        'Ù' | 'Ú' | 'Û' | 'Ü' | 'Ũ' | 'Ū' | 'Ŭ' | 'Ů' | 'Ű' | 'Ų' => "U",
        'Ý' | 'Ŷ' | 'Ÿ' => "Y",
        'Þ' => "Th",
        'ß' => "ss",
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => "a",
        'æ' => "ae",
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => "c",
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => "e",
        'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => "i",
        'ð' | 'ď' | 'đ' => "d",
        'ñ' | 'ń' | 'ņ' | 'ň' => "n",
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' | 'ǫ' | 'ǭ' => "o",
        'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => "u",
        'ý' | 'ÿ' | 'ŷ' => "y",
        'þ' => "th",
        'Ĝ' | 'Ğ' | 'Ġ' | 'Ģ' => "G",
        'ĝ' | 'ğ' | 'ġ' | 'ģ' => "g",
        'Ĥ' | 'Ħ' => "H",
        'ĥ' | 'ħ' => "h",
        'Ĳ' => "IJ",
        'ĳ' => "ij",
        'Ĵ' => "J",
        'ĵ' => "j",
        'Ķ' => "K",
        'ķ' | 'ĸ' => "k",
        'Ĺ' | 'Ļ' | 'Ľ' | 'Ŀ' | 'Ł' => "L",
        'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => "l",
        'ŉ' => "'n",
        'Ŋ' => "NG",
        'ŋ' => "ng",
        'Œ' => "OE",
        'œ' => "oe",
        'Ŕ' | 'Ŗ' | 'Ř' => "R",
        'ŕ' | 'ŗ' | 'ř' => "r",
        'Ś' | 'Ŝ' | 'Ş' | 'Š' => "S",
        'ś' | 'ŝ' | 'ş' | 'š' => "s",
        'Ţ' | 'Ť' | 'Ŧ' => "T",
        'ţ' | 'ť' | 'ŧ' => "t",
        'Ŵ' => "W",
        'ŵ' => "w",
        'Ź' | 'Ż' | 'Ž' => "Z",
        'ź' | 'ż' | 'ž' => "z",
        'ẞ' => "SS",
        _ => "?",
    }
}

/// How a column is written into the export, as `as_json` writes its Ruby
/// value.
#[derive(Clone, Copy)]
enum Col {
    Id,
    Text,
    Int,
    Bool,
    At,
    Date,
    /// A `time` column: a time on 2000-01-01, in the workspace's zone.
    Clock,
    Texts,
}

fn columns(row: &PgRow, spec: &[(&str, Col)], zone: Tz) -> Result<Map<String, Value>, sqlx::Error> {
    let mut out = Map::new();
    for &(name, col) in spec {
        let value = match col {
            Col::Id => json!(
                row.try_get::<Option<Uuid>, _>(name)?
                    .map(|id| id.to_string())
            ),
            Col::Text => json!(row.try_get::<Option<String>, _>(name)?),
            Col::Int => json!(row.try_get::<Option<i32>, _>(name)?),
            Col::Bool => json!(row.try_get::<Option<bool>, _>(name)?),
            Col::At => json!(
                row.try_get::<Option<NaiveDateTime>, _>(name)?
                    .map(|at| time::json(at, zone))
            ),
            Col::Date => json!(
                row.try_get::<Option<NaiveDate>, _>(name)?
                    .map(|d| d.to_string())
            ),
            Col::Clock => json!(row.try_get::<Option<NaiveTime>, _>(name)?.map(|t| {
                let day = NaiveDate::from_ymd_opt(2000, 1, 1).expect("a valid date");
                time::json(day.and_time(t), zone)
            })),
            Col::Texts => json!(row.try_get::<Vec<String>, _>(name)?),
        };
        out.insert(name.to_string(), value);
    }
    Ok(out)
}

fn select(spec: &[(&str, Col)]) -> String {
    spec.iter()
        .map(|(name, _)| *name)
        .collect::<Vec<_>>()
        .join(", ")
}

async fn rows(
    conn: &mut PgConnection,
    table: &str,
    spec: &[(&str, Col)],
    extra: &str,
    account: Uuid,
    order: &str,
) -> Result<Vec<PgRow>, sqlx::Error> {
    sqlx::query(&format!(
        "SELECT {}{extra} FROM {table} WHERE account_id = $1 {order}",
        select(spec)
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await
}

/// `Export#sealed`: a sealed row is exported with its ciphertext.
fn add_sealed(row: &PgRow, out: &mut Map<String, Value>) -> Result<(), sqlx::Error> {
    let ciphertext: Option<String> = row.try_get("ciphertext")?;
    if ciphertext.as_deref().is_some_and(|c| !params::blank(c)) {
        out.insert("ciphertext".into(), json!(ciphertext));
        out.insert(
            "key_version".into(),
            json!(row.try_get::<Option<i32>, _>("key_version")?),
        );
    }
    Ok(())
}

fn ids(rows: &[PgRow]) -> Result<Vec<Uuid>, sqlx::Error> {
    rows.iter().map(|r| r.try_get("id")).collect()
}

/// `Export#to_h`. Rows come in the order Rails loads them, which for the
/// top-level lists is no order at all.
async fn export_json_value(
    conn: &mut PgConnection,
    ctx: &Ctx<ExportsController>,
) -> Result<Value, ApiError> {
    use Col::*;
    let account = ctx.account.id;
    let zone = ctx.zone;
    let sealed = ", ciphertext, key_version";

    let spec = [
        ("id", Id),
        ("kind", Text),
        ("parent_id", Id),
        ("title", Text),
        ("icon", Text),
        ("body", Text),
        ("template", Bool),
        ("favorite", Bool),
        ("archived_at", At),
        ("created_at", At),
        ("updated_at", At),
    ];
    let found = rows(conn, "pages", &spec, sealed, account, "").await?;
    let page_tags = tags::names(conn, "Page", &ids(&found)?).await?;
    let mut pages = Vec::with_capacity(found.len());
    for row in &found {
        let mut page = columns(row, &spec, zone)?;
        let id: Uuid = row.try_get("id")?;
        page.insert(
            "tags".into(),
            json!(page_tags.get(&id).cloned().unwrap_or_default()),
        );
        add_sealed(row, &mut page)?;
        pages.push(Value::Object(page));
    }

    let spec = [
        ("id", Id),
        ("name", Text),
        ("color", Text),
        ("keyword", Text),
        ("page_id", Id),
        ("archived_at", At),
    ];
    let projects = rows(conn, "projects", &spec, "", account, "")
        .await?
        .iter()
        .map(|row| columns(row, &spec, zone).map(Value::Object))
        .collect::<Result<Vec<_>, _>>()?;

    let spec = [
        ("id", Id),
        ("project_id", Id),
        ("parent_id", Id),
        ("page_id", Id),
        ("title", Text),
        ("notes", Text),
        ("status", Text),
        ("priority", Int),
        ("duration_minutes", Int),
        ("due_on", Date),
        ("scheduled_at", At),
        ("recurrence", Text),
        ("completed_at", At),
        ("created_at", At),
    ];
    let found = rows(conn, "tasks", &spec, "", account, "").await?;
    let task_tags = tags::names(conn, "Task", &ids(&found)?).await?;
    let mut tasks = Vec::with_capacity(found.len());
    for row in &found {
        let mut task = columns(row, &spec, zone)?;
        let id: Uuid = row.try_get("id")?;
        task.insert(
            "tags".into(),
            json!(task_tags.get(&id).cloned().unwrap_or_default()),
        );
        tasks.push(Value::Object(task));
    }

    let spec = [
        ("id", Id),
        ("task_id", Id),
        ("title", Text),
        ("starts_at", At),
        ("ends_at", At),
        ("all_day", Bool),
        ("source", Text),
        ("recurrence", Text),
        ("extension_id", Text),
        ("record_id", Text),
    ];
    let mut calendar_events = Vec::new();
    for row in rows(conn, "calendar_events", &spec, sealed, account, "").await? {
        let mut event = columns(&row, &spec, zone)?;
        add_sealed(&row, &mut event)?;
        calendar_events.push(Value::Object(event));
    }

    let spec = [
        ("id", Id),
        ("task_id", Id),
        ("started_at", At),
        ("ended_at", At),
        ("planned_minutes", Int),
        ("outcome", Text),
    ];
    let focus_sessions = rows(conn, "focus_sessions", &spec, "", account, "")
        .await?
        .iter()
        .map(|row| columns(row, &spec, zone).map(Value::Object))
        .collect::<Result<Vec<_>, _>>()?;

    let routines = routines(conn, account, zone).await?;

    Ok(json!({
        "exported_at": exported_at(zone),
        "workspace": { "name": ctx.account.name, "preferences": ctx.account.preferences },
        "pages": pages,
        "projects": projects,
        "tasks": tasks,
        "calendar_events": calendar_events,
        "focus_sessions": focus_sessions,
        "routines": routines,
    }))
}

/// `Time.current.iso8601`: whole seconds.
fn exported_at(zone: Tz) -> String {
    let full = time::json(time::now(), zone);
    // "YYYY-MM-DDTHH:MM:SS" then ".mmm" then the offset.
    format!("{}{}", &full[..19], &full[23..])
}

/// Routines with their steps (`order(:position, :created_at)`) and runs
/// (newest first), each run with its step runs by position.
async fn routines(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
) -> Result<Vec<Value>, ApiError> {
    use Col::*;
    let routine_spec = [
        ("id", Id),
        ("name", Text),
        ("icon", Text),
        ("color", Text),
        ("finish_by", Clock),
        ("days", Texts),
    ];
    let step_spec = [
        ("id", Id),
        ("name", Text),
        ("icon", Text),
        ("estimated_seconds", Int),
        ("optional", Bool),
        ("position", Int),
        ("page_id", Id),
    ];
    let run_spec = [
        ("id", Id),
        ("started_at", At),
        ("finished_at", At),
        ("target_finish_at", At),
        ("status", Text),
    ];
    let step_run_spec = [
        ("routine_step_id", Id),
        ("predicted_seconds", Int),
        ("started_at", At),
        ("ended_at", At),
        ("outcome", Text),
    ];
    let found = rows(conn, "routines", &routine_spec, "", account, "").await?;
    let mut steps: HashMap<Uuid, Vec<Value>> = HashMap::new();
    for row in rows(
        conn,
        "routine_steps",
        &step_spec,
        ", routine_id",
        account,
        "ORDER BY position, created_at",
    )
    .await?
    {
        steps
            .entry(row.try_get("routine_id")?)
            .or_default()
            .push(Value::Object(columns(&row, &step_spec, zone)?));
    }
    let mut step_runs: HashMap<Uuid, Vec<Value>> = HashMap::new();
    for row in rows(
        conn,
        "routine_step_runs",
        &step_run_spec,
        ", routine_run_id",
        account,
        "ORDER BY position",
    )
    .await?
    {
        step_runs
            .entry(row.try_get("routine_run_id")?)
            .or_default()
            .push(Value::Object(columns(&row, &step_run_spec, zone)?));
    }
    let mut runs: HashMap<Uuid, Vec<Value>> = HashMap::new();
    for row in rows(
        conn,
        "routine_runs",
        &run_spec,
        ", routine_id",
        account,
        "ORDER BY started_at DESC",
    )
    .await?
    {
        let id: Uuid = row.try_get("id")?;
        let mut run = columns(&row, &run_spec, zone)?;
        run.insert(
            "steps".into(),
            Value::Array(step_runs.remove(&id).unwrap_or_default()),
        );
        runs.entry(row.try_get("routine_id")?)
            .or_default()
            .push(Value::Object(run));
    }
    let mut out = Vec::with_capacity(found.len());
    for row in &found {
        let id: Uuid = row.try_get("id")?;
        let mut routine = columns(row, &routine_spec, zone)?;
        routine.insert(
            "steps".into(),
            Value::Array(steps.remove(&id).unwrap_or_default()),
        );
        routine.insert(
            "runs".into(),
            Value::Array(runs.remove(&id).unwrap_or_default()),
        );
        out.push(Value::Object(routine));
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Import

/// One multipart field, as Rack hands it to the controller.
enum Field {
    Text,
    File { name: String, bytes: Vec<u8> },
}

fn unprocessable(message: &str) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message)
}

/// `POST /settings/import`: `vault` is a zip, or each `notes[]` is a
/// Markdown file. Answers the counts.
async fn import(
    ctx: Ctx<ImportsController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    let content_type = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let (vault, notes) = match boundary(&content_type) {
        Some(boundary) => {
            let body = Bytes::from_request(request, &state).await.map_err(|_| {
                ApiError::new(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "The upload is larger than 256 MB.",
                )
            })?;
            let mut vault = None;
            let mut notes = Vec::new();
            for (name, field) in multipart(&body, &boundary).ok_or_else(params::bad_request)? {
                match name.as_str() {
                    "vault" => vault = Some(field),
                    "notes[]" => notes.push(field),
                    "notes" => notes = vec![field],
                    _ => {}
                }
            }
            (vault, notes)
        }
        None => {
            // A JSON or form body cannot carry a file: any value Rails
            // would read as an upload fails as it does there.
            let params = Params::from_request(request, &state).await?;
            let vault = params.present("vault").then_some(Field::Text);
            let notes = match params.get("notes") {
                Some(Value::Array(items)) => items
                    .iter()
                    .filter(|v| params::present(v))
                    .map(|_| Field::Text)
                    .collect(),
                Some(value) if params::present(value) => vec![Field::Text],
                _ => Vec::new(),
            };
            (vault, notes)
        }
    };
    let mut counts = Counts::default();
    let files: Vec<NamedFile> = if let Some(vault) = vault {
        let Field::File { bytes, .. } = vault else {
            return Err(internal());
        };
        tokio::task::spawn_blocking(move || read_zip(&bytes))
            .await
            .map_err(|_| internal())?
            .map(|(files, skipped)| {
                counts.skipped = skipped;
                files
            })?
    } else if !notes.is_empty() {
        notes
            .into_iter()
            .map(|field| match field {
                Field::File { name, bytes } => Ok((name, bytes)),
                Field::Text => Err(internal()),
            })
            .collect::<Result<_, _>>()?
    } else {
        return Err(unprocessable("Choose a vault zip or some .md files."));
    };
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let mut changes = Changes::new(account);
    vault::import_notes(&mut tx, account, &mut changes, files, &mut counts).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(axum::Json(json!({
        "created": counts.created,
        "updated": counts.updated,
        "skipped": counts.skipped,
    }))
    .into_response())
}

type NamedFile = (String, Vec<u8>);

/// `VaultImport#import_zip`'s reading: the `.md` files of a zip, and how
/// many were over 2 MB. Entry names that are not UTF-8 are passed over.
fn read_zip(bytes: &[u8]) -> Result<(Vec<NamedFile>, u64), ApiError> {
    let not_zip = || unprocessable("That file is not a zip archive.");
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| not_zip())?;
    if archive.len() > MAX_ENTRIES {
        return Err(unprocessable(&format!(
            "The archive has more than {MAX_ENTRIES} files."
        )));
    }
    let mut files = Vec::new();
    let mut skipped = 0;
    let mut total = 0;
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|_| not_zip())?;
        let Ok(name) = std::str::from_utf8(entry.name_raw()).map(str::to_string) else {
            continue;
        };
        if !entry.is_file() || !name.ends_with(".md") {
            continue;
        }
        let size = entry.size();
        if size > MAX_NOTE_BYTES {
            skipped += 1;
            continue;
        }
        let mut contents = Vec::new();
        entry
            .take(size + 1)
            .read_to_end(&mut contents)
            .map_err(|_| not_zip())?;
        // rubyzip refuses an entry longer than its header says.
        if contents.len() as u64 > size {
            return Err(not_zip());
        }
        // Every note is held in memory until the import ends.
        total += contents.len();
        if total > MAX_UPLOAD_BYTES {
            return Err(unprocessable(
                "The notes in the archive are larger than 256 MB together.",
            ));
        }
        files.push((name, contents));
    }
    Ok((files, skipped))
}

/// The boundary of a `multipart/form-data` body.
fn boundary(content_type: &str) -> Option<String> {
    let mut parts = content_type.split(';');
    if !parts
        .next()?
        .trim()
        .eq_ignore_ascii_case("multipart/form-data")
    {
        return None;
    }
    parts.find_map(|p| {
        let (key, value) = p.trim().split_once('=')?;
        key.trim()
            .eq_ignore_ascii_case("boundary")
            .then(|| value.trim().trim_matches('"').to_string())
    })
}

/// The fields of a multipart body, as Rack parses them: a part with a file
/// name is a file named by its last path segment, a part whose file name is
/// empty is dropped, any other part is text. `None` for a malformed body.
fn multipart(body: &[u8], boundary: &str) -> Option<Vec<(String, Field)>> {
    let delimiter = format!("--{boundary}");
    let delimiter = delimiter.as_bytes();
    let mut rest = &body[find(body, delimiter)? + delimiter.len()..];
    let mut fields = Vec::new();
    loop {
        if rest.starts_with(b"--") {
            return Some(fields);
        }
        rest = rest.strip_prefix(b"\r\n")?;
        let head_end = find(rest, b"\r\n\r\n")?;
        let head = std::str::from_utf8(&rest[..head_end]).ok()?;
        rest = &rest[head_end + 4..];
        let mut closing = b"\r\n".to_vec();
        closing.extend_from_slice(delimiter);
        let end = find(rest, &closing)?;
        let content = &rest[..end];
        rest = &rest[end + closing.len()..];

        let disposition = head.split("\r\n").find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.trim()
                .eq_ignore_ascii_case("content-disposition")
                .then_some(value)
        })?;
        let mut name = None;
        let mut filename = None;
        let mut extended = None;
        for param in disposition.split(';').skip(1) {
            let Some((key, value)) = param.trim().split_once('=') else {
                continue;
            };
            let value = value.trim();
            let value = value
                .strip_prefix('"')
                .and_then(|v| v.strip_suffix('"'))
                .unwrap_or(value)
                .to_string();
            match key.trim().to_ascii_lowercase().as_str() {
                "name" => name = Some(value),
                "filename" => filename = Some(value),
                "filename*" => extended = Some(value),
                _ => {}
            }
        }
        let Some(name) = name else { continue };
        let filename = extended
            .map(|v| v.splitn(3, '\'').nth(2).unwrap_or("").to_string())
            .or(filename);
        let field = match filename {
            None => Field::Text,
            Some(filename) => {
                let filename = upload_name(&filename);
                if filename.is_empty() {
                    continue;
                }
                Field::File {
                    name: filename,
                    bytes: content.to_vec(),
                }
            }
        };
        fields.push((name, field));
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// Rack's `normalize_filename`: percent-decoded when every `%` starts an
/// escape, invalid UTF-8 replaced, then the last `/` or `\` segment.
fn upload_name(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let escapes_valid = bytes.iter().enumerate().all(|(i, &b)| {
        b != b'%'
            || (bytes.get(i + 1).is_some_and(u8::is_ascii_hexdigit)
                && bytes.get(i + 2).is_some_and(u8::is_ascii_hexdigit))
    });
    let decoded = if escapes_valid {
        let mut out = Vec::with_capacity(bytes.len());
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("00");
                out.push(u8::from_str_radix(hex, 16).unwrap_or(0));
                i += 3;
            } else {
                out.push(bytes[i]);
                i += 1;
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    } else {
        raw.to_string()
    };
    decoded
        .split(['/', '\\'])
        .rfind(|s| !s.is_empty())
        .unwrap_or("")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_parameterize_like_active_support() {
        assert_eq!(parameterize("Kim's Café 📝 日本"), "kim-s-cafe");
        assert_eq!(parameterize("--Hello  World--"), "hello-world");
        assert_eq!(parameterize("snake_case"), "snake_case");
        assert_eq!(parameterize("📝"), "");
    }

    #[test]
    fn browsers_accept_headers_do_not_pick_zip() {
        assert!(accepts_zip(Some("application/zip")));
        assert!(!accepts_zip(Some("application/json")));
        assert!(!accepts_zip(Some("application/zip, */*")));
        assert!(!accepts_zip(None));
    }

    #[test]
    fn multipart_fields_parse_like_rack() {
        let body = b"--b\r\nContent-Disposition: form-data; name=\"notes[]\"; filename=\"dir/A.md\"\r\n\r\n# A\r\n--b\r\nContent-Disposition: form-data; name=\"notes[]\"; filename=\"\"\r\n\r\n\r\n--b\r\nContent-Disposition: form-data; name=\"x\"\r\n\r\ntext\r\n--b--\r\n";
        let fields = multipart(body, "b").unwrap();
        assert_eq!(fields.len(), 2);
        match &fields[0] {
            (name, Field::File { name: file, bytes }) => {
                assert_eq!(name, "notes[]");
                assert_eq!(file, "A.md");
                assert_eq!(bytes, b"# A");
            }
            _ => panic!("not a file"),
        }
        assert!(matches!(fields[1], (ref n, Field::Text) if n == "x"));
        assert_eq!(upload_name("a%2Fb%20c.md"), "b c.md");
        assert_eq!(upload_name("100%.md"), "100%.md");
    }
}
