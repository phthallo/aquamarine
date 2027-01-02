//! /pages, publications and publishing domains. Sealed pages are covered
//! only where a request needs no key: publishing one from the title and body
//! its app sends.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, keys, meanwhile, today};

pub const CASES: &[Case] = &[
    case("pages/create", create),
    case("pages/create-invalid", create_invalid),
    case("pages/show", show),
    case("pages/update", update),
    case("pages/changed-meanwhile", changed_meanwhile),
    case("pages/edited-by", edited_by),
    case("pages/versions", versions),
    case("pages/named-versions", named_versions),
    case("pages/restored-version", restored_version),
    case("pages/keep-version-limit", keep_version_limit),
    case("pages/update-frontmatter", update_frontmatter),
    case("pages/links-and-changes", links_and_changes),
    case("pages/duplicate", duplicate),
    case("pages/duplicate-template", duplicate_template),
    case("pages/daily", daily),
    case("pages/daily-date", daily_date),
    case("pages/index", index),
    case("pages/index-offset", index_offset),
    case("pages/index-publication-stale", index_publication_stale),
    case("pages/index-by-reference", index_reference),
    case("pages/favorite-archive-restore", favorite_archive_restore),
    case("pages/archive-folder-moves-children", archive_folder),
    case("pages/archive-takes-publication-down", archive_takedown),
    case("pages/publication-publish-show-update", publish),
    case("pages/publication-unpublish", unpublish),
    case("pages/publishing-domains", domains),
    case("pages/publishing-domain-check", domain_check),
    case("pages/publication-refused", publication_refused),
    case("pages/publication-slug-and-settings", publication_settings),
    case("pages/publication-unpublish-linked", unpublish_linked),
    case("pages/publication-check-reasons", check_reasons),
    case("pages/publication-sealed", publication_sealed),
    case("pages/publishing-domain-refused", domains_refused),
    case("pages/publishing-domain-moves", domain_moves),
    case("pages/suggestion-decisions", suggestion_decisions),
    case(
        "pages/suggestion-decisions-sealed",
        suggestion_decisions_sealed,
    ),
    case("pages/ai-comments", ai_comments),
    case("pages/batch-sealed", batch_sealed),
    case("pages/batch-plain", batch_plain),
    case("pages/canvas-links", canvas_links),
    case("pages/canvas-export-note-ids", canvas_export_note_ids),
    case("pages/canvas-link-targets", canvas_link_targets),
    case("pages/canvas-plugin-nodes", canvas_plugin_nodes),
    case("pages/canvas-refused", canvas_refused),
    case("pages/canvas-search-and-export", canvas_search_and_export),
];

/// A canvas whose cards show a note and a task, with an edge to a note no
/// card shows.
fn board(note: &str, task: &str) -> Value {
    json!({
        "nodes": [
            { "id": "a", "type": "file", "file": format!("Work/{note}.md"), "x": 0, "y": 0, "width": 240, "height": 160 },
            { "id": "b", "type": "text", "text": format!("Check [Rent](aquamarine:aquamarine/task-{task}) before the lantern fair"), "x": 300, "y": 0, "width": 240, "height": 120 },
            { "id": "g", "type": "group", "label": "Moving house", "x": -20, "y": -20, "width": 600, "height": 240 }
        ],
        "edges": [{ "id": "e", "fromNode": "a", "toNode": "b", "label": "pays for" }],
        "x_aquamarine_ink": []
    })
}

/// A canvas links the notes and records its cards show, so it is in their
/// backlinks; its edges link nothing, and nothing can be put inside it.
fn canvas_links(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let budget = ws.create("/pages", json!({ "title": "Budget" }))?;
    let elsewhere = ws.create("/pages", json!({ "title": "Elsewhere" }))?;
    let task = ws.create("/tasks", json!({ "title": "Rent" }))?;
    let body = board("Budget", &task).to_string();
    let made = ws.made(
        "POST",
        "/pages",
        json!({ "title": "Board", "kind": "canvas", "body": body }),
    )?;
    let canvas = aquamarine_contract::id_of(&made)?;
    if made["kind"] != json!("canvas") || made["body"] != json!(body) {
        return Err(format!("made {}", aquamarine_contract::excerpt(&made)));
    }
    let linked = |target: &str| {
        env.exec(
            sqlx::query(
                "SELECT 1 FROM page_links WHERE source_page_id = $1::uuid AND target_page_id = $2::uuid",
            )
            .bind(canvas.clone())
            .bind(target.to_string()),
        )
    };
    if linked(&budget)? != 1 {
        return Err("the note card made no backlink".into());
    }
    let refs: Vec<String> = env.scalar(
        sqlx::query_scalar("SELECT record_refs FROM pages WHERE id = $1::uuid")
            .bind(canvas.clone()),
    )?;
    if refs != vec![format!("aquamarine/task-{task}")] {
        return Err(format!("record refs {refs:?}"));
    }

    // Moving the note card to another note moves the backlink with it.
    let moved = board("Elsewhere", &task).to_string();
    ws.made(
        "PATCH",
        &format!("/pages/{canvas}"),
        json!({ "body": moved }),
    )?;
    if linked(&budget)? != 0 || linked(&elsewhere)? != 1 {
        return Err("the backlink did not follow the note card".into());
    }

    ws.post("/pages", json!({ "title": "Inside", "parent_id": canvas }))?
        .refused(422, "Parent cannot be a canvas")
}

/// `[[Board]]`, `[[Board.canvas]]` and a Markdown link to "Board.canvas" go
/// to the canvas, so the canvas shows them as backlinks. A plain name goes
/// to a note before a canvas of the same name; ".canvas" goes only to the
/// canvas, as does a file card showing "Board.canvas" on another canvas.
fn canvas_link_targets(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let board = ws.create("/pages", json!({ "title": "Board", "kind": "canvas" }))?;
    let target = |source: &str| -> Result<Vec<String>, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT COALESCE(array_agg(target_page_id::text), '{}') FROM page_links \
                 WHERE source_page_id = $1::uuid",
            )
            .bind(source.to_string()),
        )
    };
    for body in [
        "See [[Board]].",
        "See [[board.canvas|the board]].",
        "See [the board](Plans/Board.canvas#cards).",
    ] {
        let note = ws.create("/pages", json!({ "title": "Plan", "body": body }))?;
        if target(&note)? != vec![board.clone()] {
            return Err(format!("{body} links {:?}", target(&note)?));
        }
    }
    let other = ws.create(
        "/pages",
        json!({ "title": "Overview", "kind": "canvas", "body": json!({ "nodes": [
            { "id": "a", "type": "file", "file": "Board.canvas", "x": 0, "y": 0, "width": 240, "height": 160 }
        ] }).to_string() }),
    )?;
    if target(&other)? != vec![board.clone()] {
        return Err(format!("the file card links {:?}", target(&other)?));
    }

    let note = ws.create("/pages", json!({ "title": "Board" }))?;
    let plain = ws.create("/pages", json!({ "title": "Mine", "body": "[[Board]]" }))?;
    let suffixed = ws.create(
        "/pages",
        json!({ "title": "Mine", "body": "[[Board.canvas]]" }),
    )?;
    if target(&plain)? != vec![note] || target(&suffixed)? != vec![board] {
        return Err("a note and a canvas of one name were not told apart".into());
    }
    Ok(())
}

/// A node type an Obsidian plugin adds is kept with all its fields, and
/// edges may end at it; it still needs an id, a position and a size.
fn canvas_plugin_nodes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let body = json!({
        "nodes": [
            { "id": "a", "type": "text", "text": "Start", "x": 0, "y": 0, "width": 100, "height": 60 },
            { "id": "m", "type": "mindmap", "x": 200, "y": 0, "width": 300, "height": 200,
              "branches": [{ "label": "Ideas", "open": true }], "theme": "dark" }
        ],
        "edges": [{ "id": "e", "fromNode": "a", "toNode": "m" }]
    })
    .to_string();
    let made = ws.made(
        "POST",
        "/pages",
        json!({ "title": "Mind map", "kind": "canvas", "body": body }),
    )?;
    let id = aquamarine_contract::id_of(&made)?;
    ws.get(&format!("/pages/{id}"))?
        .same("/body", json!(body))?;
    ws.patch(
        &format!("/pages/{id}"),
        json!({ "body": json!({ "nodes": [{ "id": "m", "type": "mindmap", "x": 0, "y": 0, "width": 300 }] }).to_string() }),
    )?
    .refused(422, "Body is not a JSON Canvas: it node 1 has no whole-number height")
}

/// A canvas body that is not a JSON Canvas is refused with its first
/// problem, and an empty body is an empty canvas.
fn canvas_refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let node = |id: &str| json!({ "id": id, "type": "text", "text": "", "x": 0, "y": 0, "width": 10, "height": 10 });
    let edge = json!({ "id": "e", "fromNode": "a", "toNode": "gone" });
    let cases = [
        (
            "Notes as Markdown",
            "- a list".to_string(),
            "is not a JSON object",
        ),
        (
            "edge to a missing node",
            json!({ "nodes": [node("a")], "edges": [edge] }).to_string(),
            "edge 1 has a toNode that names no node",
        ),
    ];
    for (name, body, problem) in cases {
        ws.post(
            "/pages",
            json!({ "title": name, "kind": "canvas", "body": body }),
        )?
        .refused(422, &format!("Body is not a JSON Canvas: it {problem}"))
        .map_err(|e| format!("{name}: {e}"))?;
    }
    let empty = ws.create("/pages", json!({ "title": "Blank", "kind": "canvas" }))?;
    let too_many: Vec<Value> = (0..5_001).map(|i| node(&format!("n{i}"))).collect();
    ws.patch(
        &format!("/pages/{empty}"),
        json!({ "body": json!({ "nodes": too_many }).to_string() }),
    )?
    .refused(
        422,
        "Body is not a JSON Canvas: it has more than 5000 nodes",
    )
}

/// Search finds a canvas by its cards' text and labels, not by the JSON
/// around them, and the workspace folder export writes it as `.canvas`.
fn canvas_search_and_export(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/pages", json!({ "title": "Budget" }))?;
    let task = ws.create("/tasks", json!({ "title": "Rent" }))?;
    let body = board("Budget", &task).to_string();
    let canvas = ws.create(
        "/pages",
        json!({ "title": "Board", "kind": "canvas", "body": body }),
    )?;
    for query in ["lantern", "moving house", "pays for"] {
        let found = ws.get(&format!("/search?q={}", query.replace(' ', "%20")))?;
        let page = found.body["pages"]
            .as_array()
            .and_then(|pages| pages.iter().find(|p| p["id"] == json!(canvas)))
            .ok_or(format!("{query:?} did not find the canvas"))?;
        let snippet = page["snippet"].as_str().unwrap_or_default();
        if snippet.contains('{') || !snippet.to_lowercase().contains(query) {
            return Err(format!("{query:?} snippet {snippet:?}"));
        }
    }
    // A card links to "aquamarine:…", which comes close to the second.
    for query in ["fromNode", "x_aquamarine_ink&close=0"] {
        let found = ws.get(&format!("/search?q={query}"))?;
        if found.pluck("/pages", "id").contains(&json!(canvas)) {
            return Err(format!("{query:?} found the canvas by its JSON"));
        }
    }
    // The notes list pages through canvases with the notes.
    if ws.get("/pages?q=lantern")?.pluck("", "id") != vec![json!(canvas)] {
        return Err("GET /pages?q= did not find the canvas by its card".into());
    }
    if !ws.get("/pages?q=fromNode")?.pluck("", "id").is_empty() {
        return Err("GET /pages?q= found the canvas by its JSON".into());
    }

    let files = exported(&ws)?;
    let names: Vec<&str> = files.iter().map(|(name, _)| name.as_str()).collect();
    if names != ["Board.canvas", "Budget.md"] {
        return Err(format!("exported {names:?}"));
    }
    if files[0].1 != body {
        return Err(format!("Board.canvas holds {:?}", files[0].1));
    }
    Ok(())
}

/// The workspace folder export's files and their text, by name.
fn exported(ws: &Workspace) -> Result<Vec<(String, String)>, String> {
    let resp = ws.get("/settings/export.zip")?;
    resp.status(200)?;
    let mut archive =
        zip::ZipArchive::new(std::io::Cursor::new(&resp.bytes[..])).map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let mut text = String::new();
        std::io::Read::read_to_string(&mut entry, &mut text).map_err(|e| e.to_string())?;
        files.push((String::from_utf8_lossy(entry.name_raw()).into_owned(), text));
    }
    files.sort();
    Ok(files)
}

/// A note card keeps its note's id: the server adds it when exactly one
/// note is at the card's path, and the export points the card at the file
/// that note was written to, numbered " (2)" or not. A card without an id
/// keeps its path.
fn canvas_export_note_ids(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let first = ws.create("/pages", json!({ "title": "Budget", "body": "first" }))?;
    let second = ws.create("/pages", json!({ "title": "Budget", "body": "second" }))?;
    let work = ws.create("/pages", json!({ "title": "Work", "kind": "folder" }))?;
    let plan = ws.create("/pages", json!({ "title": "Plan", "parent_id": work }))?;
    // Written as "Q1- goals.md" and "Untitled.md".
    let goals = ws.create(
        "/pages",
        json!({ "title": " Q1: goals ", "parent_id": work }),
    )?;
    let blank = ws.create("/pages", json!({ "title": "" }))?;
    // The export numbers same-named files in id order; the card starts at
    // the path the second note is not written to.
    let wrong = if second < first {
        "Budget (2).md"
    } else {
        "Budget.md"
    };
    let card = |id: &str, file: &str, extra: Value| {
        let mut node = json!({ "id": id, "type": "file", "file": file, "x": 0, "y": 0, "width": 10, "height": 10 });
        if let (Some(node), Value::Object(extra)) = (node.as_object_mut(), extra) {
            node.extend(extra);
        }
        node
    };
    let body = json!({ "nodes": [
        card("a", wrong, json!({ "x_aquamarine_page": second })),
        card("b", "Budget.md", json!({})),
        card("c", "work/plan.md", json!({})),
        card("d", "Work/Q1- goals.md", json!({})),
        card("e", "Untitled.md", json!({})),
    ] });
    let made = ws.made(
        "POST",
        "/pages",
        json!({ "title": "Board", "kind": "canvas", "body": body.to_string() }),
    )?;
    let saved: Value = serde_json::from_str(made["body"].as_str().unwrap_or_default())
        .map_err(|e| e.to_string())?;
    let page_of = |canvas: &Value, at: usize| canvas["nodes"][at].get("x_aquamarine_page").cloned();
    if page_of(&saved, 0) != Some(json!(second))
        || page_of(&saved, 1).is_some()
        || page_of(&saved, 2) != Some(json!(plan))
        || page_of(&saved, 3) != Some(json!(goals))
        || page_of(&saved, 4) != Some(json!(blank))
    {
        return Err(format!("saved {saved}"));
    }

    let files = exported(&ws)?;
    let file_of = |text: &str| {
        files
            .iter()
            .find(|(name, body)| name.ends_with(".md") && body.trim_end().ends_with(text))
            .map(|(name, _)| name.clone())
    };
    let board = files
        .iter()
        .find(|(name, _)| name == "Board.canvas")
        .ok_or("no Board.canvas")?;
    let written: Value = serde_json::from_str(&board.1).map_err(|e| e.to_string())?;
    let file = |at: usize| written["nodes"][at]["file"].as_str().map(str::to_string);
    if file(0) != file_of("second") || file(1).as_deref() != Some("Budget.md") {
        return Err(format!(
            "exported {written} beside {:?}",
            files.iter().map(|f| &f.0).collect::<Vec<_>>()
        ));
    }
    if file(2).as_deref() != Some("Work/Plan.md") {
        return Err(format!("the plan card exported as {:?}", file(2)));
    }
    Ok(())
}

/// Sealed pages written together: a folder and the note in it are made and
/// an existing note replaced in one request. A refusal part way writes
/// none of the batch, and sending a batch again makes nothing twice.
fn batch_sealed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    keys::encrypt_pages(env, &ws)?;
    let sealed = |id: &str| -> Result<Value, String> {
        Ok(json!({ "id": id, "ciphertext": keys::blob()?, "key_version": 1 }))
    };
    let existing = Uuid::new_v4().to_string();
    ws.post("/pages", sealed(&existing)?)?.status(201)?;
    let (folder, note) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    let mut folder_item = sealed(&folder)?;
    folder_item["kind"] = json!("folder");
    let mut note_item = sealed(&note)?;
    note_item["parent_id"] = json!(folder);
    let batch = json!({ "pages": [folder_item, note_item, sealed(&existing)?] });
    let made = ws.post("/pages/batch", batch.clone())?;
    made.status(200)?;
    if made.pluck("/pages", "id") != [json!(folder), json!(note), json!(existing)] {
        return Err(format!("answered in order: {}", made.body));
    }
    made.same("/pages/0/kind", json!("folder"))?;
    made.same("/pages/1/parent_id", json!(folder))?;
    let before = ws.get("/pages")?.body.as_array().map_or(0, Vec::len);
    ws.post("/pages/batch", batch)?.status(200)?;
    let after = ws.get("/pages")?.body.as_array().map_or(0, Vec::len);
    if before != after {
        return Err(format!("a repeat made pages: {before} then {after}"));
    }

    let first = Uuid::new_v4().to_string();
    let mut orphan = sealed(&Uuid::new_v4().to_string())?;
    orphan["parent_id"] = json!(Uuid::new_v4().to_string());
    ws.post(
        "/pages/batch",
        json!({ "pages": [sealed(&first)?, orphan] }),
    )?
    .status(404)?;
    ws.get(&format!("/pages/{first}"))?.status(404)?;
    ws.post(
        "/pages/batch",
        json!({ "pages": [{ "id": first, "title": "Plain", "body": "text" }] }),
    )?
    .status(400)?;
    ws.post(
        "/pages/batch",
        json!({ "pages": [{ "id": first, "ciphertext": "x\u{0}", "key_version": 1 }] }),
    )?
    .status(400)
}

/// Where notes are not sealed, a batch takes plain pages with the ids the
/// device chose: a folder and a template note in it, with tags read from the
/// text. A repeat makes nothing, and a refused page rolls the batch back.
fn batch_plain(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (folder, note) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    let batch = json!({ "pages": [
        { "id": folder, "title": "Meetings", "kind": "folder" },
        { "id": note, "title": "Standup", "body": "Notes #work", "parent_id": folder, "template": true }
    ] });
    let made = ws.post("/pages/batch", batch.clone())?;
    made.status(200)?;
    if made.pluck("/pages", "id") != [json!(folder), json!(note)] {
        return Err(format!("answered in order: {}", made.body));
    }
    made.same("/pages/0/kind", json!("folder"))?;
    made.same("/pages/1/parent_id", json!(folder))?;
    made.same("/pages/1/template", json!(true))?;
    made.same("/pages/1/tags", json!(["work"]))?;
    let before = ws.get("/pages")?.body.as_array().map_or(0, Vec::len);
    ws.post("/pages/batch", batch)?.status(200)?;
    let after = ws.get("/pages")?.body.as_array().map_or(0, Vec::len);
    if before != after {
        return Err(format!("a repeat made pages: {before} then {after}"));
    }
    let first = Uuid::new_v4().to_string();
    let orphan = json!({ "id": Uuid::new_v4().to_string(), "title": "Lost", "parent_id": Uuid::new_v4().to_string() });
    ws.post(
        "/pages/batch",
        json!({ "pages": [{ "id": first, "title": "First" }, orphan] }),
    )?
    .status(404)?;
    ws.get(&format!("/pages/{first}"))?.status(404)
}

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

/// In a workspace of one a note names no editor; once there are two
/// members, it names the last one who changed its title or body, and /me
/// lists the other members by name.
fn edited_by(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/pages", json!({ "title": "Plan", "body": "Alone" }))?;
    let alone = ws.get(&format!("/pages/{id}"))?;
    if alone.at("/edited_by") != &Value::Null {
        return Err(format!(
            "a workspace of one named {}",
            alone.at("/edited_by")
        ));
    }
    ws.get("/me")?.same("/account/others", Value::Null)?;

    let (identity, lee, _, _) = env.identity("lee", Some("Lee"))?;
    let lee = lee.ok_or("no user")?;
    env.member(ws.account_id, lee, 0)?;
    let token = env.session(identity, None, None)?;
    let account = ws.account();
    let as_lee = |method: &str, path: &str, body: &Value| {
        env.call(method, path, Some(&token), Some(&account), Body::Json(body))
    };
    as_lee(
        "PATCH",
        &format!("/pages/{id}"),
        &json!({ "body": "Lee's words" }),
    )?
    .ok()?;
    ws.get(&format!("/pages/{id}"))?.same(
        "/edited_by",
        json!({ "id": lee.to_string(), "name": "Lee" }),
    )?;
    ws.get("/me")?.same(
        "/account/others",
        json!([{ "user_id": lee.to_string(), "name": "Lee" }]),
    )?;

    // A change that leaves the text alone keeps the editor.
    ws.post(&format!("/pages/{id}/favorite"), json!({}))?.ok()?;
    ws.get(&format!("/pages/{id}"))?
        .same("/edited_by/name", json!("Lee"))?;
    ws.patch(&format!("/pages/{id}"), json!({ "title": "Kim's plan" }))?
        .ok()?;
    ws.get(&format!("/pages/{id}"))?
        .same("/edited_by/name", json!("Kim"))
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

/// A rename sent with no base, an archive, or archiving the folder a note
/// is in, while another member's body save lands keeps that body.
fn changed_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let page = format!("/pages/{id}");
    meanwhile(
        env,
        "pages",
        &id,
        "UPDATE pages SET body = 'Grow beans and peas', updated_at = now() WHERE id = $1",
        || ws.patch(&page, json!({ "title": "Garden ideas" })),
    )?
    .ok()?;
    let now = ws.get(&page)?;
    now.same("/title", json!("Garden ideas"))?;
    now.same("/body", json!("Grow beans and peas"))?;

    // Archived while another member's save lands: the trash keeps that save.
    meanwhile(
        env,
        "pages",
        &id,
        "UPDATE pages SET body = 'Grow beans, peas and kale', updated_at = now() WHERE id = $1",
        || ws.post(&format!("{page}/archive"), json!({})),
    )?
    .ok()?;
    let now = ws.get(&page)?;
    now.same("/body", json!("Grow beans, peas and kale"))?;
    if now.at("/archived_at").is_null() {
        return Err("the page was not archived".into());
    }

    // A folder archived while another member saves a note in it: the note
    // moves up and keeps that save.
    let folder = ws.create("/pages", json!({ "title": "Garden", "kind": "folder" }))?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Beds", "body": "Dig", "parent_id": folder }),
    )?;
    meanwhile(
        env,
        "pages",
        &note,
        "UPDATE pages SET body = 'Dig and mulch', updated_at = now() WHERE id = $1",
        || ws.post(&format!("/pages/{folder}/archive"), json!({})),
    )?
    .ok()?;
    let now = ws.get(&format!("/pages/{note}"))?;
    now.same("/body", json!("Dig and mulch"))?;
    now.same("/parent_id", Value::Null)
}

/// Saves in quick succession keep one version, the text before the first,
/// unless a save asks to keep the text it replaces with `keep_version`;
/// encrypting the pages drops the plain versions; a sealed page's version
/// is answered as the ciphertext it replaced.
fn versions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let page = format!("/pages/{id}");
    ws.patch(&page, json!({ "body": "Beans" }))?.status(200)?;
    ws.patch(&page, json!({ "body": "Beans and peas" }))?
        .status(200)?;
    let list = ws.get(&format!("{page}/versions"))?;
    list.status(200)?;
    let ids = list.pluck("", "id");
    if ids.len() != 1 {
        return Err(format!("one version kept: {}", list.body));
    }
    let first = ids[0].as_str().unwrap_or_default();
    let version = ws.get(&format!("{page}/versions/{first}"))?;
    version.same("/title", json!("Ideas"))?;
    version.same("/body", json!("Grow beans"))?;
    ws.get(&format!("{page}/versions/{}", Uuid::new_v4()))?
        .status(404)?;

    ws.patch(&page, json!({ "body": "Grow beans", "keep_version": true }))?
        .status(200)?;
    let list = ws.get(&format!("{page}/versions"))?;
    list.status(200)?;
    let newest = list
        .at("/0/id")
        .as_str()
        .ok_or_else(|| format!("no versions: {}", list.body))?
        .to_string();
    ws.get(&format!("{page}/versions/{newest}"))?
        .same("/body", json!("Beans and peas"))?;

    keys::encrypt_pages(env, &ws)?;
    ws.get(&format!("{page}/versions"))?.same("", json!([]))?;
    let note = Uuid::new_v4().to_string();
    let before = keys::blob()?;
    let made = json!({ "id": note, "ciphertext": before, "key_version": 1 });
    ws.post("/pages", made)?.status(201)?;
    let after = json!({ "ciphertext": keys::blob()?, "key_version": 1 });
    ws.patch(&format!("/pages/{note}"), after)?.status(200)?;
    let list = ws.get(&format!("/pages/{note}/versions"))?;
    let sealed = list.at("/0/id").as_str().unwrap_or_default().to_string();
    let version = ws.get(&format!("/pages/{note}/versions/{sealed}"))?;
    version.same("/ciphertext", json!(before))?;
    version.same("/key_version", json!(1))?;
    version.same("/body", Value::Null)
}

/// A named version is the text the page holds now. It stays while the page's
/// 50 unnamed versions are replaced, until its name is removed; a page has
/// up to 20.
fn named_versions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let page = format!("/pages/{id}");
    let versions = format!("{page}/versions");
    ws.post(&versions, json!({ "name": " " }))?
        .refused(422, "Name can't be blank")?;
    ws.post(&versions, json!({ "name": "a".repeat(101) }))?
        .status(422)?;
    let made = ws.post(&versions, json!({ "name": " First draft " }))?;
    made.status(201)?;
    made.same("/name", json!("First draft"))?;
    let draft = made.at("/id").as_str().unwrap_or_default().to_string();
    // The text a save replaces is already kept under the name.
    let read = ws.get(&page)?.at("/updated_at").clone();
    let saved = ws.patch(&page, json!({ "body": "Beans" }))?;
    saved.status(200)?;
    ws.get(&versions)?.same("", json!([made.body]))?;

    // Only the text the device showed is named.
    let stale = json!({ "name": "Stale", "base_updated_at": read });
    let refused = ws.post(&versions, stale)?;
    refused.status(409)?;
    refused.same("/page/body", json!("Beans"))?;
    let base = saved.at("/updated_at").clone();
    let seen = ws.post(
        &versions,
        json!({ "name": "Seen", "base_updated_at": base }),
    )?;
    seen.status(201)?;
    let seen = seen.at("/id").as_str().unwrap_or_default().to_string();
    env.exec(sqlx::query("DELETE FROM page_versions WHERE id = $1::uuid").bind(seen))?;

    env.exec(
        sqlx::query(
            "INSERT INTO page_versions (account_id, page_id, body, saved_at, created_at) \
             SELECT $1, $2::uuid, 'Older', now() - n * interval '1 day', now() - n * interval '1 day' \
             FROM generate_series(1, 55) n",
        )
        .bind(ws.account_id)
        .bind(id.clone()),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE page_versions SET created_at = now() - interval '1 year' WHERE id = $1::uuid",
        )
        .bind(draft.clone()),
    )?;
    ws.patch(&page, json!({ "body": "Peas" }))?.status(200)?;
    let list = ws.get(&versions)?;
    let ids = list.pluck("", "id");
    if ids.len() != 51 || ids.last() != Some(&json!(draft)) {
        return Err(format!(
            "50 unnamed versions and the named one: {}",
            ids.len()
        ));
    }
    ws.get(&format!("{versions}/{draft}"))?
        .same("/body", json!("Grow beans"))?;

    env.exec(
        sqlx::query(
            "UPDATE page_versions SET name = 'Kept', named_at = now() WHERE id IN \
             (SELECT id FROM page_versions WHERE page_id = $1::uuid AND named_at IS NULL \
             ORDER BY created_at LIMIT 19)",
        )
        .bind(id.clone()),
    )?;
    let full = "This note has 20 named versions. Remove a name to save another.";
    ws.post(&versions, json!({ "name": "Final" }))?
        .refused(422, full)?;
    let newest = format!("{versions}/{}", ids[0].as_str().unwrap_or_default());
    ws.patch(&newest, json!({ "name": "Final" }))?
        .refused(422, full)?;
    let draft = format!("{versions}/{draft}");
    ws.patch(&draft, json!({ "name": "Outline" }))?
        .same("/name", json!("Outline"))?;
    ws.patch(&draft, json!({ "name": "" }))?
        .same("/name", Value::Null)?;
    ws.patch(&newest, json!({ "name": "Final" }))?
        .same("/name", json!("Final"))
}

/// The version a save puts back stays, also as the oldest of the 50 and in a
/// page whose text the server can't compare; the next oldest one makes room.
fn restored_version(env: &Env) -> Outcome {
    let (plain, sealed) = (env.workspace()?, env.workspace()?);
    keys::encrypt_pages(env, &sealed)?;
    let note = Uuid::new_v4().to_string();
    let made = json!({ "id": note, "ciphertext": keys::blob()?, "key_version": 1 });
    sealed.post("/pages", made)?.status(201)?;
    let text = json!({ "ciphertext": keys::blob()?, "key_version": 1 });
    for (ws, id, mut save) in [
        (&plain, ideas(&plain)?, json!({ "body": "Older" })),
        (&sealed, note, text),
    ] {
        env.exec(
            sqlx::query(
                "INSERT INTO page_versions (account_id, page_id, body, saved_at, created_at) \
                 SELECT $1, $2::uuid, 'Older', now() - n * interval '1 day', now() - n * interval '1 day' \
                 FROM generate_series(1, 50) n",
            )
            .bind(ws.account_id)
            .bind(id.clone()),
        )?;
        let page = format!("/pages/{id}");
        let list = || {
            ws.get(&format!("{page}/versions"))
                .map(|l| l.pluck("", "id"))
        };
        let before = list()?;
        save["keep_version"] = json!(true);
        save["restored_version"] = before[49].clone();
        ws.patch(&page, save)?.status(200)?;
        let after = list()?;
        if after.len() != 50 || after[49] != before[49] || after.contains(&before[48]) {
            return Err(format!("the 50 kept with the restored one: {after:?}"));
        }
    }
    Ok(())
}

/// A token that sends `keep_version` with every save keeps one version in 10
/// minutes, so it can't push the others out. It still gets the first one it
/// asks for, and one for the text that another writer left.
fn keep_version_limit(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let page = format!("/pages/{id}");
    let (one, two) = (ws.scoped(&["write:notes"])?, ws.scoped(&["write:notes"])?);
    let save = |token: &str, body: &str, keep: bool| -> Result<usize, String> {
        let sent = json!({ "body": body, "keep_version": keep });
        env.call(
            "PATCH",
            &page,
            Some(token),
            Some(&ws.account()),
            Body::Json(&sent),
        )?
        .status(200)?;
        Ok(ws.get(&format!("{page}/versions"))?.pluck("", "id").len())
    };
    for (step, token, body, keep, kept) in [
        ("a first save", &one, "Beans", false, 1),
        ("the first one asked for", &one, "Peas", true, 2),
        ("asked for again", &one, "Kale", true, 2),
        ("another token", &two, "Leeks", true, 3),
        ("over the other token's text", &one, "Beets", true, 4),
        ("asked for again after that", &one, "Chard", true, 4),
        ("the app", &ws.token, "Corn", true, 5),
        ("the app again", &ws.token, "Dill", true, 6),
    ] {
        let now = save(token, body, keep)?;
        if now != kept {
            return Err(format!("{step}: {now} versions, not {kept}"));
        }
    }
    Ok(())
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
    let note = ws.create(
        "/pages",
        json!({ "title": "Syntax", "body": "Write `{{title}}` and `{{date}}`" }),
    )?;
    let copy = ws.post(&format!("/pages/{note}/duplicate"), json!({}))?;
    copy.same("/body", json!("Write `{{title}}` and `{{date}}`"))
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
    let note = ws.create(
        "/pages",
        json!({ "title": "Daily notes", "body": "How I keep my days" }),
    )?;
    let resp = ws.get("/pages/daily")?;
    env.expect_free(&resp, "pages_daily", &[])?;
    resp.same("/title", json!(today().to_string()))?;
    resp.same("/created", json!(true))?;
    if resp.at("/parent_id") == &json!(note) {
        return Err("the daily note was filed under a note titled \"Daily notes\"".into());
    }
    let again = ws.get("/pages/daily")?;
    again.status(200)?;
    again.same("/id", resp.at("/id").clone())?;
    again.same("/created", json!(false))
}

/// A note titled with a day has that day as its date, whoever made it, and
/// keeps it when its text changes. A date in the frontmatter comes first.
/// Encrypting the notes takes away the date that would show the title.
fn daily_date(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let today = json!(today().to_string());
    let opened = ws.get("/pages/daily")?;
    opened.same("/date", today.clone())?;
    let daily = format!("/pages/{}", opened.at("/id").as_str().unwrap_or_default());
    ws.put(&daily, json!({ "body": "Rain" }))?
        .same("/date", today)?;

    let id = ws.create("/pages", json!({ "title": "2026-11-20", "body": "Sun" }))?;
    let note = format!("/pages/{id}");
    ws.get(&note)?.same("/date", json!("2026-11-20"))?;
    ws.put(&note, json!({ "title": "Trip" }))?
        .same("/date", Value::Null)?;
    ws.put(
        &note,
        json!({ "title": "2026-11-21", "body": "---\ndate: 2026-11-19\n---\nSun" }),
    )?
    .same("/date", json!("2026-11-19"))?;
    for title in ["2026-02-31", "2026-1-5", "2026-11-20 walk"] {
        let id = ws.create("/pages", json!({ "title": title }))?;
        ws.get(&format!("/pages/{id}"))?
            .same("/date", Value::Null)?;
    }

    keys::encrypt_pages(env, &ws)?;
    ws.get(&daily)?.same("/date", Value::Null)?;
    ws.get(&note)?.same("/date", json!("2026-11-19"))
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

/// The list leaves bodies out but still tells whether a published note
/// changed since it went out.
fn index_publication_stale(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create(
        "/pages",
        json!({ "title": "Garden", "body": "Beans and peas" }),
    )?;
    ws.put(
        &format!("/pages/{id}/publication"),
        json!({ "confirm": true }),
    )?
    .ok()?;
    let listed = |ws: &Workspace| -> Result<Value, String> {
        let all = ws.get("/pages")?;
        all.at("")
            .as_array()
            .and_then(|pages| pages.iter().find(|p| p["id"] == json!(id)))
            .cloned()
            .ok_or_else(|| "the published note is not listed".to_string())
    };
    for (change, body, stale) in [
        ("a favourite", None, false),
        ("the same body sent again", Some("Beans and peas"), false),
        ("a new body", Some("Beans, peas and leeks"), true),
    ] {
        match body {
            Some(body) => ws
                .patch(&format!("/pages/{id}"), json!({ "body": body }))?
                .ok()?,
            None => ws.post(&format!("/pages/{id}/favorite"), json!({}))?.ok()?,
        }
        let page = listed(&ws)?;
        if page.get("body").is_some() {
            return Err("the list carries a body".into());
        }
        if page["publication"]["stale"] != json!(stale) {
            return Err(format!(
                "after {change}, the listed publication is {}",
                page["publication"]
            ));
        }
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
             FROM generate_series(1, 1003) n",
        )
        .bind(ws.account_id),
    )?;
    let first = ws.get("/pages")?;
    first.status(200)?;
    let kinds = first.pluck("", "kind");
    let notes = kinds.iter().filter(|k| *k == &json!("page")).count();
    if notes != 1000 || kinds.len() != 1001 {
        return Err(format!(
            "the first page listed {notes} of {} notes",
            kinds.len()
        ));
    }
    let rest = ws.get("/pages?offset=1000")?;
    let titles = rest.pluck("", "title");
    if titles != vec![json!("Note 1001"), json!("Note 1002"), json!("Note 1003")] {
        return Err(format!("offset=1000 listed {titles:?}"));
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
    restored.same("/archived_at", Value::Null)?;
    // Only an archived page can be deleted for good; a task linked to it
    // stays and loses the link.
    let task = ws.create("/tasks", json!({ "title": "Sort ideas", "page_id": id }))?;
    ws.delete(&format!("/pages/{id}"))?
        .refused(422, "Archive the page first")?;
    ws.post(&format!("/pages/{id}/archive"), json!({}))?.ok()?;
    ws.delete(&format!("/pages/{id}"))?.status(204)?;
    ws.get(&format!("/pages/{id}"))?.status(404)?;
    ws.get(&format!("/tasks/{task}"))?
        .same("/page_id", Value::Null)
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
    let offline = ws.post(&format!("/pages/{id}/restore"), json!({ "publish": false }))?;
    offline.status(200)?;
    offline.same("/archived_at", Value::Null)?;
    offline.same("/publication/live", json!(false))?;
    // Left offline so, a plain restore doesn't publish it, now or later.
    let restore = |sent: Value| ws.post(&format!("/pages/{id}/restore"), sent);
    restore(json!({}))?.same("/publication/live", json!(false))?;
    let archive = || {
        ws.post(
            &format!("/pages/{id}/archive"),
            json!({ "confirm_takedown": true }),
        )
    };
    archive()?.status(200)?;
    restore(json!({}))?.same("/publication/live", json!(false))?;
    let restored = restore(json!({ "publish": true }))?;
    restored.status(200)?;
    restored.same("/publication/live", json!(true))?;
    restored.same("/publication/stale", json!(false))?;
    archive()?.same("/publication/live", json!(false))?;
    restore(json!({}))?.same("/publication/live", json!(true))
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

fn unpublish(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = publish_ideas(&ws)?;
    let path = format!("/pages/{id}/publication");
    let resp = ws.delete_with(&path, json!({ "confirm_takedown": true }))?;
    env.expect(&resp, "publication_unpublish")?;
    resp.same("/live", json!(false))?;
    let kept: String = env.scalar(
        sqlx::query_scalar(
            "SELECT title || body || link_targets::text || cardinality(linked_page_ids) \
             FROM publications WHERE page_id = $1",
        )
        .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?),
    )?;
    if kept != "{}0" {
        return Err(format!("the unpublished snapshot is still stored: {kept}"));
    }
    Ok(())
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
    ws.get("/publishing_domains")?.same("", json!([]))?;
    // A bare domain cannot hold a CNAME. The contract server sets no
    // public address, so it gets the ALIAS row.
    let bare = format!("aq-{}.org", &Uuid::new_v4().simple().to_string()[..10]);
    let created = ws.post("/publishing_domains", json!({ "host": bare }))?;
    created.same("/records/0/type", json!("ALIAS"))?;
    created.same("/records/0/name", json!(bare))?;
    created.same("/records/1/type", json!("TXT"))
}

/// Looks up a TXT record under example.org, which has none.
fn domain_check(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/publishing_domains", json!({ "host": host() }))?;
    let resp = ws.post(&format!("/publishing_domains/{id}/check"), json!({}))?;
    env.expect(&resp, "publishing_domains_check")?;
    resp.same("/status", json!("pending"))
}

fn suffix() -> String {
    Uuid::new_v4().simple().to_string()[..10].to_string()
}

fn page_changes(ws: &Workspace, page: &str) -> Result<u64, String> {
    ws.env.exec(
        sqlx::query(
            "SELECT 1 FROM changes WHERE account_id = $1 AND record_type = 'Page' \
             AND record_id = $2::uuid",
        )
        .bind(ws.account_id)
        .bind(page.to_string()),
    )
}

/// What cannot be published, and who cannot publish.
fn publication_refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ideas(&ws)?;
    let path = format!("/pages/{id}/publication");
    ws.get(&format!("/pages/{}/publication", Uuid::new_v4()))?
        .refused(404, "not found")?;
    ws.get(&path)?.refused(404, "not found")?;
    ws.patch(&path, json!({ "display": { "badge": false } }))?
        .refused(404, "not found")?;
    ws.delete(&path)?.refused(404, "not found")?;

    let folder = ws.create("/pages", json!({ "title": "Journal", "kind": "folder" }))?;
    ws.put(
        &format!("/pages/{folder}/publication"),
        json!({ "confirm": true }),
    )?
    .refused(422, "Only pages can be published.")?;
    let archived = ws.create("/pages", json!({ "title": "Old", "body": "Gone" }))?;
    ws.made("POST", &format!("/pages/{archived}/archive"), json!({}))?;
    ws.put(
        &format!("/pages/{archived}/publication"),
        json!({ "confirm": true }),
    )?
    .refused(422, "Restore the page from the trash before publishing it.")?;
    let copy = ws.create("/pages", json!({ "title": "Ideas (conflict copy)" }))?;
    ws.put(
        &format!("/pages/{copy}/publication"),
        json!({ "confirm": true }),
    )?
    .refused(422, "A conflict copy cannot be published.")?;

    ws.put(&path, json!({ "confirm": true, "password": "abc" }))?
        .refused(422, "Password is too short (minimum is 4 characters)")?;
    ws.put(&path, json!({ "confirm": true, "slug": "API" }))?
        .refused(422, "Slug is reserved")?;
    ws.put(
        &path,
        json!({ "confirm": true, "expires_at": "2020-01-01" }),
    )?
    .refused(422, "Expires at must be in the future")?;
    ws.put(
        &path,
        json!({ "confirm": true, "domain_id": Uuid::new_v4().to_string() }),
    )?
    .refused(404, "not found")?;
    // A refused publish leaves nothing behind.
    ws.get(&path)?.refused(404, "not found")?;

    let reader = ws.scoped(&["read:notes"])?;
    env.call(
        "PUT",
        &path,
        Some(&reader),
        Some(&ws.account()),
        Body::Json(&json!({ "confirm": true })),
    )?
    .refused(403, "scope publish:notes required")?;
    env.call("GET", &path, Some(&reader), Some(&ws.account()), Body::None)?
        .refused(404, "not found")?;

    let other = env.workspace()?;
    other
        .put(&path, json!({ "confirm": true }))?
        .refused(404, "not found")
}

/// A custom slug, the display and access settings, and their refusals.
fn publication_settings(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let a = ideas(&ws)?;
    let b = ws.create("/pages", json!({ "title": "Beans", "body": "Sprouts" }))?;
    let path = format!("/pages/{a}/publication");
    let slug = format!("garden-{}", suffix());
    let published = ws.put(
        &path,
        json!({ "confirm": true, "slug": format!("  {}  ", slug.to_uppercase()),
                "display": { "badge": "0", "outline": [1], "colour": true } }),
    )?;
    env.expect(&published, "publication_publish")?;
    published.same("/slug", json!(slug))?;
    published.same("/path", json!(format!("/p/{slug}")))?;
    published.same("/display/badge", json!(false))?;
    published.same("/display/outline", json!(true))?;
    published.same("/display/colour", Value::Null)?;
    published.same("/author_name", json!("Kim"))?;
    published.same("/password", json!(false))?;
    published.same("/stale", json!(false))?;

    let other = format!("/pages/{b}/publication");
    ws.put(&other, json!({ "confirm": true, "slug": slug }))?
        .refused(422, "Slug is already taken")?;
    let renamed = format!("beans-{}", suffix());
    let moved = ws.patch(&path, json!({ "slug": renamed }))?;
    env.expect(&moved, "publication_update")?;
    moved.same("/path", json!(format!("/p/{renamed}")))?;
    // The old slug stays with the page it named.
    ws.put(&other, json!({ "confirm": true, "slug": slug }))?
        .refused(422, "Slug is already taken")?;

    ws.patch(&path, json!({ "slug": "ab" }))?
        .refused(422, "Slug is too short (minimum is 3 characters)")?;
    ws.patch(&path, json!({ "slug": "a_b" }))?
        .refused(422, "Slug is invalid")?;
    ws.patch(&path, json!({ "password": "x".repeat(73) }))?
        .refused(422, "Password is too long (maximum is 72 characters)")?;
    ws.patch(&path, json!({ "expires_at": "2020-01-01T00:00:00Z" }))?
        .refused(422, "Expires at must be in the future")?;
    ws.patch(&path, json!({ "domain_id": Uuid::new_v4().to_string() }))?
        .refused(404, "not found")?;

    let locked = ws.patch(&path, json!({ "password": "garden", "domain_id": "" }))?;
    locked.same("/password", json!(true))?;
    locked.same("/domain_id", Value::Null)?;
    let expires = format!("{}T12:00:00Z", today() + chrono::Days::new(10));
    let opened = ws.patch(&path, json!({ "password": "", "expires_at": expires }))?;
    opened.same("/password", json!(false))?;
    opened.same("/live", json!(true))?;
    let cleared = ws.patch(&path, json!({ "expires_at": "" }))?;
    cleared.same("/expires_at", Value::Null)?;
    cleared.same("/slug", json!(renamed))?;

    let page = ws.get(&format!("/pages/{a}"))?;
    page.same("/publication/path", json!(format!("/p/{renamed}")))?;
    page.same("/publication/live", json!(true))
}

/// Taking down a page other live pages link to needs `confirm_takedown`;
/// republishing keeps the slug.
fn unpublish_linked(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = publish_ideas(&ws)?;
    let path = format!("/pages/{id}/publication");
    let slug = ws.get(&path)?.at("/slug").clone();
    let diary = ws.create(
        "/pages",
        json!({ "title": "Diary", "body": "Met [[Ideas]]" }),
    )?;
    // Every link leads to a live page, so nothing needs confirming.
    ws.put(&format!("/pages/{diary}/publication"), json!({}))?
        .status(200)?;

    let refused = ws.delete(&path)?;
    refused.refused(409, "This takes a published page offline.")?;
    refused.same("/publications/0/title", json!("Ideas"))?;
    refused.same("/linked_from/0/title", json!("Diary"))?;
    refused.same(
        "/linked_from/0/path",
        json!(
            ws.get(&format!("/pages/{diary}/publication"))?
                .at("/path")
                .clone()
        ),
    )?;
    let down = ws.delete_with(&path, json!({ "confirm_takedown": "1" }))?;
    env.expect(&down, "publication_unpublish")?;
    down.same("/live", json!(false))?;
    down.same("/takedown_reason", json!("unpublished"))?;
    let again = ws.delete(&path)?;
    again.same("/taken_down_at", down.at("/taken_down_at").clone())?;

    ws.get(&format!("/pages/{diary}/publication/check"))?.same(
        "/items",
        json!([{ "kind": "link", "title": "Ideas", "reason": "taken_down", "blocking": true }]),
    )?;
    let back = ws.put(&path, json!({ "confirm": true }))?;
    back.same("/live", json!(true))?;
    back.same("/slug", slug)?;
    back.same("/takedown_reason", Value::Null)?;
    let logged = page_changes(&ws, &id)?;
    if logged != 4 {
        return Err(format!(
            "create, publish, unpublish and republish logged {logged} page changes"
        ));
    }
    Ok(())
}

/// Every reason the check gives, in the order the links come.
fn check_reasons(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    publish_ideas(&ws)?;
    ws.create("/pages", json!({ "title": "Private" }))?;
    let archived = ws.create("/pages", json!({ "title": "Archived" }))?;
    ws.made("POST", &format!("/pages/{archived}/archive"), json!({}))?;
    let publish = |title: &str, settings: Value| -> Result<String, String> {
        let id = ws.create("/pages", json!({ "title": title, "body": "Text" }))?;
        let mut body = json!({ "confirm": true });
        body.as_object_mut()
            .expect("an object")
            .extend(settings.as_object().cloned().unwrap_or_default());
        ws.made("PUT", &format!("/pages/{id}/publication"), body)?;
        Ok(id)
    };
    publish("Locked", json!({ "password": "garden" }))?;
    let expires = format!("{}", today() + chrono::Days::new(30));
    publish("Expiring", json!({ "expires_at": expires }))?;
    let down = publish("Down", json!({}))?;
    ws.made(
        "DELETE",
        &format!("/pages/{down}/publication"),
        json!({ "confirm_takedown": true }),
    )?;
    let expired = publish("Expired", json!({}))?;
    env.exec(
        sqlx::query(
            "UPDATE publications SET expires_at = now() - interval '1 day' \
             WHERE page_id = $1::uuid",
        )
        .bind(expired),
    )?;
    let body = "---\ntags: [reading]\nmood: calm\n---\n\
                [[Ideas]] [[Private]] [[ Archived ]] [[Locked#Top]] [[Expiring]] [[Down]] \
                [[Expired]] [[Ghost]] ![[photo.png]] ![[Ghost]] [[Reading list]] [[Private]] \
                [[Private|again]] %% [[Hidden]] %%\n\n```\n[[In code]]\n```\n";
    let id = ws.create("/pages", json!({ "title": "Reading list", "body": body }))?;
    let link = |kind: &str, title: &str, reason: &str| json!({ "kind": kind, "title": title, "reason": reason, "blocking": reason != "password" });
    let items = json!([
        link("link", "Private", "private"),
        link("link", "Archived", "archived"),
        link("link", "Locked", "password"),
        link("link", "Expiring", "expires_first"),
        link("link", "Down", "taken_down"),
        link("link", "Expired", "expired"),
        link("link", "Ghost", "missing"),
        link("embed", "photo.png", "file"),
        link("embed", "Ghost", "missing"),
        link("link", "Private", "private"),
    ]);
    let path = format!("/pages/{id}/publication");
    let checked = ws.get(&format!("{path}/check"))?;
    env.expect(&checked, "publication_check")?;
    checked.same("/items", items.clone())?;
    let refused = ws.put(&path, json!({ "confirm": "false" }))?;
    env.expect(&refused, "publication_publish_conflict")?;
    refused.same("/items", items.clone())?;
    ws.get(&path)?.refused(404, "not found")?;

    let published = ws.put(
        &path,
        json!({ "confirm": true, "display": { "properties": true } }),
    )?;
    published.same("/display/properties", json!(true))?;
    let mut with_properties = items.as_array().cloned().unwrap_or_default();
    with_properties.push(json!({ "kind": "properties", "title": "tags, mood", "reason": "shown", "blocking": false }));
    ws.post(&format!("{path}/check"), json!({}))?
        .same("/items", Value::Array(with_properties))
}

/// A sealed page publishes from the title and body its app sends; the
/// check resolves links with the targets it sends.
fn publication_sealed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let ideas = ideas(&ws)?;
    let sealed = env.insert(
        sqlx::query(
            "INSERT INTO pages (account_id, title, body, kind, ciphertext, key_version, \
             created_at, updated_at) \
             VALUES ($1, '', '', 'page', 'c2VhbGVk', 1, now(), now()) RETURNING id",
        )
        .bind(ws.account_id),
    )?;
    let path = format!("/pages/{sealed}/publication");
    let unsent = ws.get(&format!("{path}/check"))?;
    unsent.refused(
        403,
        "this page is end-to-end encrypted; send the title and body to publish it",
    )?;
    unsent.same("/locked", json!(true))?;
    let sent = json!({
        "title": "Secret plans",
        "body": "See [[Ideas]] and [[Ghost]] and [[Self]]",
        "link_targets": { "IDEAS": ideas, "ghost": "nope", "self": sealed.to_string() },
    });
    ws.post(&format!("{path}/check"), sent.clone())?.same(
        "/items",
        json!([
            { "kind": "link", "title": "Ideas", "reason": "private", "blocking": true },
            { "kind": "link", "title": "Ghost", "reason": "missing", "blocking": true },
        ]),
    )?;
    let scoped = ws.scoped(&["read:notes", "publish:notes"])?;
    env.call(
        "POST",
        &format!("{path}/check"),
        Some(&scoped),
        Some(&ws.account()),
        Body::Json(&sent),
    )?
    .refused(
        403,
        "this page is end-to-end encrypted; publish it from the app",
    )?;
    ws.put(
        &path,
        json!({ "title": "Secret plans", "body": "", "confirm": true }),
    )?
    .refused(403, "this page is end-to-end encrypted")?;
    ws.put(&path, json!({ "body": "Text", "confirm": true }))?
        .refused(
            403,
            "this page is end-to-end encrypted; send the title and body to publish it",
        )?;

    let mut publish = sent.clone();
    publish["confirm"] = json!(true);
    let published = ws.put(&path, publish)?;
    published.same("/live", json!(true))?;
    published.same("/stale", json!(false))?;
    let slug = published
        .at("/slug")
        .as_str()
        .unwrap_or_default()
        .to_string();
    if !slug.starts_with("secret-plans-") {
        return Err(format!("sealed page published as {slug}"));
    }
    ws.get(&path)?.same("/stale", json!(false))?;
    // Favouriting moves updated_at but leaves the content as published.
    ws.post(&format!("/pages/{sealed}/favorite"), json!({}))?
        .same("/favorite", json!(true))?;
    ws.get(&path)?.same("/stale", json!(false))?;
    ws.patch(&path, json!({ "display": { "badge": false } }))?
        .same("/display/badge", json!(false))
}

/// Hosts that cannot be added, and other workspaces' domains.
fn domains_refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // Rails in the test environment renders its debug page for these.
    ws.post("/publishing_domains", json!({}))?.status(400)?;
    ws.post("/publishing_domains", json!({ "host": " " }))?
        .status(400)?;
    ws.post("/publishing_domains", json!({ "host": "not a domain" }))?
        .refused(422, "Host is not a domain name")?;
    ws.post("/publishing_domains", json!({ "host": "notes.localhost" }))?
        .refused(422, "Host is this app's own address")?;
    let host = host();
    let created = ws.post(
        "/publishing_domains",
        json!({ "host": format!(" {}. ", host.to_uppercase()) }),
    )?;
    created.status(201)?;
    created.same("/host", json!(host))?;
    created.same("/records/0/name", json!(host))?;
    created.same("/records/1/name", json!(format!("_aquamarine.{host}")))?;
    ws.post("/publishing_domains", json!({ "host": host }))?
        .refused(422, "Host is already added")?;

    let id = aquamarine_contract::id_of(&created.body)?;
    let reader = ws.scoped(&["read:notes"])?;
    env.call(
        "POST",
        "/publishing_domains",
        Some(&reader),
        Some(&ws.account()),
        Body::Json(&json!({ "host": "other.example.org" })),
    )?
    .refused(403, "scope publish:notes required")?;
    env.call(
        "GET",
        &format!("/publishing_domains/{id}"),
        Some(&reader),
        Some(&ws.account()),
        Body::None,
    )?
    .status(200)?;

    let other = env.workspace()?;
    other
        .get(&format!("/publishing_domains/{id}"))?
        .refused(404, "not found")?;
    other
        .post(&format!("/publishing_domains/{id}/check"), json!({}))?
        .refused(404, "not found")?;
    other
        .delete_with(
            &format!("/publishing_domains/{id}"),
            json!({ "confirm": true }),
        )?
        .refused(404, "not found")?;
    // Another workspace may add the same host while neither is verified.
    other
        .post("/publishing_domains", json!({ "host": host }))?
        .status(201)?;
    ws.get("/publishing_domains/nope")?
        .refused(404, "not found")
}

/// A page on a verified domain, and the domain's removal moving it to the
/// main address. The domain is verified in the database, since no DNS
/// record can be made for the suite.
fn domain_moves(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let host = host();
    let domain = env.insert(
        sqlx::query(
            "INSERT INTO publishing_domains (account_id, host, token, status, verified_at, \
             created_at, updated_at) \
             VALUES ($1, $2, 'aquamarine-verify=seeded', 'verified', now(), now(), now()) \
             RETURNING id",
        )
        .bind(ws.account_id)
        .bind(host.clone()),
    )?;
    let id = ideas(&ws)?;
    let path = format!("/pages/{id}/publication");
    let published = ws.put(
        &path,
        json!({ "confirm": true, "domain_id": domain.to_string() }),
    )?;
    published.same("/domain", json!(host))?;
    published.same("/domain_id", json!(domain.to_string()))?;
    let slug = published
        .at("/slug")
        .as_str()
        .unwrap_or_default()
        .to_string();
    published.same("/path", json!(format!("/{slug}")))?;

    let shown = ws.get(&format!("/publishing_domains/{domain}"))?;
    env.expect(&shown, "publishing_domains_show")?;
    shown.same(
        "/publications",
        json!([{ "title": "Ideas", "path": format!("/{slug}"), "live": true }]),
    )?;
    let checked = ws.post(&format!("/publishing_domains/{domain}/check"), json!({}))?;
    checked.same("/status", json!("verified"))?;
    checked.same("/checked_at", Value::Null)?;

    let refused = ws.delete(&format!("/publishing_domains/{domain}"))?;
    refused.refused(409, "This moves a published page to the main address.")?;
    refused.same("/publications/0/path", json!(format!("/{slug}")))?;
    refused.same("/linked_from", json!([]))?;
    let gone = ws.delete_with(
        &format!("/publishing_domains/{domain}"),
        json!({ "confirm": "true" }),
    )?;
    env.expect(&gone, "publishing_domains_destroy")?;
    gone.same("/moved/0/title", json!("Ideas"))?;
    gone.same("/moved/0/path", json!(format!("/p/{slug}")))?;
    let moved = ws.get(&path)?;
    moved.same("/domain", Value::Null)?;
    moved.same("/path", json!(format!("/p/{slug}")))?;
    moved.same("/live", json!(true))?;
    ws.get(&format!("/publishing_domains/{domain}"))?
        .refused(404, "not found")?;
    let logged = page_changes(&ws, &id)?;
    if logged != 3 {
        return Err(format!(
            "create, publish and the move logged {logged} page changes"
        ));
    }
    Ok(())
}

/// A person's decisions on a note's AI suggestions: kept per page, newest
/// first, counted per kind, and plain in a workspace whose pages are not
/// end-to-end encrypted.
fn suggestion_decisions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let page = ideas(&ws)?;
    let path = format!("/pages/{page}/suggestion_decisions");

    let dismissed = ws.post(
        &path,
        json!({ "kind": "task", "decision": "dismissed", "data": { "text": "Buy milk" } }),
    )?;
    dismissed.status(201)?;
    dismissed.same("/page_id", json!(page))?;
    dismissed.same("/data", json!({ "text": "Buy milk" }))?;
    dismissed.same("/ciphertext", Value::Null)?;
    dismissed.same("/key_version", Value::Null)?;
    let dismissed = aquamarine_contract::id_of(&dismissed.body)?;
    let chosen = Uuid::new_v4().to_string();
    let auto = ws.post(
        &path,
        json!({ "id": chosen, "kind": "task", "decision": "auto", "data": { "text": "Water beans" } }),
    )?;
    auto.status(201)?;
    auto.same("/id", json!(chosen))?;
    ws.create(
        &path,
        json!({ "kind": "task", "decision": "auto", "data": { "text": "Plant seeds" } }),
    )?;
    ws.create(
        &path,
        json!({ "kind": "link", "decision": "accepted", "data": { "title": "Garden" } }),
    )?;
    // A line's value: listed with the rest, never counted.
    ws.create(
        &path,
        json!({ "kind": "value", "decision": "confirmed",
                "data": { "key": "value:1a2b", "number": 450, "unit": "kcal" } }),
    )?;
    ws.post(
        &path,
        json!({ "kind": "chart", "decision": "accepted", "data": {} }),
    )?
    .refused(422, "Kind is not included in the list")?;
    ws.post(
        &path,
        json!({ "id": Uuid::new_v4().to_string(), "kind": "task", "decision": "accepted",
                "ciphertext": keys::blob()?, "key_version": 1 }),
    )?
    .refused(422, "Ciphertext is only for end-to-end encrypted pages")?;
    ws.get(&format!("/pages/{}/suggestion_decisions", Uuid::new_v4()))?
        .refused(404, "not found")?;

    let listed = ws.get(&path)?;
    listed.status(200)?;
    let kinds = listed.pluck("", "kind");
    if kinds
        != [
            json!("value"),
            json!("link"),
            json!("task"),
            json!("task"),
            json!("task"),
        ]
    {
        return Err(format!("listed kinds, newest first: {kinds:?}"));
    }
    listed.same("/4/id", json!(dismissed))?;

    let kept = ws.patch(&format!("{path}/{chosen}"), json!({ "decision": "kept" }))?;
    kept.status(200)?;
    kept.same("/decision", json!("kept"))?;
    kept.same("/data", json!({ "text": "Water beans" }))?;

    // A captured line whose task was undone, which the app dismisses itself.
    ws.create(
        &path,
        json!({ "kind": "task", "decision": "dismissed",
                "data": { "key": "undone|task|buy milk", "text": "buy milk" } }),
    )?;
    // Neither that nor the auto row still waiting to be kept or undone counts.
    // The streak counts what was taken since the last skip.
    // Without the times, which the offer to turn a kind off goes by.
    let counts = || -> Result<Value, String> {
        let mut counts = ws.get("/suggestion_decisions/counts")?.body;
        for count in counts
            .as_object_mut()
            .into_iter()
            .flat_map(|c| c.values_mut())
        {
            let count = count.as_object_mut().ok_or("a count is no object")?;
            let times = count.remove("dismissed_at");
            let times = times.as_ref().and_then(Value::as_array).map(Vec::len);
            if count.remove("accepted_at").is_none() || times.is_none() {
                return Err(format!("a count has no times: {count:?}"));
            }
        }
        Ok(counts)
    };
    let first = ws.get("/suggestion_decisions/counts")?;
    first.status(200)?;
    let dismissed_at = first.at("/task/dismissed_at").as_array().map(Vec::len);
    if dismissed_at != Some(1) || first.at("/link/dismissed_at") != &json!([]) {
        return Err(format!("the times of the dismissals: {}", first.body));
    }
    if counts()?
        != json!({ "task": { "accepted": 1, "skipped": 1, "streak": 1, "last": [false, true] },
                   "link": { "accepted": 1, "skipped": 0, "streak": 1, "last": [true] } })
    {
        return Err(format!("counts: {}", counts()?));
    }
    let expect = |expected: Value| match counts()?["task"] == expected {
        true => Ok(()),
        false => Err(format!("counts: {}, not {expected}", counts()?["task"])),
    };

    ws.delete(&format!("{path}/{dismissed}"))?.status(204)?;
    let ids = ws.get(&path)?.pluck("", "id");
    if ids.contains(&json!(dismissed)) || ids.len() != 5 {
        return Err(format!("after the delete the page lists {ids:?}"));
    }
    expect(json!({ "accepted": 1, "skipped": 0, "streak": 1, "last": [true] }))?;

    // An Undo ends the streak; the next accept starts a new one.
    ws.patch(&format!("{path}/{chosen}"), json!({ "decision": "undone" }))?
        .status(200)?;
    ws.create(
        &path,
        json!({ "kind": "task", "decision": "accepted", "data": { "text": "Sow peas" } }),
    )?;
    expect(json!({ "accepted": 1, "skipped": 1, "streak": 1, "last": [false, true] }))?;

    // Only the last 30 of a kind count, but the streak goes on past them.
    for n in 0..30 {
        ws.create(
            &path,
            json!({ "kind": "task", "decision": "accepted", "data": { "text": format!("Bed {n}") } }),
        )?;
    }
    expect(json!({ "accepted": 30, "skipped": 0, "streak": 31, "last": vec![true; 30] }))?;

    // People dismissed on any page, for hiding them in every note.
    let other = ws.create("/pages", json!({ "title": "Band", "body": "" }))?;
    let mut people = Vec::new();
    for (page, decision, name) in [
        (&page, "dismissed", "Mereba"),
        (&page, "accepted", "Ada"),
        (&other, "dismissed", "Greg"),
    ] {
        people.push(ws.create(
            &format!("/pages/{page}/suggestion_decisions"),
            json!({ "kind": "person", "decision": decision, "data": { "text": name } }),
        )?);
    }
    let listed = ws.get("/suggestion_decisions/people")?;
    listed.status(200)?;
    let ids = listed.pluck("", "id");
    if ids != [json!(people[2]), json!(people[0])] {
        return Err(format!("dismissed people, newest first: {ids:?}"));
    }
    listed.same("/0/page_id", json!(other))?;
    listed.same("/0/data", json!({ "text": "Greg" }))
}

/// Turning on pages encryption seals the plain decisions and note answers
/// with the pages, and refuses the move unless the device sent every one;
/// after that only sealed ones are taken.
fn suggestion_decisions_sealed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let page = ideas(&ws)?;
    let path = format!("/pages/{page}/suggestion_decisions");
    let decision = ws.create(
        &path,
        json!({ "kind": "task", "decision": "dismissed", "data": { "text": "Buy milk" } }),
    )?;
    let comment = ws.create(
        &format!("/pages/{page}/ai_comments"),
        json!({ "data": { "quote": "beans", "question": "When to plant?" } }),
    )?;
    let attached = ws.get("/extensions/aquamarine/encryption/pages/attached")?;
    let ids = attached.pluck("", "id");
    if ids.len() != 2 || !ids.contains(&json!(decision)) || !ids.contains(&json!(comment)) {
        return Err(format!("attached rows read for the move: {ids:?}"));
    }
    // In the shape a device seals them, so they open as they were.
    let wrapped = attached.pluck("", "data");
    if !wrapped
        .iter()
        .any(|d| d["data"] == json!({ "text": "Buy milk" }))
    {
        return Err(format!("attached decision as read: {wrapped:?}"));
    }
    keys::encrypt_pages(env, &ws)?;

    for path in [path.clone(), format!("/pages/{page}/ai_comments")] {
        let left = ws.get(&path)?;
        left.same("/0/data", Value::Null)?;
        left.same("/0/key_version", json!(1))?;
    }
    ws.post(
        &path,
        json!({ "kind": "task", "decision": "dismissed", "data": { "text": "Buy milk" } }),
    )?
    .refused(
        422,
        "Data must be sent as a ciphertext while pages are end-to-end encrypted",
    )?;
    ws.post(&path, json!({ "kind": "task", "decision": "dismissed" }))?
        .refused(
            422,
            "Ciphertext is required while pages are end-to-end encrypted",
        )?;

    let id = Uuid::new_v4().to_string();
    let ciphertext = keys::blob()?;
    let made = ws.post(
        &path,
        json!({ "id": id, "kind": "person", "decision": "dismissed",
                "ciphertext": ciphertext, "key_version": 1 }),
    )?;
    made.status(201)?;
    made.same("/data", Value::Null)?;
    for path in [path.as_str(), "/suggestion_decisions/people"] {
        let listed = ws.get(path)?;
        listed.same("/0/id", json!(id))?;
        listed.same("/0/ciphertext", json!(ciphertext))?;
        listed.same("/0/key_version", json!(1))?;
    }
    Ok(())
}

/// Answers kept on a note until dismissed: per page, oldest first, filled
/// in when the answer arrives, and capped rather than pruned.
fn ai_comments(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let page = ideas(&ws)?;
    let path = format!("/pages/{page}/ai_comments");

    let first = ws.post(
        &path,
        json!({ "data": { "quote": "beans", "question": "When to plant?", "run_id": "r1" } }),
    )?;
    first.status(201)?;
    first.same("/page_id", json!(page))?;
    first.same("/ciphertext", Value::Null)?;
    let first = aquamarine_contract::id_of(&first.body)?;
    let second = ws.create(
        &path,
        json!({ "data": { "quote": "soil", "question": "Which mix?" } }),
    )?;
    ws.post(&path, json!({}))?
        .refused(422, "Data can't be blank")?;
    ws.post(&path, json!({ "data": "beans" }))?
        .refused(422, "Data must be an object")?;
    ws.post(
        &path,
        json!({ "data": { "answer": "x".repeat(70 * 1024) } }),
    )?
    .refused(422, "Data is larger than 64 KB")?;
    ws.post(
        &path,
        json!({ "id": Uuid::new_v4().to_string(), "ciphertext": keys::blob()?, "key_version": 1 }),
    )?
    .refused(422, "Ciphertext is only for end-to-end encrypted pages")?;
    ws.get(&format!("/pages/{}/ai_comments", Uuid::new_v4()))?
        .refused(404, "not found")?;

    let answered = ws.patch(
        &format!("{path}/{first}"),
        json!({ "data": { "quote": "beans", "question": "When to plant?", "answer": "After the last frost." } }),
    )?;
    answered.status(200)?;
    answered.same("/data/answer", json!("After the last frost."))?;
    let listed = ws.get(&path)?;
    if listed.pluck("", "id") != [json!(first), json!(second)] {
        return Err(format!("listed oldest first: {}", listed.body));
    }

    ws.delete(&format!("{path}/{second}"))?.status(204)?;
    ws.delete(&format!("{path}/{second}"))?
        .refused(404, "not found")?;
    env.exec(
        sqlx::query(
            "INSERT INTO page_ai_comments (account_id, user_id, page_id, data, created_at, updated_at) \
             SELECT account_id, user_id, page_id, data, created_at + n * interval '1 millisecond', now() \
             FROM page_ai_comments, generate_series(1, 99) n WHERE id = $1::uuid",
        )
        .bind(first.clone()),
    )?;
    ws.post(&path, json!({ "data": { "question": "one more" } }))?
        .refused(422, "A note keeps at most 100 answers; dismiss one first")?;
    ws.get(&path)?.same("/0/id", json!(first))
}
