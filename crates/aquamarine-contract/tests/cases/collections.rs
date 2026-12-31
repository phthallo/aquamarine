//! /collections: collections made without an extension's code.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};

use super::agent_access::suggest;
use super::asked_twice::{ask, says};
use super::mcp::{call_tool, structured};
use super::{Case, case, crossed_on, keys, run_job};

pub const CASES: &[Case] = &[
    case("collections/made-by-a-member", made_by_a_member),
    case("collections/two-devices-add-at-once", two_add_at_once),
    case("collections/removed-field-unseen", removed_field_unseen),
    case("collections/refused", refused),
    case("collections/older-extension", older_extension),
    case("collections/deleted-with-workspace", deleted_with_workspace),
    case("collections/type-of-5000-records", type_of_5000_records),
    case("collections/gone-after-30-days", gone_after_30_days),
    case("collections/undo-loses-no-value", undo_loses_no_value),
    case("collections/person-renamed-since", person_renamed_since),
    case(
        "collections/encrypted-while-changed",
        encrypted_while_changed,
    ),
];

/// "Lent books" with Book, Who has it and Back by, and the records `rows`.
fn books(ws: &Workspace, rows: Value) -> Result<String, String> {
    ws.create(
        "/collections",
        json!({
            "name": "Lent books", "singular": "book", "icon": "book",
            "fields": [
                { "name": "Book", "type": "text" },
                { "name": "Who has it", "type": "person" },
                { "name": "Back by", "type": "date", "due": true },
            ],
            "records": rows,
        }),
    )
}

fn records(id: &str) -> String {
    format!("/extensions/{id}/records/records")
}

fn tool(id: &str, action: &str) -> String {
    format!("{}_{action}", id.replace('-', "_"))
}

/// A plain member of `ws`, as a function that makes their calls.
fn member<'a>(
    env: &'a Env,
    ws: &'a Workspace,
) -> Result<impl Fn(&str, &str, Value) -> Result<Resp, String> + 'a, String> {
    let (_, user, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, user.ok_or("no user")?, 0)?;
    Ok(move |method: &str, path: &str, body: Value| {
        env.call(
            method,
            path,
            Some(&token),
            Some(&ws.account()),
            Body::Json(&body),
        )
    })
}

fn made_by_a_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let lee = member(env, &ws)?;
    let made = lee(
        "POST",
        "/collections",
        json!({
            "name": "Lent books", "singular": "book",
            "fields": [{ "name": "Book", "type": "text" }, { "name": "Buch für wen?", "type": "person" },
                { "name": "返却日", "type": "date", "due": true }, { "name": "Name", "type": "text" }],
            "records": [["Dune", "Bob", "2027-01-31"], ["Emma", null, null]],
        }),
    )?;
    made.status(201)?;
    made.same(
        "/order",
        json!(["title", "buch_f_r_wen", "field_1", "name_2"]),
    )?;
    let id = made.at("/id").as_str().ok_or("no id")?.to_string();
    lee("GET", &records(&id), Value::Null)?.same("/1/data/buch_f_r_wen", json!("Bob"))?;
    // Another member sees it, and may change its fields but not delete it.
    let max = member(env, &ws)?;
    max("GET", "/collections", Value::Null)?.same("/0/can_delete", json!(false))?;
    max(
        "PATCH",
        &format!("/collections/{id}"),
        json!({ "name": "Books" }),
    )?
    .ok()?;
    max("DELETE", &format!("/collections/{id}"), Value::Null)?.status(403)?;
    let path = format!("/collections/{id}");
    lee("DELETE", &path, Value::Null)?.status(204)?;
    lee("GET", &records(&id), Value::Null)?.status(404)?;
    let activity = lee("GET", "/activity", Value::Null)?;
    if activity.body.to_string().contains("Dune") {
        return Err(format!(
            "Activity shows a deleted collection: {}",
            activity.body
        ));
    }
    lee("POST", &format!("{path}/restore"), json!({}))?.same("/name", json!("Books"))?;
    lee("GET", &records(&id), Value::Null)?.same("/1/data/title", json!("Dune"))?;
    // A token that only reads or suggests changes nothing, and one of another
    // workspace finds nothing.
    for scopes in [
        &["read:extensions"][..],
        &["read:extensions", "suggest:extensions"],
        &["read:extensions", &format!("write:extensions:{id}")],
    ] {
        let token = env.session(ws.identity_id, Some(scopes), Some(ws.account_id))?;
        for (method, path) in [("PATCH", path.clone()), ("DELETE", path.clone())] {
            let body = json!({ "name": "Taken" });
            env.call(
                method,
                &path,
                Some(&token),
                Some(&ws.account()),
                Body::Json(&body),
            )?
            .status(403)?;
        }
    }
    let other = env.workspace()?;
    other
        .patch(&path, json!({ "name": "Taken" }))?
        .status(404)?;
    other.delete(&path)?.status(404)?;
    other
        .post(&format!("{path}/restore"), json!({}))?
        .status(404)
}

fn two_add_at_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = books(&ws, json!([]))?;
    let row: uuid::Uuid = env.scalar(
        sqlx::query_scalar("SELECT id FROM extension_installs WHERE extension_id = $1")
            .bind(id.clone()),
    )?;
    let path = format!("/collections/{id}");
    let add = |name: &'static str| {
        let (ws, path) = (&ws, &path);
        move || ws.patch(path, json!({ "add": [{ "name": name, "type": "text" }] }))
    };
    let (first, second) = crossed_on(
        env,
        "extension_installs",
        &row.to_string(),
        add("Shelf"),
        add("Colour"),
    )?;
    first.ok()?;
    second.ok()?;
    ws.get("/collections")?.same(
        "/0/order",
        json!(["title", "who_has_it", "back_by", "shelf", "colour"]),
    )
}

fn removed_field_unseen(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = books(&ws, json!([["Dune", "Zebediah", "2027-01-31"]]))?;
    let list = records(&id);
    let record = ws
        .get(&list)?
        .at("/0/id")
        .as_str()
        .unwrap_or_default()
        .to_string();
    let changed = call_tool(
        &ws,
        &tool(&id, "update"),
        json!({ "id": record, "who_has_it": "Zebedee" }),
    )?;
    structured(&changed)?;
    let suggests = ws.scoped(&["read:extensions", "suggest:extensions"])?;
    let args = json!({ "id": record, "who_has_it": "Zebedias" });
    let refused = suggest(&ws, &suggests, &tool(&id, "update"), args)?;
    ws.post(&format!("/ai/actions/{refused}/reject"), json!({}))?
        .ok()?;
    let path = format!("/collections/{id}");
    ws.patch(&path, json!({ "remove": ["who_has_it"] }))?.ok()?;
    let unseen = |what: &str, resp: Resp| match resp.body.to_string().contains("Zebed") {
        true => Err(format!("{what} shows the value: {}", resp.body)),
        false => Ok(()),
    };
    unseen("the list", ws.get(&list)?)?;
    unseen("the record", ws.get(&format!("{list}/{record}"))?)?;
    ws.get(&format!("{list}?query=zebed"))?
        .same("", json!([]))?;
    unseen("the tool", call_tool(&ws, &tool(&id, "list"), json!({}))?)?;
    let found = call_tool(&ws, &tool(&id, "list"), json!({ "query": "zebed" }))?;
    if structured(&found)?["items"] != json!([]) {
        return Err("the tool finds the record by the value".into());
    }
    unseen("Activity", ws.get("/activity")?)?;
    unseen("what was refused", ws.get("/corrections")?)?;
    // A save by someone who doesn't know the field keeps its value.
    ws.patch(
        &format!("{list}/{record}"),
        json!({ "data": { "title": "Dune 2" } }),
    )?
    .same(
        "/data",
        json!({ "title": "Dune 2", "back_by": "2027-01-31" }),
    )?;
    ws.patch(&path, json!({ "restore": ["who_has_it"] }))?
        .same("/order", json!(["title", "who_has_it", "back_by"]))?;
    ws.get(&list)?.same("/0/data/who_has_it", json!("Zebedee"))
}

fn refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.put(
        "/extensions/own-3f2a91c4",
        json!({ "name": "Books", "version": "1.0.0", "collections": {}, "tools": [] }),
    )?
    .refused(
        422,
        "own-* is reserved for collections made without an extension",
    )?;
    let id = books(&ws, json!([]))?;
    ws.delete(&format!("/extensions/{id}"))?.status(422)?;
    for date in ["12 Nov", "--11-12", "2027-02-30"] {
        ws.post(
            &records(&id),
            json!({ "data": { "title": "Dune", "back_by": date } }),
        )?
        .refused(422, "Back by must be a date like 2027-01-31")?;
    }
    let path = format!("/collections/{id}");
    let many: Vec<Value> = (0..27)
        .map(|n| json!({ "name": format!("Field {n}"), "type": "text" }))
        .collect();
    ws.patch(&path, json!({ "add": many }))?.ok()?;
    ws.patch(
        &path,
        json!({ "add": [{ "name": "One more", "type": "text" }] }),
    )?
    .refused(422, "Lent books has 30 fields already")?;
    ws.patch(
        &path,
        json!({ "change": [{ "field": "back_by", "name": "BOOK" }] }),
    )?
    .refused(422, "Lent books already has Book")?;
    for _ in 1..20 {
        books(&ws, json!([]))?;
    }
    let one_more =
        json!({ "name": "More", "singular": "one", "fields": [{ "name": "A", "type": "text" }] });
    ws.post("/collections", one_more.clone())?
        .refused(422, "This workspace has 20 collections of its own already")?;
    // Nor by putting one back once another took its place.
    ws.delete(&path)?.status(204)?;
    ws.post("/collections", one_more)?.status(201)?;
    ws.post(&format!("{path}/restore"), json!({}))?.status(422)
}

/// An extension that had such an id before it was reserved keeps its records
/// whole and can still be removed.
fn older_extension(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = "own-3f2a91c4";
    env.exec(
        sqlx::query(
            "INSERT INTO extension_installs (account_id, extension_id, name, version, \
             declaration, encrypted_collections, created_at, updated_at) VALUES ($1, $2, 'Mine', \
             '1.0.0', '{\"collections\": {\"things\": {\"schema\": {\"type\": \"object\"}}}, \
             \"tools\": []}', '{}', now(), now())",
        )
        .bind(ws.account_id)
        .bind(id),
    )?;
    let list = format!("/extensions/{id}/records/things");
    let lamp = ws.create(&list, json!({ "data": { "name": "Lamp" } }))?;
    let edit = json!({ "data": { "colour": "red" } });
    ws.patch(&format!("{list}/{lamp}"), edit)?
        .same("/data", json!({ "name": "Lamp", "colour": "red" }))?;
    ws.get("/collections")?.same("", json!([]))?;
    ws.patch(&format!("/collections/{id}"), json!({ "name": "Taken" }))?
        .status(404)?;
    ws.delete(&format!("/extensions/{id}"))?.status(204)
}

fn deleted_with_workspace(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = books(&ws, json!([["Dune"]]))?;
    ws.delete(&format!("/collections/{id}"))?.status(204)?;
    ws.delete(&format!("/accounts/{}", ws.account()))?.ok()?;
    let left: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT (SELECT count(*) FROM removed_collections WHERE account_id = $1) \
             + (SELECT count(*) FROM extension_records WHERE account_id = $1)",
        )
        .bind(ws.account_id),
    )?;
    match left {
        0 => Ok(()),
        _ => Err(format!("{left} rows are left")),
    }
}

/// Undo of an AI change puts back what the change did, and no field that got
/// another type or was put back meanwhile loses its value.
fn undo_loses_no_value(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = books(&ws, json!([["Dune", "Bob", "2027-01-31"]]))?;
    let path = format!("/collections/{id}");
    let record = ws.get(&records(&id))?.at("/0/id").clone();
    let at = format!("{}/{}", records(&id), record.as_str().unwrap_or_default());
    let undo = || -> Outcome {
        let actions = ws.get("/ai/actions")?;
        let action = actions.at("/0/id").as_str().unwrap_or_default();
        ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
            .ok()
    };
    // The date is edited as text, which no longer fits the first type.
    ws.patch(
        &path,
        json!({ "change": [{ "field": "back_by", "type": "text" }] }),
    )?
    .ok()?;
    ws.patch(&at, json!({ "data": { "back_by_2": "in spring" } }))?
        .ok()?;
    let delete = json!({ "id": record });
    structured(&call_tool(&ws, &tool(&id, "delete"), delete)?)?;
    undo()?;
    ws.get(&at)?.same("/data/back_by_2", json!("in spring"))?;
    // A field is put back after a change that was made without it.
    ws.patch(&path, json!({ "remove": ["who_has_it"] }))?.ok()?;
    let edit = json!({ "id": record, "title": "Dune 2" });
    structured(&call_tool(&ws, &tool(&id, "update"), edit)?)?;
    ws.patch(&path, json!({ "restore": ["who_has_it"] }))?
        .ok()?;
    undo()?;
    ws.get(&at)?.same(
        "/data",
        json!({ "title": "Dune", "who_has_it": "Bob", "back_by_2": "in spring" }),
    )
}

/// A person field that was text for a while still names its person, whose own
/// name changed meanwhile, but in the record where the text was edited.
fn person_renamed_since(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.put("/extensions/people", super::extensions::manifest("people")?)?
        .ok()?;
    let people = "/extensions/people/records/people";
    let person = |name: &str| ws.create(people, json!({ "data": { "name": name } }));
    let lee = person("Lee")?;
    let max = person("Max")?;
    let (to_lee, to_max) = (format!("people/{lee}"), format!("people/{max}"));
    let id = books(&ws, json!([["Dune", to_lee], ["Emma", to_max]]))?;
    let list = records(&id);
    let listed = ws.get(&list)?;
    let at = |title: &str| -> String {
        let rows = listed.body.as_array().into_iter().flatten();
        let mut found = rows.filter(|row| row["data"]["title"] == title);
        let id = found.next().map_or(&Value::Null, |row| &row["id"]);
        format!("{list}/{}", id.as_str().unwrap_or_default())
    };
    let path = format!("/collections/{id}");
    ws.patch(
        &path,
        json!({ "change": [{ "field": "who_has_it", "type": "text" }] }),
    )?
    .ok()?;
    ws.patch(
        &format!("{people}/{lee}"),
        json!({ "data": { "name": "Leo" } }),
    )?
    .ok()?;
    ws.patch(&at("Dune"), json!({ "data": { "back_by": "2027-01-31" } }))?
        .ok()?;
    ws.patch(&at("Emma"), json!({ "data": { "who_has_it_2": "Ann" } }))?
        .ok()?;
    ws.patch(&path, json!({ "restore": ["who_has_it"] }))?
        .ok()?;
    ws.get(&at("Dune"))?
        .same("/data/who_has_it", json!(to_lee))?;
    ws.get(&at("Emma"))?.same("/data/who_has_it", json!("Ann"))
}

/// What a device read before a field came back would replace its values.
fn encrypted_while_changed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = books(&ws, json!([["Dune", "Bob", "2027-01-31"]]))?;
    let path = format!("/collections/{id}");
    ws.patch(&path, json!({ "remove": ["who_has_it"] }))?.ok()?;
    keys::encrypt_after(env, &ws, (&id, "records"), || {
        ws.patch(&path, json!({ "restore": ["who_has_it"] }))?.ok()
    })?
    .refused(
        409,
        "The fields of Lent books changed a moment ago. Try again in 5 minutes.",
    )?;
    ws.get(&records(&id))?
        .same("/0/data/who_has_it", json!("Bob"))
}

/// A new type for a field of 5,000 records in one call, while another device
/// that doesn't know of it yet writes to the field.
fn type_of_5000_records(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = books(&ws, json!([["Dune", "Bob", "2027-01-31"]]))?;
    env.exec(
        sqlx::query(
            "INSERT INTO extension_records (account_id, extension_id, collection, data, created_at, updated_at) \
             SELECT account_id, extension_id, collection, data, created_at, updated_at \
             FROM extension_records, generate_series(2, 5000) WHERE extension_id = $1",
        )
        .bind(id.clone()),
    )?;
    let path = format!("/collections/{id}");
    let list = records(&id);
    let first = ws.get(&format!("{list}?limit=1"))?;
    let record = format!("{list}/{}", first.at("/0/id").as_str().unwrap_or_default());
    let number = json!({ "change": [{ "field": "back_by", "type": "text" }] });
    let started = std::time::Instant::now();
    let (typed, wrote) = std::thread::scope(|scope| {
        let typed = scope.spawn(|| ws.patch(&path, number));
        let wrote = ws.patch(&record, json!({ "data": { "back_by": "2027-02-01" } }));
        (typed.join(), wrote)
    });
    let took = started.elapsed();
    typed
        .map_err(|_| "the request panicked".to_string())??
        .ok()?;
    wrote?.ok()?;
    if took.as_secs() >= 5 {
        return Err(format!("5,000 records took {took:?}"));
    }
    ws.get(&record)?.same(
        "/data",
        json!({ "title": "Dune", "who_has_it": "Bob", "back_by_2": "2027-02-01" }),
    )?;
    // The others didn't move to the top of what changed last.
    let rest = ws.get(&format!("{list}?limit=1&offset=4999"))?;
    rest.same("/0/data/back_by_2", json!("2027-01-31"))?;
    rest.same("/0/updated_at", first.at("/0/updated_at").clone())?;
    // As a number, no date fits, which the server says before it is done.
    let number = json!({ "change": [{ "field": "back_by_2", "type": "number" }], "dry": true });
    ws.patch(&path, number)?.same(
        "",
        json!({ "values": 5000, "titles": ["Dune", "Dune", "Dune"] }),
    )?;
    ws.patch(&path, json!({ "restore": ["back_by"] }))?
        .same("/order", json!(["title", "who_has_it", "back_by"]))?;
    ws.get(&record)?.same("/data/back_by", json!("2027-02-01"))
}

fn gone_after_30_days(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let kept = books(&ws, json!([["Dune", "Zebediah", "2027-01-31"]]))?;
    let deleted = books(&ws, json!([["Emma"]]))?;
    let path = format!("/collections/{kept}");
    let record = ws.get(&records(&kept))?.at("/0/id").clone();
    let edit = json!({ "id": record, "who_has_it": "Zebedee" });
    structured(&call_tool(&ws, &tool(&kept, "update"), edit)?)?;
    // A run that is shown the record, and calls no tool of the collection.
    let shown = format!("{kept}/records/{}", record.as_str().unwrap_or_default());
    let context = json!({ "records": [shown] });
    ask(&ws, "Who has this?", context, &[says("Ask them.")])?;
    let told = || -> Result<bool, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT COALESCE(bool_or(transcript::text LIKE '%Zebed%'), false) \
                 FROM ai_runs WHERE account_id = $1",
            )
            .bind(ws.account_id),
        )
    };
    if !told()? {
        return Err("the run wasn't shown the record".into());
    }
    ws.patch(&path, json!({ "remove": ["who_has_it"] }))?.ok()?;
    ws.patch(&path, json!({ "remove": ["back_by"] }))?.ok()?;
    ws.delete(&format!("/collections/{deleted}"))?.status(204)?;
    let age = |days: i32| {
        env.exec(
            sqlx::query(
                "UPDATE extension_installs SET declaration = jsonb_set(declaration, \
                 '{collections,records,removed,who_has_it,at}', to_jsonb(to_char(now() AT TIME ZONE 'UTC' \
                 - make_interval(days => $2), 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))) WHERE extension_id = $1",
            )
            .bind(kept.clone())
            .bind(days),
        )?;
        env.exec(
            sqlx::query("UPDATE removed_collections SET removed_at = now() - make_interval(days => $2) WHERE extension_id = $1")
                .bind(deleted.clone())
                .bind(days),
        )
    };
    let rows = || -> Result<i64, String> {
        env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM extension_records WHERE extension_id = $1")
                .bind(deleted.clone()),
        )
    };
    age(29)?;
    run_job(env, "SessionCleanupJob", json!({}))?;
    if rows()? != 1 {
        return Err("a collection went before its 30 days".into());
    }
    ws.patch(&path, json!({ "restore": ["who_has_it"] }))?
        .ok()?;
    ws.get(&records(&kept))?
        .same("/0/data/who_has_it", json!("Zebedee"))?;
    ws.patch(&path, json!({ "remove": ["who_has_it"] }))?.ok()?;
    age(31)?;
    run_job(env, "SessionCleanupJob", json!({}))?;
    if rows()? != 0 {
        return Err("the records of a deleted collection are left".into());
    }
    ws.post(&format!("/collections/{deleted}/restore"), json!({}))?
        .status(404)?;
    ws.patch(&path, json!({ "restore": ["who_has_it"] }))?
        .refused(
            422,
            "This field of Lent books was removed more than 30 days ago, so it is gone",
        )?;
    let actions: String = env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(string_agg(a::text, ''), '') FROM ai_actions a WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    if actions.is_empty() || actions.contains("Zebed") {
        return Err(format!("the AI's earlier change keeps: {actions}"));
    }
    if told()? {
        return Err("what a run was told keeps the value".into());
    }
    // Another field of the same name starts empty, and the field that was
    // removed later still comes back.
    let again =
        json!({ "add": [{ "name": "Who has it", "type": "person" }], "restore": ["back_by"] });
    ws.patch(&path, again)?.ok()?;
    ws.get(&records(&kept))?.same(
        "/0/data",
        json!({ "title": "Dune", "back_by": "2027-01-31" }),
    )
}
