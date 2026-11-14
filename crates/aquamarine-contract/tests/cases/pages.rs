//! /pages, publications and publishing domains, for plain pages. Sealed
//! pages need the end-to-end encryption cases, which are not ported yet
//! (docs/server-routes.md).
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::extensions::person;
use super::{Case, case, today};

pub const CASES: &[Case] = &[
    case("pages/create", create),
    case("pages/create-folder", create_folder),
    case("pages/update", update),
    case("pages/duplicate", duplicate),
    case("pages/daily", daily),
    case("pages/index", index),
    case("pages/index-by-reference", index_reference),
    case("pages/favorite-archive-restore", favorite_archive_restore),
    case(
        "pages/archive-published-needs-confirmation",
        archive_conflict,
    ),
    case("pages/publication-publish-show-update", publish),
    case("pages/publication-check", check),
    case("pages/publication-conflict", publish_conflict),
    case("pages/publication-unpublish", unpublish),
    case("pages/publishing-domains", domains),
    case("pages/publishing-domain-check", domain_check),
];

fn ideas(ws: &Workspace) -> Result<String, String> {
    ws.create("/pages", json!({ "title": "Ideas", "body": "Grow beans" }))
}

fn publish_ideas(ws: &Workspace) -> Result<String, String> {
    let id = ideas(ws)?;
    ws.made(
        "PUT",
        &format!("/pages/{id}/publication"),
        json!({ "display": { "author": true, "counts": false }, "confirm": true }),
    )?;
    Ok(id)
}

fn create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = person(&ws)?;
    let folder = ws.create("/pages", json!({ "title": "Journal", "kind": "folder" }))?;
    ideas(&ws)?;
    let resp = ws.post(
        "/pages",
        json!({ "title": "Diary", "body": format!("---\naliases: [Log]\n---\nMet [[Ideas]] #friends\n\n[Lee](aquamarine:{reference})"),
            "kind": "page", "parent_id": folder }),
    )?;
    env.expect(&resp, "pages_create")?;
    resp.same("/parent_id", json!(folder))?;
    resp.same("/aliases", json!(["Log"]))?;
    resp.same("/tags", json!(["friends"]))?;
    resp.same("/links", json!(["Ideas"]))
}

fn create_folder(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.post("/pages", json!({ "title": "Journal", "kind": "folder" }))?;
    env.expect(&resp, "pages_create_folder")?;
    resp.same("/kind", json!("folder"))
}

fn update(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let resp = ws.patch(
        &format!("/pages/{id}"),
        json!({ "body": "Grow beans and peas", "icon": "🌱" }),
    )?;
    env.expect(&resp, "pages_update")?;
    resp.same("/body", json!("Grow beans and peas"))?;
    resp.same("/icon", json!("🌱"))?;
    resp.same("/title", json!("Ideas"))
}

fn duplicate(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let resp = ws.post(&format!("/pages/{id}/duplicate"), json!({}))?;
    env.expect_unsealed(&resp, "pages_duplicate")?;
    resp.same("/body", json!("Grow beans"))?;
    if resp.at("/id") == &json!(id) {
        return Err("duplicate answered the original".into());
    }
    Ok(())
}

fn daily(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.get("/pages/daily")?;
    env.expect_free(&resp, "pages_daily", &[])?;
    resp.same("/title", json!(today().to_string()))?;
    resp.same("/created", json!(true))?;
    let again = ws.get("/pages/daily")?;
    again.status(200)?;
    again.same("/id", resp.at("/id").clone())?;
    again.same("/created", json!(false))
}

fn index(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let folder = ws.create("/pages", json!({ "title": "Journal", "kind": "folder" }))?;
    ws.create(
        "/pages",
        json!({ "title": "Diary", "body": "Hello", "parent_id": folder }),
    )?;
    let old = ideas(&ws)?;
    ws.made("POST", &format!("/pages/{old}/archive"), json!({}))?;
    let resp = ws.get("/pages")?;
    env.expect_unsealed(&resp, "pages_index")?;
    let mut titles = resp.pluck("", "title");
    titles.sort_by_key(|v| v.to_string());
    if titles != vec![json!("Diary"), json!("Journal")] {
        return Err(format!("pages: {titles:?}"));
    }
    if resp.at("/0").get("body").is_some() {
        return Err("the list carries page bodies".into());
    }
    let all = ws.get("/pages?archived=1")?;
    if all.at("").as_array().map(Vec::len) != Some(3) {
        return Err(format!("archived=1 listed {:?}", all.pluck("", "title")));
    }
    Ok(())
}

fn index_reference(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = person(&ws)?;
    ws.create(
        "/pages",
        json!({ "title": "Diary", "body": format!("Met [Lee](aquamarine:{reference})") }),
    )?;
    ideas(&ws)?;
    let resp = ws.get(&format!(
        "/pages?reference={}",
        reference.replace('/', "%2F")
    ))?;
    env.expect_unsealed(&resp, "pages_index")?;
    if resp.pluck("", "title") != vec![json!("Diary")] {
        return Err(format!("pages: {:?}", resp.pluck("", "title")));
    }
    Ok(())
}

fn favorite_archive_restore(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let favorite = ws.post(&format!("/pages/{id}/favorite"), json!({}))?;
    env.expect_unsealed(&favorite, "pages_favorite")?;
    favorite.same("/favorite", json!(true))?;
    let archived = ws.post(&format!("/pages/{id}/archive"), json!({}))?;
    env.expect_unsealed(&archived, "pages_archive")?;
    if archived.at("/archived_at").is_null() {
        return Err("archive left archived_at empty".into());
    }
    let restored = ws.post(&format!("/pages/{id}/restore"), json!({}))?;
    env.expect_unsealed(&restored, "pages_restore")?;
    restored.same("/archived_at", Value::Null)
}

fn archive_conflict(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = publish_ideas(&ws)?;
    let resp = ws.post(&format!("/pages/{id}/archive"), json!({}))?;
    env.expect(&resp, "pages_archive_conflict")?;
    resp.same("/publications/0/title", json!("Ideas"))
}

fn publish(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let path = format!("/pages/{id}/publication");
    let published = ws.put(
        &path,
        json!({ "display": { "author": true, "counts": false }, "confirm": true }),
    )?;
    env.expect(&published, "publication_publish")?;
    published.same("/live", json!(true))?;
    let shown = ws.get(&path)?;
    env.expect(&shown, "publication_show")?;
    shown.same("/slug", published.at("/slug").clone())?;
    let expires = (today() + chrono::Days::new(30)).to_string();
    let updated = ws.patch(
        &path,
        json!({ "display": { "badge": false }, "password": "garden", "expires_at": expires }),
    )?;
    env.expect(&updated, "publication_update")?;
    updated.same("/password", json!(true))?;
    updated.same("/display/badge", json!(false))?;
    updated.same("/display/author", json!(true))
}

fn check(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = publish_ideas(&ws)?;
    let resp = ws.get(&format!("/pages/{id}/publication/check"))?;
    env.expect(&resp, "publication_check")?;
    resp.same("/items", json!([]))
}

fn publish_conflict(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = person(&ws)?;
    ideas(&ws)?;
    let diary = ws.create(
        "/pages",
        json!({ "title": "Diary", "body": format!("Met [[Ideas]]\n\n[[{reference}]]") }),
    )?;
    let resp = ws.put(
        &format!("/pages/{diary}/publication"),
        json!({ "confirm": false }),
    )?;
    env.expect(&resp, "publication_publish_conflict")?;
    ws.get(&format!("/pages/{diary}/publication"))?.status(404)
}

fn unpublish(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = publish_ideas(&ws)?;
    let path = format!("/pages/{id}/publication");
    let resp = ws.delete_with(&path, json!({ "confirm_takedown": true }))?;
    env.expect(&resp, "publication_unpublish")?;
    resp.same("/live", json!(false))
}

fn host() -> String {
    format!(
        "notes-{}.example.org",
        &Uuid::new_v4().simple().to_string()[..10]
    )
}

fn domains(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let host = host();
    let created = ws.post("/publishing_domains", json!({ "host": host }))?;
    env.expect(&created, "publishing_domains_create")?;
    created.same("/host", json!(host))?;
    created.same("/status", json!("pending"))?;
    let id = aquamarine_contract::id_of(&created.body)?;
    let shown = ws.get(&format!("/publishing_domains/{id}"))?;
    env.expect(&shown, "publishing_domains_show")?;
    let index = ws.get("/publishing_domains")?;
    env.expect(&index, "publishing_domains_index")?;
    if index.pluck("", "host") != vec![json!(host)] {
        return Err(format!("domains: {:?}", index.pluck("", "host")));
    }
    let gone = ws.delete_with(
        &format!("/publishing_domains/{id}"),
        json!({ "confirm": true }),
    )?;
    env.expect(&gone, "publishing_domains_destroy")?;
    ws.get("/publishing_domains")?.same("", json!([]))
}

/// Looks up a TXT record under example.org, which has none.
fn domain_check(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/publishing_domains", json!({ "host": host() }))?;
    let resp = ws.post(&format!("/publishing_domains/{id}/check"), json!({}))?;
    env.expect(&resp, "publishing_domains_check")?;
    resp.same("/status", json!("pending"))
}
