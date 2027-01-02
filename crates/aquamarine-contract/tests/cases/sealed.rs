//! Sealed pages, calendar events and extension records: a device sends
//! ciphertexts it sealed itself, and an aqm_ token that carries keys has the
//! server open and seal them. Collection keys are generated per run; each
//! case opens what the server stored with the same key.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace, excerpt};
use aquamarine_core::{crypto, messages};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use uuid::Uuid;

use super::keys::{self, Account};
use super::{Case, case, extensions};

pub const CASES: &[Case] = &[
    case("sealed/pages-from-a-device", pages),
    case("sealed/calendar-events-from-a-device", calendar_events),
    case("sealed/attachments-from-a-device", attachments),
    case("sealed/attachments-move-to-a-new-key", attachments_rekey),
    case(
        "sealed/pdf-versions-and-highlights-stay-sealed",
        pdf_and_highlights,
    ),
    case("sealed/ai-event-accepted-in-the-app", ai_event),
    case("sealed/key-token-create", key_token_create),
    case("sealed/key-token-opens-and-seals", key_token_ring),
    case("sealed/key-token-opens-notes-through-mcp", key_token_mcp),
    case("sealed/today-marks-encrypted-events", today_mcp),
    case(
        "sealed/assistant-model-gets-no-ciphertext",
        assistant_no_ciphertext,
    ),
    case(
        "sealed/mcp-token-without-keys-gets-no-ciphertext",
        keyless_mcp_no_ciphertext,
    ),
    case(
        "sealed/search-first-sends-no-note-text-without-consent",
        search_first_no_consent,
    ),
    case("sealed/key-token-creates-again", key_token_creates_again),
    case("sealed/key-token-edits-canvas-cards", key_token_canvas_edit),
    case("sealed/undo-of-what-a-client-made", undo_of_made),
    case(
        "sealed/no-version-of-an-edited-note-is-kept",
        no_version_kept,
    ),
];

/// A version is a hash of the note's text, which could confirm a guess of
/// it. When a model sends one for an encrypted note, the server keeps it
/// neither in the proposal nor in its result.
fn no_version_kept(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    keys::encrypt_pages(env, &ws)?;
    let page = Uuid::new_v4().to_string();
    ws.post(
        "/pages",
        json!({ "id": page, "ciphertext": keys::blob()?, "key_version": 1 }),
    )?
    .status(201)?;
    let read = ws.get(&format!("/pages/{page}"))?.at("/updated_at").clone();
    // Never called: the device drives the run.
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3" }),
    )?;
    ws.put(
        "/extensions/journal",
        json!({
            "name": "Journal", "version": "1.0.0", "collections": {}, "tools": [],
            "scopes": ["read:notes", "write:notes"],
            "workflows": [{
                "id": "daily", "name": "Update Journal", "purpose": "keep your pages up to date",
                "instructions": "Update the pages.", "trigger": "schedule", "days": "daily",
                "run_at": "07:00", "runs_on": "device",
            }],
        }),
    )?
    .status(200)?;
    let workflow = ws.put(
        "/workflows/extensions/journal/daily",
        json!({ "scopes": ["read:notes", "write:notes"] }),
    )?;
    let id = aquamarine_contract::id_of(&workflow.body)?;
    let started = ws.post(
        &format!("/workflows/{id}/run"),
        json!({ "asked": true, "loop": "device",
                "context": { "notes": [{ "id": page, "cut": false, "updated_at": read }] } }),
    )?;
    started.status(201)?;
    let run = started
        .at("/run_id")
        .as_str()
        .ok_or("no run_id")?
        .to_string();
    ws.post(
        &format!("/ai/runs/{run}/tool_calls"),
        json!({ "calls": [{ "id": "e", "name": "notes_replace_section", "arguments": {
            "id": page, "heading": "Health", "text": "Run twice a week", "version": "0123456789ab" } }] }),
    )?
    .same("/results/0/is_error", json!(false))?;

    let kept = |status: &str| -> Result<String, String> {
        let row: String = env.scalar(
            sqlx::query_scalar(
                "SELECT concat_ws(' ', status, id, arguments, result) FROM ai_actions \
                 WHERE account_id = $1",
            )
            .bind(ws.account_id),
        )?;
        let action = row.strip_prefix(status).map(str::trim_start);
        match action {
            Some(action) if !row.contains("\"version\"") && !row.contains("0123456789ab") => {
                Ok(action.split(' ').next().unwrap_or_default().to_string())
            }
            _ => Err(format!("not {status} without a version: {row}")),
        }
    };
    let action = kept("proposed")?;
    ws.post(
        &format!("/ai/actions/{action}/apply"),
        json!({ "sealed": {
            "id": page, "ciphertext": keys::blob()?, "key_version": 1,
            "category": null, "date": null, "tag_names": [], "base_updated_at": read,
        } }),
    )?
    .status(200)?;
    kept("applied")?;
    Ok(())
}

/// A key token moves and connects the cards of a sealed canvas, and removes
/// one only with `confirm: true`, as nothing keeps a copy to undo it with;
/// the server stores the result sealed. A token without the key is refused
/// and sees no card text.
fn key_token_canvas_edit(env: &Env) -> Outcome {
    let Sealed {
        ws,
        kim,
        pages: key,
        ..
    } = sealed_workspace(env)?;
    let canvas = json!({
        "nodes": [
            { "id": "a", "type": "text", "text": "Ask about the deposit", "x": 0, "y": 0, "width": 240, "height": 120 },
            { "id": "b", "type": "text", "text": "Call the bank", "x": 300, "y": 0, "width": 240, "height": 120 },
            { "id": "c", "type": "text", "text": "Sign", "x": 600, "y": 0, "width": 240, "height": 120 }
        ],
        "edges": [{ "id": "e", "fromNode": "a", "toNode": "b" }]
    })
    .to_string();
    let board = Uuid::new_v4().to_string();
    ws.post(
        "/pages",
        json!({ "id": board, "kind": "canvas", "key_version": 1,
                "ciphertext": seal(&key, &ws, "pages", &board, json!({ "title": "Board", "body": canvas }))? }),
    )?
    .status(201)?;

    let plain = ws.scoped(&["read:notes", "write:notes"])?;
    let refused = mcp_tool(
        &ws,
        &plain,
        "notes_edit_canvas",
        json!({ "id": board, "place": [{ "card": "a", "x": 0, "y": 500 }] }),
    )?;
    if !refused.contains("end-to-end encrypted") || refused.contains("Ask about the deposit") {
        return Err(format!("a token without the key: {refused}"));
    }

    let token = new_token(
        &ws,
        &kim,
        &["read:notes", "write:notes"],
        &[(CORE, "pages", key.as_slice())],
    );
    let header = token.header(&token.send(&ws)?)?;
    let version_in =
        |text: &str| -> Result<String, String> {
            let shown = text.split_once('\n').map_or(text, |(first, rest)| {
                if first.starts_with('{') { text } else { rest }
            });
            serde_json::from_str::<Value>(shown)
                .ok()
                .and_then(|v| v["version"].as_str().map(str::to_owned))
                .ok_or_else(|| format!("no version in {text}"))
        };
    // The server opens the canvas with the token's key to compare it.
    let unread = mcp_tool(
        &ws,
        &header,
        "notes_edit_canvas",
        json!({ "id": board, "remove": ["b"], "confirm": true }),
    )?;
    if !unread.starts_with("Nothing was saved") || !unread.contains("Ask about the deposit") {
        return Err(format!("an edit without a version: {unread}"));
    }
    let read = version_in(&unread)?;
    let edited = mcp_tool(
        &ws,
        &header,
        "notes_edit_canvas",
        json!({ "id": board, "version": read, "place": [{ "card": "a", "x": 0, "y": 500 }],
                "connect": [{ "from": "b", "to": "c", "label": "then" }] }),
    )?;
    if !edited.contains("then") {
        return Err(format!("notes_edit_canvas: {edited}"));
    }
    let unconfirmed = mcp_tool(
        &ws,
        &header,
        "notes_edit_canvas",
        json!({ "id": board, "version": version_in(&edited)?, "remove": ["b"] }),
    )?;
    if !unconfirmed.contains("confirm: true") {
        return Err(format!("a removal without confirm: {unconfirmed}"));
    }
    mcp_tool(
        &ws,
        &header,
        "notes_edit_canvas",
        json!({ "id": board, "version": version_in(&edited)?, "remove": ["b"], "confirm": true }),
    )?;

    let stored = ws.get(&format!("/pages/{board}"))?;
    stored.same("/body", Value::Null)?;
    let opened = open(&key, &ws, (CORE, "pages"), &stored.body)?;
    let canvas: Value =
        serde_json::from_str(opened["body"].as_str().unwrap_or_default()).unwrap_or_default();
    let cards: Vec<_> = canvas["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|n| (n["id"].clone(), n["y"].clone()))
        .collect();
    if cards != [(json!("a"), json!(500)), (json!("c"), json!(0))] || canvas["edges"] != json!([]) {
        return Err(format!("sealed canvas holds {canvas}"));
    }

    // The app undoes the removal without a key, once, and nothing kept for
    // it is plain.
    let undo_of = |tool: &str| -> Result<(String, String), String> {
        let row: String = env.scalar(
            sqlx::query_scalar(
                "SELECT concat(id, ' ', undo) FROM ai_actions \
                 WHERE account_id = $1 AND tool = $2 ORDER BY created_at DESC LIMIT 1",
            )
            .bind(ws.account_id)
            .bind(tool),
        )?;
        let (id, undo) = row.split_once(' ').unwrap_or_default();
        Ok((id.to_string(), undo.to_string()))
    };
    let (removal, kept) = undo_of("notes_edit_canvas")?;
    if !kept.contains("ciphertext") || kept.contains("deposit") || kept.contains("Board") {
        return Err(format!("kept for Undo: {kept}"));
    }
    let undo = format!("/ai/actions/{removal}/undo");
    ws.post(&undo, json!({}))?.ok()?;
    let stored = ws.get(&format!("/pages/{board}"))?;
    let opened = open(&key, &ws, (CORE, "pages"), &stored.body)?;
    if !opened["body"]
        .as_str()
        .unwrap_or_default()
        .contains("Call the bank")
    {
        return Err(format!("after Undo the canvas holds {opened}"));
    }
    ws.post(&undo, json!({}))?.status(409)?;

    // An edit in the app since is never overwritten.
    let text = "Bring the lease";
    let added = mcp_tool(
        &ws,
        &header,
        "notes_create",
        json!({ "title": "Move", "body": text }),
    )?;
    if !added.contains("Undo in Aquamarine") {
        return Err(format!("the client isn't told who can undo: {added}"));
    }
    let made: String = env.scalar(
        sqlx::query_scalar("SELECT arguments->>'id' FROM ai_actions WHERE account_id = $1 AND tool = 'notes_create'")
            .bind(ws.account_id),
    )?;
    mcp_tool(
        &ws,
        &header,
        "notes_append",
        json!({ "id": made, "text": "And the keys" }),
    )?;
    let (append, _) = undo_of("notes_append")?;
    let now = ws.get(&format!("/pages/{made}"))?;
    let newer = seal(
        &key,
        &ws,
        "pages",
        &made,
        json!({ "title": "Move", "body": "Newer" }),
    )?;
    ws.patch(
        &format!("/pages/{made}"),
        json!({ "ciphertext": newer, "key_version": 1, "base_updated_at": now.at("/updated_at") }),
    )?
    .status(200)?;
    ws.post(&format!("/ai/actions/{append}/undo"), json!({}))?
        .status(409)?;
    ws.get(&format!("/pages/{made}"))?
        .same("/ciphertext", json!(newer))?;

    // A move is put back too, with the text left alone.
    let folder = mcp_tool(
        &ws,
        &header,
        "notes_create",
        json!({ "title": "Flat", "kind": "folder" }),
    )?;
    if folder.contains("\"error\"") {
        return Err(folder);
    }
    let into: String = env.scalar(
        sqlx::query_scalar("SELECT id::text FROM pages WHERE account_id = $1 AND kind = 'folder' ORDER BY created_at DESC LIMIT 1")
            .bind(ws.account_id),
    )?;
    mcp_tool(
        &ws,
        &header,
        "notes_move",
        json!({ "id": made, "parent_id": into }),
    )?;
    ws.get(&format!("/pages/{made}"))?
        .same("/parent_id", json!(into))?;
    let (moved, _) = undo_of("notes_move")?;
    ws.post(&format!("/ai/actions/{moved}/undo"), json!({}))?
        .ok()?;
    let back = ws.get(&format!("/pages/{made}"))?;
    back.same("/parent_id", Value::Null)?;
    back.same("/ciphertext", json!(newer))?;
    Ok(())
}

/// Undo takes back a note and an event that a client made in an encrypted
/// workspace, once, and not when they were edited since. What is kept for it
/// holds none of their text.
fn undo_of_made(env: &Env) -> Outcome {
    let Sealed {
        ws,
        kim,
        pages,
        events,
    } = sealed_workspace(env)?;
    let token = new_token(
        &ws,
        &kim,
        &[
            "read:notes",
            "write:notes",
            "read:calendar",
            "write:calendar",
        ],
        &[
            (CORE, "pages", pages.as_slice()),
            (CORE, "calendar_events", events.as_slice()),
        ],
    );
    let header = token.header(&token.send(&ws)?)?;
    let note = json!({ "title": "Oncology", "body": "Ask about Friday" });
    let event = json!({ "title": "Oncology", "description": "Ask about Friday",
        "location": "Ward 7", "starts_at": "2027-03-01T09:00:00Z", "ends_at": "2027-03-01T10:00:00Z" });
    let edit_note = json!({ "text": "Bring the letter" });
    let edit_event = json!({ "title": "Oncology, bring the letter" });
    for (create, args, edit, change, path) in [
        ("notes_create", note, "notes_append", edit_note, "pages"),
        (
            "events_create",
            event,
            "events_update",
            edit_event,
            "calendar_events",
        ),
    ] {
        let make = || -> Result<(String, String), String> {
            let made = mcp_tool(&ws, &header, create, args.clone())?;
            let row: String = env
                .scalar(
                    sqlx::query_scalar(
                        "SELECT concat_ws(' ', id, arguments->>'id') FROM ai_actions \
                         WHERE account_id = $1 AND tool = $2 ORDER BY created_at DESC LIMIT 1",
                    )
                    .bind(ws.account_id)
                    .bind(create),
                )
                .map_err(|e| format!("{create} answered {made}: {e}"))?;
            let (action, id) = row.split_once(' ').ok_or("no id")?;
            Ok((format!("/ai/actions/{action}/undo"), id.to_string()))
        };
        let (undo, id) = make()?;
        ws.post(&undo, json!({}))?.ok()?;
        let left = ws.get(&format!("/{path}/{id}"))?;
        if path == "pages" {
            if left.at("/archived_at").is_null() {
                return Err(format!("{create} undone left {}", excerpt(&left.body)));
            }
        } else {
            left.status(404)?;
        }
        ws.post(&undo, json!({}))?.status(409)?;

        let (undo, id) = make()?;
        let mut change = change;
        change["id"] = json!(id);
        mcp_tool(&ws, &header, edit, change)?;
        let edited = ws.get(&format!("/{path}/{id}"))?;
        ws.post(&undo, json!({}))?.status(409)?;
        let kept = ws.get(&format!("/{path}/{id}"))?;
        kept.same("/ciphertext", edited.at("/ciphertext").clone())?;
        kept.same("/archived_at", edited.at("/archived_at").clone())?;
    }

    // Deleting a repeating event deletes the occurrences that were changed.
    let weekly = json!({ "title": "Oncology", "recurrence": "FREQ=WEEKLY",
        "starts_at": "2027-03-01T09:00:00Z", "ends_at": "2027-03-01T10:00:00Z" });
    mcp_tool(&ws, &header, "events_create", weekly)?;
    let row: String = env.scalar(
        sqlx::query_scalar(
            "SELECT concat_ws(' ', id, arguments->>'id') FROM ai_actions \
             WHERE account_id = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(ws.account_id),
    )?;
    let (action, series) = row.split_once(' ').ok_or("no id")?;
    let own = Uuid::new_v4().to_string();
    let text = json!({ "title": "Moved by hand" });
    ws.post(
        "/calendar_events",
        json!({ "id": own, "key_version": 1, "series_id": series, "original_date": "2027-03-08",
                "ciphertext": seal(&events, &ws, "calendar_events", &own, text)?,
                "starts_at": "2027-03-08T11:00:00Z", "ends_at": "2027-03-08T12:00:00Z" }),
    )?
    .status(201)?;
    ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
        .status(409)?;
    ws.get(&format!("/calendar_events/{own}"))?.status(200)?;

    let kept: String = env.scalar(
        sqlx::query_scalar(
            "SELECT string_agg(a::text, ' ') FROM ai_actions a WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    for text in ["Oncology", "Friday", "Ward", "letter"] {
        if kept.contains(text) {
            return Err(format!("the changes keep {text}: {kept}"));
        }
    }
    Ok(())
}

/// An MCP token without keys could not open a sealed note, so it gets a
/// note that the record is encrypted in place of the ciphertext.
fn keyless_mcp_no_ciphertext(env: &Env) -> Outcome {
    let Sealed { ws, pages: key, .. } = sealed_workspace(env)?;
    let id = Uuid::new_v4().to_string();
    let ciphertext = seal(
        &key,
        &ws,
        "pages",
        &id,
        json!({ "title": "Diary", "body": "Dear diary" }),
    )?;
    ws.post(
        "/pages",
        json!({ "id": id, "ciphertext": ciphertext, "key_version": 1 }),
    )?
    .status(201)?;
    let plain = ws.scoped(&["read:notes"])?;
    let tool = mcp_tool(&ws, &plain, "notes_get", json!({ "id": id }))?;
    let resource = mcp_text(
        &ws,
        &plain,
        "resources/read",
        json!({ "uri": format!("aquamarine://notes/{id}") }),
        "/result/contents/0/text",
    )?;
    for (read, what) in [(tool, "notes_get"), (resource, "resources/read")] {
        if read.contains(&ciphertext) || read.contains("key_version") {
            return Err(format!("{what} sent the ciphertext: {read}"));
        }
        if !read.contains("can't be read here") {
            return Err(format!("{what} is not marked encrypted: {read}"));
        }
    }
    Ok(())
}

const CORE: &str = "aquamarine";

/// A workspace whose pages and calendar events are end-to-end encrypted
/// under key 1, with Kim's desktop holding both keys.
struct Sealed<'a> {
    ws: Workspace<'a>,
    kim: Account,
    pages: Vec<u8>,
    events: Vec<u8>,
}

fn sealed_workspace(env: &Env) -> Result<Sealed<'_>, String> {
    sealing(env, env.workspace()?)
}

/// [`sealed_workspace`] from `ws`, which may already hold plain records.
fn sealing<'e>(env: &'e Env, ws: Workspace<'e>) -> Result<Sealed<'e>, String> {
    let desktop = keys::device(env, &ws, ws.token.clone())?;
    let (resp, kim) = keys::create_key(env, &ws, &desktop)?;
    resp.status(201)?;
    keys::install(
        env,
        ws.account_id,
        json!({ "pages": 1, "calendar_events": 1 }),
    )?;
    for collection in ["pages", "calendar_events"] {
        let grant = keys::key_grant(ws.account_id, &kim.key, &kim, collection, 1)?;
        keys::seed_key(env, &grant, &kim.key)?;
    }
    Ok(Sealed {
        ws,
        kim,
        pages: crypto::random::<32>().to_vec(),
        events: crypto::random::<32>().to_vec(),
    })
}

fn aad(ws: &Workspace, extension: &str, collection: &str, id: &str) -> String {
    messages::record_aad(&ws.account(), extension, collection, id, 1)
}

/// `fields` sealed for a record as a device seals it.
fn seal(
    key: &[u8],
    ws: &Workspace,
    collection: &str,
    id: &str,
    fields: Value,
) -> Result<String, String> {
    crypto::encrypt(
        key,
        fields.to_string().as_bytes(),
        &aad(ws, CORE, collection, id),
    )
    .map_err(|e| e.to_string())
}

/// What a stored ciphertext holds, opened as a device opens it.
fn open(
    key: &[u8],
    ws: &Workspace,
    (extension, collection): (&str, &str),
    record: &Value,
) -> Result<Value, String> {
    let id = record["id"].as_str().ok_or("no id")?;
    let ciphertext = record["ciphertext"]
        .as_str()
        .ok_or_else(|| format!("{id}: no ciphertext"))?;
    let clear = crypto::decrypt(key, ciphertext, &aad(ws, extension, collection, id))
        .map_err(|_| format!("{id}: the ciphertext does not open with the collection key"))?;
    serde_json::from_slice(&clear).map_err(|e| e.to_string())
}

/// While pages are encrypted an attachment comes sealed: the server keeps
/// the bytes and the sealed name as sent and refuses a plain upload.
fn attachments(env: &Env) -> Outcome {
    let sealed = sealed_workspace(env)?;
    let ws = &sealed.ws;
    ws.call(
        "POST",
        &format!("/attachments?id={}&name=photo.png", Uuid::new_v4()),
        Body::Raw("image/png", b"plain"),
    )?
    .refused(
        403,
        "notes are end-to-end encrypted, so attachments must be encrypted on the device",
    )?;

    let id = Uuid::new_v4().to_string();
    let meta = seal(
        &sealed.pages,
        ws,
        "pages",
        &id,
        json!({ "name": "photo.png", "content_type": "image/png" }),
    )?;
    let bytes = crypto::random::<64>().to_vec();
    let made = ws.call(
        "POST",
        &format!("/attachments?id={id}&key_version=1&ciphertext={meta}"),
        Body::Raw("application/octet-stream", &bytes),
    )?;
    made.status(201)?;
    made.same("/name", Value::Null)?;
    made.same("/sealed", json!(true))?;
    made.same("/key_version", json!(1))?;
    made.same("/content_type", json!("application/octet-stream"))?;
    expect_open(
        &sealed.pages,
        ws,
        (CORE, "pages"),
        &made.body,
        "name",
        json!("photo.png"),
    )?;

    // What a sealed video looks like is never stored in plain form, and only
    // for the bytes it was made from, whose key its details hold.
    let looks = format!("/attachments/{id}/preview");
    let sha256 = made.body["sha256"].clone();
    ws.put(
        &looks,
        json!({ "sha256": sha256, "seconds": 3, "picture": "AAAA" }),
    )?
    .status(403)?;
    ws.put(
        &looks,
        json!({ "sha256": sha256, "ciphertext": meta, "key_version": 1, "picture": "AAAA" }),
    )?
    .status(422)?;
    ws.put(
        &looks,
        json!({ "sha256": "0".repeat(64), "ciphertext": meta, "key_version": 1 }),
    )?
    .status(404)?;
    let again = ws.put(
        &looks,
        json!({ "sha256": sha256, "ciphertext": meta, "key_version": 1 }),
    )?;
    again.status(200)?;
    again.same("/preview", Value::Null)?;

    let file = ws.get(&format!("/attachments/{id}"))?;
    file.status(200)?;
    if file.bytes != bytes {
        return Err("download: the bytes differ".into());
    }
    if file
        .header("content-disposition")
        .is_none_or(|d| !d.starts_with("attachment;"))
    {
        return Err("a sealed file is a download".into());
    }
    ws.call(
        "POST",
        &format!(
            "/attachments?id={}&key_version=2&ciphertext={meta}",
            Uuid::new_v4()
        ),
        Body::Raw("application/octet-stream", &bytes),
    )?
    .refused(422, "Key version must be 1, the current key")
}

/// A sealed PDF, its versions and its highlights reach the server only as
/// the device sealed them: a plain version or a plain highlight is
/// refused, and nothing the server stores holds the file's name, its text
/// or a highlighted passage.
fn pdf_and_highlights(env: &Env) -> Outcome {
    const QUOTE: &str = "Quarterly figures fell short";
    let sealed = sealed_workspace(env)?;
    let ws = &sealed.ws;
    let id = Uuid::new_v4().to_string();
    let meta = |key: &str| {
        seal(
            &sealed.pages,
            ws,
            "pages",
            &id,
            json!({ "name": "report.pdf", "content_type": "application/pdf", "key": key }),
        )
    };
    // The bytes as the device encrypts them, never "%PDF-".
    let first = crypto::random::<96>().to_vec();
    ws.call(
        "POST",
        &format!(
            "/attachments?id={id}&key_version=1&ciphertext={}",
            meta("a")?
        ),
        Body::Raw("application/octet-stream", &first),
    )?
    .status(201)?;
    let plain = format!("%PDF-1.7 {QUOTE}");
    ws.call(
        "PUT",
        &format!("/attachments/{id}?version={}", Uuid::new_v4()),
        Body::Raw("application/pdf", plain.as_bytes()),
    )?
    .refused(
        422,
        "This file is end-to-end encrypted, so a new version must be encrypted on the device",
    )?;
    let second = crypto::random::<96>().to_vec();
    let version = Uuid::new_v4().to_string();
    let made = ws.call(
        "PUT",
        &format!(
            "/attachments/{id}?version={version}&key_version=1&ciphertext={}",
            meta("b")?
        ),
        Body::Raw("application/octet-stream", &second),
    )?;
    made.status(200)?;
    made.same("/name", Value::Null)?;
    made.same("/content_type", json!("application/octet-stream"))?;
    let list = ws.get(&format!("/attachments/{id}/versions"))?;
    list.same("/versions/0/id", json!(version))?;
    list.same("/versions/0/sealed", json!(true))?;
    expect_open(
        &sealed.pages,
        ws,
        (CORE, "pages"),
        &json!({ "id": id, "ciphertext": list.at("/versions/0/ciphertext") }),
        "key",
        json!("a"),
    )?;
    if ws
        .get(&format!("/attachments/{id}/versions/{version}"))?
        .bytes
        != first
    {
        return Err("the earlier version's bytes are not the ones sent".into());
    }

    extensions::install(ws, "highlights")?;
    env.exec(
        sqlx::query(
            "UPDATE extension_installs SET encrypted_collections = '{\"highlights\": 1}' \
             WHERE account_id = $1 AND extension_id = 'highlights'",
        )
        .bind(ws.account_id),
    )?;
    let highlights = "/extensions/highlights/records/highlights";
    ws.post(
        highlights,
        json!({ "data": { "file": id, "page": 1, "quote": QUOTE, "rects": [[0.1, 0.1, 0.5, 0.02]] } }),
    )?
    .refused(
        403,
        "highlights's highlights are end-to-end encrypted, and this token does not carry their key",
    )?;
    let highlight = Uuid::new_v4().to_string();
    let record_aad = aad(ws, "highlights", "highlights", &highlight);
    let ciphertext = crypto::encrypt(
        &crypto::random::<32>()[..],
        json!({ "file": id, "page": 1, "quote": QUOTE, "rects": [[0.1, 0.1, 0.5, 0.02]] })
            .to_string()
            .as_bytes(),
        &record_aad,
    )
    .map_err(|e| e.to_string())?;
    let stored = ws.post(
        highlights,
        json!({ "id": highlight, "ciphertext": ciphertext, "key_version": 1 }),
    )?;
    stored.status(201)?;
    stored.same("/data", Value::Null)?;

    // Nothing the server keeps for the workspace names the file or holds
    // the passage.
    let leaked: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT (SELECT count(*) FROM attachments WHERE account_id = $1 \
               AND (name IS NOT NULL OR content_type <> 'application/octet-stream')) \
             + (SELECT count(*) FROM attachment_versions WHERE account_id = $1 \
               AND (NOT sealed OR content_type <> 'application/octet-stream')) \
             + (SELECT count(*) FROM extension_records WHERE account_id = $1 \
               AND (data LIKE $2 OR (extension_id = 'highlights' AND data IS NOT NULL)))",
        )
        .bind(ws.account_id)
        .bind(format!("%{QUOTE}%")),
    )?;
    if leaked != 0 {
        return Err(format!(
            "{leaked} stored rows hold the file's details in the clear"
        ));
    }
    Ok(())
}

/// Moving pages to a new key re-seals each sealed attachment's name, type
/// and file key with them; the bytes stay as stored.
fn attachments_rekey(env: &Env) -> Outcome {
    let sealed = sealed_workspace(env)?;
    let ws = &sealed.ws;
    let id = Uuid::new_v4().to_string();
    let fields = json!({ "name": "photo.png", "content_type": "image/png", "key": "k" });
    let meta = seal(&sealed.pages, ws, "pages", &id, fields.clone())?;
    let bytes = crypto::random::<64>().to_vec();
    ws.call(
        "POST",
        &format!("/attachments?id={id}&key_version=1&ciphertext={meta}"),
        Body::Raw("application/octet-stream", &bytes),
    )?
    .status(201)?;

    // The install the server makes itself declares the collections a re-key reads.
    env.exec(
        sqlx::query(
            "UPDATE extension_installs SET declaration = $2 WHERE account_id = $1 AND extension_id = 'aquamarine'",
        )
        .bind(ws.account_id)
        .bind(json!({ "collections": { "pages": { "schema": { "type": "object" } }, "calendar_events": { "schema": { "type": "object" } } }, "tools": [] })),
    )?;
    let path = "/extensions/aquamarine/encryption/pages";
    let stamped = |read: Resp| -> Result<Vec<Value>, String> {
        read.body
            .as_array()
            .ok_or("records: expected a list")?
            .iter()
            .map(|r| Ok(json!({ "id": r["id"], "updated_at": r["updated_at"], "ciphertext": keys::blob()? })))
            .collect()
    };
    let records = stamped(ws.get(&format!("{path}/records"))?)?;
    let attached = stamped(ws.get(&format!("{path}/attached"))?)?;
    let grant = keys::key_grant(ws.account_id, &sealed.kim.key, &sealed.kim, "pages", 2)?;
    let pages = crypto::random::<32>().to_vec();
    let aad = messages::record_aad(&ws.account(), CORE, "pages", &id, 2);
    let resealed =
        crypto::encrypt(&pages, fields.to_string().as_bytes(), &aad).map_err(|e| e.to_string())?;
    let put = |attachments: Value| {
        ws.call(
            "PUT",
            path,
            Body::Json(&json!({
                "key_version": 2, "records": records, "attached": attached,
                "attachments": attachments, "grants": [grant],
            })),
        )
    };
    put(json!([]))?.refused(
        409,
        "records changed since they were read; read them again and retry",
    )?;
    put(json!([{ "id": id, "ciphertext": resealed }]))?
        .same("/encrypted_collections/pages", json!(2))?;

    let list = ws.get("/attachments")?;
    let row = list.body["attachments"]
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["id"] == json!(id)))
        .ok_or("the attachment is gone after the move")?;
    if row["key_version"] != json!(2) {
        return Err(format!(
            "key_version: expected 2, got {}",
            row["key_version"]
        ));
    }
    let clear = crypto::decrypt(
        &pages,
        row["ciphertext"].as_str().ok_or("no ciphertext")?,
        &aad,
    )
    .map_err(|_| "the name does not open with the new key")?;
    let opened: Value = serde_json::from_slice(&clear).map_err(|e| e.to_string())?;
    if opened["name"] != json!("photo.png") {
        return Err(format!("name: got {}", opened["name"]));
    }
    let file = ws.get(&format!("/attachments/{id}"))?;
    file.status(200)?;
    if file.bytes != bytes {
        return Err("download after the move: the bytes differ".into());
    }
    Ok(())
}

fn expect_open(
    key: &[u8],
    ws: &Workspace,
    place: (&str, &str),
    record: &Value,
    field: &str,
    expected: Value,
) -> Outcome {
    let fields = open(key, ws, place, record)?;
    if fields[field] != expected {
        return Err(format!(
            "sealed {field}: expected {expected}, got {}",
            fields[field]
        ));
    }
    Ok(())
}

fn pages(env: &Env) -> Outcome {
    let plain = env.workspace()?;
    let id = Uuid::new_v4().to_string();
    plain
        .post(
            "/pages",
            json!({ "id": id, "ciphertext": keys::blob()?, "key_version": 1 }),
        )?
        .refused(422, "Ciphertext is only for end-to-end encrypted pages")?;
    // A key version past what the column holds is a bad request.
    plain
        .post(
            "/pages",
            json!({ "id": id, "ciphertext": keys::blob()?, "key_version": 2_147_483_648_i64 }),
        )?
        .status(400)?;

    let Sealed { ws, pages: key, .. } = sealed_workspace(env)?;
    let ciphertext = seal(
        &key,
        &ws,
        "pages",
        &id,
        json!({ "title": "Diary", "body": "Dear diary" }),
    )?;
    // Rails renders a 400 as its debug page, so only the status is compared.
    ws.post(
        "/pages",
        json!({ "id": "diary", "ciphertext": ciphertext, "key_version": 1 }),
    )?
    .status(400)?;
    ws.post(
        "/pages",
        json!({ "id": id, "title": "Diary", "ciphertext": ciphertext, "key_version": 1 }),
    )?
    .status(400)?;
    ws.post(
        "/pages",
        json!({ "id": id, "ciphertext": ciphertext, "key_version": 2 }),
    )?
    .refused(422, "Key version must be 1, the current key")?;
    let resp = ws.post(
        "/pages",
        json!({ "id": id, "kind": "page", "ciphertext": ciphertext, "key_version": 1,
                "tag_names": "private", "category": "", "date": null }),
    )?;
    env.expect(&resp, "pages_create_sealed")?;
    resp.same("/id", json!(id))?;
    resp.same("/ciphertext", json!(ciphertext))?;
    resp.same("/title", Value::Null)?;
    resp.same("/tags", json!(["private"]))?;

    let page = format!("/pages/{id}");
    let resealed = seal(
        &key,
        &ws,
        "pages",
        &id,
        json!({ "title": "Diary", "body": "Day two" }),
    )?;
    let resp = ws.patch(
        &page,
        json!({ "ciphertext": resealed, "key_version": 1, "tag_names": "friends" }),
    )?;
    env.expect(&resp, "pages_update_sealed")?;
    resp.same("/ciphertext", json!(resealed))?;
    let resp = ws.get(&page)?;
    env.expect(&resp, "pages_show_sealed")?;
    resp.same("/ciphertext", json!(resealed))?;
    resp.same("/body", Value::Null)?;

    env.expect(
        &ws.patch(&page, json!({ "title": "Plain title" }))?,
        "pages_update_locked",
    )?;
    ws.patch(&page, json!({ "title": "Plain title" }))?
        .same("/locked", json!(true))?;
    let resp = ws.post(&format!("{page}/duplicate"), json!({}))?;
    env.expect(&resp, "pages_duplicate_locked")?;
    resp.refused(
        403,
        "this page is end-to-end encrypted; copy it on a device that holds the key",
    )?;

    let changes = ws.get("/changes")?;
    changes.status(200)?;
    let record = changes
        .at("/changes")
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .find(|c| c["record_id"] == json!(id))
        .map(|c| c["record"].clone())
        .ok_or("changes: no change for the sealed page")?;
    if record["title"] != Value::Null || record["ciphertext"] != json!(resealed) {
        return Err("changes: the sealed page is not as a request without its key sees it".into());
    }

    let ideas = Uuid::new_v4().to_string();
    let ideas_sealed = seal(
        &key,
        &ws,
        "pages",
        &ideas,
        json!({ "title": "Ideas", "body": "" }),
    )?;
    ws.post(
        "/pages",
        json!({ "id": ideas, "ciphertext": ideas_sealed, "key_version": 1 }),
    )?
    .status(201)?;
    let resp = ws.post(
        &format!("/pages/{ideas}/publication/check"),
        json!({ "title": "Ideas", "body": "Grow beans, see [[Diary]]",
                "link_targets": { "diary": id } }),
    )?;
    env.expect(&resp, "publication_check_sealed")?;
    resp.same(
        "/items",
        json!([{ "kind": "link", "title": "Diary", "reason": "private", "blocking": true }]),
    )?;

    // A title left in the column from before the page was sealed.
    env.exec(
        sqlx::query("UPDATE pages SET title = 'Old title' WHERE id = $1")
            .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?),
    )?;
    let resp = ws.get(&page)?;
    env.expect(&resp, "pages_show_legacy")?;
    resp.same("/title", json!("Old title"))
}

/// The in-app assistant has no key ring: a sealed page it reads with
/// `notes_get`, or that the user has selected, reaches the model as marked
/// encrypted, never as its ciphertext.
fn assistant_no_ciphertext(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let Sealed { ws, pages: key, .. } = sealed_workspace(env)?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let id = Uuid::new_v4().to_string();
    let ciphertext = seal(
        &key,
        &ws,
        "pages",
        &id,
        json!({ "title": "Diary", "body": "Dear diary" }),
    )?;
    ws.post(
        "/pages",
        json!({ "id": id, "ciphertext": ciphertext, "key_version": 1 }),
    )?
    .status(201)?;
    let read = format!(
        r#"{{"choices":[{{"index":0,"message":{{"role":"assistant","content":null,"tool_calls":[{{"id":"call_read","type":"function","function":{{"name":"notes_get","arguments":"{{\"id\":\"{id}\"}}"}}}}]}},"finish_reason":"tool_calls"}}]}}"#
    );
    let turns: &'static [&'static str] = Box::leak(Box::new([
        &*Box::leak(read.into_boxed_str()),
        r#"{"choices":[{"index":0,"message":{"role":"assistant","content":"It is encrypted."},"finish_reason":"stop"}]}"#,
    ]));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_in_turn(port, requests.clone(), stop.clone(), turns)?;
    let result = (|| {
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3", "api_key": "sk-contract-5555" }),
        )?;
        let started = ws.post(
            "/ai/runs",
            json!({ "prompt": "What did I write?", "context": { "page_ids": [id] } }),
        )?;
        started.status(202)?;
        let run = aquamarine_contract::id_of(&started.body)?;
        super::ai::finished(&ws, &run)?.same("/status", json!("done"))?;
        let requests = requests.lock().unwrap();
        let [first, second] = requests.as_slice() else {
            return Err(format!("the model took {} requests", requests.len()));
        };
        for (request, what) in [(first, "the selected page"), (second, "notes_get")] {
            if request.body.contains(&ciphertext) {
                return Err(format!("the model was sent the ciphertext of {what}"));
            }
            if !request.body.contains("can't be read here") {
                return Err(format!("{what} is not marked encrypted: {}", request.body));
            }
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

/// Where notes are end-to-end encrypted the server never searches them for
/// a search-first question, not even a note from before they were: without
/// the device's notes (sent only under the person's consent) the model gets
/// no `<notes>` and no note text. Notes the device sends go with the
/// question and are gone from the run once it ends.
fn search_first_no_consent(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let plain = env.workspace()?;
    plain.create(
        "/pages",
        json!({ "title": "Lantern fair", "body": "The lantern fair budget is 300." }),
    )?;
    let Sealed { ws, .. } = sealing(env, plain)?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    const TURNS: &[&str] = &[
        r#"{"choices":[{"index":0,"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}]}"#,
    ];
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_in_turn(port, requests.clone(), stop.clone(), TURNS)?;
    let result = (|| {
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3", "selected": true }),
        )?;
        let ask = |context: Value| -> Result<String, String> {
            let started = ws.post(
                "/ai/runs",
                json!({ "prompt": "What is the lantern fair budget?", "context": context }),
            )?;
            started.status(202)?;
            let run = aquamarine_contract::id_of(&started.body)?;
            super::ai::finished(&ws, &run)?.same("/status", json!("done"))?;
            Ok(run)
        };
        ask(json!({ "search_first": true }))?;
        let first = super::search_first::asked(&requests.lock().unwrap()[0]);
        if first.contains("<notes>") || first.contains("budget is 300") {
            return Err(format!("the model got note text without consent: {first}"));
        }

        let id = Uuid::new_v4().to_string();
        let run = ask(json!({
            "search_first": true,
            "found_notes": [{ "id": id, "title": "Diary", "text": "Dear diary, the lantern stall costs 40." }],
        }))?;
        let second = super::search_first::asked(&requests.lock().unwrap()[1]);
        if !second.contains("<notes>") || !second.contains("the lantern stall costs 40") {
            return Err(format!(
                "the device's notes did not go with the question: {second}"
            ));
        }
        let kept: String = env.scalar(
            sqlx::query_scalar(
                "SELECT context::text || transcript::text FROM ai_runs WHERE id = $1::uuid",
            )
            .bind(run),
        )?;
        if kept.contains("lantern stall") {
            return Err(format!("the run kept the device's notes: {kept}"));
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

fn calendar_events(env: &Env) -> Outcome {
    let Sealed {
        ws, events: key, ..
    } = sealed_workspace(env)?;
    let id = Uuid::new_v4().to_string();
    let ciphertext = seal(
        &key,
        &ws,
        "calendar_events",
        &id,
        json!({ "title": "Dinner", "location": "Home", "meeting_url": "", "record_refs": "" }),
    )?;
    let times = json!({ "starts_at": "2026-11-12T18:00:00Z", "ends_at": "2026-11-12T19:00:00Z" });
    let with = |extra: Value| {
        let mut body = times.clone();
        for (k, v) in extra.as_object().into_iter().flatten() {
            body[k] = v.clone();
        }
        body
    };
    ws.post(
        "/calendar_events",
        with(json!({ "id": "dinner", "ciphertext": ciphertext, "key_version": 1 })),
    )?
    .status(400)?;
    ws.post(
        "/calendar_events",
        with(json!({ "id": id, "location": "Home", "ciphertext": ciphertext, "key_version": 1 })),
    )?
    .status(400)?;
    ws.post(
        "/calendar_events",
        with(
            json!({ "id": id, "description": "Menu", "ciphertext": ciphertext, "key_version": 1 }),
        ),
    )?
    .status(400)?;
    let resp = ws.post(
        "/calendar_events",
        with(json!({ "id": id, "ciphertext": ciphertext, "key_version": 1 })),
    )?;
    env.expect(&resp, "calendar_events_create_sealed")?;
    resp.same("/id", json!(id))?;
    resp.same("/ciphertext", json!(ciphertext))?;
    resp.same("/title", Value::Null)?;

    let event = format!("/calendar_events/{id}");
    let resealed = seal(
        &key,
        &ws,
        "calendar_events",
        &id,
        json!({ "title": "Dinner", "location": "Cafe", "meeting_url": "", "record_refs": "" }),
    )?;
    let resp = ws.patch(
        &event,
        json!({ "ciphertext": resealed, "key_version": 1, "all_day": false, "tag_names": "friends" }),
    )?;
    env.expect(&resp, "calendar_events_update_sealed")?;
    resp.same("/ciphertext", json!(resealed))?;
    resp.same("/tags", json!(["friends"]))?;
    ws.patch(&event, json!({ "location": "Park" }))?.refused(
        403,
        "calendar events are end-to-end encrypted, and this request does not carry their key",
    )?;
    ws.patch(&event, json!({ "ciphertext": resealed, "key_version": 3 }))?
        .refused(422, "Key version must be 1, the current key")?;

    // Refs left in the column from before the event was sealed.
    let refs = "people/7f73f511-80dc-46ee-b740-81f42efa8db7";
    env.exec(
        sqlx::query("UPDATE calendar_events SET record_refs = $2 WHERE id = $1")
            .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?)
            .bind(refs),
    )?;
    let resp = ws.get(&event)?;
    env.expect(&resp, "calendar_events_show_legacy")?;
    resp.same("/record_refs", json!(refs))?;
    resp.same("/location", Value::Null)
}

/// The assistant's events_create on an encrypted calendar: accepted without
/// the app's ciphertext it stays proposed; accepted with it, the event keeps
/// the ciphertext and the change forgets the event's text.
fn ai_event(env: &Env) -> Outcome {
    let Sealed {
        ws, events: key, ..
    } = sealed_workspace(env)?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let run = Uuid::new_v4();
    env.exec(
        sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, reply, status, created_at, updated_at) VALUES ($1, $2, $3, $1, 'Add dinner', 'Proposed.', 'done', now(), now())")
            .bind(run)
            .bind(ws.user_id)
            .bind(ws.account_id),
    )?;
    let action = env.insert(
        sqlx::query("INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, created_at, updated_at) VALUES ($1, $2, $3, 'events_create', $4, 'Create event Dinner', now(), now()) RETURNING id")
            .bind(run)
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(json!({
                "title": "Dinner", "location": "Home", "starts_at": "2026-11-12T18:00:00Z",
                "ends_at": "2026-11-12T19:00:00Z", "tags": ["friends"],
            })),
    )?;
    let apply = format!("/ai/actions/{action}/apply");
    let refused = ws.post(&apply, json!({}))?;
    refused.refused(
        409,
        "Your calendar is end-to-end encrypted. Accept this event in the Aquamarine app, which encrypts it.",
    )?;
    refused.same("/action/status", json!("proposed"))?;

    let id = Uuid::new_v4().to_string();
    let ciphertext = seal(
        &key,
        &ws,
        "calendar_events",
        &id,
        json!({ "title": "Dinner", "location": "Home", "meeting_url": "", "record_refs": "" }),
    )?;
    let applied = ws.post(
        &apply,
        json!({ "sealed": { "id": id, "ciphertext": ciphertext, "key_version": 1 } }),
    )?;
    applied.status(200)?;
    applied.same("/status", json!("applied"))?;
    applied.same("/summary", json!("Create event (end-to-end encrypted)"))?;
    applied.same("/result", json!({ "id": id }))?;
    if applied.at("/arguments").get("title").is_some()
        || applied.at("/arguments").get("location").is_some()
    {
        return Err("the applied change still holds the event's text".into());
    }
    let event = ws.get(&format!("/calendar_events/{id}"))?;
    event.same("/ciphertext", json!(ciphertext))?;
    event.same("/title", Value::Null)?;
    event.same("/tags", json!(["friends"]))?;
    if event.at("/starts_at").is_null() {
        return Err("the event lost its times".into());
    }
    Ok(())
}

/// A key token's parts, made on the device: the secret never leaves it.
struct Token {
    secret: Vec<u8>,
    body: Value,
}

/// `POST /settings/devices` for a token that holds each of `held`
/// (extension, collection, key) at version 1.
fn new_token(
    ws: &Workspace,
    kim: &Account,
    scopes: &[&str],
    held: &[(&str, &str, &[u8])],
) -> Token {
    let secret = crypto::random::<32>().to_vec();
    let private = keys::secret();
    let public_key = crypto::public_key_of(&private);
    let token_key = crypto::token_key(&secret, &public_key);
    let encrypted_private_key = crypto::encrypt(
        token_key.as_ref(),
        &crypto::pkcs8(&private),
        &messages::token_aad(&public_key),
    )
    .unwrap_or_default();
    let grants: Vec<Value> = held
        .iter()
        .map(|(extension, collection, key)| {
            let aad = messages::collection_grant_aad(&public_key, extension, collection, 1);
            let (ephemeral, wrapped) = crypto::wrap(key, &public_key, &aad).unwrap_or_default();
            json!({ "extension_id": extension, "collection": collection, "key_version": 1,
                    "ephemeral_public_key": ephemeral, "wrapped_key": wrapped })
        })
        .collect();
    let expires_at = (chrono::Utc::now() + chrono::Duration::days(30))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let certificate = crypto::sign(
        &kim.signing,
        &messages::key_token(&ws.account(), &public_key),
    );
    let body = json!({
        "name": "Claude",
        "scopes": scopes,
        "key_token": {
            "secret_digest": crypto::sha256_hex(&secret),
            "public_key": public_key,
            "encrypted_private_key": encrypted_private_key,
            "expires_at": expires_at,
            "certificate": certificate,
            "signer_id": kim.key.id,
            "grants": grants,
        },
    });
    Token { secret, body }
}

impl Token {
    fn send(&self, ws: &Workspace) -> Result<Resp, String> {
        ws.post("/settings/devices", self.body.clone())
    }

    fn with(&self, pointer: &str, value: Value) -> Token {
        let mut body = self.body.clone();
        if let Some(slot) = body.pointer_mut(pointer) {
            *slot = value;
        }
        Token {
            secret: self.secret.clone(),
            body,
        }
    }

    fn header(&self, made: &Resp) -> Result<String, String> {
        let id = made.at("/id").as_str().ok_or("no session id")?;
        Ok(format!("aqm_{id}.{}", URL_SAFE_NO_PAD.encode(&self.secret)))
    }
}

fn key_token_create(env: &Env) -> Outcome {
    let Sealed {
        ws,
        kim,
        pages: key,
        ..
    } = sealed_workspace(env)?;
    let token = new_token(
        &ws,
        &kim,
        &["read:notes", "write:notes"],
        &[(CORE, "pages", key.as_slice())],
    );
    token
        .with("/scopes", json!(["write:notes"]))
        .send(&ws)?
        .refused(422, "a token that carries keys needs a read scope")?;
    token
        .with("/key_token/grants", json!([]))
        .send(&ws)?
        .refused(422, "a token that carries keys needs at least one key")?;
    token
        .with("/key_token/grants", json!(["pages"]))
        .send(&ws)?
        .refused(422, "each grant must be an object")?;
    token
        .with("/key_token/certificate", json!(keys::blob()?))
        .send(&ws)?
        .refused(
            422,
            "Token certificate does not verify with your account key",
        )?;
    token
        .with("/key_token/secret_digest", json!("abc"))
        .send(&ws)?
        .refused(422, "Secret digest must be a SHA-256 hex digest")?;
    token
        .with("/scopes", json!(["read:notes", "read:tasks"]))
        .send(&ws)?
        .refused(
            422,
            "Scopes must be from read:extensions, write:extensions, read:notes, write:notes, \
             read:calendar, write:calendar, with at least one read scope, for a token that carries keys",
        )?;
    let made = token.send(&ws)?;
    env.expect_free(&made, "settings_devices_create_key_token", &["access"])?;
    made.same("/carries_keys", json!(true))?;
    made.same(
        "/collection_keys",
        json!([{ "extension_id": CORE, "collection": "pages", "key_version": 1 }]),
    )?;
    made.same("/token_signer_id", json!(kim.key.id))?;
    if made.body.get("token").is_some() {
        return Err("a token that carries keys is built on the device, not answered".into());
    }
    let header = token.header(&made)?;
    env.call(
        "GET",
        "/pages",
        Some(&header),
        Some(&ws.account()),
        Body::None,
    )?
    .status(200)?;
    env.call(
        "GET",
        "/calendar_events?tag=x",
        Some(&header),
        Some(&ws.account()),
        Body::None,
    )?
    .status(403)
}

/// `tools/call` on `/mcp` with `token`, answering the tool's text.
pub(super) fn mcp_tool(
    ws: &Workspace,
    token: &str,
    name: &str,
    arguments: Value,
) -> Result<String, String> {
    let params = json!({ "name": name, "arguments": arguments });
    mcp_text(ws, token, "tools/call", params, "/result/content/0/text")
}

/// The text at `pointer` in the answer to one `/mcp` request.
fn mcp_text(
    ws: &Workspace,
    token: &str,
    method: &str,
    params: Value,
    pointer: &str,
) -> Result<String, String> {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
    let bearer = format!("Bearer {token}");
    let account = ws.account();
    let headers = [
        ("Content-Type", "application/json"),
        ("Accept", "application/json, text/event-stream"),
        ("Authorization", bearer.as_str()),
        ("X-Aquamarine-Account", account.as_str()),
    ];
    let resp = ws
        .env
        .call_out("POST", "/mcp", &headers, Some(body.to_string().as_bytes()))?;
    resp.status(200)?;
    resp.at(pointer)
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| format!("{method}: no text at {pointer} in {}", excerpt(&resp.body)))
}

/// The MCP tool `today` lists a sealed event with a note that it is
/// encrypted and no ciphertext. A token that carries keys can't hold the
/// task and routine scopes `today` needs, so no MCP client opens one here.
fn today_mcp(env: &Env) -> Outcome {
    let Sealed {
        ws, events: key, ..
    } = sealed_workspace(env)?;
    let dinner = Uuid::new_v4().to_string();
    let ciphertext = seal(
        &key,
        &ws,
        "calendar_events",
        &dinner,
        json!({ "title": "Dinner", "location": "Home", "meeting_url": "", "record_refs": "" }),
    )?;
    ws.post(
        "/calendar_events",
        json!({ "id": dinner, "ciphertext": ciphertext, "key_version": 1,
                "starts_at": "2026-12-16T18:00:00Z", "ends_at": "2026-12-16T19:00:00Z" }),
    )?
    .status(201)?;
    let plain = ws.scoped(&["read:tasks", "read:calendar", "read:routines"])?;
    let read = mcp_tool(&ws, &plain, "today", json!({ "date": "2026-12-16" }))?;
    if read.contains("Dinner") || read.contains(&ciphertext) || !read.contains(&dinner) {
        return Err(format!("today answered {read}"));
    }
    if !read.contains("can't be read here") {
        return Err(format!("the sealed event is not marked encrypted: {read}"));
    }
    Ok(())
}

/// The MCP notes and events tools open sealed rows for a token that holds
/// their keys and seal what it writes, as the REST controllers do; a token
/// without the keys reads no sealed text.
fn key_token_mcp(env: &Env) -> Outcome {
    let Sealed {
        ws,
        kim,
        pages: pages_key,
        events: events_key,
    } = sealed_workspace(env)?;
    let diary = Uuid::new_v4().to_string();
    let ciphertext = seal(
        &pages_key,
        &ws,
        "pages",
        &diary,
        json!({ "title": "Diary", "body": "Dear diary" }),
    )?;
    ws.post(
        "/pages",
        json!({ "id": diary, "ciphertext": ciphertext, "key_version": 1 }),
    )?
    .status(201)?;
    let dinner = Uuid::new_v4().to_string();
    let ciphertext = seal(
        &events_key,
        &ws,
        "calendar_events",
        &dinner,
        json!({ "title": "Dinner", "location": "Home", "meeting_url": "", "record_refs": "" }),
    )?;
    let tomorrow = chrono::Utc::now().date_naive() + chrono::Days::new(1);
    ws.post(
        "/calendar_events",
        json!({ "id": dinner, "ciphertext": ciphertext, "key_version": 1,
                "starts_at": format!("{tomorrow}T18:00:00Z"), "ends_at": format!("{tomorrow}T19:00:00Z") }),
    )?
    .status(201)?;

    let plain = ws.scoped(&["read:notes", "write:notes", "read:calendar"])?;
    let read = mcp_tool(&ws, &plain, "notes_get", json!({ "id": diary }))?;
    if read.contains("Diary") {
        return Err(format!(
            "a token without the key read the sealed note: {read}"
        ));
    }
    let listed = mcp_tool(&ws, &plain, "events_list", json!({}))?;
    if listed.contains("Dinner") {
        return Err(format!(
            "a token without the key read the sealed event: {listed}"
        ));
    }

    let token = new_token(
        &ws,
        &kim,
        &["read:notes", "write:notes", "read:calendar"],
        &[
            (CORE, "pages", pages_key.as_slice()),
            (CORE, "calendar_events", events_key.as_slice()),
        ],
    );
    let made = token.send(&ws)?;
    made.status(201)?;
    let header = token.header(&made)?;
    let read = mcp_tool(&ws, &header, "notes_get", json!({ "id": diary }))?;
    if !read.contains("Dear diary") || read.contains("ciphertext") {
        return Err(format!("notes_get did not open the sealed note: {read}"));
    }
    let resource = json!({ "uri": format!("aquamarine://notes/{diary}") });
    let read = mcp_text(
        &ws,
        &header,
        "resources/read",
        resource.clone(),
        "/result/contents/0/text",
    )?;
    if !read.contains("Dear diary") {
        return Err(format!(
            "resources/read did not open the sealed note: {read}"
        ));
    }
    let read = mcp_text(
        &ws,
        &plain,
        "resources/read",
        resource,
        "/result/contents/0/text",
    )?;
    if read.contains("Dear diary") {
        return Err(format!(
            "a token without the key read the sealed resource: {read}"
        ));
    }
    let listed = mcp_tool(&ws, &header, "notes_list", json!({}))?;
    if !listed.contains("Diary") {
        return Err(format!(
            "notes_list did not open the sealed title: {listed}"
        ));
    }
    let listed = mcp_tool(&ws, &header, "events_list", json!({}))?;
    if !listed.contains("Dinner") {
        return Err(format!(
            "events_list did not open the sealed event: {listed}"
        ));
    }
    let appended = mcp_tool(
        &ws,
        &header,
        "notes_append",
        json!({ "id": diary, "text": "Day two" }),
    )?;
    if !appended.contains("Day two") {
        return Err(format!("notes_append failed: {appended}"));
    }
    let stored = ws.get(&format!("/pages/{diary}"))?;
    stored.same("/body", Value::Null)?;
    expect_open(
        &pages_key,
        &ws,
        (CORE, "pages"),
        &stored.body,
        "body",
        json!("Dear diary\n\nDay two\n"),
    )
}

/// The server keeps no arguments of a create in an end-to-end encrypted
/// collection, so it can't tell that a call is a repeat.
fn key_token_creates_again(env: &Env) -> Outcome {
    let Sealed { ws, kim, pages, .. } = sealed_workspace(env)?;
    let token = new_token(
        &ws,
        &kim,
        &["read:notes", "write:notes"],
        &[(CORE, "pages", pages.as_slice())],
    );
    let made = token.send(&ws)?;
    made.status(201)?;
    let header = token.header(&made)?;
    for _ in 0..2 {
        let args = json!({ "title": "Diary", "body": "Dear diary" });
        let made = mcp_tool(&ws, &header, "notes_create", args)?;
        if !made.contains("receipt_id") || made.contains("already_made") {
            return Err(format!("notes_create answered {made}"));
        }
    }
    let kept: Vec<Value> = env.scalar(
        sqlx::query_scalar("SELECT array_agg(arguments) FROM ai_actions WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    let only_id = |arguments: &Value| arguments.as_object().is_some_and(|a| a.keys().eq(["id"]));
    if kept.len() != 2 || !kept.iter().all(only_id) {
        return Err(format!("the changes keep {kept:?}"));
    }
    Ok(())
}

/// The token opens what devices sealed and seals what it writes, so a
/// device holding the key opens it again.
fn key_token_ring(env: &Env) -> Outcome {
    let Sealed {
        ws,
        kim,
        pages: pages_key,
        events: events_key,
    } = sealed_workspace(env)?;
    extensions::install(&ws, "people")?;
    let lee = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Lee" } }),
    )?;
    let people_key = crypto::random::<32>().to_vec();
    env.exec(
        sqlx::query(
            "UPDATE extension_installs SET encrypted_collections = '{\"people\": 1}' \
             WHERE account_id = $1 AND extension_id = 'people'",
        )
        .bind(ws.account_id),
    )?;
    let mut grant = keys::key_grant(ws.account_id, &kim.key, &kim, "people", 1)?;
    grant["extension_id"] = json!("people");
    keys::seed_key(env, &grant, &kim.key)?;
    // Lee's record was written before the collection was sealed.
    let sealed_lee = crypto::encrypt(
        &people_key,
        json!({ "name": "Lee" }).to_string().as_bytes(),
        &aad(&ws, "people", "people", &lee),
    )
    .map_err(|e| e.to_string())?;
    env.exec(
        sqlx::query("UPDATE extension_records SET data = NULL, ciphertext = $2, key_version = 1 WHERE id = $1")
            .bind(Uuid::parse_str(&lee).map_err(|e| e.to_string())?)
            .bind(sealed_lee),
    )?;

    let token = new_token(
        &ws,
        &kim,
        &[
            "read:notes",
            "write:notes",
            "read:calendar",
            "write:calendar",
            "read:extensions",
            "write:extensions",
        ],
        &[
            (CORE, "pages", pages_key.as_slice()),
            (CORE, "calendar_events", events_key.as_slice()),
            ("people", "people", people_key.as_slice()),
        ],
    );
    let made = token.send(&ws)?;
    made.status(201)?;
    let header = token.header(&made)?;
    let call = |method: &str, path: &str, body: Value| {
        let body = if body.is_null() {
            Body::None
        } else {
            Body::Json(&body)
        };
        env.call(method, path, Some(&header), Some(&ws.account()), body)
    };

    // A page a device sealed opens for the token.
    let diary = Uuid::new_v4().to_string();
    let ciphertext = seal(
        &pages_key,
        &ws,
        "pages",
        &diary,
        json!({ "title": "Diary", "body": "Dear diary" }),
    )?;
    ws.post(
        "/pages",
        json!({ "id": diary, "ciphertext": ciphertext, "key_version": 1 }),
    )?
    .status(201)?;
    let resp = call("GET", &format!("/pages/{diary}"), Value::Null)?;
    resp.same("/title", json!("Diary"))?;
    resp.same("/body", json!("Dear diary"))?;
    if resp.body.get("ciphertext").is_some() {
        return Err("an opened page still shows its ciphertext".into());
    }
    let listed = call("GET", "/pages", Value::Null)?;
    if !listed.pluck("", "title").contains(&json!("Diary")) {
        return Err("GET /pages: the sealed page is not opened".into());
    }

    // What the token writes is sealed, and opens on the device.
    let resp = call(
        "POST",
        "/pages",
        json!({ "title": "Plan", "body": "Grow beans" }),
    )?;
    resp.status(201)?;
    resp.same("/title", json!("Plan"))?;
    let plan = resp.at("/id").as_str().ok_or("no page id")?.to_string();
    let stored = ws.get(&format!("/pages/{plan}"))?;
    stored.same("/title", Value::Null)?;
    stored.same("/key_version", json!(1))?;
    expect_open(
        &pages_key,
        &ws,
        (CORE, "pages"),
        &stored.body,
        "title",
        json!("Plan"),
    )?;
    expect_open(
        &pages_key,
        &ws,
        (CORE, "pages"),
        &stored.body,
        "body",
        json!("Grow beans"),
    )?;
    call(
        "PATCH",
        &format!("/pages/{diary}"),
        json!({ "body": "Day two" }),
    )?
    .same("/body", json!("Day two"))?;
    let stored = ws.get(&format!("/pages/{diary}"))?;
    expect_open(
        &pages_key,
        &ws,
        (CORE, "pages"),
        &stored.body,
        "body",
        json!("Day two"),
    )?;
    expect_open(
        &pages_key,
        &ws,
        (CORE, "pages"),
        &stored.body,
        "title",
        json!("Diary"),
    )?;

    // Calendar events.
    let resp = call(
        "POST",
        "/calendar_events",
        json!({ "title": "Dinner", "location": "Home",
                "starts_at": "2026-11-12T18:00:00Z", "ends_at": "2026-11-12T19:00:00Z" }),
    )?;
    resp.status(201)?;
    resp.same("/location", json!("Home"))?;
    let dinner = resp.at("/id").as_str().ok_or("no event id")?.to_string();
    let stored = ws.get(&format!("/calendar_events/{dinner}"))?;
    stored.same("/title", Value::Null)?;
    let place = (CORE, "calendar_events");
    expect_open(
        &events_key,
        &ws,
        place,
        &stored.body,
        "title",
        json!("Dinner"),
    )?;
    expect_open(
        &events_key,
        &ws,
        place,
        &stored.body,
        "location",
        json!("Home"),
    )?;
    call("GET", &format!("/calendar_events/{dinner}"), Value::Null)?
        .same("/title", json!("Dinner"))?;

    // Extension records.
    let people = "/extensions/people/records/people";
    call("GET", &format!("{people}/{lee}"), Value::Null)?
        .same("/data", json!({ "name": "Lee" }))?;
    let resp = call("POST", people, json!({ "data": { "name": "Mo" } }))?;
    resp.status(201)?;
    resp.same("/data", json!({ "name": "Mo" }))?;
    let stored = ws.get(&format!(
        "{people}/{}",
        resp.at("/id").as_str().ok_or("no record id")?
    ))?;
    stored.same("/key_version", json!(1))?;
    expect_open(
        &people_key,
        &ws,
        ("people", "people"),
        &stored.body,
        "name",
        json!("Mo"),
    )?;
    extensions::install(&ws, "recipes")?;
    call("GET", "/extensions/recipes/records/recipes", Value::Null)?.refused(
        403,
        "this token does not carry the key for recipes's recipes",
    )
}
