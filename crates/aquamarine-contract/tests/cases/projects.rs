//! /projects.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::agents::run_change;
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("projects/index", index),
    case("projects/index-is-per-workspace", index_per_workspace),
    case("projects/create", create),
    case("projects/update", update),
    case("projects/keyword-is-unique", keyword_unique),
    case("projects/other-names", other_names),
    case("projects/archive-and-restore", archive),
    case("projects/reorder", reorder),
    case("projects/show-and-destroy", show_and_destroy),
    case("projects/needs-name-no-other-workspaces", needs_names),
];

/// A project written straight to the database, so the list can be checked
/// without the write routes.
pub(super) fn seed(
    ws: &Workspace,
    name: &str,
    position: i32,
    archived: bool,
) -> Result<Uuid, String> {
    ws.env.insert(
        sqlx::query("INSERT INTO projects (account_id, name, color, keyword, position, archived_at, created_at, updated_at) VALUES ($1, $2, 'green', $3, $4, CASE WHEN $5 THEN now() END, now(), now()) RETURNING id")
            .bind(ws.account_id)
            .bind(name.to_string())
            .bind(name.to_lowercase())
            .bind(position)
            .bind(archived),
    )
}

fn names(resp: &aquamarine_contract::Resp) -> Vec<Value> {
    resp.pluck("", "name")
}

fn index(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = seed(&ws, "Garden", 1, false)?;
    seed(&ws, "Taxes", 0, false)?;
    seed(&ws, "Old", 2, true)?;
    let resp = ws.get("/projects")?;
    env.expect(&resp, "projects_index")?;
    if names(&resp) != vec![json!("Taxes"), json!("Garden")] {
        return Err(format!("active projects: {:?}", names(&resp)));
    }
    resp.same("/1/id", json!(garden.to_string()))?;
    resp.same("/1/keyword", json!("garden"))?;
    resp.same("/1/color", json!("green"))?;
    resp.same("/1/position", json!(1))?;
    resp.same("/1/archived_at", Value::Null)?;
    let updated = resp.at("/1/updated_at").as_str().unwrap_or("");
    if !is_timestamp(updated) {
        return Err(format!(
            "updated_at {updated:?} is not an ISO 8601 time with milliseconds"
        ));
    }
    let all = ws.get("/projects?archived=1")?;
    env.expect(&all, "projects_index")?;
    if names(&all) != vec![json!("Taxes"), json!("Garden"), json!("Old")] {
        return Err(format!("all projects: {:?}", names(&all)));
    }
    Ok(())
}

/// `2026-11-12T09:11:55.045Z`, as Rails writes times in a UTC workspace.
fn is_timestamp(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() == 24
        && b[4] == b'-'
        && b[10] == b'T'
        && b[19] == b'.'
        && b[23] == b'Z'
        && text.chars().filter(char::is_ascii_digit).count() == 17
}

fn index_per_workspace(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    seed(&other, "Theirs", 0, false)?;
    ws.get("/projects")?.same("", json!([]))
}

fn create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.post(
        "/projects",
        json!({ "name": "Garden", "color": "green", "keyword": " Garden " }),
    )?;
    env.expect(&resp, "projects_create")?;
    resp.same("/name", json!("Garden"))?;
    resp.same("/keyword", json!("garden"))?;
    resp.same("/position", json!(0))?;
    ws.post("/projects", json!({ "name": "Taxes" }))?
        .same("/position", json!(1))?;
    ws.post("/projects", json!({ "name": " ", "color": "neon" }))?
        .refused(
            422,
            "Name can't be blank and Color is not included in the list",
        )
}

fn update(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/projects", json!({ "name": "Taxes" }))?;
    let resp = ws.patch(&format!("/projects/{id}"), json!({ "name": "Taxes 2026" }))?;
    env.expect(&resp, "projects_update")?;
    resp.same("/name", json!("Taxes 2026"))?;
    let notes = page(&ws, "Notes")?.to_string();
    ws.put(&format!("/projects/{id}"), json!({ "page_id": notes }))?
        .same("/page_id", json!(notes))?;
    let other = env.workspace()?;
    let their_page = page(&other, "Their notes")?.to_string();
    ws.patch(&format!("/projects/{id}"), json!({ "page_id": their_page }))?
        .refused(404, "not found")
}

/// "#keyword" in a capture names one project, so a workspace's keywords
/// differ, archived projects included; other workspaces do not count.
fn keyword_unique(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = ws.create(
        "/projects",
        json!({ "name": "Garden", "keyword": "garden" }),
    )?;
    let taken = "Keyword has already been taken";
    ws.post(
        "/projects",
        json!({ "name": "Yard", "keyword": " GARDEN " }),
    )?
    .refused(422, taken)?;
    let taxes = ws.create("/projects", json!({ "name": "Taxes" }))?;
    ws.patch(
        &format!("/projects/{taxes}"),
        json!({ "keyword": "garden" }),
    )?
    .refused(422, taken)?;
    ws.patch(
        &format!("/projects/{garden}"),
        json!({ "name": "Garden 2026", "keyword": "garden" }),
    )?
    .same("/keyword", json!("garden"))?;
    seed(&ws, "Old", 2, true)?;
    ws.post(
        "/projects",
        json!({ "name": "Old again", "keyword": "old" }),
    )?
    .refused(422, taken)?;
    let other = env.workspace()?;
    other
        .post(
            "/projects",
            json!({ "name": "Garden", "keyword": "garden" }),
        )?
        .same("/keyword", json!("garden"))
}

/// A project's other names are kept once, name it in a capture, in `about`
/// and in search, name nothing when a second project has the same one, and
/// give way to a project's own name.
fn other_names(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let kept = json!(["The Loft", "Кухня"]);
    let made = ws.post(
        "/projects",
        json!({ "name": "Home Renovation",
            "other_names": [" The  Loft", "", "the loft", "HOME renovation", "Кухня"] }),
    )?;
    env.expect(&made, "projects_create")?;
    made.same("/other_names", kept.clone())?;
    let home = made.at("/id").as_str().unwrap_or_default().to_string();
    let path = format!("/projects/{home}");
    let twenty: Vec<String> = (0..20).map(|n| format!("Name {n}")).collect();
    let mut more = twenty.clone();
    more.push("One more".into());
    ws.patch(&path, json!({ "other_names": more }))?
        .refused(422, "Other names are too many (maximum is 20)")?;
    ws.patch(&path, json!({ "other_names": ["é".repeat(81)] }))?
        .refused(422, "Other names are too long (maximum is 80 characters)")?;
    ws.patch(&path, json!({ "color": "rose" }))?
        .same("/other_names", kept)?;
    let renamed = ws.patch(&path, json!({ "name": "the loft" }))?;
    renamed.same("/other_names", json!(["Кухня"]))?;
    ws.patch(
        &path,
        json!({ "name": "Home Renovation", "other_names": ["The Loft", "Shed", "Garden"] }),
    )?
    .same("/other_names", json!(["The Loft", "Shed", "Garden"]))?;

    let garden = ws.create(
        "/projects",
        json!({ "name": "Garden", "other_names": ["shed"] }),
    )?;
    let captured = |text: &str| -> Result<Value, String> {
        let made = ws.post("/captures", json!({ "text": text }))?;
        Ok(made.at("/tasks/0/project_id").clone())
    };
    for (text, project) in [
        ("Buy tiles #the-loft", json!(home)),
        ("The loft:\n- buy paint", json!(home)),
        ("Buy nails #shed", Value::Null),
        ("Buy seeds #garden", json!(garden)),
        ("Garden:\n- buy pots", json!(garden)),
    ] {
        let found = captured(text)?;
        if found != project {
            return Err(format!("{text:?} went to {found}"));
        }
    }
    ws.get("/about?ref=the%20loft")?
        .same("/record/id", json!(home))?;
    ws.get("/about?ref=garden")?
        .same("/record/id", json!(garden))?;
    let several = ws.get("/about?ref=SHED")?;
    let mut ids = several.pluck("/candidates", "id");
    ids.sort_by_key(|id| id.to_string());
    let mut wanted = vec![json!(home), json!(garden)];
    wanted.sort_by_key(|id| id.to_string());
    if ids != wanted {
        return Err(format!("candidates: {}", several.at("")));
    }
    for (query, wanted) in [
        ("loft", json!([home])),
        ("garden", json!([garden, home])),
        ("nothing", json!([])),
    ] {
        let found = ws.get(&format!("/search?q={query}"))?;
        let asked = super::mcp::call_tool(&ws, "search", json!({ "query": query }))?;
        let answer = asked.at("/result/structuredContent/projects");
        let ids = |rows: &Value| -> Value {
            let rows = rows.as_array().into_iter().flatten();
            rows.map(|row| row["id"].clone()).collect()
        };
        if ids(found.at("/projects")) != wanted || ids(answer) != wanted {
            return Err(format!(
                "{query} found {} and {answer}",
                found.at("/projects")
            ));
        }
    }
    // Two that have the words as their own: the first in the list.
    let allotment = ws.create(
        "/projects",
        json!({ "name": "Allotment", "keyword": "garden", "other_names": ["Garden"] }),
    )?;
    for order in [[&garden, &allotment], [&allotment, &garden]] {
        ws.post("/projects/reorder", json!({ "ids": order }))?;
        let project = captured("Garden:\n- rake")?;
        if project != json!(order[0]) {
            return Err(format!("the heading went to {project}, not {}", order[0]));
        }
    }
    ws.patch(&path, json!({ "other_names": twenty }))?
        .same("/other_names", json!(twenty))?;
    ws.patch(&path, json!({ "other_names": null }))?
        .same("/other_names", json!([]))
}

fn page(ws: &Workspace, title: &str) -> Result<Uuid, String> {
    ws.env.insert(
        sqlx::query("INSERT INTO pages (account_id, title, created_at, updated_at) VALUES ($1, $2, now(), now()) RETURNING id")
            .bind(ws.account_id)
            .bind(title.to_string()),
    )
}

fn archive(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/projects", json!({ "name": "Taxes" }))?;
    let archived = ws.post(&format!("/projects/{id}/archive"), json!({}))?;
    env.expect(&archived, "projects_archive")?;
    if archived.at("/archived_at").is_null() {
        return Err("archive left archived_at empty".into());
    }
    ws.get("/projects")?.same("", json!([]))?;
    let restored = ws.post(&format!("/projects/{id}/restore"), json!({}))?;
    env.expect(&restored, "projects_restore")?;
    restored.same("/archived_at", Value::Null)
}

fn reorder(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = ws.create("/projects", json!({ "name": "Garden" }))?;
    let taxes = ws.create("/projects", json!({ "name": "Taxes" }))?;
    let resp = ws.post("/projects/reorder", json!({ "ids": [taxes, garden] }))?;
    env.expect(&resp, "projects_reorder")?;
    let list = ws.get("/projects")?;
    if names(&list) != vec![json!("Taxes"), json!("Garden")] {
        return Err(format!("order after reorder: {:?}", names(&list)));
    }
    Ok(())
}

fn show_and_destroy(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/projects", json!({ "name": "Garden", "color": "green" }))?;
    let task = ws.create("/tasks", json!({ "title": "Report", "project_id": id }))?;
    let resp = ws.get(&format!("/projects/{id}"))?;
    env.expect(&resp, "projects_show")?;
    resp.same("/name", json!("Garden"))?;
    let other = env.workspace()?;
    other
        .get(&format!("/projects/{id}"))?
        .refused(404, "not found")?;
    let cursor = ws.get("/me")?.at("/cursor").clone();
    ws.delete(&format!("/projects/{id}"))?.status(204)?;
    ws.get(&format!("/projects/{id}"))?
        .refused(404, "not found")?;
    // Its tasks stay, without a project, and other devices learn of that.
    ws.get(&format!("/tasks/{task}"))?
        .same("/project_id", Value::Null)?;
    let feed = ws.get(&format!("/changes?since={cursor}"))?;
    let logged: Vec<(Value, Value)> = feed
        .at("/changes")
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|c| c["record_id"] == json!(task))
        .map(|c| (c["action"].clone(), c["record"]["project_id"].clone()))
        .collect();
    if logged != vec![(json!("updated"), Value::Null)] {
        return Err(format!("task changes after the delete: {logged:?}"));
    }
    Ok(())
}

/// `GET /needs` names a set's project by the ids that a model wrote in its
/// arguments, so an id of another workspace's project or task answers no name.
fn needs_names(env: &Env) -> Outcome {
    let (ws, other) = (env.workspace()?, env.workspace()?);
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let workflow = json!({ "name": "Tidy", "instructions": "Work." });
    let workflow = ws.create("/workflows", workflow)?;
    let workflow = Uuid::parse_str(&workflow).map_err(|e| e.to_string())?;
    let task = |ws: &Workspace, project: &str| {
        ws.create("/tasks", json!({ "title": "Dig", "project_id": project }))
    };
    let secret = other.create("/projects", json!({ "name": "Secret" }))?;
    let theirs = task(&other, &secret)?;
    let garden = ws.create("/projects", json!({ "name": "Garden" }))?;
    let shed = ws.create("/projects", json!({ "name": "Shed" }))?;
    let own = task(&ws, &garden)?;
    let named = json!({ "id": garden, "name": "Garden" });
    for (tool, arguments, project) in [
        (
            "tasks_create",
            json!({ "title": "Rake", "project_id": garden }),
            &named,
        ),
        (
            "tasks_create",
            json!({ "title": "Rake", "parent_id": own }),
            &named,
        ),
        ("tasks_complete", json!({ "id": own }), &named),
        (
            "tasks_update",
            json!({ "id": own, "project_id": shed }),
            &Value::Null,
        ),
        (
            "tasks_create",
            json!({ "title": "Rake", "project_id": secret }),
            &Value::Null,
        ),
        (
            "tasks_create",
            json!({ "title": "Rake", "parent_id": theirs }),
            &Value::Null,
        ),
        ("tasks_complete", json!({ "id": theirs }), &Value::Null),
        ("projects_archive", json!({ "id": secret }), &Value::Null),
    ] {
        let change = run_change(&ws, workflow, json!({}), tool, arguments.clone())?;
        let needs = ws.get("/needs")?;
        needs.same("/count", json!(1))?;
        needs
            .same("/items/0/project", project.clone())
            .map_err(|e| format!("{tool} {arguments}: {e}"))?;
        ws.post(&format!("/ai/actions/{change}/reject"), json!({}))?
            .ok()?;
    }
    Ok(())
}
