//! A record that an extension already has is not added a second time.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::people_pages::{call, device_run, with_model};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("existing/told-instead", told_instead),
    case("existing/accepted-once", accepted_once),
];

const PEOPLE: &str = "/extensions/people/records/people";

fn workflow(ws: &Workspace, level: &str) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": "File things", "instructions": "File them.", "runs_on": "device", "level": level }),
    )
}

/// The waiting changes, as (id, arguments).
fn proposed(ws: &Workspace) -> Result<Vec<(String, Value)>, String> {
    let needs = ws.get("/needs")?;
    needs.ok()?;
    Ok(needs.body["items"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|item| item["actions"].as_array().cloned().unwrap_or_default())
        .filter(|a| a["status"] == json!("proposed"))
        .map(|a| {
            let id = a["id"].as_str().unwrap_or_default().to_string();
            (id, a["arguments"].clone())
        })
        .collect())
}

/// In each collection, a run that adds a record it already has is told that
/// record's id and adds nothing, until it says that this one is separate.
/// The changed price of a subscription is saved as an update.
fn told_instead(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    for id in [
        "subscriptions",
        "entities",
        "recipes",
        "citations",
        "studio",
        "flashcards",
    ] {
        super::extensions::install(&ws, id)?;
    }
    let paid = |name: &str, amount: u32| {
        json!({ "name": name, "amount": amount, "currency": "USD", "cycle": "monthly",
            "next_renewal": "2027-01-04" })
    };
    let steps = json!([{ "instruction": "Simmer" }]);
    for (collection, tool, saved, again) in [
        (
            "subscriptions/records/subscriptions",
            "subscriptions_add",
            paid("Fly.io hosting for the sign-up site", 5),
            paid("fly io", 7),
        ),
        (
            "people/records/people",
            "people_add",
            json!({ "name": "Samantha Ito", "nickname": "Sam" }),
            json!({ "name": "sam" }),
        ),
        (
            "entities/records/entities",
            "entities_add",
            json!({ "name": "Café Zoë", "kind": "place" }),
            json!({ "name": "cafe zoe", "kind": "place" }),
        ),
        (
            "recipes/records/recipes",
            "recipes_import",
            json!({ "name": "Nan's pork and cabbage dumplings", "steps": steps }),
            json!({ "name": "Nan's dumplings", "steps": steps }),
        ),
        (
            "citations/records/refs",
            "citations_add",
            json!({ "title": "Attention", "doi": "10.1000/xyz" }),
            json!({ "title": "The paper", "doi": "10.1000/XYZ" }),
        ),
        (
            "studio/records/references",
            "studio_references_add",
            json!({ "title": "Harbour at dusk" }),
            json!({ "title": "Harbour, at dusk" }),
        ),
        (
            "flashcards/records/cards",
            "flashcards_add",
            json!({ "front": "2 + 2", "back": "4" }),
            json!({ "front": "2 + 2", "back": "4" }),
        ),
    ] {
        let run = device_run(&ws, &workflow(&ws, "auto")?)?;
        let path = format!("/extensions/{collection}");
        let id = ws.create(&path, json!({ "data": saved }))?;
        let told = call(&ws, &run, tool, again.clone())?;
        let ids = ws.get(&path)?.pluck("", "id");
        if !told.contains(&id) || ids != [json!(id)] {
            return Err(format!("{tool} answered {told:?}, the records are {ids:?}"));
        }
        let mut separate = again.clone();
        separate["separate"] = json!(true);
        call(&ws, &run, tool, separate)?;
        let all = ws.get(&path)?.pluck("", "data");
        if all.len() != 2 || !all.contains(&again) {
            return Err(format!("a separate {tool} left {all:?}"));
        }
        if tool == "subscriptions_add" {
            call(
                &ws,
                &run,
                "subscriptions_update",
                json!({ "id": id, "amount": 7 }),
            )?;
            ws.get(&format!("{path}/{id}"))?
                .same("/data/amount", json!(7))?;
        }
    }
    Ok(())
}

/// A person who waits to be added is not proposed again by another
/// workflow. Accepting is refused once someone else added them, and two
/// who share a name can both be accepted.
fn accepted_once(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let add = |run: &str, arguments: Value| call(&ws, run, "people_add", arguments);
    let run = device_run(&ws, &workflow(&ws, "ask")?)?;
    add(&run, json!({ "name": "Noor Haddad" }))?;
    let other = device_run(&ws, &workflow(&ws, "ask")?)?;
    let told = add(&other, json!({ "name": "noor haddad" }))?;
    let waiting = proposed(&ws)?;
    if !told.contains("already waits") || waiting.len() != 1 {
        return Err(format!("told {told:?}, waiting: {waiting:?}"));
    }
    ws.create(PEOPLE, json!({ "data": { "name": "Noor  Haddad" } }))?;
    ws.post(&format!("/ai/actions/{}/apply", waiting[0].0), json!({}))?
        .refused(409, "People already has this one: “Noor Haddad”.")?;
    ws.post(&format!("/ai/actions/{}/reject", waiting[0].0), json!({}))?
        .ok()?;

    add(&run, json!({ "name": "Ana Silva" }))?;
    add(&run, json!({ "name": "Ana Silva", "separate": true }))?;
    let waiting = proposed(&ws)?;
    let ana = json!({ "name": "Ana Silva" });
    if waiting.len() != 2 || waiting.iter().any(|(_, a)| a != &ana) {
        return Err(format!("the two are {waiting:?}"));
    }
    for (id, _) in &waiting {
        ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
            .same("/status", json!("applied"))?;
    }
    Ok(())
}
