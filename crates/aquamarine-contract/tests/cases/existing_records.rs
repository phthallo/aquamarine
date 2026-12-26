//! A record that an extension already has is not added a second time.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::people_pages::{call, device_run, with_model};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("existing/told-instead", told_instead),
    case("existing/other-name-and-address", other_name_and_address),
    case("existing/shared-address-asks", shared_address_asks),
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

/// A run that adds a record under another name of one that is there, or with
/// its email address or GitHub name, is told of that one. An address that
/// several have names none of them.
fn other_name_and_address(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    super::extensions::install(&ws, "entities")?;
    let entities = "/extensions/entities/records/entities";
    let run = device_run(&ws, &workflow(&ws, "auto")?)?;
    let person = |name: &str, email: &str| json!({ "name": name, "contacts": [{ "type": "email", "value": email }] });
    let github = |name: &str, handle: &str| json!({ "name": name, "socials": [{ "network": "github", "handle": handle }] });
    let place = |name: &str, others: &[&str]| json!({ "name": name, "kind": "place", "other_names": others });
    ws.create(
        entities,
        json!({ "data": { "name": "Bell Ltd", "kind": "organisation", "email": "desk@bell.example" } }),
    )?;
    for (path, tool, saved, again, told) in [
        (
            PEOPLE,
            "people_add",
            json!({ "name": "Ana Bell", "other_names": ["Ana Ruiz", "Ана Белл"] }),
            json!({ "name": "ана белл" }),
            true,
        ),
        (
            entities,
            "entities_add",
            place("Café Rosa", &["The Corner"]),
            place("Rosa's", &["the corner"]),
            true,
        ),
        (
            PEOPLE,
            "people_add",
            person("Bo Lind", "bo@example.com"),
            person("Robert L", "Bo@Example.com"),
            true,
        ),
        (
            PEOPLE,
            "people_add",
            github("Kit Moss", "kitmoss"),
            github("K", "https://github.com/KitMoss"),
            true,
        ),
        (
            PEOPLE,
            "people_add",
            person("Dee Park", "desk@bell.example"),
            person("Lou Hart", "desk@bell.example"),
            false,
        ),
        (
            PEOPLE,
            "people_add",
            person("Una Reed", "info@example.com"),
            person("Max Frost", "info@example.com"),
            false,
        ),
    ] {
        let id = ws.create(path, json!({ "data": saved }))?;
        let answer = call(&ws, &run, tool, again.clone())?;
        if answer.contains(&id) != told {
            return Err(format!("{tool} {again} answered {answer:?}"));
        }
    }
    // Of two, the one whose own name it is.
    ws.create(
        PEOPLE,
        json!({ "data": { "name": "Cy Dahl", "other_names": ["Bea Yew"] } }),
    )?;
    let bea = ws.create(PEOPLE, json!({ "data": { "name": "Bea Yew" } }))?;
    let answer = call(&ws, &run, "people_add", json!({ "name": "bea yew" }))?;
    if !answer.contains(&bea) || !answer.contains("Nothing changed") {
        return Err(format!("another Bea Yew answered {answer:?}"));
    }

    let count = 21;
    for others in [
        json!((0..count).map(|n| format!("Name {n}")).collect::<Vec<_>>()),
        json!(["x".repeat(121)]),
        json!(["Ana", "Ana"]),
        json!([" "]),
    ] {
        for (path, kind) in [(PEOPLE, None), (entities, Some("place"))] {
            let mut data = json!({ "name": "Ana", "other_names": others });
            if let Some(kind) = kind {
                data["kind"] = json!(kind);
            }
            ws.post(path, json!({ "data": data }))?.status(422)?;
        }
    }
    Ok(())
}

/// An address or GitHub name that two people can share only asks whether they
/// are the same, and the new one can still be added.
fn shared_address_asks(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    super::extensions::install(&ws, "entities")?;
    let entities = "/extensions/entities/records/entities";
    let run = device_run(&ws, &workflow(&ws, "auto")?)?;
    let person = |name: &str, email: &str| json!({ "name": name, "contacts": [{ "type": "email", "value": email }] });
    let github = |name: &str, handle: &str| json!({ "name": name, "socials": [{ "network": "github", "handle": handle }] });
    for (tool, saved, new, shared) in [
        (
            "people_add",
            person("Ana Moor", "moors@example.com"),
            person("Ben Moor", "moors@example.com"),
            "email address “moors@example.com”",
        ),
        (
            "people_add",
            github("Rae Moss", "mossworks"),
            github("Tim Cole", "@mossworks"),
            "GitHub name “mossworks”",
        ),
        (
            "entities_add",
            json!({ "name": "Hall", "kind": "place", "email": "hall@example.com" }),
            json!({ "name": "Rink", "kind": "place", "email": "hall@example.com" }),
            "email address “hall@example.com”",
        ),
    ] {
        let path = if tool == "people_add" {
            PEOPLE
        } else {
            entities
        };
        let id = ws.create(path, json!({ "data": saved }))?;
        let answer = call(&ws, &run, tool, new.clone())?;
        if !answer.contains(&id)
            || !answer.contains(shared)
            || !answer.contains("different name")
            || answer.contains("Nothing changed")
        {
            return Err(format!("{tool} {new} answered {answer:?}"));
        }
        let mut separate = new.clone();
        separate["separate"] = json!(true);
        call(&ws, &run, tool, separate)?;
        let all = ws.get(path)?.pluck("", "data");
        if !all.contains(&new) || !all.contains(&saved) {
            return Err(format!("a separate {tool} left {all:?}"));
        }
    }
    let run = device_run(&ws, &workflow(&ws, "auto")?)?;
    for shared in ["family", "hr", "kontakt", "reservations"] {
        let email = format!("{shared}@bell.example");
        ws.create(
            PEOPLE,
            json!({ "data": person(&format!("Ida {shared}"), &email) }),
        )?;
        let new = person(&format!("Joe {shared}"), &email);
        call(&ws, &run, "people_add", new.clone())?;
        if !ws.get(PEOPLE)?.pluck("", "data").contains(&new) {
            return Err(format!("{email} kept the second person out"));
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
