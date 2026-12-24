//! /extensions, their plain records and their files. Turning on encryption
//! is in `keys`.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};

use super::{Case, case, meanwhile};

pub const CASES: &[Case] = &[
    case("extensions/update-and-index", update_and_index),
    case("extensions/destroy", destroy),
    case("extensions/records-create", records_create),
    case("extensions/records-update-and-show", records_update),
    case(
        "extensions/records-changed-meanwhile",
        records_changed_meanwhile,
    ),
    case("extensions/records-index", records_index),
    case("extensions/records-destroy", records_destroy),
    case("extensions/refused", refused),
    case("extensions/records-refused", records_refused),
    case("extensions/records-tokens", records_tokens),
    case("extensions/plain-copy-refused", plain_copy_refused),
    case("extensions/records-search", records_search),
    case("extensions/records-sealed", records_sealed),
    case("extensions/records-tags", records_tags),
    case("extensions/records-sealed-tags", records_sealed_tags),
    case("extensions/files", files),
    case("extensions/community-index", community_index),
    case("extensions/study-pack", study_pack),
    case("extensions/studio", studio),
    case(
        "extensions/trackers-entities-goals",
        trackers_entities_goals,
    ),
];

/// Free-form record data and per-collection maps.
const FREE: &[&str] = &[
    "/data",
    "/*/data",
    "/encrypted_collections",
    "/*/encrypted_collections",
];

/// The manifest fields the desktop sends when it installs `id` from
/// `community/`.
pub fn manifest(id: &str) -> Result<Value, String> {
    let path = format!(
        "{}/../../community/{id}/manifest.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))?;
    let full: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(
        json!({ "name": full["name"], "version": full["version"], "collections": full["collections"], "tools": full["tools"] }),
    )
}

pub fn install(ws: &Workspace, id: &str) -> Outcome {
    ws.made("PUT", &format!("/extensions/{id}"), manifest(id)?)
        .map(|_| ())
}

/// A person in the People extension, as the `people/<id>` reference tasks,
/// pages and events carry.
pub fn person(ws: &Workspace) -> Result<String, String> {
    install(ws, "people")?;
    let id = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Lee", "birthday": "--04-12" } }),
    )?;
    Ok(format!("people/{id}"))
}

fn update_and_index(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.put("/extensions/recipes", manifest("recipes")?)?;
    env.expect_free(&resp, "extensions_update", FREE)?;
    resp.same("/extension_id", json!("recipes"))?;
    resp.same("/collections", json!(["recipes"]))?;
    install(&ws, "people")?;
    let index = ws.get("/extensions")?;
    env.expect_free(&index, "extensions_index", FREE)?;
    let mut ids = index.pluck("", "extension_id");
    ids.sort_by_key(|v| v.to_string());
    if ids != vec![json!("people"), json!("recipes")] {
        return Err(format!("installed: {ids:?}"));
    }
    // How a collection shows in the app is kept as it was sent.
    let listing: Value = env.scalar(
        sqlx::query_scalar(
            "SELECT declaration->'collections'->'people'->'listing' FROM extension_installs WHERE account_id = $1 AND extension_id = 'people'",
        )
        .bind(ws.account_id),
    )?;
    let sent = &manifest("people")?["collections"]["people"]["listing"];
    if !sent.is_object() || listing != *sent {
        return Err(format!("People's listing {sent} stored as {listing}"));
    }
    // A later version leaves one entry in the notifications list; the same
    // version again, or an older one, leaves none.
    let mut later = manifest("recipes")?;
    later["version"] = json!("99.0.0");
    for body in [later.clone(), later, manifest("recipes")?] {
        ws.put("/extensions/recipes", body)?.status(200)?;
    }
    let list = ws.get("/notifications")?;
    let titles: Vec<Value> = list
        .body
        .as_array()
        .into_iter()
        .flatten()
        .filter(|n| n["kind"] == "extension_updated")
        .map(|n| json!([n["title"], n["path"]]))
        .collect();
    let path = format!("/{}/settings/extensions", ws.account());
    if titles != vec![json!(["Updated Recipes to 99.0.0", path])] {
        return Err(format!("update notifications: {titles:?}"));
    }
    Ok(())
}

fn destroy(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "recipes")?;
    ws.delete("/extensions/recipes")?.status(204)?;
    ws.get("/extensions")?.same("", json!([]))
}

fn records_create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    let resp = ws.post(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Lee", "birthday": "--04-12" } }),
    )?;
    env.expect_free(&resp, "extension_records_create", FREE)?;
    resp.same("/data/name", json!("Lee"))?;
    // The manifest's schema is enforced.
    ws.post(
        "/extensions/people/records/people",
        json!({ "data": { "name": 5 } }),
    )?
    .status(422)?;
    ws.post("/extensions/nope/records/things", json!({ "data": {} }))?
        .status(404)
}

fn records_update(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = person(&ws)?;
    let path = format!(
        "/extensions/{}",
        reference.replacen('/', "/records/people/", 1)
    );
    let resp = ws.patch(&path, json!({ "data": { "nickname": "L" } }))?;
    env.expect_free(&resp, "extension_records_update", FREE)?;
    resp.same(
        "/data",
        json!({ "name": "Lee", "birthday": "--04-12", "nickname": "L" }),
    )?;
    let shown = ws.get(&path)?;
    env.expect_free(&shown, "extension_records_show", FREE)?;
    shown.same("/data/nickname", json!("L"))
}

/// Two members change different fields of one record at the same time:
/// both changes stay.
fn records_changed_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = person(&ws)?;
    let id = reference.trim_start_matches("people/").to_string();
    // The other member's save, as the data it leaves (stored encrypted, so
    // copied from a record holding it).
    let saved = ws.create(
        PEOPLE,
        json!({ "data": { "name": "Lee", "birthday": "--05-01" } }),
    )?;
    let path = format!("{PEOPLE}/{id}");
    meanwhile(
        env,
        "extension_records",
        &id,
        &format!(
            "UPDATE extension_records SET data = (SELECT data FROM extension_records \
             WHERE id = '{saved}'), updated_at = now() WHERE id = $1"
        ),
        || ws.patch(&path, json!({ "data": { "nickname": "L" } })),
    )?
    .ok()?;
    ws.get(&path)?.same(
        "/data",
        json!({ "name": "Lee", "birthday": "--05-01", "nickname": "L" }),
    )
}

fn records_index(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    let lee = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Lee" } }),
    )?;
    ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Mo" } }),
    )?;
    let resp = ws.get("/extensions/people/records/people")?;
    env.expect_free(&resp, "extension_records_index", FREE)?;
    if resp.at("").as_array().map(Vec::len) != Some(2) {
        return Err(format!(
            "listed {:?} records",
            resp.at("").as_array().map(Vec::len)
        ));
    }
    let picked = ws.get(&format!("/extensions/people/records/people?ids={lee}"))?;
    picked.status(200)?;
    if picked.pluck("", "id") != vec![json!(lee)] {
        return Err(format!("ids= listed {:?}", picked.pluck("", "id")));
    }
    Ok(())
}

fn records_destroy(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    let id = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Gone" } }),
    )?;
    let path = format!("/extensions/people/records/people/{id}");
    let resp = ws.delete(&path)?;
    env.expect(&resp, "extension_records_destroy")?;
    ws.get(&path)?.status(404)?;
    // Undo brings it back under the same id, once.
    let back = json!({ "id": id, "data": { "name": "Gone" } });
    ws.post("/extensions/people/records/people", back.clone())?
        .same("/id", json!(id))?;
    ws.get(&path)?.same("/data/name", json!("Gone"))?;
    ws.post("/extensions/people/records/people", back)?
        .refused(409, "a record with that id already exists")
}

const PEOPLE: &str = "/extensions/people/records/people";

/// The core install's id, manifest validation, tool name clashes and the
/// settings scopes.
fn refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reserved = "aquamarine is reserved for the app itself";
    ws.put("/extensions/aquamarine", manifest("people")?)?
        .refused(422, reserved)?;
    ws.delete("/extensions/aquamarine")?
        .refused(422, reserved)?;
    ws.delete("/extensions/people")?.refused(404, "not found")?;
    ws.put("/extensions/People", manifest("people")?)?
        .status(404)?;
    ws.put(
        "/extensions/broken",
        json!({ "name": "", "version": "1.0", "collections": { "Bad": {}, "items": { "schema": { "type": "array" } } }, "tools": "all" }),
    )?
    .refused(
        422,
        "Name can't be blank, Version is invalid, Declaration collection \"Bad\" must be lowercase \
         letters, digits and underscores, Declaration collection items's schema must have type \
         object, and Declaration tools must be a list",
    )?;
    let items = json!({ "items": { "schema": { "type": "object" } } });
    ws.put(
        "/extensions/notes",
        json!({ "name": "Notes", "version": "1.0.0", "collections": items,
                "tools": [{ "name": "list", "description": "Lists", "collection": "items", "action": "list" }] }),
    )?
    .refused(
        422,
        "Declaration tool notes_list is already taken in this workspace",
    )?;
    // The AI's own tools are taken too, though MCP clients never see them.
    ws.put(
        "/extensions/notes",
        json!({ "name": "Notes", "version": "1.0.0", "collections": items,
                "tools": [{ "name": "archive", "description": "Archives", "collection": "items", "action": "delete" }] }),
    )?
    .refused(
        422,
        "Declaration tool notes_archive is already taken in this workspace",
    )?;
    ws.put(
        "/extensions/notes",
        json!({ "name": "Notes", "version": "1.0.0", "collections": items,
                "tools": [{ "name": 5, "collection": "other", "action": "run" }] }),
    )?
    .refused(
        422,
        "Declaration tool 5 must be lowercase letters, digits and underscores, Declaration tool 5 \
         needs a description, Declaration tool 5 names an unknown collection, and Declaration tool \
         5 action must be one of list, get, create, update, delete",
    )?;
    ws.put(
        "/extensions/notes",
        json!({ "name": "Notes", "version": "1.0.0",
                "collections": { "items": { "schema": { "type": "object", "properties": { "tags": { "type": "array" } } } } } }),
    )?
    .refused(
        422,
        "Declaration collection items's schema must not declare tags, which every record has",
    )?;
    let linked = |target: &str| {
        json!({ "name": "Notes", "version": "1.0.0",
                "collections": { "items": { "schema": { "type": "object", "properties": {
                    "parent_id": { "type": "string", "x-ref": target } } } } } })
    };
    ws.put("/extensions/reading", linked("reading/shelves"))?
        .refused(
            422,
            "Declaration collection items's x-ref on parent_id names shelves, a collection the \
             extension does not declare",
        )?;
    // Another extension's collection may come with a later install.
    ws.put("/extensions/reading", linked("people/people"))?
        .status(200)?;
    ws.delete("/extensions/reading")?.status(204)?;

    let account = ws.account();
    let token = ws.scoped(&["read:extensions", "write:extensions"])?;
    env.call(
        "GET",
        "/extensions",
        Some(&token),
        Some(&account),
        Body::None,
    )?
    .refused(403, "scope read:settings required")?;
    let manifest = manifest("people")?;
    env.call(
        "PUT",
        "/extensions/people",
        Some(&token),
        Some(&account),
        Body::Json(&manifest),
    )?
    .refused(403, "scope write:settings required")
}

/// Unknown records and collections, malformed filters and data, and
/// ciphertext sent to a plain collection. Rails' test environment renders
/// `ActionController::BadRequest` as a debug page, so only its status is
/// compared.
fn records_refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    ws.get("/extensions/people/records/gifts_list")?
        .refused(404, "not found")?;
    ws.get(&format!("{PEOPLE}/not-a-uuid"))?
        .refused(404, "not found")?;
    ws.get(&format!("{PEOPLE}/{}", uuid::Uuid::new_v4()))?
        .refused(404, "not found")?;
    let filter = "filter must be a JSON object";
    ws.get(&format!("{PEOPLE}?filter=nope"))?
        .refused(400, filter)?;
    ws.get(&format!("{PEOPLE}?filter=%5B1%5D"))?
        .refused(400, filter)?;
    ws.post(PEOPLE, json!({ "data": "Lee" }))?.status(400)?;
    ws.post(PEOPLE, json!({ "data": { "name": 5, "met": "here" } }))?
        .refused(
            422,
            "Data value at `/name` is not a string and Data object property at `/met` is a \
             disallowed additional property",
        )?;
    let id = ws.create(PEOPLE, json!({ "data": { "name": "Lee" } }))?;
    ws.patch(&format!("{PEOPLE}/{id}"), json!({ "data": [1] }))?
        .status(400)?;
    ws.patch(
        &format!("{PEOPLE}/{id}"),
        json!({ "data": { "name": null } }),
    )?
    .refused(
        422,
        "Data object at root is missing required properties: name",
    )?;
    let sealed = json!({ "id": uuid::Uuid::new_v4().to_string(), "ciphertext": CIPHERTEXT, "key_version": 1 });
    ws.post(PEOPLE, sealed)?.refused(
        422,
        "Ciphertext is only for an end-to-end encrypted collection",
    )?;
    ws.post(PEOPLE, json!({ "id": "7", "ciphertext": CIPHERTEXT }))?
        .status(400)
}

/// Scoped tokens need read:extensions or write:extensions, or the scope
/// narrowed to that one extension; an extension's own token reaches only its
/// own records.
fn records_tokens(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    install(&ws, "recipes")?;
    let account = ws.account();
    let call = |token: &str, method: &str, path: &str| {
        env.call(
            method,
            path,
            Some(token),
            Some(&account),
            Body::Json(&json!({ "data": { "name": "Lee" } })),
        )
    };
    let notes = ws.scoped(&["read:notes"])?;
    let resp = call(&notes, "GET", PEOPLE)?;
    resp.refused(403, "scope read:extensions required")?;
    resp.same("/scopes", json!(["read:extensions"]))?;
    let reader = ws.scoped(&["read:extensions"])?;
    call(&reader, "GET", PEOPLE)?.status(200)?;
    call(&reader, "POST", PEOPLE)?.refused(403, "scope write:extensions required")?;

    // A scope narrowed to People, minted through the route that checks it.
    let minted = ws.post(
        "/settings/devices",
        json!({ "name": "People reader", "scopes": ["read:extensions:people"] }),
    )?;
    minted.same("/scopes", json!(["read:extensions:people"]))?;
    let people = minted.at("/token").as_str().ok_or("no token")?.to_string();
    call(&people, "GET", PEOPLE)?.status(200)?;
    call(&people, "POST", PEOPLE)?.refused(403, "scope write:extensions required")?;
    call(&people, "GET", "/extensions/recipes/records/recipes")?
        .refused(403, "scope read:extensions required")?;
    ws.post(
        "/settings/devices",
        json!({ "name": "Bad", "scopes": ["read:extensions:People"] }),
    )?
    .status(422)?;
    // The scopes an extension's workflows are limited to may be narrow too.
    let declare = |scopes: Value| {
        ws.put(
            "/extensions/daily",
            json!({ "name": "Daily", "version": "1.0.0", "collections": {}, "tools": [], "scopes": scopes }),
        )
    };
    declare(json!(["read:notes", "read:extensions:people"]))?.status(200)?;
    let stored: Value = env.scalar(
        sqlx::query_scalar(
            "SELECT declaration->'scopes' FROM extension_installs WHERE account_id = $1 AND extension_id = 'daily'",
        )
        .bind(ws.account_id),
    )?;
    if stored != json!(["read:notes", "read:extensions:people"]) {
        return Err(format!("declared scopes stored as {stored}"));
    }
    declare(json!(["read:extensions:"]))?.status(422)?;

    let token = format!("{}", uuid::Uuid::new_v4().simple());
    env.exec(
        sqlx::query(
            "INSERT INTO sessions (identity_id, token, kind, name, scopes, extension_id, account_id, \
             created_at, updated_at) VALUES ($1, $2, 'extension', 'Recipes', $3, 'recipes', $4, now(), now())",
        )
        .bind(ws.identity_id)
        .bind(aquamarine_contract::token_digest(&token))
        .bind(vec!["read:notes".to_string()])
        .bind(ws.account_id),
    )?;
    call(&token, "GET", PEOPLE)?.refused(
        403,
        "an extension's token reaches only its own records and files",
    )?;
    call(&token, "GET", "/extensions/recipes/records/recipes")?.status(200)
}

/// While notes are end-to-end encrypted, an extension's token that reads
/// them writes nothing the server keeps as plain text.
fn plain_copy_refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    let account = ws.account();
    let post = |token: &str, path: &str, body: Value| {
        env.call("POST", path, Some(token), Some(&account), Body::Json(&body))
    };
    let lee = json!({ "data": { "name": "Lee" } });
    let reader = super::calendar::extension_session(&ws, "people", &["read:notes"])?;
    post(&reader, PEOPLE, lee.clone())?.status(201)?;
    super::keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
    post(&reader, PEOPLE, lee.clone())?.refused(
        403,
        "notes are end-to-end encrypted, so people's people must be encrypted before this token writes to it",
    )?;
    let own = super::calendar::extension_session(&ws, "people", &[])?;
    post(&own, PEOPLE, lee)?.status(201)?;

    let writes = [
        ("/tasks", json!({ "title": "Copied" })),
        ("/projects", json!({ "name": "Copied" })),
        (
            "/calendar_events",
            json!({ "title": "Copied", "starts_at": "2026-03-20T12:00:00Z", "ends_at": "2026-03-20T13:00:00Z" }),
        ),
    ];
    let writers = ["write:tasks", "write:projects", "write:calendar"];
    let reads = [&["read:notes"][..], &writers[..]].concat();
    let reader = super::calendar::extension_session(&ws, "people", &reads)?;
    for (path, body) in &writes {
        post(&reader, path, body.clone())?.refused(
            403,
            "notes are end-to-end encrypted, so this token writes only to encrypted data",
        )?;
    }
    let plain_writer = super::calendar::extension_session(&ws, "people", &writers)?;
    let device_reader = ws.scoped(&reads)?;
    for token in [plain_writer, device_reader] {
        for (path, body) in &writes {
            post(&token, path, body.clone())?.status(201)?;
        }
    }
    Ok(())
}

/// `query` matches any text case-insensitively, `filter` keeps records
/// whose data contains it, newest first, with `limit` and `offset`.
fn records_search(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    let lee = ws.create(
        PEOPLE,
        json!({ "data": { "name": "Lee", "company": "Acme Works" } }),
    )?;
    let mo = ws.create(
        PEOPLE,
        json!({ "data": { "name": "Mo", "company": "Beta", "contacts": [{ "type": "email", "value": "mo@example.com" }] } }),
    )?;
    let ids = |path: &str| -> Result<Vec<Value>, String> {
        let resp = ws.get(&format!("{PEOPLE}{path}"))?;
        resp.status(200)?;
        Ok(resp.pluck("", "id"))
    };
    let expect = |path: &str, wanted: Vec<&String>| -> Outcome {
        let got = ids(path)?;
        let wanted: Vec<Value> = wanted.into_iter().map(|id| json!(id)).collect();
        if got == wanted {
            Ok(())
        } else {
            Err(format!("{path} listed {got:?}, expected {wanted:?}"))
        }
    };
    expect("", vec![&mo, &lee])?;
    expect("?limit=1", vec![&mo])?;
    expect("?offset=1", vec![&lee])?;
    expect("?limit=0", vec![&mo])?;
    expect("?query=%20ACME%20", vec![&lee])?;
    expect("?query=example", vec![&mo])?;
    expect("?filter=%7B%22company%22%3A%22Beta%22%7D", vec![&mo])?;
    expect(
        "?filter=%7B%22contacts%22%3A%5B%7B%22type%22%3A%22email%22%7D%5D%7D",
        vec![&mo],
    )?;
    expect("?filter=%7B%7D&query=o&offset=1", vec![&lee])?;
    expect("?filter=null", vec![&mo, &lee])?;
    expect("?query=nobody", vec![])
}

/// A collection-key-shaped value: "v1.", a 12-byte IV, an 18-byte body.
const CIPHERTEXT: &str = "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA";

/// An end-to-end encrypted collection, as a client without its key sees it.
fn records_sealed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    let plain = ws.create(PEOPLE, json!({ "data": { "name": "Lee" } }))?;
    env.exec(
        sqlx::query(
            "UPDATE extension_installs SET encrypted_collections = '{\"people\": 2}' \
             WHERE account_id = $1 AND extension_id = 'people'",
        )
        .bind(ws.account_id),
    )?;
    let locked =
        "people's people are end-to-end encrypted, and this token does not carry their key";
    ws.post(PEOPLE, json!({ "data": { "name": "Mo" } }))?
        .refused(403, locked)?;
    ws.post(PEOPLE, json!({ "data": 5 }))?.status(400)?;
    ws.patch(
        &format!("{PEOPLE}/{plain}"),
        json!({ "data": { "name": "Mo" } }),
    )?
    .refused(403, locked)?;
    ws.get(&format!("{PEOPLE}?query=lee"))?.refused(
        422,
        "an end-to-end encrypted collection is searched on the device",
    )?;

    let id = uuid::Uuid::new_v4().to_string();
    ws.post(
        PEOPLE,
        json!({ "id": id, "ciphertext": CIPHERTEXT, "key_version": 1 }),
    )?
    .refused(422, "Key version must be 2, the collection's current key")?;
    ws.post(
        PEOPLE,
        json!({ "id": id, "ciphertext": "v1.AAAA.AAAA", "key_version": "2" }),
    )?
    .refused(422, "Ciphertext is not an encrypted value")?;
    let resp = ws.post(
        PEOPLE,
        json!({ "id": id, "ciphertext": CIPHERTEXT, "key_version": 2 }),
    )?;
    resp.status(201)?;
    resp.same("/id", json!(id))?;
    resp.same("/ciphertext", json!(CIPHERTEXT))?;
    resp.same("/key_version", json!(2))?;
    resp.same("/data", Value::Null)?;
    ws.post(
        PEOPLE,
        json!({ "id": id, "ciphertext": CIPHERTEXT, "key_version": 2 }),
    )?
    .refused(409, "a record with that id already exists")?;

    let stamps = ws.get(&format!("{PEOPLE}?stamps=1"))?;
    if stamps.pluck("", "id") != vec![json!(id)] {
        return Err(format!("stamps listed {:?}", stamps.pluck("", "id")));
    }
    let listed = ws.get(PEOPLE)?;
    listed.status(200)?;
    let mut ids = listed.pluck("", "id");
    ids.sort_by_key(|v| v.to_string());
    let mut wanted = vec![json!(id), json!(plain)];
    wanted.sort_by_key(|v| v.to_string());
    if ids != wanted {
        return Err(format!("listed {ids:?}"));
    }
    let other = "v1.BBBBBBBBBBBBBBBB.BBBBBBBBBBBBBBBBBBBBBBBB";
    // A minute back, so the save below cannot land in the same millisecond.
    env.exec(
        sqlx::query(
            "UPDATE extension_records SET updated_at = updated_at - interval '1 minute' \
             WHERE id = $1::uuid",
        )
        .bind(&id),
    )?;
    let read = ws.get(&format!("{PEOPLE}/{id}"))?.at("/updated_at").clone();
    let saved = ws.patch(
        &format!("{PEOPLE}/{id}"),
        json!({ "ciphertext": other, "key_version": 2, "base_updated_at": read }),
    )?;
    saved.same("/ciphertext", json!(other))?;
    // A device that merged on the record as it was before that save would
    // replace the fields the save changed.
    let third = "v1.CCCCCCCCCCCCCCCC.CCCCCCCCCCCCCCCCCCCCCCCC";
    ws.patch(
        &format!("{PEOPLE}/{id}"),
        json!({ "ciphertext": third, "key_version": 2, "base_updated_at": read }),
    )?
    .refused(
        409,
        "This record changed since your device read it. Read it again and retry.",
    )?;
    ws.get(&format!("{PEOPLE}/{id}"))?
        .same("/ciphertext", json!(other))?;
    ws.get(&format!("{PEOPLE}/{plain}"))?
        .same("/data", json!({ "name": "Lee" }))
}

/// A tag's id and use count in Settings → Tags.
fn tag_use(ws: &Workspace, name: &str) -> Result<(String, Value), String> {
    let index = ws.get("/settings/tags")?;
    index.status(200)?;
    let tag = index
        .at("")
        .as_array()
        .and_then(|tags| tags.iter().find(|t| t["name"] == name))
        .cloned()
        .ok_or(format!("no {name} tag"))?;
    Ok((
        tag["id"].as_str().unwrap_or_default().to_string(),
        tag["uses"].clone(),
    ))
}

/// Records carry the workspace's tags: counted with a task's, renamed with
/// them, filtered by `tag`, and cleared when the record goes.
fn records_tags(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    ws.create(
        "/tasks",
        json!({ "title": "Call Lee", "tags": ["friends"] }),
    )?;
    let resp = ws.post(
        PEOPLE,
        json!({ "data": { "name": "Lee" }, "tags": ["Friends", "#Climbing", "friends"] }),
    )?;
    resp.status(201)?;
    resp.same("/tags", json!(["friends", "climbing"]))?;
    let lee = resp.at("/id").as_str().unwrap_or_default().to_string();
    let mo = ws.create(PEOPLE, json!({ "data": { "name": "Mo" } }))?;
    let path = format!("{PEOPLE}/{lee}");

    let (friends, uses) = tag_use(&ws, "friends")?;
    if uses != json!(2) {
        return Err(format!("friends uses: {uses}"));
    }
    let listed = ws.get(&format!("{PEOPLE}?tag=Friends"))?;
    if listed.pluck("", "id") != vec![json!(lee)] {
        return Err(format!("tag= listed {:?}", listed.pluck("", "id")));
    }
    let found = ws.get(&format!("{PEOPLE}?query=climb"))?;
    if found.pluck("", "id") != vec![json!(lee)] {
        return Err(format!("query= listed {:?}", found.pluck("", "id")));
    }

    let before = ws.get(&path)?.at("/updated_at").clone();
    let retagged = ws.patch(&path, json!({ "tags": ["friends"] }))?;
    retagged.same("/tags", json!(["friends"]))?;
    retagged.same("/data", json!({ "name": "Lee" }))?;
    if retagged.at("/updated_at") == &before {
        return Err("a tag change left updated_at alone".into());
    }
    ws.patch(&path, json!({ "data": { "nickname": "L" } }))?
        .same("/tags", json!(["friends"]))?;
    ws.patch(
        &format!("{PEOPLE}/{mo}"),
        json!({ "tag_names": "friends, family" }),
    )?
    .same("/tags", json!(["friends", "family"]))?;

    ws.put(
        &format!("/settings/tags/{friends}"),
        json!({ "name": "Close Friends" }),
    )?
    .same("/uses", json!(3))?;
    ws.get(&path)?.same("/tags", json!(["close-friends"]))?;
    let (family, _) = tag_use(&ws, "family")?;
    ws.delete(&format!("/settings/tags/{family}"))?
        .status(204)?;
    ws.get(&format!("{PEOPLE}/{mo}"))?
        .same("/tags", json!(["close-friends"]))?;

    ws.delete(&path)?.status(204)?;
    let left: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM taggings WHERE taggable_type = 'ExtensionRecord' AND taggable_id = $1",
        )
        .bind(uuid::Uuid::parse_str(&lee).map_err(|e| e.to_string())?),
    )?;
    if left != 0 {
        return Err(format!("{left} taggings outlived the record"));
    }
    let (_, uses) = tag_use(&ws, "close-friends")?;
    if uses != json!(2) {
        return Err(format!("close-friends uses after delete: {uses}"));
    }
    ws.post(
        PEOPLE,
        json!({ "data": { "name": "Ro" }, "tags": ["x".repeat(41)] }),
    )?
    .refused(422, "Name is too long (maximum is 40 characters)")
}

/// A sealed record's tags stay in the clear: sent beside the ciphertext,
/// answered to a client without the key and filtered on the server.
fn records_sealed_tags(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    env.exec(
        sqlx::query(
            "UPDATE extension_installs SET encrypted_collections = '{\"people\": 1}' \
             WHERE account_id = $1 AND extension_id = 'people'",
        )
        .bind(ws.account_id),
    )?;
    let id = uuid::Uuid::new_v4().to_string();
    let resp = ws.post(
        PEOPLE,
        json!({ "id": id, "ciphertext": CIPHERTEXT, "key_version": 1, "tags": ["family"] }),
    )?;
    resp.status(201)?;
    resp.same("/tags", json!(["family"]))?;
    resp.same("/ciphertext", json!(CIPHERTEXT))?;
    ws.get(&format!("{PEOPLE}/{id}"))?
        .same("/tags", json!(["family"]))?;
    let listed = ws.get(&format!("{PEOPLE}?tag=family"))?;
    if listed.pluck("", "id") != vec![json!(id)] {
        return Err(format!("tag= listed {:?}", listed.pluck("", "id")));
    }
    let other = "v1.BBBBBBBBBBBBBBBB.BBBBBBBBBBBBBBBBBBBBBBBB";
    let updated = ws.patch(
        &format!("{PEOPLE}/{id}"),
        json!({ "ciphertext": other, "key_version": 1, "tags": ["family", "work"] }),
    )?;
    updated.same("/tags", json!(["family", "work"]))?;
    updated.same("/ciphertext", json!(other))?;
    ws.patch(&format!("{PEOPLE}/{id}"), json!({ "tags": [] }))?
        .same("/tags", json!([]))?;
    let (_, uses) = tag_use(&ws, "family")?;
    if uses != json!(0) {
        return Err(format!("family uses: {uses}"));
    }
    Ok(())
}

const FILES: &str = "/extensions/recipes/files";

/// Files keep the ciphertext as sent, under the id the device names.
fn files(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.post(
        FILES,
        json!({ "id": uuid::Uuid::new_v4().to_string(), "ciphertext": CIPHERTEXT }),
    )?
    .refused(404, "not found")?;
    install(&ws, "recipes")?;
    let id = uuid::Uuid::new_v4().to_string();
    let resp = ws.post(FILES, json!({ "id": id, "ciphertext": CIPHERTEXT }))?;
    env.expect(&resp, "extension_files_create")?;
    resp.same("/byte_size", json!(CIPHERTEXT.len()))?;
    ws.post(FILES, json!({ "id": id, "ciphertext": CIPHERTEXT }))?
        .refused(409, "a file with that id already exists")?;
    ws.post(FILES, json!({ "id": "photo", "ciphertext": CIPHERTEXT }))?
        .status(400)?;
    ws.post(FILES, json!({ "id": uuid::Uuid::new_v4().to_string() }))?
        .status(400)?;
    ws.post(
        FILES,
        json!({ "id": uuid::Uuid::new_v4().to_string(), "ciphertext": "v1.AAAA.AAAA" }),
    )?
    .refused(422, "Ciphertext is not an encrypted value")?;
    // A large image is kept whole; past 10 MB it is refused with a sentence.
    let sized = |chars: usize| format!("v1.AAAAAAAAAAAAAAAA.{}", "A".repeat(chars));
    let large = sized(5 * 1024 * 1024);
    let kept = ws.post(
        FILES,
        json!({ "id": uuid::Uuid::new_v4().to_string(), "ciphertext": large }),
    )?;
    kept.status(201)?;
    kept.same("/byte_size", json!(large.len()))?;
    ws.post(
        FILES,
        json!({ "id": uuid::Uuid::new_v4().to_string(), "ciphertext": sized(10 * 1024 * 1024 * 4 / 3 + 300) }),
    )?
    .refused(422, "Ciphertext is larger than 10 MB")?;

    let path = format!("{FILES}/{id}");
    let show = ws.get(&path)?;
    env.expect(&show, "extension_files_show")?;
    show.same("/ciphertext", json!(CIPHERTEXT))?;

    install(&ws, "people")?;
    let token = format!("{}", uuid::Uuid::new_v4().simple());
    env.exec(
        sqlx::query(
            "INSERT INTO sessions (identity_id, token, kind, name, scopes, extension_id, account_id, \
             created_at, updated_at) VALUES ($1, $2, 'extension', 'People', $3, 'people', $4, now(), now())",
        )
        .bind(ws.identity_id)
        .bind(aquamarine_contract::token_digest(&token))
        .bind(Vec::<String>::new())
        .bind(ws.account_id),
    )?;
    let account = ws.account();
    env.call("GET", &path, Some(&token), Some(&account), Body::None)?
        .refused(
            403,
            "an extension's token reaches only its own records and files",
        )?;
    env.call(
        "GET",
        "/extensions/people/files/0",
        Some(&token),
        Some(&account),
        Body::None,
    )?
    .refused(404, "not found")?;

    ws.delete(&path)?.status(204)?;
    ws.get(&path)?.refused(404, "not found")?;
    ws.delete(&path)?.refused(404, "not found")
}

/// `/extensions/*`, read without credentials as the app installs from the
/// community index: the index, then an entry's manifest.json and main file
/// under the entry's `url`. Nothing outside `community/` is reachable.
fn community_index(env: &Env) -> Outcome {
    let fetch = |path: &str| env.call_out("GET", path, &[("Origin", "http://other.test")], None);
    let served = |resp: &Resp, content_type: &str, cache: &str| -> Outcome {
        resp.status(200)?;
        let expected = [
            ("content-type", content_type),
            ("cache-control", cache),
            ("access-control-allow-origin", "*"),
        ];
        for (name, value) in expected {
            if resp.header(name) != Some(value) {
                return Err(format!("{}: {name} is {:?}", resp.path, resp.header(name)));
            }
        }
        let length = resp.header("content-length").and_then(|l| l.parse().ok());
        if length != Some(resp.bytes.len()) || resp.header("last-modified").is_none() {
            return Err(format!("{}: no length or last-modified", resp.path));
        }
        Ok(())
    };

    let index = fetch("/extensions/index.json")?;
    served(&index, "application/json", "no-cache")?;
    let entry = index
        .body
        .as_array()
        .and_then(|entries| entries.iter().find(|e| e["id"] == "word-count"))
        .ok_or_else(|| format!("the index has no word-count entry: {}", index.body))?;
    let folder = format!("/extensions/{}", entry["url"].as_str().unwrap_or_default());

    let manifest = fetch(&format!("{folder}manifest.json"))?;
    served(&manifest, "application/json", "no-cache")?;
    manifest.same("/id", json!("word-count"))?;
    let main = manifest.at("/main").as_str().unwrap_or_default();
    let code = fetch(&format!("{folder}{main}"))?;
    served(&code, "text/javascript", "public, max-age=3600")?;
    let on_disk = format!(
        "{}/../../community/word-count/{main}",
        env!("CARGO_MANIFEST_DIR")
    );
    if std::fs::read(&on_disk).map_err(|e| format!("{on_disk}: {e}"))? != code.bytes {
        return Err(format!("{}: not the file in community/", code.path));
    }

    fetch("/extensions/word-count/missing.js")?.status(404)?;
    // community/../Cargo.toml exists, so these fail only at the traversal guard.
    fetch("/extensions/%2e%2e/Cargo.toml")?.status(404)?;
    fetch("/extensions/..%2fCargo.toml")?.status(404)
}

/// The study pack's three manifests register, their schemas keep what the
/// extensions store and refuse what they must not, and their manifest tools
/// answer over MCP.
fn study_pack(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for id in ["study", "flashcards", "citations"] {
        install(&ws, id)?;
    }
    let course = ws.create(
        "/extensions/study/records/courses",
        json!({ "data": { "name": "Cell biology", "code": "BIOL1001", "target": 75 } }),
    )?;
    let assessments = "/extensions/study/records/assessments";
    ws.post(
        assessments,
        json!({ "data": { "course_id": course, "title": "Midterm", "kind": "exam", "due": "2027-03-12", "at": "09:30", "minutes": 90, "weight": 25, "score": 18, "out_of": 25, "session_ids": [] } }),
    )?
    .status(201)?;
    ws.post(
        assessments,
        json!({ "data": { "course_id": course, "title": "Quiz", "weight": 120 } }),
    )?
    .status(422)?;
    ws.post(
        assessments,
        json!({ "data": { "course_id": course, "title": "Quiz", "at": "9:30" } }),
    )?
    .status(422)?;
    ws.post(
        "/extensions/flashcards/records/cards",
        json!({ "data": { "front": "The {{c1::mitochondria}} makes ATP.", "cloze": 1, "deck": "Cell biology", "state": "review", "stability": 8.3, "difficulty": 1.0, "due": "2027-03-09T09:00:00.000Z", "introduced": "2027-03-01", "reps": 1, "lapses": 0 } }),
    )?
    .status(201)?;
    ws.post(
        "/extensions/citations/records/refs",
        json!({ "data": { "title": "Piranesi", "isbn": "978-1-5266" } }),
    )?
    .status(422)?;

    let call = |name: &str, arguments: Value| {
        super::mcp::rpc(
            &ws,
            &ws.token,
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        )
    };
    call(
        "study_assessments_add",
        json!({ "course_id": course, "title": "Lab report", "due": "2027-03-10", "weight": 15 }),
    )?
    .same("/result/isError", json!(false))?;
    call(
        "flashcards_add",
        json!({ "front": "Which enzyme unwinds DNA?", "back": "Helicase" }),
    )?
    .same("/result/isError", json!(false))?;
    call(
        "citations_add",
        json!({ "type": "article", "title": "Molecular Structure of Nucleic Acids", "authors": ["Watson, J. D.", "Crick, F. H. C."], "year": 1953, "doi": "10.1038/171737a0" }),
    )?
    .same("/result/isError", json!(false))?;
    let listed = ws.get(&format!(
        "{assessments}?filter=%7B%22course_id%22%3A%22{course}%22%7D"
    ))?;
    let mut titles = listed.pluck("", "data");
    titles.sort_by_key(|d| d["title"].to_string());
    let titles: Vec<Value> = titles.iter().map(|d| d["title"].clone()).collect();
    if titles != vec![json!("Lab report"), json!("Midterm")] {
        return Err(format!("the course lists {titles:?}"));
    }
    Ok(())
}

/// Studio's palettes refuse a colour line without a lowercase hex code, and
/// an MCP client can add a palette and ask for a moodboard, whose canvas the
/// app makes later.
fn studio(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    install(&ws, "studio")?;
    let palettes = "/extensions/studio/records/palettes";
    ws.post(
        palettes,
        json!({ "data": { "name": "Dusk", "colors": ["slate"] } }),
    )?
    .status(422)?;
    ws.post(
        palettes,
        json!({ "data": { "name": "Dusk", "colors": ["#7a8b99 Slate", "#a3b18a"] } }),
    )?
    .status(201)?;

    let call = |name: &str, arguments: Value| {
        super::mcp::rpc(
            &ws,
            &ws.token,
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        )
    };
    call(
        "studio_palettes_add",
        json!({ "name": "Sea glass", "colors": ["#1d3557 Navy"] }),
    )?
    .same("/result/isError", json!(false))?;
    call(
        "studio_boards_create",
        json!({ "title": "Winter", "tag": "blue", "tags": ["moodboard"] }),
    )?
    .same("/result/isError", json!(false))?;
    let boards = ws.get("/extensions/studio/records/boards")?;
    let data = boards.pluck("", "data");
    if data != vec![json!({ "title": "Winter", "tag": "blue" })] {
        return Err(format!("the boards are {data:?}"));
    }
    let tags = boards.pluck("", "tags");
    if tags != vec![json!(["moodboard"])] {
        return Err(format!("the board's tags are {tags:?}"));
    }
    Ok(())
}

/// Trackers, Organisations and places, and Goals register; their schemas
/// keep what the extensions store and refuse what they must not, and their
/// manifest tools answer over MCP.
fn trackers_entities_goals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for id in ["trackers", "entities", "goals"] {
        install(&ws, id)?;
    }
    let water = ws.create(
        "/extensions/trackers/records/trackers",
        json!({ "data": { "name": "Water", "kind": "count", "unit": "glasses", "goal": 8, "ask": true } }),
    )?;
    let months = "/extensions/trackers/records/months";
    ws.post(
        months,
        json!({ "data": { "tracker_id": water, "month": "2027-03", "values": { "01": 6, "31": 8 } } }),
    )?
    .status(201)?;
    ws.post(
        months,
        json!({ "data": { "tracker_id": water, "month": "2027-13", "values": {} } }),
    )?
    .status(422)?;
    ws.post(
        months,
        json!({ "data": { "tracker_id": water, "month": "2027-03", "values": { "32": 1 } } }),
    )?
    .status(422)?;
    ws.post(
        "/extensions/entities/records/entities",
        json!({ "data": { "name": "Riverside High", "kind": "school" } }),
    )?
    .status(422)?;
    ws.post(
        "/extensions/goals/records/goals",
        json!({ "data": { "title": "Run more", "hours": 0 } }),
    )?
    .status(422)?;

    let call = |name: &str, arguments: Value| {
        super::mcp::rpc(
            &ws,
            &ws.token,
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        )
    };
    call(
        "trackers_add",
        json!({ "name": "Mood", "kind": "scale", "ask": true }),
    )?
    .same("/result/isError", json!(false))?;
    call(
        "entities_add",
        json!({ "name": "Bean There", "kind": "place", "category": "café", "people": [] }),
    )?
    .same("/result/isError", json!(false))?;
    call(
        "goals_add",
        json!({ "title": "Finish the thesis", "tag": "thesis", "hours": 5, "due_on": "2027-06-30" }),
    )?
    .same("/result/isError", json!(false))?;
    Ok(())
}
