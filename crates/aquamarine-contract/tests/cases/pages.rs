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
    case("pages/create-invalid", create_invalid),
    case("pages/show", show),
    case("pages/update", update),
    case("pages/update-frontmatter", update_frontmatter),
    case("pages/links-and-changes", links_and_changes),
    case("pages/duplicate", duplicate),
    case("pages/duplicate-template", duplicate_template),
    case("pages/daily", daily),
    case("pages/index", index),
    case("pages/index-offset", index_offset),
    case("pages/index-by-reference", index_reference),
    case("pages/favorite-archive-restore", favorite_archive_restore),
    case("pages/archive-folder-moves-children", archive_folder),
    case("pages/archive-takes-publication-down", archive_takedown),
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

/// A page names an extension record in a link; the record need not exist.
const REFERENCE: &str = "people/r1";

fn create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = REFERENCE;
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

fn create_invalid(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let section = ws.create("/pages", json!({ "title": "Work", "kind": "section" }))?;
    let folder = ws.create(
        "/pages",
        json!({ "title": "Specs", "kind": "folder", "parent_id": section }),
    )?;
    let note = ws.create("/pages", json!({ "title": "Note", "parent_id": folder }))?;
    let child = ws.create("/pages", json!({ "title": "Child", "parent_id": note }))?;
    ws.post(
        "/pages",
        json!({ "title": "Nested", "kind": "folder", "parent_id": folder }),
    )?
    .status(201)?;
    ws.post(
        "/pages",
        json!({ "title": "Inner", "kind": "section", "parent_id": section }),
    )?
    .refused(422, "Parent must be empty for a section")?;
    ws.post(
        "/pages",
        json!({ "title": "Under note", "kind": "folder", "parent_id": note }),
    )?
    .refused(422, "Parent of a folder must be a folder or section")?;
    ws.post(
        "/pages",
        json!({ "title": "x".repeat(201), "kind": "shelf" }),
    )?
    .refused(
        422,
        "Title is too long (maximum is 200 characters) and Kind is not included in the list",
    )?;
    ws.patch(&format!("/pages/{note}"), json!({ "parent_id": child }))?
        .refused(422, "Parent cannot be one of its own subpages")?;
    ws.patch(&format!("/pages/{note}"), json!({ "parent_id": note }))?
        .refused(422, "Parent cannot be the page itself")?;
    let other = env.workspace()?;
    let theirs = ideas(&other)?;
    ws.post("/pages", json!({ "title": "Sneaky", "parent_id": theirs }))?
        .status(404)
}

fn show(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let resp = ws.get(&format!("/pages/{id}"))?;
    env.expect(&resp, "pages_update")?;
    resp.same("/body", json!("Grow beans"))?;
    let other = env.workspace()?;
    other.get(&format!("/pages/{id}"))?.status(404)?;
    other
        .patch(&format!("/pages/{id}"), json!({ "title": "Hijacked" }))?
        .status(404)?;
    ws.get(&format!("/pages/{id}"))?
        .same("/title", json!("Ideas"))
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

fn update_frontmatter(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let resp = ws.put(
        &format!("/pages/{id}"),
        json!({ "body": "---\ntags: [travel]\ncategory: Planning\ndate: 2026-11-20\n---\nchanged #Trip" }),
    )?;
    env.expect(&resp, "pages_update")?;
    resp.same("/tags", json!(["travel", "trip"]))?;
    resp.same("/category", json!("Planning"))?;
    resp.same("/date", json!("2026-11-20"))?;
    let index = ws.get("/pages")?;
    index.same("/0/category", json!("Planning"))?;
    index.same("/0/tags", json!(["travel", "trip"]))?;
    ws.get("/pages?q=nothing")?.same("", json!([]))?;
    ws.get("/pages?q=CHANGED")?.same("/0/id", json!(id))
}

/// Backlinks and the change log `GET /changes` reads, which no response
/// shows.
fn links_and_changes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let target = ws.create("/pages", json!({ "title": "Reading list" }))?;
    let source = ws.create(
        "/pages",
        json!({ "title": "Weekly", "body": "See [[reading LIST]] and [[Missing]]." }),
    )?;
    let links = |source: &str| {
        env.exec(
            sqlx::query(
                "SELECT 1 FROM page_links WHERE source_page_id = $1::uuid AND target_page_id = $2::uuid",
            )
            .bind(source.to_string())
            .bind(target.clone()),
        )
    };
    if links(&source)? != 1 {
        return Err("[[reading LIST]] made no backlink".into());
    }
    ws.made(
        "PATCH",
        &format!("/pages/{source}"),
        json!({ "body": "No links now." }),
    )?;
    if links(&source)? != 0 {
        return Err("the backlink outlived its [[link]]".into());
    }
    ws.made("POST", &format!("/pages/{source}/favorite"), json!({}))?;
    let changes = env.exec(
        sqlx::query(
            "SELECT 1 FROM changes WHERE account_id = $1 AND record_type = 'Page' \
             AND record_id = $2::uuid",
        )
        .bind(ws.account_id)
        .bind(source.clone()),
    )?;
    if changes != 3 {
        return Err(format!(
            "create, update and favorite logged {changes} changes"
        ));
    }
    Ok(())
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

fn duplicate_template(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create(
        "/pages",
        json!({ "title": "Trip", "body": "Packing for {{title}} on {{date}}", "template": true,
            "tag_names": "review, #Travel" }),
    )?;
    let resp = ws.post(&format!("/pages/{id}/duplicate"), json!({}))?;
    env.expect_unsealed(&resp, "pages_duplicate")?;
    resp.same("/title", json!("Trip"))?;
    resp.same("/body", json!(format!("Packing for Trip on {}", today())))?;
    resp.same("/template", json!(false))?;
    resp.same("/tags", json!(["review", "travel"]))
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

fn index_offset(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/pages", json!({ "title": "Projects", "kind": "folder" }))?;
    env.exec(
        sqlx::query(
            "INSERT INTO pages (account_id, title, created_at, updated_at) \
             SELECT $1, 'Note ' || n, now(), now() - n * interval '1 second' \
             FROM generate_series(1, 203) n",
        )
        .bind(ws.account_id),
    )?;
    let first = ws.get("/pages")?;
    first.status(200)?;
    let kinds = first.pluck("", "kind");
    let notes = kinds.iter().filter(|k| *k == &json!("page")).count();
    if notes != 200 || kinds.len() != 201 {
        return Err(format!(
            "the first page listed {notes} of {} notes",
            kinds.len()
        ));
    }
    let rest = ws.get("/pages?offset=200")?;
    let titles = rest.pluck("", "title");
    if titles != vec![json!("Note 201"), json!("Note 202"), json!("Note 203")] {
        return Err(format!("offset=200 listed {titles:?}"));
    }
    for offset in ["-5", "soon"] {
        let again = ws.get(&format!("/pages?offset={offset}"))?;
        if again.pluck("", "id") != first.pluck("", "id") {
            return Err(format!("offset={offset} was not read as 0"));
        }
    }
    Ok(())
}

fn index_reference(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = REFERENCE;
    ws.create(
        "/pages",
        json!({ "title": "Other", "body": "Met [Lee](aquamarine:crm/r1)" }),
    )?;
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

fn archive_folder(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let section = ws.create("/pages", json!({ "title": "Work", "kind": "section" }))?;
    let folder = ws.create(
        "/pages",
        json!({ "title": "Specs", "kind": "folder", "parent_id": section }),
    )?;
    let note = ws.create("/pages", json!({ "title": "Note", "parent_id": folder }))?;
    ws.made("POST", &format!("/pages/{folder}/archive"), json!({}))?;
    ws.get(&format!("/pages/{note}"))?
        .same("/parent_id", json!(section))?;
    ws.made("POST", &format!("/pages/{section}/archive"), json!({}))?;
    ws.get(&format!("/pages/{note}"))?
        .same("/parent_id", Value::Null)
}

/// The publication is seeded as `PUT /pages/:id/publication` leaves it, so
/// this needs only the page routes.
fn archive_takedown(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let slug = format!("ideas-{}", &Uuid::new_v4().simple().to_string()[..10]);
    let publication = env.insert(
        sqlx::query(
            "INSERT INTO publications (account_id, page_id, slug, author_name, title, body, \
             edited_at, published_at, created_at, updated_at) \
             VALUES ($1, $2::uuid, $3, 'Kim', 'Ideas', 'Grow beans', now(), now(), now(), now()) \
             RETURNING id",
        )
        .bind(ws.account_id)
        .bind(id.clone())
        .bind(slug.clone()),
    )?;
    env.exec(
        sqlx::query(
            "INSERT INTO published_slugs (host, slug, publication_id, created_at, updated_at) \
             VALUES ('', $1, $2, now(), now())",
        )
        .bind(slug.clone())
        .bind(publication),
    )?;
    let path = format!("/p/{slug}");
    let refused = ws.post(&format!("/pages/{id}/archive"), json!({}))?;
    refused.refused(409, "This takes a published page offline.")?;
    refused.same("/publications/0/path", json!(path))?;
    refused.same("/linked_from", json!([]))?;
    let archived = ws.post(
        &format!("/pages/{id}/archive"),
        json!({ "confirm_takedown": true }),
    )?;
    archived.status(200)?;
    archived.same("/publication/live", json!(false))?;
    archived.same("/publication/path", json!(path))?;
    let restored = ws.post(&format!("/pages/{id}/restore"), json!({}))?;
    restored.status(200)?;
    restored.same("/publication/live", json!(true))?;
    restored.same("/publication/stale", json!(false))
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
