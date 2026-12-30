//! /collections: collections made without an extension's code.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};

use super::mcp::{call_tool, structured};
use super::{Case, case, crossed_on};

pub const CASES: &[Case] = &[
    case("collections/made-by-a-member", made_by_a_member),
    case("collections/two-devices-add-at-once", two_add_at_once),
    case("collections/removed-field-unseen", removed_field_unseen),
    case("collections/refused", refused),
    case("collections/deleted-with-workspace", deleted_with_workspace),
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
