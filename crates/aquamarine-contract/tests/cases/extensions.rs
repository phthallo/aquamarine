//! /extensions and their plain records. Sealed collections, files and
//! key tokens need the end-to-end encryption cases, which are not ported yet
//! (docs/server-routes.md).
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("extensions/update-and-index", update_and_index),
    case("extensions/destroy", destroy),
    case("extensions/records-create", records_create),
    case("extensions/records-update-and-show", records_update),
    case("extensions/records-index", records_index),
    case("extensions/records-destroy", records_destroy),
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
    ws.get(&path)?.status(404)
}
