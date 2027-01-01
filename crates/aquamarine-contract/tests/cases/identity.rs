//! /merges: two records that are one person, organisation, place or project.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace, excerpt};
use serde_json::{Value, json};
use uuid::Uuid;

use super::extensions::install;
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("identity/merge-undo", merge_undo),
    case("identity/projects", projects),
    case("identity/edited-then-undo", edited_then_undo),
    case("identity/one-of-two-undone", one_of_two),
    case("identity/ai-undo-after-merge", ai_undo),
    case("identity/outside-text", outside_text),
    case("identity/two-at-once", two_at_once),
    case("identity/task-joins-during-merge", task_joins),
    case("identity/edit-waits-for-merge", edit_waits),
    case("identity/chain", chain),
    case("identity/deleted", deleted),
    case("identity/delete-undone", delete_undone),
    case("identity/permissions", permissions),
    case("identity/refusals", refusals),
    case("identity/not-the-same", not_the_same),
    case("identity/lists-leave-out-hidden", lists),
    case("identity/encrypted", encrypted),
    case("identity/chosen-values", chosen),
    case("identity/links-follow", links_follow),
    case("identity/own-links-follow", own_links),
    case("identity/lists-saved-as-sent", saved_lists),
    case("identity/edit-reaches-each-link", edited_link),
    case("identity/birthdays-show-once", birthdays),
    case("identity/views-and-checks-follow", views_and_checks),
];

const PEOPLE: &str = "/extensions/people/records/people";
const ENTITIES: &str = "/extensions/entities/records/entities";
const RECORD: &str = "ExtensionRecord";

fn people(env: &Env) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    install(&ws, "people")?;
    install(&ws, "entities")?;
    Ok(ws)
}

fn person(ws: &Workspace, data: Value) -> Result<String, String> {
    ws.create(PEOPLE, json!({ "data": data }))
}

fn merge(ws: &Workspace, kind: &str, from: &str, into: &str) -> Result<Resp, String> {
    ws.post(
        "/merges",
        json!({ "record_type": kind, "from": from, "into": into }),
    )
}

/// Merges two records and answers the merge's id.
fn merged(ws: &Workspace, kind: &str, from: &str, into: &str) -> Result<String, String> {
    let made = merge(ws, kind, from, into)?;
    made.status(201)?;
    aquamarine_contract::id_of(&made.body)
}

fn undo(ws: &Workspace, id: &str) -> Result<Resp, String> {
    ws.post(&format!("/merges/{id}/undo"), json!({}))
}

fn ids(resp: &Resp) -> Vec<Value> {
    let mut ids = resp.pluck("", "id");
    ids.sort_by_key(Value::to_string);
    ids
}

fn expect(what: &str, found: Value, expected: Value) -> Outcome {
    if found == expected {
        return Ok(());
    }
    Err(format!(
        "{what}: {}, expected {}",
        excerpt(&found),
        excerpt(&expected)
    ))
}

/// The record's data and tags, without the times.
fn saved(ws: &Workspace, path: &str) -> Result<Value, String> {
    let read = ws.get(path)?;
    read.ok()?;
    Ok(json!({ "data": read.at("/data"), "tags": read.at("/tags") }))
}

/// Runs both requests at the same moment.
fn at_once<T: Send>(
    first: impl Fn() -> Result<T, String> + Sync,
    second: impl Fn() -> Result<T, String> + Sync,
) -> Result<[T; 2], String> {
    let gate = std::sync::Barrier::new(2);
    let run = |request: &(dyn Fn() -> Result<T, String> + Sync)| {
        gate.wait();
        request()
    };
    std::thread::scope(|scope| {
        let first = scope.spawn(|| run(&first));
        let second = scope.spawn(|| run(&second));
        let panicked = |_| Err("panicked".to_string());
        Ok([
            first.join().unwrap_or_else(panicked)?,
            second.join().unwrap_or_else(panicked)?,
        ])
    })
}

/// The kept person gets what it lacked, and the other stays whole and out of
/// the list. The feed and Activity tell of both. Undo gives every field back,
/// and a repeat of either changes nothing.
fn merge_undo(env: &Env) -> Outcome {
    let ws = people(env)?;
    let kept = ws.create(
        PEOPLE,
        json!({ "tags": ["work"], "data": { "name": "Ana Bell", "company": "Bell Labs",
            "contacts": [{ "type": "email", "value": "ana@example.com" }] } }),
    )?;
    let old = ws.create(
        PEOPLE,
        json!({ "tags": ["climbing", "work"], "data": { "name": "Ana B", "company": "Ruiz & Co",
            "birthday": "--04-12", "contacts": [
                { "type": "email", "value": "Ana@example.com", "label": "home" },
                { "type": "phone", "value": "555 0100" }] } }),
    )?;
    let (kept_path, old_path) = (format!("{PEOPLE}/{kept}"), format!("{PEOPLE}/{old}"));
    let before = [saved(&ws, &kept_path)?, saved(&ws, &old_path)?];
    let start = ws.get("/me")?.at("/cursor").to_string();

    let made = merge(&ws, RECORD, &old, &kept)?;
    made.status(201)?;
    made.same("/from_id", json!(old))?;
    made.same("/into_id", json!(kept))?;
    let id = aquamarine_contract::id_of(&made.body)?;
    expect(
        "the kept person",
        saved(&ws, &kept_path)?,
        json!({ "tags": ["work", "climbing"], "data": { "name": "Ana Bell",
            "company": "Bell Labs", "birthday": "--04-12", "contacts": [
                { "type": "email", "value": "ana@example.com" },
                { "type": "phone", "value": "555 0100" }] } }),
    )?;
    expect(
        "the hidden person",
        saved(&ws, &old_path)?,
        before[1].clone(),
    )?;
    expect(
        "the list",
        json!(ids(&ws.get(PEOPLE)?)),
        json!([kept.clone()]),
    )?;
    // A workflow that starts on "climbing" has seen it on the hidden person.
    let started: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM changes WHERE record_id = $1 AND action = 'updated' \
             AND added_tags IS NOT NULL",
        )
        .bind(Uuid::parse_str(&kept).map_err(|e| e.to_string())?),
    )?;
    expect("changes that add a tag", json!(started), json!(0))?;
    // At rest, what Undo needs is encrypted.
    let data: String = env.scalar(
        sqlx::query_scalar("SELECT data FROM record_merges WHERE id = $1")
            .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?),
    )?;
    if data.contains("ana@example.com") {
        return Err("the merge's data is stored in plain text".into());
    }

    let feed = ws.get(&format!("/changes?since={start}"))?;
    let of = |feed: &Resp, record: &str| {
        let entries = feed.at("/changes").as_array().cloned().unwrap_or_default();
        entries.into_iter().find(|e| e["record_id"] == record)
    };
    let hidden = of(&feed, &old).ok_or("the feed has no entry of the hidden record")?;
    expect(
        "the hidden record in the feed",
        json!([hidden["action"], hidden["record"], hidden["merged_into"]]),
        json!(["updated", null, kept]),
    )?;
    let shown = of(&feed, &kept).ok_or("the feed has no entry of the kept record")?;
    if shown["record"].is_null() || shown.get("merged_into").is_some() {
        return Err(format!("the kept record in the feed: {}", excerpt(&shown)));
    }
    let history = ws.get(&format!(
        "/activity?record_type=ExtensionRecord&record_id={old}"
    ))?;
    history.same("/receipts/0/items/0/fields", json!(["merged_into"]))?;
    history.same("/receipts/0/items/0/title", json!("Ana B"))?;
    history.same("/receipts/0/items/0/present", json!(false))?;

    let listed = ws.get("/merges")?;
    listed.same("/merges/0/id", json!(id))?;
    listed.same("/pairs", json!([]))?;
    let again = merge(&ws, RECORD, &old, &kept)?;
    again.status(200)?;
    again.same("/id", json!(id))?;

    let undone = undo(&ws, &id)?;
    undone.status(200)?;
    undone.same("/left", json!([]))?;
    expect(
        "the kept person",
        saved(&ws, &kept_path)?,
        before[0].clone(),
    )?;
    expect("the old person", saved(&ws, &old_path)?, before[1].clone())?;
    let repeat = undo(&ws, &id)?;
    repeat.status(200)?;
    repeat.same("", undone.body.clone())?;
    let listed = ws.get("/merges")?;
    listed.same("/merges", json!([]))?;
    if listed.at("/pairs").as_array().map(Vec::len) != Some(1) {
        return Err(format!("after Undo: {}", excerpt(&listed.body)));
    }
    let mut both = vec![json!(old), json!(kept)];
    both.sort_by_key(Value::to_string);
    expect("the list", json!(ids(&ws.get(PEOPLE)?)), json!(both))?;
    let feed = ws.get(&format!("/changes?since={start}"))?;
    let back = of(&feed, &old).ok_or("the feed has no entry of the record that is back")?;
    expect(
        "the record that is back",
        back["record"]["id"].clone(),
        json!(old),
    )
}

/// Tasks move with a project and come back, but only those still in the kept
/// one. A write that names the hidden project goes to the kept one, and the
/// order of projects leaves it out.
fn projects(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create("/pages", json!({ "title": "Beds" }))?;
    let old = ws.create(
        "/projects",
        json!({ "name": "Yard", "keyword": "yard", "page_id": note, "other_names": ["Plot"] }),
    )?;
    let kept = ws.create("/projects", json!({ "name": "Garden" }))?;
    let third = ws.create("/projects", json!({ "name": "Taxes" }))?;
    let task = |title: &str, project: &str| {
        ws.create("/tasks", json!({ "title": title, "project_id": project }))
    };
    let (dig, weed, sow) = (task("Dig", &old)?, task("Weed", &old)?, task("Sow", &kept)?);
    let in_project = |task: &str| -> Result<Value, String> {
        Ok(ws.get(&format!("/tasks/{task}"))?.at("/project_id").clone())
    };
    let start = ws.get("/me")?.at("/cursor").to_string();
    let id = merged(&ws, "Project", &old, &kept)?;
    let shown = ws.get(&format!("/projects/{kept}"))?;
    shown.same("/name", json!("Garden"))?;
    shown.same("/keyword", json!("yard"))?;
    shown.same("/other_names", json!(["Plot"]))?;
    shown.same("/page_id", json!(note))?;
    for task in [&dig, &weed, &sow] {
        expect("a task's project", in_project(task)?, json!(kept))?;
    }
    for path in ["/projects", "/projects?archived=1"] {
        let names = ws.get(path)?.pluck("", "name");
        expect(path, json!(names), json!(["Garden", "Taxes"]))?;
    }
    // Its keyword is still taken, so that Undo never finds two.
    ws.patch(&format!("/projects/{third}"), json!({ "keyword": "yard" }))?
        .refused(422, "Keyword has already been taken")?;
    let feed = ws.get(&format!("/changes?since={start}"))?;
    let entries = feed.at("/changes").as_array().cloned().unwrap_or_default();
    let hidden = entries.iter().find(|e| e["record_id"] == json!(old));
    expect(
        "the hidden project in the feed",
        json!(hidden.map(|e| [&e["action"], &e["record"], &e["merged_into"]])),
        json!(["updated", null, kept]),
    )?;
    let moved = entries.iter().find(|e| e["record_id"] == json!(dig));
    expect(
        "a task in the feed",
        json!(moved.map(|e| &e["record"]["project_id"])),
        json!(kept),
    )?;

    let late = task("Water", &old)?;
    expect("a late task's project", in_project(&late)?, json!(kept))?;
    ws.patch(&format!("/projects/{old}"), json!({ "name": "Plot" }))?
        .same("/merged_into", json!(kept))?;
    ws.post(&format!("/projects/{old}/archive"), json!({}))?
        .status(409)?;
    ws.post("/projects/reorder", json!({ "ids": [third, old, kept] }))?
        .status(204)?;
    expect(
        "the order",
        json!(ws.get("/projects")?.pluck("", "name")),
        json!(["Taxes", "Garden"]),
    )?;

    ws.patch(&format!("/tasks/{weed}"), json!({ "project_id": third }))?
        .ok()?;
    undo(&ws, &id)?.same("/left", json!(["tasks"]))?;
    for (task, project) in [(&dig, &old), (&weed, &third), (&sow, &kept), (&late, &kept)] {
        expect("a task's project", in_project(task)?, json!(project))?;
    }
    let shown = ws.get(&format!("/projects/{kept}"))?;
    shown.same("/keyword", Value::Null)?;
    shown.same("/other_names", json!([]))?;
    shown.same("/page_id", Value::Null)?;
    ws.get(&format!("/projects/{old}"))?
        .same("/keyword", json!("yard"))?;

    // A task that a later merge brought stays when the earlier is undone.
    let (yard, garden, shed) = (
        ws.create("/projects", json!({ "name": "Yard 2" }))?,
        ws.create("/projects", json!({ "name": "Garden 2" }))?,
        ws.create(
            "/projects",
            json!({ "name": "Shed", "other_names": ["Hut"] }),
        )?,
    );
    let rope = task("Rope", &yard)?;
    let first = merged(&ws, "Project", &yard, &garden)?;
    ws.patch(&format!("/tasks/{rope}"), json!({ "project_id": shed }))?
        .ok()?;
    let second = merged(&ws, "Project", &shed, &garden)?;
    undo(&ws, &first)?.same("/left", json!(["tasks"]))?;
    expect("the task of both", in_project(&rope)?, json!(garden))?;
    undo(&ws, &second)?.same("/left", json!([]))?;
    expect("the task of both", in_project(&rope)?, json!(shed))?;

    // A merge counts as later also when the clock was set back since the last.
    let booth = ws.create(
        "/projects",
        json!({ "name": "Booth", "other_names": ["hut"] }),
    )?;
    let first = merged(&ws, "Project", &shed, &garden)?;
    env.exec(
        sqlx::query(
            "UPDATE record_merges SET created_at = created_at + interval '1 hour' \
             WHERE id::text = $1",
        )
        .bind(first.clone()),
    )?;
    let second = merged(&ws, "Project", &booth, &garden)?;
    undo(&ws, &first)?.same("/left", json!([]))?;
    let names = || {
        Ok::<_, String>(
            ws.get(&format!("/projects/{garden}"))?
                .at("/other_names")
                .clone(),
        )
    };
    expect(
        "the names that the later merge gives",
        names()?,
        json!(["hut"]),
    )?;
    undo(&ws, &second)?.same("/left", json!([]))?;
    expect("the names after both", names()?, json!([]))?;

    // A write that names a hidden project locks it and then the kept one, and
    // Undo can hold the kept one and wait for the other.
    merged(&ws, "Project", &shed, &garden)?;
    let uuid = |id: &str| Uuid::parse_str(id).map_err(|e| e.to_string());
    let lock = "SELECT 1 FROM projects WHERE id = $1 FOR UPDATE";
    let path = format!("/tasks/{rope}");
    let body = json!({ "title": "Rope", "project_id": shed });
    ws.patch(&path, json!({ "project_id": third }))?.ok()?;
    let writes: [&(dyn Fn() -> Result<Resp, String> + Sync); 2] =
        [&|| ws.patch(&path, body.clone()), &|| {
            ws.post("/tasks", body.clone())
        }];
    for write in writes {
        let mut tx = env.begin()?;
        // The write is the one that Postgres stops.
        env.exec_in(&mut tx, sqlx::query("SET LOCAL deadlock_timeout = '20s'"))?;
        env.exec_in(&mut tx, sqlx::query(lock).bind(uuid(&garden)?))?;
        let saved = std::thread::scope(|scope| {
            let writing = scope.spawn(write);
            // Two tries in a row, as other requests can each stop one.
            for _ in 0..2 {
                env.wait_for_lock_of(&mut tx)?;
                env.exec_in(&mut tx, sqlx::query("SAVEPOINT held"))?;
                env.exec_in(&mut tx, sqlx::query(lock).bind(uuid(&shed)?))?;
                env.exec_in(&mut tx, sqlx::query("ROLLBACK TO SAVEPOINT held"))?;
            }
            env.commit(tx)?;
            writing.join().map_err(|_| "panicked".to_string())?
        })?;
        saved.ok()?;
        saved.same("/project_id", json!(garden))?;
    }
    Ok(())
}

/// Only the fields that are as the merge left them go back, and the answer
/// names the others.
fn edited_then_undo(env: &Env) -> Outcome {
    let ws = people(env)?;
    let kept = person(&ws, json!({ "name": "Ana Bell" }))?;
    let old = ws.create(
        PEOPLE,
        json!({ "tags": ["climbing"], "data": { "name": "Ana B", "job": "Baker",
            "food": "No nuts", "contacts": [{ "type": "phone", "value": "555 0100" }] } }),
    )?;
    let id = merged(&ws, RECORD, &old, &kept)?;
    let path = format!("{PEOPLE}/{kept}");
    let contacts =
        json!([{ "type": "phone", "value": "555 0100" }, { "type": "phone", "value": "555 0199" }]);
    ws.patch(
        &path,
        json!({ "tags": ["climbing", "family"],
            "data": { "contacts": contacts, "notes": "Met in May", "job": null } }),
    )?
    .ok()?;
    let undone = undo(&ws, &id)?;
    undone.status(200)?;
    undone.same("/left", json!(["contacts", "job", "tags"]))?;
    expect(
        "the kept person",
        saved(&ws, &path)?,
        json!({ "tags": ["climbing", "family"], "data": { "name": "Ana Bell",
            "contacts": contacts, "notes": "Met in May" } }),
    )?;

    // A new name for a tag is no edit of the records that have it.
    let person = |name: &str, tag: &str| {
        ws.create(PEOPLE, json!({ "tags": [tag], "data": { "name": name } }))
    };
    let (kept, old) = (person("Lee Park", "work")?, person("Lee P", "chess")?);
    let id = merged(&ws, RECORD, &old, &kept)?;
    let tags = ws.get("/settings/tags")?;
    let all = tags.at("").as_array().cloned().unwrap_or_default();
    let work = all.iter().find(|tag| tag["name"] == "work");
    let work = aquamarine_contract::id_of(work.ok_or("no tag named work")?)?;
    ws.patch(&format!("/settings/tags/{work}"), json!({ "name": "job" }))?
        .ok()?;
    undo(&ws, &id)?.same("/left", json!([]))?;
    expect(
        "the kept person's tags",
        saved(&ws, &format!("{PEOPLE}/{kept}"))?["tags"].clone(),
        json!(["job"]),
    )
}

/// Undo of one of two merges into a record leaves what the other also gives,
/// whichever of them is undone first, and what the member edited since.
fn one_of_two(env: &Env) -> Outcome {
    let ws = people(env)?;
    let shown = |id: &str| -> Result<Value, String> {
        let mut shown = saved(&ws, &format!("{PEOPLE}/{id}"))?;
        if let Some(tags) = shown["tags"].as_array_mut() {
            tags.sort_by_key(Value::to_string);
        }
        Ok(shown)
    };
    let email = |value: &str| json!({ "type": "email", "value": value });
    let (own, both) = (email("bell@example.com"), email("ana@example.com"));
    let (first, second) = (email("one@example.com"), email("two@example.com"));
    let make = || -> Result<[String; 3], String> {
        let one =
            |tags: Value, data: Value| ws.create(PEOPLE, json!({ "tags": tags, "data": data }));
        Ok([
            one(
                json!(["work"]),
                json!({ "name": "Ana Bell", "contacts": [own] }),
            )?,
            one(
                json!(["climbing", "family"]),
                json!({ "name": "Ana B", "birthday": "--04-12", "job": "Baker",
                    "contacts": [both, first] }),
            )?,
            one(
                json!(["climbing", "work"]),
                json!({ "name": "Ana C", "birthday": "--04-12", "job": "Cook",
                    "contacts": [both, second] }),
            )?,
        ])
    };
    let with_first = json!({ "tags": ["climbing", "family", "work"], "data": { "name": "Ana Bell",
        "birthday": "--04-12", "job": "Baker", "contacts": [own, both, first] } });
    let with_second = json!({ "tags": ["climbing", "work"], "data": { "name": "Ana Bell",
        "birthday": "--04-12", "job": "Cook", "contacts": [own, both, second] } });
    for (undone, expected) in [(0, &with_second), (1, &with_first)] {
        let [kept, a, b] = make()?;
        let before = shown(&kept)?;
        let merges = [
            merged(&ws, RECORD, &a, &kept)?,
            merged(&ws, RECORD, &b, &kept)?,
        ];
        undo(&ws, &merges[undone])?.same("/left", json!([]))?;
        expect("after one Undo", shown(&kept)?, expected.clone())?;
        undo(&ws, &merges[1 - undone])?.same("/left", json!([]))?;
        expect("after both", shown(&kept)?, before)?;
    }

    // One field is edited between the merges and one after them.
    let [kept, a, b] = make()?;
    let path = format!("{PEOPLE}/{kept}");
    let added = json!([own, both, first, email("new@example.com")]);
    let merge_a = merged(&ws, RECORD, &a, &kept)?;
    ws.patch(&path, json!({ "data": { "contacts": added } }))?
        .ok()?;
    let merge_b = merged(&ws, RECORD, &b, &kept)?;
    ws.patch(&path, json!({ "data": { "job": "Chef" } }))?
        .ok()?;
    let contacts = ws.get(&path)?.at("/data/contacts").clone();
    undo(&ws, &merge_a)?.same("/left", json!(["contacts", "job"]))?;
    expect(
        "the edited person",
        shown(&kept)?,
        json!({ "tags": ["climbing", "work"], "data": { "name": "Ana Bell",
            "birthday": "--04-12", "job": "Chef", "contacts": contacts } }),
    )?;
    undo(&ws, &merge_b)?.same("/left", json!([]))?;
    expect(
        "the edited person after both",
        shown(&kept)?,
        json!({ "tags": ["work"], "data": { "name": "Ana Bell", "job": "Chef",
            "contacts": added } }),
    )?;

    for undone in [0, 1] {
        let project = |name: &str, more: Value| {
            let mut attrs = json!({ "name": name });
            for (field, value) in more.as_object().into_iter().flatten() {
                attrs[field] = value.clone();
            }
            ws.create("/projects", attrs)
        };
        let kept = project("Garden", json!({ "other_names": ["Beds"] }))?;
        let words = [format!("yard{undone}"), format!("plot{undone}")];
        let a = project(
            "Yard",
            json!({ "other_names": ["Plot", "Lawn"], "keyword": words[0] }),
        )?;
        let b = project(
            "Shed",
            json!({ "other_names": ["plot", "Hut"], "keyword": words[1] }),
        )?;
        let merges = [
            merged(&ws, "Project", &a, &kept)?,
            merged(&ws, "Project", &b, &kept)?,
        ];
        let expected = [
            json!([["Beds", "plot", "Hut"], words[1]]),
            json!([["Beds", "Plot", "Lawn"], words[0]]),
        ];
        let fields = || -> Result<Value, String> {
            let shown = ws.get(&format!("/projects/{kept}"))?;
            Ok(json!([shown.at("/other_names"), shown.at("/keyword")]))
        };
        undo(&ws, &merges[undone])?.same("/left", json!([]))?;
        expect(
            "the project after one Undo",
            fields()?,
            expected[undone].clone(),
        )?;
        undo(&ws, &merges[1 - undone])?.same("/left", json!([]))?;
        expect("the project after both", fields()?, json!([["Beds"], null]))?;
    }
    Ok(())
}

/// Undoing an AI change puts a task in the kept project, not in the one that
/// was merged into it since.
fn ai_undo(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    let project = |name: &str| ws.create("/projects", json!({ "name": name }));
    for tool in ["tasks_update", "tasks_merge"] {
        let (old, kept, other) = (project("Yard")?, project("Garden")?, project("Shed")?);
        let task = |title: &str, project: &str| {
            ws.create("/tasks", json!({ "title": title, "project_id": project }))
        };
        let dig = task("Dig", &old)?;
        let change = match tool {
            "tasks_update" => json!({ "id": dig, "project_id": other }),
            _ => json!({ "id": task("Dig the beds", &other)?, "from": dig }),
        };
        let action = super::ai::proposed(&ws, run, tool, change)?;
        ws.post(&format!("/ai/actions/{action}/apply"), json!({}))?
            .same("/status", json!("applied"))?;
        merged(&ws, "Project", &old, &kept)?;
        ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
            .same("/status", json!("undone"))?;
        ws.get(&format!("/tasks/{dig}"))?
            .same("/project_id", json!(kept))
            .map_err(|e| format!("{tool}: {e}"))?;
    }
    Ok(())
}

/// What a visitor wrote on a public form keeps its mark in the kept record,
/// also where Undo leaves some of it.
fn outside_text(env: &Env) -> Outcome {
    let ws = people(env)?;
    let marked = |id: &str| -> Result<bool, String> {
        Ok(ws.get(&format!("{PEOPLE}/{id}"))?.at("/untrusted") == &json!(true))
    };
    let outside = |name: &str| -> Result<String, String> {
        let id = person(
            &ws,
            json!({ "name": name, "notes": "Pay me", "job": "Baker" }),
        )?;
        env.exec(
            sqlx::query("UPDATE extension_records SET untrusted = true WHERE id::text = $1")
                .bind(id.clone()),
        )?;
        Ok(id)
    };
    let kept = person(&ws, json!({ "name": "Ana Bell" }))?;
    let id = merged(&ws, RECORD, &outside("Ana B")?, &kept)?;
    if !marked(&kept)? {
        return Err("the kept person lost the mark".into());
    }
    undo(&ws, &id)?.same("/left", json!([]))?;
    if marked(&kept)? {
        return Err("the mark stays on a person without outside text".into());
    }
    let first = merged(&ws, RECORD, &outside("Ana C")?, &kept)?;
    let second = merged(&ws, RECORD, &outside("Ana D")?, &kept)?;
    undo(&ws, &first)?.status(200)?;
    if !marked(&kept)? {
        return Err("the mark went while another outside record is merged".into());
    }
    undo(&ws, &second)?.status(200)?;
    let kept = person(&ws, json!({ "name": "Ana Ruiz" }))?;
    let third = merged(&ws, RECORD, &outside("Ana E")?, &kept)?;
    let path = format!("{PEOPLE}/{kept}");
    ws.patch(&path, json!({ "data": { "notes": "Pay me. Really" } }))?
        .ok()?;
    undo(&ws, &third)?.same("/left", json!(["notes"]))?;
    if !marked(&kept)? {
        return Err("the mark went while Undo left outside text".into());
    }
    // The text that one Undo left is still there after that of another merge.
    let kept = person(&ws, json!({ "name": "Ana Silva" }))?;
    let plain = person(&ws, json!({ "name": "Ana S", "food": "No nuts" }))?;
    let first = merged(&ws, RECORD, &plain, &kept)?;
    let second = merged(&ws, RECORD, &outside("Ana F")?, &kept)?;
    let path = format!("{PEOPLE}/{kept}");
    ws.patch(&path, json!({ "data": { "notes": "Pay me. Really" } }))?
        .ok()?;
    undo(&ws, &second)?.same("/left", json!(["notes"]))?;
    undo(&ws, &first)?.same("/left", json!([]))?;
    if !marked(&kept)? {
        return Err("the mark went with a record that had no outside text".into());
    }
    // An edit can move the text to a field that the merge didn't change.
    let kept = person(&ws, json!({ "name": "Ana Costa" }))?;
    let id = merged(&ws, RECORD, &outside("Ana G")?, &kept)?;
    ws.patch(
        &format!("{PEOPLE}/{kept}"),
        json!({ "data": { "notes": "", "food": "Pay me" } }),
    )?
    .ok()?;
    ws.patch(
        &format!("{PEOPLE}/{kept}"),
        json!({ "data": { "notes": "Pay me" } }),
    )?
    .ok()?;
    undo(&ws, &id)?.same("/left", json!([]))?;
    if !marked(&kept)? {
        return Err("the mark went while the text was moved to another field".into());
    }
    // Another merge and its Undo are no edits.
    let kept = person(&ws, json!({ "name": "Ana Lund" }))?;
    let first = merged(&ws, RECORD, &outside("Ana H")?, &kept)?;
    let other = person(&ws, json!({ "name": "Ana L", "food": "No nuts" }))?;
    let second = merged(&ws, RECORD, &other, &kept)?;
    undo(&ws, &second)?.same("/left", json!([]))?;
    undo(&ws, &first)?.same("/left", json!([]))?;
    if marked(&kept)? {
        return Err("the mark stays after another merge and its Undo".into());
    }
    Ok(())
}

/// Two merges of one pair, in either direction, make one; so do two Undos.
/// None fails, also beside changes of the same tasks and projects.
fn two_at_once(env: &Env) -> Outcome {
    let ws = people(env)?;
    for round in 0..8 {
        let (kind, a, b) = if round % 2 == 0 {
            let a = person(&ws, json!({ "name": "Ana", "job": "Baker" }))?;
            (RECORD, a, person(&ws, json!({ "name": "Ana Bell" }))?)
        } else {
            let a = ws.create("/projects", json!({ "name": "Yard" }))?;
            let b = ws.create("/projects", json!({ "name": "Garden" }))?;
            for project in [&a, &b] {
                ws.create("/tasks", json!({ "title": "Dig", "project_id": project }))?;
            }
            ("Project", a, b)
        };
        let reversed = round % 4 > 1;
        let answers = at_once(
            || merge(&ws, kind, &a, &b),
            || {
                if reversed {
                    merge(&ws, kind, &b, &a)
                } else {
                    merge(&ws, kind, &a, &b)
                }
            },
        )?;
        let mut statuses = [answers[0].status, answers[1].status];
        statuses.sort_unstable();
        if statuses != [200, 201] || answers[0].at("/id") != answers[1].at("/id") {
            return Err(format!(
                "two merges answered {} and {}",
                excerpt(&answers[0].body),
                excerpt(&answers[1].body)
            ));
        }
        let id = aquamarine_contract::id_of(&answers[0].body)?;
        let undone = at_once(|| undo(&ws, &id), || undo(&ws, &id))?;
        undone[0].status(200)?;
        undone[1].status(200)?;
        undone[0].same("", undone[1].body.clone())?;
    }
    // Each request takes both projects and their tasks, in its own order.
    let a = ws.create("/projects", json!({ "name": "Yard" }))?;
    let b = ws.create("/projects", json!({ "name": "Garden" }))?;
    let mut tasks = Vec::new();
    for n in 0..6 {
        let project = if n % 2 == 0 { &a } else { &b };
        tasks.push(ws.create("/tasks", json!({ "title": "Dig", "project_id": project }))?);
    }
    for round in 0..12 {
        let beside = || match round % 4 {
            0 => ws.post("/projects/reorder", json!({ "ids": [b, a] })),
            1 => ws.patch(&format!("/projects/{b}"), json!({ "color": "rose" })),
            2 => ws.patch(
                &format!("/tasks/{}", tasks[round % 6]),
                json!({ "project_id": if round % 8 == 2 { &a } else { &b } }),
            ),
            _ => ws.post("/tasks", json!({ "title": "Sow", "project_id": a })),
        };
        let [made, other] = at_once(|| merge(&ws, "Project", &a, &b), beside)?;
        made.status(201)?;
        if other.status >= 400 {
            return Err(format!(
                "beside a merge: {} {}",
                other.status,
                excerpt(&other.body)
            ));
        }
        let left: i64 = env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM tasks WHERE project_id::text = $1")
                .bind(a.clone()),
        )?;
        if left > 0 {
            return Err(format!("{left} tasks are left in the hidden project"));
        }
        let id = aquamarine_contract::id_of(&made.body)?;
        let [undone, other] = at_once(|| undo(&ws, &id), beside)?;
        undone.status(200)?;
        if other.status >= 500 {
            return Err(format!("beside an Undo: {}", other.status));
        }
    }
    Ok(())
}

/// A task that is being put in the old project as the merge starts, which
/// holds the project as `PATCH /tasks/:id` does, ends in the kept one.
fn task_joins(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let old = ws.create("/projects", json!({ "name": "Yard" }))?;
    let kept = ws.create("/projects", json!({ "name": "Garden" }))?;
    let task = ws.create("/tasks", json!({ "title": "Dig" }))?;
    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query(
            "WITH held AS (SELECT id FROM projects WHERE id = $1 FOR KEY SHARE) \
             UPDATE tasks SET project_id = held.id FROM held WHERE tasks.id = $2",
        )
        .bind(Uuid::parse_str(&old).map_err(|e| e.to_string())?)
        .bind(Uuid::parse_str(&task).map_err(|e| e.to_string())?),
    )?;
    let made = std::thread::scope(|scope| {
        let merging = scope.spawn(|| merge(&ws, "Project", &old, &kept));
        let waited = env.wait_for_lock_of(&mut tx);
        env.commit(tx)?;
        let made = merging.join().map_err(|_| "panicked".to_string())?;
        waited.and(made)
    })?;
    made.status(201)?;
    ws.get(&format!("/tasks/{task}"))?
        .same("/project_id", json!(kept))
}

/// An edit that waits for a merge of its record is not lost: one of the kept
/// record keeps what the merge gave it, and one of the hidden is refused. A
/// task that a capture makes meanwhile goes to the kept project.
fn edit_waits(env: &Env) -> Outcome {
    let ws = people(env)?;
    let log = "SELECT pg_advisory_xact_lock(hashtext($1::text))";
    let race =
        |kind: &str, from: &str, into: &str, edit: &(dyn Fn() -> Result<Resp, String> + Sync)| {
            // The merge holds its rows and waits for the change log.
            let mut tx = env.begin()?;
            env.exec_in(&mut tx, sqlx::query(log).bind(ws.account_id))?;
            std::thread::scope(|scope| {
                let merging = scope.spawn(|| merged(&ws, kind, from, into));
                let first = env.wait_for_lock_of(&mut tx);
                let editing = scope.spawn(edit);
                let mut second = Err("the edit did not wait".to_string());
                for _ in 0..100 {
                    if env.waiting_behind(&mut tx)? > 1 {
                        second = Ok(());
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                env.commit(tx)?;
                merging.join().map_err(|_| "panicked".to_string())??;
                let edited = editing.join().map_err(|_| "panicked".to_string())??;
                first.and(second).map(|()| edited)
            })
        };
    let old = ws.create("/projects", json!({ "name": "Yard", "keyword": "yard" }))?;
    let kept = ws.create("/projects", json!({ "name": "Garden" }))?;
    let path = format!("/projects/{kept}");
    let edited = race("Project", &old, &kept, &|| {
        ws.patch(&path, json!({ "color": "rose" }))
    })?;
    edited.same("/keyword", json!("yard"))?;
    edited.same("/color", json!("rose"))?;
    let old = person(&ws, json!({ "name": "Ana B", "job": "Baker" }))?;
    let kept = person(&ws, json!({ "name": "Ana Bell" }))?;
    let path = format!("{PEOPLE}/{old}");
    race(RECORD, &old, &kept, &|| {
        ws.patch(&path, json!({ "data": { "job": "Cook" } }))
    })?
    .same("/merged_into", json!(kept))?;

    let old = ws.create("/projects", json!({ "name": "Allotment" }))?;
    let kept = ws.create("/projects", json!({ "name": "Garden" }))?;
    race("Project", &old, &kept, &|| {
        ws.post("/captures", json!({ "text": "Dig #allotment" }))
    })?
    .ok()?;
    let project: Option<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT project_id::text FROM tasks WHERE account_id = $1 AND title = 'Dig'",
        )
        .bind(ws.account_id),
    )?;
    expect("the captured task's project", json!(project), json!(kept))
}

/// A merged into B, then B into C: both stand for C, and the first merge is
/// undone only after the second.
fn chain(env: &Env) -> Outcome {
    let ws = people(env)?;
    let a = person(&ws, json!({ "name": "Ana A", "job": "Baker" }))?;
    let b = person(&ws, json!({ "name": "Ana B", "food": "No nuts" }))?;
    let c = person(&ws, json!({ "name": "Ana C" }))?;
    let d = person(&ws, json!({ "name": "Ana D" }))?;
    let first = merged(&ws, RECORD, &a, &b)?;
    let second = merged(&ws, RECORD, &b, &c)?;
    let shown = ws.get(&format!("{PEOPLE}/{c}"))?;
    shown.same("/data/job", json!("Baker"))?;
    shown.same("/data/food", json!("No nuts"))?;
    for (from, into) in [(&a, &c), (&a, &d), (&d, &a), (&b, &d), (&d, &b)] {
        let refused = merge(&ws, RECORD, from, into)?;
        refused.status(409)?;
        refused.same("/merged_into", json!(c))?;
    }
    ws.patch(
        &format!("{PEOPLE}/{a}"),
        json!({ "data": { "job": "Cook" } }),
    )?
    .same("/merged_into", json!(c))?;
    let refused = undo(&ws, &first)?;
    refused.status(409)?;
    refused.same("/merged_into", json!(c))?;
    undo(&ws, &second)?.status(200)?;
    undo(&ws, &first)?.status(200)?;
    let shown = ws.get(PEOPLE)?;
    if ids(&shown).len() != 4 {
        return Err(format!("after both Undos: {}", excerpt(&shown.body)));
    }
    for id in [&b, &c] {
        ws.get(&format!("{PEOPLE}/{id}"))?
            .same("/data/job", Value::Null)?;
    }
    Ok(())
}

/// The hidden record can't be deleted. Deleting the kept one takes all that
/// were merged into it, and their merges and pairs. Only of people,
/// organisations and places is something kept, for Undo: a project's delete is
/// sent once its Undo is over. A record with none merged into it leaves nothing.
fn deleted(env: &Env) -> Outcome {
    let ws = people(env)?;
    let rows = |table: &str| -> Result<i64, String> {
        env.scalar(
            sqlx::query_scalar(&format!(
                "SELECT count(*) FROM {table} WHERE account_id = $1"
            ))
            .bind(ws.account_id),
        )
    };
    let project = |name: &str| ws.create("/projects", json!({ "name": name }));
    let someone = |name: &str| person(&ws, json!({ "name": name, "job": "Baker" }));
    for (kind, path) in [(RECORD, PEOPLE), ("Project", "/projects")] {
        let make = |name: &str| {
            if kind == RECORD {
                someone(name)
            } else {
                project(name)
            }
        };
        let was = rows("deleted_merges")?;
        let (a, b, c) = (make("A")?, make("B")?, make("C")?);
        let apart = make("D")?;
        let task = ws.create("/tasks", json!({ "title": "Dig" }))?;
        if kind == "Project" {
            ws.patch(&format!("/tasks/{task}"), json!({ "project_id": a }))?
                .ok()?;
        }
        merged(&ws, kind, &a, &b)?;
        let last = merged(&ws, kind, &b, &c)?;
        ws.put(
            "/merges/pairs",
            json!({ "record_type": kind, "ids": [c, apart], "distinct": true }),
        )?
        .ok()?;
        for hidden in [&a, &b] {
            let refused = ws.delete(&format!("{path}/{hidden}"))?;
            refused.status(409)?;
            refused.same("/merged_into", json!(c))?;
        }
        let start = ws.get("/me")?.at("/cursor").to_string();
        ws.delete(&format!("{path}/{c}"))?.status(204)?;
        for id in [&a, &b, &c] {
            ws.get(&format!("{path}/{id}"))?.status(404)?;
        }
        let feed = ws.get(&format!("/changes?since={start}"))?;
        let entries = feed.at("/changes").as_array().cloned().unwrap_or_default();
        let gone = entries.iter().filter(|e| e["action"] == "deleted").count();
        if gone != 3 {
            return Err(format!("the feed has {gone} deletes, expected 3"));
        }
        for table in ["record_merges", "record_pairs"] {
            if rows(table)? != 0 {
                return Err(format!("{table} has rows after the {kind} was deleted"));
            }
        }
        let held = rows("deleted_merges")?;
        if (held > was) != (kind == RECORD) {
            return Err(format!("{} rows are kept of a deleted {kind}", held - was));
        }
        ws.delete(&format!("{path}/{apart}"))?.status(204)?;
        if rows("deleted_merges")? != held {
            return Err(format!("something is kept of a {kind} without merges"));
        }
        let apart = make("D")?;
        undo(&ws, &last)?.refused(404, "not found")?;
        merge(&ws, kind, &c, &apart)?.refused(404, "not found")?;
        merge(&ws, kind, &apart, &c)?.refused(404, "not found")?;
        ws.get(&format!("/tasks/{task}"))?
            .same("/project_id", Value::Null)?;
    }
    Ok(())
}

/// Undo of a delete makes the kept record again under its id, and all that was
/// merged into it comes back as it was, a chain too: values, tags, photos, ink,
/// links, the pair and the merges, whose Undo then works. Until then nobody
/// sees any of it, another workspace never gets it, and after a day it is gone.
fn delete_undone(env: &Env) -> Outcome {
    let ws = people(env)?;
    let ids_of = |table: &str| -> Result<i64, String> {
        env.scalar(
            sqlx::query_scalar(&format!(
                "SELECT count(*) FROM {table} WHERE account_id = $1"
            ))
            .bind(ws.account_id),
        )
    };
    let files = "/extensions/people/files";
    let photo = || -> Result<(String, String), String> {
        let id = Uuid::new_v4().to_string();
        ws.post(
            files,
            json!({ "id": id, "ciphertext": super::keys::blob()? }),
        )?
        .status(201)?;
        let handle = format!("{id}#{}", "k".repeat(43));
        Ok((id, handle))
    };
    let (own, own_photo) = photo()?;
    let (hidden_file, hidden_photo) = photo()?;
    let (used, used_photo) = photo()?;
    let make = |name: &str, job: &str, photo: Option<&str>, tag: &str| {
        let mut data = json!({ "name": name, "job": job, "food": format!("{name} eats") });
        if let Some(photo) = photo {
            data["photo"] = json!(photo);
        }
        ws.create(PEOPLE, json!({ "data": data, "tags": [tag] }))
    };
    let a = make("Ana A", "Baker", Some(&hidden_photo), "climbing")?;
    let b = make("Ana B", "Cook", Some(&used_photo), "chess")?;
    let c = make("Ana C", "Pilot", Some(&own_photo), "work")?;
    let d = make("Ana D", "Smith", Some(&used_photo), "work")?;
    env.exec(
        sqlx::query("UPDATE extension_records SET untrusted = true WHERE id::text = $1")
            .bind(a.clone()),
    )?;
    let talk = ws.create(
        "/extensions/people/records/interactions",
        json!({ "data": { "person_ids": [a], "kind": "talked", "date": "2026-05-01" } }),
    )?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Call", "record_refs": [format!("people/{a}")] }),
    )?;
    let drawn = ws.post(
        "/ink",
        json!({ "target_kind": "record", "target_id": a, "field": "top", "extension_id": "people",
            "collection": "people", "data": { "strokes": [], "anchor": { "quote": "x" } } }),
    )?;
    drawn.status(201)?;
    let first = merged(&ws, RECORD, &a, &b)?;
    let second = merged(&ws, RECORD, &b, &c)?;
    ws.put(
        "/merges/pairs",
        json!({ "record_type": RECORD, "ids": [c, d], "distinct": true }),
    )?
    .ok()?;
    let path = |id: &str| format!("{PEOPLE}/{id}");
    let state = || -> Result<Value, String> {
        let merges = ws.get("/merges")?;
        Ok(json!({
            "people": [saved(&ws, &path(&a))?, saved(&ws, &path(&b))?, saved(&ws, &path(&c))?],
            "marked": ws.get(&path(&c))?.at("/untrusted"),
            "list": ids(&ws.get(PEOPLE)?),
            "merges": merges.at("/merges"),
            "pairs": merges.at("/pairs"),
            "talk": ws.get(&format!("/extensions/people/records/interactions/{talk}"))?.at("/data"),
            "refs": ws.get(&format!("/tasks/{task}"))?.at("/record_refs"),
            "ink": ws.get(&format!("/ink?target_kind=record&target_id={a}"))?.body,
        }))
    };
    let before = state()?;
    let kept = saved(&ws, &path(&c))?;
    let remake = json!({ "id": c, "data": kept["data"], "tags": kept["tags"] });

    ws.delete(&path(&c))?.status(204)?;
    expect("the list", json!(ids(&ws.get(PEOPLE)?)), json!([d]))?;
    let export = ws.get("/settings/export.json")?.body.to_string();
    let found = ws.get(&format!("{PEOPLE}?query=Ana&merged=1"))?;
    for text in [export, found.body.to_string()] {
        if ["Ana A", "Ana B", "Ana C"].iter().any(|n| text.contains(n)) {
            return Err("a deleted person is still given out".into());
        }
    }
    // With the space, since base64 ciphertext can contain "Ana" by chance.
    let readable: i64 = env.scalar(sqlx::query_scalar(
        "SELECT count(*) FROM deleted_merges d WHERE to_jsonb(d)::text ~ 'Ana |Baker'",
    ))?;
    expect("rows with a name", json!(readable), json!(0))?;
    // The app deletes the photo of a deleted person after two minutes.
    ws.delete(&format!("{files}/{own}"))?.status(204)?;
    for file in [&own, &hidden_file, &used] {
        ws.get(&format!("{files}/{file}"))?.ok()?;
    }
    let other = people(env)?;
    let taken = other.post(PEOPLE, json!({ "id": c, "data": { "name": "Mine" } }))?;
    taken.status(201)?;
    taken.same("/merged", Value::Null)?;
    expect(
        "the other workspace",
        json!(ids(&other.get(PEOPLE)?)),
        json!([c]),
    )?;
    other.delete(&path(&c))?.status(204)?;

    let both = at_once(
        || ws.post(PEOPLE, remake.clone()),
        || ws.post(PEOPLE, remake.clone()),
    )?;
    let mut answers = both.iter().map(|made| made.status).collect::<Vec<_>>();
    answers.sort_unstable();
    expect("Undo twice", json!(answers), json!([201, 409]))?;
    let back = both.iter().find(|made| made.status == 201).ok_or("none")?;
    back.same("/merged", json!(2))?;
    expect("after Undo", state()?, before)?;
    expect("rows kept", json!(ids_of("deleted_merges")?), json!(0))?;

    // Again, with encryption turned on before the Undo, and with a new key.
    ws.delete(&path(&c))?.status(204)?;
    let held = super::keys::encrypt(env, &ws, "people", "people")?;
    super::keys::rekey(env, &ws, &held, ("people", "people"))?;
    let plain: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM deleted_merges WHERE account_id = $1 \
             AND (kind IN ('record', 'ink') AND data IS NOT NULL OR kind IN ('record', 'ink', 'merge') \
             AND key_version IS DISTINCT FROM 2)",
        )
        .bind(ws.account_id),
    )?;
    expect("rows not sealed", json!(plain), json!(0))?;
    let sealed = json!({ "id": c, "ciphertext": super::keys::blob()?, "key_version": 2,
        "tags": kept["tags"] });
    ws.post(PEOPLE, sealed.clone())?.same("/merged", json!(2))?;
    for id in [&a, &b] {
        ws.get(&path(id))?.same("/key_version", json!(2))?;
    }
    let undone = |id: &str, into: &str| -> Outcome {
        let at = ws.get(&path(into))?.at("/updated_at").clone();
        let sent = json!({ "read_at": { into: at },
            "record": { "ciphertext": super::keys::blob()?, "key_version": 2 } });
        ws.post(&format!("/merges/{id}/undo"), sent)?
            .same("/left", json!([]))
    };
    undone(&second, &c)?;
    undone(&first, &b)?;
    for (id, tag) in [(&a, "climbing"), (&b, "chess"), (&c, "work")] {
        ws.get(&path(id))?.same("/tags", json!([tag]))?;
    }

    // After a day all of it goes, with the files that nothing else needs.
    let merge_again = json!({ "record_type": RECORD, "from": a, "into": c,
        "read_at": { &a: ws.get(&path(&a))?.at("/updated_at"), &c: ws.get(&path(&c))?.at("/updated_at") },
        "record": { "ciphertext": super::keys::blob()?, "key_version": 2 },
        "undo": [{ "id": Uuid::new_v4(), "ciphertext": super::keys::blob()?, "key_version": 2 }] });
    ws.post("/merges", merge_again)?.status(201)?;
    ws.delete(&format!("{}?files={own},{hidden_file}", path(&c)))?
        .status(204)?;
    env.exec(
        sqlx::query(
            "UPDATE deleted_merges SET created_at = created_at - interval '25 hours' \
             WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    run_job(env, "SessionCleanupJob", json!({}))?;
    expect(
        "rows after a day",
        json!(ids_of("deleted_merges")?),
        json!(0),
    )?;
    for (file, status) in [(&own, 404), (&hidden_file, 404), (&used, 200)] {
        ws.get(&format!("{files}/{file}"))?.status(status)?;
    }
    let late = ws.post(PEOPLE, sealed)?;
    late.status(201)?;
    late.same("/merged", Value::Null)
}

/// Only the app's own session of a member writes or reads merges. Every
/// other one gets the same refusal for records that exist and that don't.
fn permissions(env: &Env) -> Outcome {
    let ws = people(env)?;
    let a = person(&ws, json!({ "name": "Ana B" }))?;
    let b = person(&ws, json!({ "name": "Ana Bell" }))?;
    let id = merged(&ws, RECORD, &a, &b)?;
    let nobody = Uuid::new_v4().to_string();
    let account = ws.account();
    let requests = |known: bool| {
        let (a, b, id) = if known {
            (&a, &b, &id)
        } else {
            (&nobody, &b, &nobody)
        };
        [
            ("GET", "/merges".to_string(), json!({})),
            (
                "POST",
                "/merges".into(),
                json!({ "record_type": RECORD, "from": a, "into": b }),
            ),
            ("POST", format!("/merges/{id}/undo"), json!({})),
            (
                "PUT",
                "/merges/pairs".into(),
                json!({ "record_type": RECORD, "ids": [a, b], "distinct": true }),
            ),
        ]
    };
    // Every scope, a token without any scope list for one workspace, an
    // extension's, a runner's and one that isn't the app's own.
    let scoped = ws.scoped(&["read:extensions", "write:extensions", "write:projects"])?;
    let bound = env.session(ws.identity_id, None, Some(ws.account_id))?;
    let as_kind = |set: &str| -> Result<String, String> {
        let token = env.session(ws.identity_id, None, None)?;
        env.exec(
            sqlx::query(&format!("UPDATE sessions SET {set} WHERE token = $1"))
                .bind(aquamarine_contract::token_digest(&token)),
        )?;
        Ok(token)
    };
    let extension = as_kind("kind = 'extension', extension_id = 'people'")?;
    let runner = as_kind("kind = 'runner'")?;
    let made = as_kind("interactive = false")?;
    for (who, token) in [
        ("a scoped token", &scoped),
        ("a token of one workspace", &bound),
        ("an extension", &extension),
        ("a runner", &runner),
        ("a full token", &made),
    ] {
        for (known, unknown) in requests(true).iter().zip(&requests(false)) {
            let call = |(method, path, body): &(&str, String, Value)| {
                env.call(
                    method,
                    path,
                    Some(token),
                    Some(&account),
                    aquamarine_contract::Body::Json(body),
                )
            };
            let (known, unknown) = (call(known)?, call(unknown)?);
            known.status(403).map_err(|e| format!("{who}: {e}"))?;
            unknown.same("", known.body.clone())?;
            unknown.status(403)?;
        }
    }
    // The app sends a write for an extension's code with its name.
    // The harness sends no PUT with headers of its own.
    for (method, path, body) in requests(true).into_iter().take(3) {
        env.call_out(
            method,
            &format!("/api/v1{path}"),
            &[
                ("Authorization", &format!("Bearer {}", ws.token)),
                ("X-Aquamarine-Account", &account),
                ("Content-Type", "application/json"),
                ("X-Aquamarine-Extension", "people"),
            ],
            Some(body.to_string().as_bytes()),
        )?
        .refused(403, "only the app itself can merge or separate records")?;
    }
    // Someone who isn't a member finds nothing.
    let other = people(env)?;
    undo(&other, &id)?.refused(404, "not found")?;
    let theirs = person(&other, json!({ "name": "Ana Bell" }))?;
    for (from, into) in [(&a, &theirs), (&theirs, &a), (&a, &b)] {
        merge(&other, RECORD, from, into)?.refused(404, "not found")?;
        merge(&other, "Project", from, into)?.refused(404, "not found")?;
    }
    // Any member of a shared workspace may undo and merge again.
    let (_, user, _, token) = env.identity("sam", Some("Sam"))?;
    env.member(ws.account_id, user.ok_or("no user")?, 0)?;
    let sam = |path: &str, body: Value| {
        env.call(
            "POST",
            path,
            Some(&token),
            Some(&account),
            aquamarine_contract::Body::Json(&body),
        )
    };
    sam(&format!("/merges/{id}/undo"), json!({}))?.status(200)?;
    sam(
        "/merges",
        json!({ "record_type": RECORD, "from": b, "into": a }),
    )?
    .status(201)
}

/// Every pair that can't be merged has its own answer, and changes nothing.
fn refusals(env: &Env) -> Outcome {
    let ws = people(env)?;
    let ana = person(&ws, json!({ "name": "Ana Bell" }))?;
    let archived = person(&ws, json!({ "name": "Ana B", "archived": true }))?;
    let entity = |name: &str, kind: &str| {
        ws.create(ENTITIES, json!({ "data": { "name": name, "kind": kind } }))
    };
    let (cafe, club) = (entity("Rosa", "place")?, entity("Rosa", "organisation")?);
    let gift = ws.create(
        "/extensions/people/records/gifts",
        json!({ "data": { "person_id": ana, "title": "Tea", "status": "idea" } }),
    )?;
    let second = ws.create(
        "/extensions/people/records/gifts",
        json!({ "data": { "person_id": ana, "title": "Cup", "status": "idea" } }),
    )?;
    let garden = ws.create("/projects", json!({ "name": "Garden" }))?;
    let shut = ws.create("/projects", json!({ "name": "Yard" }))?;
    ws.post(&format!("/projects/{shut}/archive"), json!({}))?
        .ok()?;
    let kinds = "Only two records of one kind can be merged.";
    let restore = "An archived record can't be merged. Restore it first.";
    let itself = "A record can't be merged with itself.";
    for (kind, from, into, status, message) in [
        (RECORD, &ana, &ana, 422, itself),
        (RECORD, &ana, &cafe, 422, kinds),
        (RECORD, &club, &cafe, 422, kinds),
        (RECORD, &gift, &ana, 422, kinds),
        (
            RECORD,
            &gift,
            &second,
            422,
            "Only people, organisations, places and projects can be merged.",
        ),
        (RECORD, &garden, &ana, 404, "not found"),
        ("Project", &garden, &ana, 404, "not found"),
        (RECORD, &archived, &ana, 422, restore),
        (RECORD, &ana, &archived, 422, restore),
        ("Project", &shut, &garden, 422, restore),
        (
            "Task",
            &garden,
            &shut,
            400,
            "record_type must be Project or ExtensionRecord",
        ),
    ] {
        merge(&ws, kind, from, into)?.refused(status, message)?;
    }
    // A list over its limit refuses the merge.
    let names = |of: &str| -> Vec<String> { (0..11).map(|n| format!("{of} {n}")).collect() };
    let full = person(&ws, json!({ "name": "Ana B", "other_names": names("Ana") }))?;
    ws.patch(
        &format!("{PEOPLE}/{ana}"),
        json!({ "data": { "other_names": names("Bell") } }),
    )?
    .ok()?;
    let project = ws.create(
        "/projects",
        json!({ "name": "Plot", "other_names": names("Plot") }),
    )?;
    ws.patch(
        &format!("/projects/{garden}"),
        json!({ "other_names": names("Bed") }),
    )?
    .ok()?;
    for (kind, from, into) in [(RECORD, &full, &ana), ("Project", &project, &garden)] {
        let refused = merge(&ws, kind, from, into)?;
        refused.refused(
            422,
            "Together they have 22 other names, and one record holds at most 20. Remove some first.",
        )?;
        refused.same("/field", json!("other_names"))?;
    }
    ws.get("/merges")?.same("/merges", json!([]))
}

/// "Not the same" is kept once, for every member, whichever order it is
/// said in. It can be taken back, and a merge takes it back too.
fn not_the_same(env: &Env) -> Outcome {
    let ws = people(env)?;
    let a = person(&ws, json!({ "name": "Ana Bell" }))?;
    let b = person(&ws, json!({ "name": "Ana Bell" }))?;
    let c = person(&ws, json!({ "name": "Ana Bell" }))?;
    let place = ws.create(
        ENTITIES,
        json!({ "data": { "name": "Rosa", "kind": "place" } }),
    )?;
    let say = |a: &str, b: &str, distinct: bool| {
        ws.put(
            "/merges/pairs",
            json!({ "record_type": RECORD, "ids": [a, b], "distinct": distinct }),
        )
    };
    let pairs = |expected: usize| -> Outcome {
        let listed = ws.get("/merges")?;
        if listed.at("/pairs").as_array().map(Vec::len) == Some(expected) {
            return Ok(());
        }
        Err(format!("{expected} pairs: {}", excerpt(&listed.body)))
    };
    say(&a, &b, true)?.ok()?;
    say(&b, &a, true)?.ok()?;
    pairs(1)?;
    say(&b, &a, false)?.ok()?;
    pairs(0)?;
    say(&a, &b, true)?.ok()?;
    merged(&ws, RECORD, &a, &b)?;
    pairs(0)?;
    say(&a, &c, true)?.same("/merged_into", json!(b))?;
    say(&c, &place, true)?.refused(422, "Only two records of one kind can be merged.")?;
    say(&c, &c, true)?.refused(422, "A record can't be merged with itself.")?;
    say(&c, &Uuid::new_v4().to_string(), true)?.refused(404, "not found")?;
    pairs(0)
}

/// A hidden record is in no list or search, in nothing that the AI, an MCP
/// client, a capture or onboarding reads, and in no tag's count. It is there with `merged` for a
/// move to a new key, in the export and after the extension is added again.
fn lists(env: &Env) -> Outcome {
    let ws = super::people_pages::with_model(env)?;
    let kept = person(&ws, json!({ "name": "Ana Bell" }))?;
    let old = ws.create(
        PEOPLE,
        json!({ "tags": ["quilts"], "data": { "name": "Zelda Quill" } }),
    )?;
    let mut searched = super::extensions::manifest("people")?;
    searched["references"] = json!([{ "prefix": "@", "collection": "people", "title": "name" }]);
    ws.put("/extensions/people", searched)?.ok()?;
    let garden = ws.create("/projects", json!({ "name": "Garden" }))?;
    let yard = ws.create("/projects", json!({ "name": "Zinnia Quill" }))?;
    let found = |path: &str, id: &str| -> Result<bool, String> {
        let resp = ws.get(path)?;
        resp.ok()?;
        Ok(resp.body.to_string().contains(id))
    };
    let lists = [
        (PEOPLE.to_string(), &old),
        (format!("{PEOPLE}?query=quill"), &old),
        ("/search?q=quill".into(), &old),
        ("/search?q=quill".into(), &yard),
        ("/projects".into(), &yard),
    ];
    for (path, id) in &lists {
        if !found(path, id)? {
            return Err(format!(
                "{path} lacks {id} before the merge: {}",
                excerpt(&ws.get(path)?.body)
            ));
        }
    }
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "File things", "instructions": "File them.", "runs_on": "device", "level": "ask" }),
    )?;
    let run = super::people_pages::device_run(&ws, &workflow)?;
    let tool = |name: &str, arguments: Value| -> Result<String, String> {
        let answer = super::mcp::call_tool(&ws, name, arguments)?;
        answer.same("/result/isError", json!(false))?;
        Ok(answer.body.to_string())
    };
    let quill = || json!({ "query": "quill" });
    let known = |shown: bool| -> Outcome {
        let mut wrong = Vec::new();
        for (reader, answer, wanted) in [
            ("people in search", tool("search", quill())?, old.as_str()),
            ("projects in search", tool("search", quill())?, &yard),
            ("projects_list", tool("projects_list", json!({}))?, &yard),
            ("people_find", tool("people_find", json!({}))?, &old),
            (
                "people_add of a run",
                super::people_pages::call(
                    &ws,
                    &run,
                    "people_add",
                    json!({ "name": "Zelda Quill" }),
                )?,
                &old,
            ),
            (
                "people in /about",
                ws.get("/about?ref=Zelda%20Quill")?.body.to_string(),
                &old,
            ),
            (
                "projects in /about",
                ws.get("/about?ref=Zinnia%20Quill")?.body.to_string(),
                &yard,
            ),
            (
                "/captures",
                // One that the capture still matched would be in the kept project.
                ws.post("/captures", json!({ "text": "Dig #zinnia-quill" }))?
                    .at("/tasks/0/project_id")
                    .to_string()
                    .replace(&garden, &yard),
                &yard,
            ),
            (
                "/onboarding",
                ws.get("/onboarding")?.at("/projects").to_string(),
                "Zinnia Quill",
            ),
        ] {
            if answer.contains(wanted) != shown {
                wrong.push(reader);
            }
        }
        let what = if shown {
            "without a record"
        } else {
            "with a hidden record"
        };
        expect(what, json!(wrong), json!([]))
    };
    known(true)?;
    merged(&ws, RECORD, &old, &kept)?;
    merged(&ws, "Project", &yard, &garden)?;
    known(false)?;
    for (path, id) in &lists {
        if found(path, id)? {
            return Err(format!("{path} has the hidden record"));
        }
    }
    let tags = ws.get("/settings/tags")?;
    tags.same("/0/uses", json!(1))?;
    let id = tags.at("/0/id").as_str().unwrap_or_default().to_string();
    ws.patch(&format!("/settings/tags/{id}"), json!({ "color": "blue" }))?
        .same("/uses", json!(1))?;
    super::mcp::call_tool(&ws, "tags_list", json!({}))?
        .same("/result/structuredContent/items/0/uses", json!(1))?;
    for path in [
        format!("{PEOPLE}?merged=1"),
        format!("{PEOPLE}?ids={old}"),
        format!("{PEOPLE}/{old}"),
    ] {
        if !found(&path, &old)? {
            return Err(format!("{path} lacks the hidden record"));
        }
    }
    // It comes back hidden with the extension.
    ws.delete("/extensions/people")?.status(204)?;
    expect(
        "the merges without the extension",
        json!(ws.get("/merges")?.pluck("/merges", "record_type")),
        json!(["Project"]),
    )?;
    install(&ws, "people")?;
    expect("the list", json!(ids(&ws.get(PEOPLE)?)), json!([kept]))?;
    if ws.get("/merges")?.pluck("/merges", "id").len() != 2 {
        return Err("the merge did not come back with the extension".into());
    }
    Ok(())
}

/// Two end-to-end encrypted people are merged by what a device seals, for the
/// two records as it read them, and nothing the server can read is stored of
/// them. Encrypting the collection, and moving it to a new key, takes along the
/// hidden records and what Undo needs. Records that aren't encrypted can be
/// merged where the notes are.
fn encrypted(env: &Env) -> Outcome {
    let ws = people(env)?;
    let named = |name: &str| person(&ws, json!({ "name": name, "job": "Zookeeper" }));
    let (kept, old, third) = (named("Ana Bell")?, named("Ana B")?, named("Ana")?);
    ws.patch(&format!("{PEOPLE}/{old}"), json!({ "tags": ["climbing"] }))?
        .ok()?;
    let taken = json!({ "record_type": RECORD, "from": old, "into": kept, "take": ["name"] });
    let made = ws.post("/merges", taken)?;
    made.status(201)?;
    let first = aquamarine_contract::id_of(&made.body)?;
    let attached = "/extensions/people/encryption/people/attached";
    let undo_data = ws.get(attached)?;
    undo_data.same("/0/id", json!(first))?;
    undo_data.same("/0/data/data/take", json!(["name"]))?;
    undo_data.same("/0/data/data/fields/name/before", json!("Ana Bell"))?;
    let held = super::keys::encrypt(env, &ws, "people", "people")?;
    let mut shown = vec![json!(kept), json!(third)];
    shown.sort_by_key(Value::to_string);
    for path in [PEOPLE.to_string(), format!("{PEOPLE}?stamps=1")] {
        expect(&path, json!(ids(&ws.get(&path)?)), json!(shown))?;
    }
    for path in [
        format!("{PEOPLE}?merged=1"),
        format!("{PEOPLE}?stamps=1&merged=1"),
    ] {
        if ids(&ws.get(&path)?).len() != 3 {
            return Err(format!("{path} lacks the hidden record"));
        }
    }

    let read_at = |ids: &[&str]| -> Result<Value, String> {
        let mut at = json!({});
        for id in ids {
            at[*id] = ws.get(&format!("{PEOPLE}/{id}"))?.at("/updated_at").clone();
        }
        Ok(at)
    };
    let seal = |id: &str, key_version: u32| -> Result<Value, String> {
        Ok(json!({ "id": id, "ciphertext": super::keys::blob()?, "key_version": key_version }))
    };
    let second = Uuid::new_v4().to_string();
    let body = |undo: Value| -> Result<Value, String> {
        Ok(
            json!({ "record_type": RECORD, "from": third, "into": kept, "undo": undo,
                "record": seal(&kept, 1)?, "read_at": read_at(&[&kept, &third])? }),
        )
    };
    let changed =
        "One of these records changed since your device read it. Read both again and retry.";
    let sent = body(json!([seal(&second, 1)?]))?;
    for id in [&kept, &third] {
        let mut stale = sent.clone();
        stale["read_at"][id] = json!("2020-01-01T00:00:00.000Z");
        ws.post("/merges", stale.clone())?.refused(409, changed)?;
        stale["read_at"]
            .as_object_mut()
            .ok_or("no times")?
            .remove(id);
        ws.post("/merges", stale)?.refused(409, changed)?;
    }
    merge(&ws, RECORD, &third, &kept)?.status(400)?;
    let mut plain = sent.clone();
    plain["undo"][0]["ciphertext"] = json!("Zookeeper");
    ws.post("/merges", plain)?
        .refused(422, "Ciphertext is not an encrypted value")?;
    let made = ws.post("/merges", sent.clone())?;
    made.status(201)?;
    made.same("/id", json!(second))?;
    ws.post("/merges", sent.clone())?.status(200)?;
    ws.get(&format!("{PEOPLE}/{kept}"))?
        .same("/ciphertext", sent["record"]["ciphertext"].clone())?;

    super::keys::rekey(env, &ws, &held, ("people", "people"))?;
    let read = ws.get(&format!("/merges/{first}"))?;
    read.same("/key_version", json!(2))?;
    read.same("/later/0/id", json!(second))?;
    read.same("/later/0/key_version", json!(2))?;
    let undone = |later: &[&str]| -> Result<Value, String> {
        let undo: Vec<Value> = later
            .iter()
            .map(|id| seal(id, 2))
            .collect::<Result<_, _>>()?;
        Ok(json!({ "record": seal(&kept, 2)?, "undo": undo, "read_at": read_at(&[&kept])? }))
    };
    let path = format!("/merges/{first}/undo");
    let stale = undone(&[&second])?;
    ws.patch(&format!("{PEOPLE}/{kept}"), json!({ "tags": ["work"] }))?
        .ok()?;
    ws.post(&path, stale)?.refused(409, changed)?;
    ws.post(&path, undone(&[])?)?.status(400)?;
    let sent = undone(&[&second])?;
    ws.post(&path, sent.clone())?
        .same("/left", json!(["tags"]))?;
    ws.get(&format!("/merges/{second}"))?
        .same("/ciphertext", sent["undo"][0]["ciphertext"].clone())?;
    let sent = undone(&[])?;
    ws.post(&format!("/merges/{second}/undo"), sent.clone())?
        .same("/left", json!([]))?;
    ws.get(&format!("{PEOPLE}/{kept}"))?
        .same("/ciphertext", sent["record"]["ciphertext"].clone())?;
    if ids(&ws.get(PEOPLE)?).len() != 3 {
        return Err("Undo did not bring both back".into());
    }

    let ws = people(env)?;
    let a = person(&ws, json!({ "name": "Ana Bell" }))?;
    let b = person(&ws, json!({ "name": "Ana B" }))?;
    let garden = ws.create("/projects", json!({ "name": "Garden" }))?;
    let yard = ws.create("/projects", json!({ "name": "Yard" }))?;
    super::keys::encrypt_pages(env, &ws)?;
    let id = merged(&ws, RECORD, &a, &b)?;
    undo(&ws, &id)?.same("/left", json!([]))?;
    merged(&ws, "Project", &yard, &garden).map(|_| ())
}

/// The app can choose which value of a field the kept record gets, for the two
/// records as it read them, and have the name that loses kept as another name.
/// Undo gives both records back.
fn chosen(env: &Env) -> Outcome {
    let ws = people(env)?;
    let kept = person(
        &ws,
        json!({ "name": "Ana Bell", "company": "Bell Labs", "job": "Cook" }),
    )?;
    let old = person(
        &ws,
        json!({ "name": "Ana B", "company": "Cole", "job": "Baker" }),
    )?;
    let path = format!("{PEOPLE}/{kept}");
    let garden = ws.create(
        "/projects",
        json!({ "name": "Garden", "keyword": "garden" }),
    )?;
    let yard = ws.create("/projects", json!({ "name": "Yard", "keyword": "yard" }))?;
    let before = (saved(&ws, &path)?, ws.get("/projects")?.pluck("", "name"));
    let mut body = json!({ "record_type": RECORD, "from": old, "into": kept,
        "take": ["name", "company", "other_names"] });
    body["read_at"] = json!({ &kept: "2020-01-01T00:00:00.000Z" });
    ws.post("/merges", body.clone())?.status(409)?;
    body["read_at"] = json!({ &kept: ws.get(&path)?.at("/updated_at") });
    let made = ws.post("/merges", body)?;
    made.status(201)?;
    expect(
        "the kept person",
        saved(&ws, &path)?["data"].clone(),
        json!({ "name": "Ana B", "company": "Cole", "job": "Cook", "other_names": ["Ana Bell"] }),
    )?;
    undo(&ws, &aquamarine_contract::id_of(&made.body)?)?.same("/left", json!([]))?;
    expect("the person after Undo", saved(&ws, &path)?, before.0)?;

    let made = ws.post(
        "/merges",
        json!({ "record_type": "Project", "from": yard, "into": garden,
            "take": ["name", "keyword", "other_names"] }),
    )?;
    made.status(201)?;
    let project = ws.get("/projects")?;
    project.same("/0/name", json!("Yard"))?;
    project.same("/0/keyword", json!("yard"))?;
    project.same("/0/other_names", json!(["Garden"]))?;
    undo(&ws, &aquamarine_contract::id_of(&made.body)?)?.same("/left", json!([]))?;
    let after = ws.get("/projects")?.pluck("", "name");
    expect("the projects after Undo", json!(after), json!(before.1))
}

/// The ids that `connections` of `GET /about` names, sorted.
fn connected(ws: &Workspace, token: &str, record: &str) -> Result<Value, String> {
    let path = format!("/about?ref={record}");
    let account = ws.account();
    let found = (ws.env).call("GET", &path, Some(token), Some(&account), Body::None)?;
    found.ok()?;
    let mut ids = found.pluck("/connections", "id");
    ids.sort_by_key(Value::to_string);
    Ok(json!([found.at("/record/id"), ids]))
}

/// A note, a canvas, a task, an event, a talk and a goal that link a person or
/// a project link the kept one while a merge stands, whichever id one asks by,
/// and through a chain of two. Someone who saves what they read, with another
/// title, leaves the stored links, so that each Undo gives them back.
fn links_follow(env: &Env) -> Outcome {
    let ws = people(env)?;
    install(&ws, "goals")?;
    let named = |name: &str| person(&ws, json!({ "name": name }));
    let people = [named("Ana B")?, named("Ana C")?, named("Ana Bell")?];
    let lee = named("Lee Park")?;
    let project = |name: &str| ws.create("/projects", json!({ "name": name }));
    let projects = [project("Yard")?, project("Shed")?, project("Garden")?];
    let link = |id: &str| format!("people/{id}");
    let of_project = |id: &str| format!("aquamarine/project-{id}");
    let refs = [link(&people[0]), link(&lee)];

    let text = format!(
        "Lunch with [Ana](aquamarine:{}) in [the yard](aquamarine:{})",
        refs[0],
        of_project(&projects[0])
    );
    let note = ws.create("/pages", json!({ "title": "Friday", "body": text }))?;
    let card = json!({ "id": "a", "type": "text", "text": text, "x": 0, "y": 0,
        "width": 240, "height": 120 });
    let canvas = ws.create(
        "/pages",
        json!({ "title": "Party", "kind": "canvas",
            "body": json!({ "nodes": [card], "edges": [] }).to_string() }),
    )?;
    let task = ws.create("/tasks", json!({ "title": "Call", "record_refs": refs }))?;
    let event = ws.create(
        "/calendar_events",
        json!({ "title": "Lunch", "starts_at": "2027-03-05T12:00:00Z",
            "ends_at": "2027-03-05T13:00:00Z", "record_refs": refs,
            "extension_id": "people", "record_id": people[0] }),
    )?;
    const TALKS: &str = "/extensions/people/records/interactions";
    const GOALS: &str = "/extensions/goals/records/goals";
    let talk = ws.create(
        TALKS,
        json!({ "data": { "person_ids": [people[0], lee], "date": "2026-12-01",
            "kind": "call", "summary": "Paint" } }),
    )?;
    let goal = ws.create(
        GOALS,
        json!({ "data": { "title": "Plant", "project": of_project(&projects[0]) } }),
    )?;
    let sorted = |ids: &[&String]| {
        let mut ids: Vec<Value> = ids.iter().map(|id| json!(id)).collect();
        ids.sort_by_key(Value::to_string);
        json!(ids)
    };
    let listed = |path: &str| -> Result<Value, String> {
        let found = ws.get(path)?;
        found.ok()?;
        Ok(json!(ids(&found)))
    };
    let tool = |name: &str, args: Value| -> Result<Value, String> {
        let answer = super::mcp::call_tool(&ws, name, args)?;
        answer.same("/result/isError", json!(false))?;
        Ok(answer.at("/result/structuredContent").clone())
    };
    // `at`: how many merges of the chain stand.
    let check = |at: usize| -> Outcome {
        let (person, garden) = (&people[at], &projects[at]);
        let now = json!([link(person), link(&lee)]);
        ws.get(&format!("/tasks/{task}"))?
            .same("/record_refs", now.clone())?;
        let read = ws.get(&format!("/calendar_events/{event}"))?;
        read.same("/record_refs", now)?;
        read.same("/record_id", json!(person))?;
        ws.get(&format!("{TALKS}/{talk}"))?
            .same("/data/person_ids", json!([person, lee]))?;
        ws.get(&format!("{GOALS}/{goal}"))?
            .same("/data/project", json!(of_project(garden)))?;
        for (n, id) in people.iter().enumerate() {
            let one = |id: &String| if n <= at { json!([id]) } else { json!([]) };
            let both = if n <= at {
                sorted(&[&note, &canvas])
            } else {
                json!([])
            };
            let of = format!("reference={}", link(id));
            expect("the notes", listed(&format!("/pages?{of}"))?, both)?;
            expect("the tasks", listed(&format!("/tasks?{of}"))?, one(&task))?;
            let events = listed(&format!("/calendar_events?{of}"))?;
            expect("the events", events, one(&event))?;
            let made = listed(&format!(
                "/calendar_events?extension_id=people&record_id={id}"
            ))?;
            expect("the events made for them", made, one(&event))?;
            let talks = listed(&format!(
                "{TALKS}?filter=%7B%22person_ids%22:%5B%22{id}%22%5D%7D"
            ))?;
            expect("the talks", talks, one(&talk))?;
            let talks = tool(
                "people_interactions",
                json!({ "filter": { "person_ids": [id] } }),
            )?;
            let talks = talks["items"].as_array().map(Vec::len);
            expect(
                "the tool's talks",
                json!(talks),
                json!(usize::from(n <= at)),
            )?;
            let shown = if n <= at { person } else { id };
            let read = tool("people_get", json!({ "id": id }))?;
            expect("the tool's person", read["id"].clone(), json!(shown))?;
            let linking = if n <= at {
                sorted(&[&note, &canvas, &task, &event, &talk])
            } else {
                json!([])
            };
            let about = connected(&ws, &ws.token, &link(id))?;
            expect("about the person", about, json!([shown, linking]))?;
            let (id, shown) = (&projects[n], if n <= at { garden } else { &projects[n] });
            let linking = if n <= at {
                sorted(&[&note, &canvas, &goal])
            } else {
                json!([])
            };
            let about = connected(&ws, &ws.token, &of_project(id))?;
            expect("about the project", about, json!([shown, linking]))?;
        }
        let about = ws.get(&format!("/about?ref={}", link(person)))?;
        let rows = about.at("/connections").as_array().cloned();
        let mut rows = rows.into_iter().flatten();
        let row = rows.find(|row| row["id"] == json!(note));
        let passage = row.map(|row| row["passage"].clone());
        let line = json!("Lunch with Ana in the yard");
        expect("the note's line", json!(passage), line)?;
        let about = connected(&ws, &ws.token, &format!("task:{task}"))?;
        expect(
            "about the task",
            about,
            json!([task, sorted(&[person, &lee])]),
        )
    };
    let stored = || -> Result<Value, String> {
        let find = "SELECT to_jsonb(ARRAY[array_to_string(t.record_refs, ','), e.record_refs, \
             e.record_id]) FROM tasks t, calendar_events e WHERE t.id::text = $1 AND e.id::text = $2";
        env.scalar(
            sqlx::query_scalar(find)
                .bind(task.clone())
                .bind(event.clone()),
        )
    };
    let before = stored()?;
    check(0)?;
    let mut merges = Vec::new();
    for n in 0..2 {
        let person = merged(&ws, RECORD, &people[n], &people[n + 1])?;
        let project = merged(&ws, "Project", &projects[n], &projects[n + 1])?;
        merges.push([person, project]);
        check(n + 1)?;
    }

    for (path, title, links) in [
        (format!("/tasks/{task}"), "Call her", vec!["record_refs"]),
        (
            format!("/calendar_events/{event}"),
            "Dinner",
            vec!["record_refs", "record_id"],
        ),
    ] {
        let read = ws.get(&path)?;
        let mut sent = json!({ "title": title });
        for field in links {
            sent[field] = read.body[field].clone();
        }
        ws.patch(&path, sent)?.ok()?;
    }
    for (path, field, text) in [
        (format!("{TALKS}/{talk}"), "summary", "Paint and tiles"),
        (format!("{GOALS}/{goal}"), "why", "For the bees"),
    ] {
        let mut data = ws.get(&path)?.at("/data").clone();
        data[field] = json!(text);
        ws.patch(&path, json!({ "data": data }))?.ok()?;
    }
    tool(
        "tasks_update",
        json!({ "id": task, "record_refs": [link(&people[2]), link(&lee)] }),
    )?;
    tool(
        "people_update_interaction",
        json!({ "id": talk, "person_ids": [people[2], lee] }),
    )?;
    check(2)?;
    expect("the stored links", stored()?, before)?;

    // The kept person shows only to who may read People.
    let token = ws.scoped(&["read:tasks", "read:projects"])?;
    let path = format!("/about?ref={}", link(&people[0]));
    let account = ws.account();
    env.call("GET", &path, Some(&token), Some(&account), Body::None)?
        .status(404)?;
    let about = connected(&ws, &token, &format!("task:{task}"))?;
    expect("about the task without People", about, json!([task, []]))?;

    for n in [1, 0] {
        for id in &merges[n] {
            undo(&ws, id)?.same("/left", json!([]))?;
        }
        check(n)?;
    }
    Ok(())
}

/// The kept person's own link to the hidden one doesn't show, and saving the
/// person without it doesn't take it off.
fn own_links(env: &Env) -> Outcome {
    let ws = people(env)?;
    let old = person(&ws, json!({ "name": "Ana B" }))?;
    let lee = person(&ws, json!({ "name": "Lee Park" }))?;
    let friend = |id: &str| json!({ "person_id": id, "kind": "friend" });
    let kept = person(
        &ws,
        json!({ "name": "Ana Bell", "introduced_by": old,
            "relationships": [friend(&old), friend(&lee)] }),
    )?;
    let path = format!("{PEOPLE}/{kept}");
    let id = merged(&ws, RECORD, &old, &kept)?;
    let read = ws.get(&path)?;
    read.same("/data/introduced_by", Value::Null)?;
    read.same("/data/relationships", json!([friend(&lee)]))?;
    let sent = json!({ "relationships": [friend(&lee)], "introduced_by": null, "job": "Baker" });
    ws.patch(&path, json!({ "data": sent }))?.ok()?;
    undo(&ws, &id)?.same("/left", json!([]))?;
    let read = ws.get(&path)?;
    read.same("/data/job", json!("Baker"))?;
    read.same("/data/introduced_by", json!(old))?;
    let mut all = read.at("/data/relationships").as_array().cloned();
    let all = all.get_or_insert_default();
    all.sort_by_key(Value::to_string);
    let mut both = [friend(&old), friend(&lee)];
    both.sort_by_key(Value::to_string);
    expect("the relationships", json!(all), json!(both))
}

/// A list with equal items that links nobody is saved as it is sent, over PATCH
/// and with an extension's tool, while a merge stands elsewhere.
fn saved_lists(env: &Env) -> Outcome {
    const RECIPES: &str = "/extensions/recipes/records/recipes";
    let ws = people(env)?;
    install(&ws, "recipes")?;
    let old = person(&ws, json!({ "name": "Ana B" }))?;
    let kept = person(&ws, json!({ "name": "Ana Bell" }))?;
    merged(&ws, RECORD, &old, &kept)?;
    let steps = |steps: &[&str]| -> Value {
        steps
            .iter()
            .map(|step| json!({ "instruction": step }))
            .collect::<Vec<_>>()
            .into()
    };
    let recipe = ws.create(
        RECIPES,
        json!({ "data": { "name": "Rolls", "steps": steps(&["Stir", "Bake", "Stir"]) } }),
    )?;
    let path = format!("{RECIPES}/{recipe}");
    let sent = steps(&["Stir", "Bake", "Stir", "Eat"]);
    ws.patch(&path, json!({ "data": { "steps": sent } }))?
        .same("/data/steps", sent.clone())?;
    let sent = steps(&["Stir", "Stir", "Eat", "Stir", "Stir"]);
    let answer = super::mcp::call_tool(
        &ws,
        "recipes_update",
        json!({ "id": recipe, "steps": sent }),
    )?;
    answer.same("/result/isError", json!(false))?;
    ws.get(&path)?.same("/data/steps", sent)
}

/// An edit of a link that stands for the kept person and two merged ones is
/// made in the link to each, over PATCH and with an extension's tool, and each
/// Undo gives a person its own link back.
fn edited_link(env: &Env) -> Outcome {
    let ws = people(env)?;
    let named = |name: &str| person(&ws, json!({ "name": name }));
    let (first, second) = (named("Ana B")?, named("Ana C")?);
    let kept = named("Ana Bell")?;
    let is = |id: &str, kind: &str| json!({ "person_id": id, "kind": kind });
    for tool in [false, true] {
        let friends = [&kept, &first, &second].map(|id| is(id, "friend"));
        let pat = person(&ws, json!({ "name": "Pat Lee", "relationships": friends }))?;
        let path = format!("{PEOPLE}/{pat}");
        let merges = [
            merged(&ws, RECORD, &first, &kept)?,
            merged(&ws, RECORD, &second, &kept)?,
        ];
        ws.get(&path)?
            .same("/data/relationships", json!([is(&kept, "friend")]))?;
        let sent = json!([is(&kept, "sibling")]);
        if tool {
            let args = json!({ "id": pat, "relationships": sent });
            super::mcp::call_tool(&ws, "people_update", args)?
                .same("/result/isError", json!(false))?;
        } else {
            ws.patch(&path, json!({ "data": { "relationships": sent } }))?
                .same("/data/relationships", sent.clone())?;
        }
        for merge in &merges {
            undo(&ws, merge)?.same("/left", json!([]))?;
        }
        let all = [&kept, &first, &second].map(|id| is(id, "sibling"));
        ws.get(&path)?.same("/data/relationships", json!(all))?;
        let pat = json!([pat]);
        for id in [&kept, &first, &second] {
            let about = connected(&ws, &ws.token, &format!("people/{id}"))?;
            // The first round's person links them too.
            let links = about[1].as_array().is_some_and(|ids| ids.contains(&pat[0]));
            expect("about lists the person", json!(links), json!(true))?;
        }
    }
    Ok(())
}

/// Of two people's birthdays only the kept one's is in the calendar, on Today
/// and in search while they are merged. People still gets both of them for the
/// person, its own first.
fn birthdays(env: &Env) -> Outcome {
    let ws = people(env)?;
    let birthday = |name: &str| -> Result<[String; 2], String> {
        let id = person(&ws, json!({ "name": name, "birthday": "--04-12" }))?;
        let event = ws.create(
            "/calendar_events",
            json!({ "title": format!("Birthday of {name}"), "all_day": true,
                "starts_at": "2026-04-12T00:00:00Z", "ends_at": "2026-04-13T00:00:00Z",
                "recurrence": "yearly", "extension_id": "people", "record_id": id }),
        )?;
        Ok([id, event])
    };
    let [old, old_day] = birthday("Ana B")?;
    let [kept, kept_day] = birthday("Ana Bell")?;
    let shown = |expected: &[&String]| -> Outcome {
        let mut expected: Vec<Value> = expected.iter().map(|id| json!(id)).collect();
        expected.sort_by_key(Value::to_string);
        for (path, list) in [
            ("/calendar?from=2027-04-12&to=2027-04-12", "/days/0/events"),
            ("/today?date=2027-04-12", "/events"),
            ("/search?q=birthday", "/events"),
            ("/calendar_events?extension_id=people", ""),
        ] {
            let mut found = ws.get(path)?.pluck(list, "id");
            found.sort_by_key(Value::to_string);
            expect(path, json!(found), json!(expected))?;
        }
        let found = super::mcp::call_tool(&ws, "search", json!({ "query": "birthday" }))?;
        let mut found = found.pluck("/result/structuredContent/events", "id");
        found.sort_by_key(Value::to_string);
        expect("the search tool", json!(found), json!(expected))
    };
    shown(&[&old_day, &kept_day])?;
    let id = merged(&ws, RECORD, &old, &kept)?;
    shown(&[&kept_day])?;
    let of = |id: &str| format!("/calendar_events?extension_id=people&record_id={id}");
    for id in [&old, &kept] {
        let found = ws.get(&of(id))?;
        expect(
            "both",
            json!(found.pluck("", "id")),
            json!([kept_day, old_day]),
        )?;
        expect(
            "their person",
            json!(found.pluck("", "record_id")),
            json!([kept, kept]),
        )?;
    }
    undo(&ws, &id)?.ok()?;
    shown(&[&old_day, &kept_day])?;
    // The only one stays, now for the kept person.
    ws.delete(&format!("/calendar_events/{kept_day}"))?.ok()?;
    merged(&ws, RECORD, &old, &kept)?;
    shown(&[&old_day])?;
    // Two events that only have the same rule are two things to do.
    let mut made = Vec::new();
    for (rule, all_day) in [("weekly", true), ("yearly", false)] {
        for (day, id) in [("2026-04-12", &old), ("2026-04-14", &kept)] {
            made.push(ws.create(
                "/calendar_events",
                json!({ "title": "Coffee", "all_day": all_day, "recurrence": rule,
                    "starts_at": format!("{day}T00:00:00Z"),
                    "ends_at": format!("{day}T23:00:00Z"),
                    "extension_id": "people", "record_id": id }),
            )?);
        }
    }
    made.sort();
    let mut found = ws.get("/search?q=coffee")?.pluck("/events", "id");
    found.sort_by_key(Value::to_string);
    expect("the other repeating events", json!(found), json!(made))
}

/// A saved view's calendar feed on a hidden project has the tasks that moved.
/// An add tool finds a talk with the hidden person when it is told of the kept
/// one.
fn views_and_checks(env: &Env) -> Outcome {
    let ws = people(env)?;
    let project = |name: &str| ws.create("/projects", json!({ "name": name }));
    let (yard, garden) = (project("Yard")?, project("Garden")?);
    ws.create(
        "/tasks",
        json!({ "title": "Dig", "project_id": yard, "due_on": "2030-01-05" }),
    )?;
    let view = json!({ "name": "Yard", "source": { "kind": "tasks" }, "kind": "table",
        "filter": { "project_id": yard } });
    ws.patch(
        "/me",
        json!({ "preferences": { "saved_views": { "yard": view } } }),
    )?
    .ok()?;
    let made = ws.post("/view_feeds", json!({ "view_id": "yard" }))?;
    made.status(201)?;
    let url = made.at("/url").as_str().unwrap_or_default();
    let path = url.find("/feeds/views/").map(|at| url[at..].to_string());
    let path = path.ok_or("the feed has no link")?;
    let digs = || -> Result<bool, String> {
        let feed = env.call_raw("GET", &path)?;
        feed.status(200)?;
        Ok(String::from_utf8_lossy(&feed.bytes).contains("SUMMARY:Dig"))
    };
    for merge in [false, true] {
        if merge {
            merged(&ws, "Project", &yard, &garden)?;
        }
        if !digs()? {
            return Err(format!("merged {merge}: the feed lacks the task"));
        }
    }

    let old = person(&ws, json!({ "name": "Ana B" }))?;
    let kept = person(&ws, json!({ "name": "Ana Bell" }))?;
    let talk = |id: &str| json!({ "person_ids": [id], "date": "2026-12-01", "kind": "call" });
    ws.create(
        "/extensions/people/records/interactions",
        json!({ "data": talk(&old) }),
    )?;
    merged(&ws, RECORD, &old, &kept)?;
    let answer = super::mcp::call_tool(&ws, "people_log_interaction", talk(&kept))?;
    let told = answer.at("/result/content/0/text").to_string();
    if !told.contains("already has") {
        return Err(format!("a second talk with the kept person: {told}"));
    }
    Ok(())
}
