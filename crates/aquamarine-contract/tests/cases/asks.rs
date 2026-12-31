//! The cards that the app asks by itself, and their one limit
//! (`routes/asks.rs`).
use aquamarine_contract::{Env, Outcome, Resp, Workspace};
use chrono::{Datelike, NaiveDate, TimeDelta};
use serde_json::{Value, json};

use super::meetings::expect;
use super::member_questions::zone_at;
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("asks/a-birthday-answered-and-undone", birthday),
    case("asks/two-a-day-the-nearest-first", limit),
    case("asks/two-dismissals-pause-a-kind", pause),
    case("asks/never-archived-or-sad", never),
    case("asks/two-members", two_members),
    case("asks/a-plan-takes-the-card-back", planned),
    case("asks/told-on-the-day-only", on_the_day),
    case("asks/encrypted", encrypted),
];

const PEOPLE: &str = "/extensions/people/records/people";

/// Makes what the member was asked `days` older, so that it is no longer today's.
pub(super) fn age(ws: &Workspace, days: i32) -> Outcome {
    ws.env.exec(
        sqlx::query(
            "UPDATE asks SET created_at = created_at - make_interval(days => $2) WHERE user_id = $1",
        )
        .bind(ws.user_id)
        .bind(days),
    )?;
    Ok(())
}

struct Member<'e> {
    ws: Workspace<'e>,
    zone: &'static str,
}

impl<'e> Member<'e> {
    fn new(env: &'e Env) -> Result<Self, String> {
        let ws = env.workspace()?;
        super::extensions::install(&ws, "people")?;
        Self::of(ws)
    }

    /// A member for ten days, at whose place it is morning.
    fn of(ws: Workspace<'e>) -> Result<Self, String> {
        let zone = zone_at(8..19)?;
        ws.env.exec(
            sqlx::query("UPDATE memberships SET created_at = created_at - interval '10 days' WHERE user_id = $1")
                .bind(ws.user_id),
        )?;
        ws.patch("/me", json!({ "preferences": { "timezone": zone } }))?
            .status(200)?;
        Ok(Self { ws, zone })
    }

    fn today(&self) -> Result<NaiveDate, String> {
        self.ws
            .env
            .scalar(sqlx::query_scalar("SELECT (now() AT TIME ZONE $1)::date").bind(self.zone))
    }

    /// Someone whose birthday is in `days` days.
    fn person(&self, name: &str, days: i64, more: Value) -> Result<String, String> {
        let day = self.today()? + TimeDelta::days(days);
        let mut data =
            json!({ "name": name, "birthday": format!("--{:02}-{:02}", day.month(), day.day()) });
        for (key, value) in more.as_object().into_iter().flatten() {
            data[key] = value.clone();
        }
        self.ws.create(PEOPLE, json!({ "data": data }))
    }

    /// The hourly job, as if it were the first today.
    fn look(&self) -> Outcome {
        self.ws.env.exec(
            sqlx::query("UPDATE memberships SET asks_checked_on = NULL WHERE user_id = $1")
                .bind(self.ws.user_id),
        )?;
        self.hour()
    }

    fn hour(&self) -> Outcome {
        run_job(
            self.ws.env,
            "AskLookJob",
            json!({ "account": self.ws.account_id, "user": self.ws.user_id }),
        )
    }

    fn cards(&self) -> Result<Vec<Value>, String> {
        let needs = self.ws.get("/needs")?;
        needs.ok()?;
        let mut cards = needs.at("/items").as_array().cloned().unwrap_or_default();
        cards.retain(|i| i["kind"] == "moment");
        cards.sort_by_key(|c| c["card"]["on"].as_str().unwrap_or("9").to_string());
        expect(
            "the count",
            needs.at("/count"),
            needs.at("/count") == &json!(cards.len()),
        )?;
        Ok(cards)
    }

    fn places(&self) -> Result<Vec<String>, String> {
        let cards = self.cards()?;
        let of = |c: &Value| c["card"]["place"].as_str().unwrap_or_default().to_string();
        Ok(cards.iter().map(of).collect())
    }

    fn send(&self, card: &Value, verb: &str) -> Result<Resp, String> {
        let id = card["id"].as_str().ok_or("a card has no id")?;
        self.ws.post(&format!("/asks/{id}/{verb}"), json!({}))
    }

    fn undo(&self, card: &Value) -> Outcome {
        let id = card["id"].as_str().ok_or("a card has no id")?;
        self.ws.delete(&format!("/asks/{id}/decision"))?.status(204)
    }

    fn age(&self, days: i32) -> Outcome {
        age(&self.ws, days)
    }
}

fn birthday(env: &Env) -> Outcome {
    let kim = Member::new(env)?;
    kim.look()?;
    expect(
        "a card from nothing",
        kim.places()?,
        kim.cards()?.is_empty(),
    )?;
    kim.person("Maya Torres", 5, json!({}))?;
    // Not a second look on the same day.
    kim.hour()?;
    expect("a second look", kim.places()?, kim.cards()?.is_empty())?;
    kim.look()?;
    kim.look()?;
    let cards = kim.cards()?;
    let [card] = cards.as_slice() else {
        return Err(format!("one card, not {cards:?}"));
    };
    expect(
        "the question",
        card,
        card["card"]["title"] == json!("Plan something for Maya’s birthday?"),
    )?;
    kim.send(card, "answer")?.status(204)?;
    // The second device is refused, before it makes anything.
    kim.send(card, "answer")?.status(409)?;
    kim.send(card, "dismiss")?.status(409)?;
    kim.look()?;
    expect("an answered card", kim.places()?, kim.cards()?.is_empty())?;
    kim.undo(card)?;
    kim.undo(card)?;
    kim.look()?;
    expect("the card once", kim.places()?, kim.cards()?.len() == 1)?;
    kim.send(card, "dismiss")?.status(200)?;
    kim.look()?;
    expect("a dismissed card", kim.places()?, kim.cards()?.is_empty())
}

fn limit(env: &Env) -> Outcome {
    let kim = Member::new(env)?;
    for (name, days) in [("Dee D", 6), ("Bo B", 3), ("Al A", 2), ("Cy C", 4)] {
        kim.person(name, days, json!({}))?;
    }
    kim.look()?;
    kim.look()?;
    let same = |wanted: &[&str]| {
        let places = kim.places()?;
        expect("the cards", &places, places == wanted)
    };
    same(&["Al A", "Bo B"])?;
    kim.age(1)?;
    kim.look()?;
    same(&["Al A", "Bo B", "Cy C", "Dee D"])?;
    // Six in seven days.
    for (name, days) in [("Eve E", 2), ("Flo F", 2), ("Gus G", 2)] {
        kim.person(name, days, json!({}))?;
    }
    kim.age(1)?;
    kim.look()?;
    kim.age(1)?;
    kim.look()?;
    expect("six a week", kim.places()?, kim.cards()?.len() == 6)?;
    kim.age(4)?;
    kim.look()?;
    expect("a week later", kim.places()?, kim.cards()?.len() == 7)
}

fn pause(env: &Env) -> Outcome {
    let kim = Member::new(env)?;
    for (name, days) in [("Al A", 2), ("Bo B", 3), ("Cy C", 4)] {
        kim.person(name, days, json!({}))?;
    }
    kim.look()?;
    for card in kim.cards()? {
        kim.send(&card, "dismiss")?.status(200)?;
    }
    let asks = kim.ws.get("/asks")?;
    let until = (kim.today()? + TimeDelta::days(7)).to_string();
    asks.same("/paused", json!({ "dates": until }))?;
    kim.age(1)?;
    kim.look()?;
    expect("a paused kind", kim.places()?, kim.cards()?.is_empty())?;
    kim.ws.delete("/asks/pauses/dates")?.status(204)?;
    kim.ws.get("/asks")?.same("/paused", json!({}))?;
    kim.look()?;
    expect("turned on again", kim.places()?, kim.places()? == ["Cy C"])?;
    // The switch takes a card that waits with it.
    let switch = |on: bool| {
        kim.ws
            .patch("/me", json!({ "preferences": { "asks_dates": on } }))?
            .status(200)
    };
    switch(false)?;
    expect("switched off", kim.places()?, kim.cards()?.is_empty())?;
    switch(true)?;
    expect("switched on", kim.places()?, kim.cards()?.len() == 1)
}

fn never(env: &Env) -> Outcome {
    let kim = Member::new(env)?;
    kim.person("Al A", 2, json!({ "archived": true }))?;
    kim.person("Bo B", 2, json!({ "notes": "Died in spring" }))?;
    kim.person("Cy Crane", 2, json!({}))?;
    kim.ws.create(
        "/pages",
        json!({ "title": "Sunday", "body": "Cy and I had an argument about the house." }),
    )?;
    kim.look()?;
    expect(
        "nobody is asked about",
        kim.places()?,
        kim.cards()?.is_empty(),
    )
}

fn two_members(env: &Env) -> Outcome {
    let kim = Member::new(env)?;
    let lee = Member::of(super::notifications::second_member(env, &kim.ws)?)?;
    kim.person("Maya Torres", 5, json!({}))?;
    kim.look()?;
    lee.look()?;
    let (own, other) = (kim.cards()?, lee.cards()?);
    expect(
        "a card each",
        (&own, &other),
        own.len() == 1 && other.len() == 1 && own[0]["id"] != other[0]["id"],
    )?;
    lee.send(&own[0], "dismiss")?.status(409)?;
    kim.send(&own[0], "dismiss")?.status(200)?;
    expect("Lee's stays", lee.places()?, lee.cards()?.len() == 1)
}

fn planned(env: &Env) -> Outcome {
    let kim = Member::new(env)?;
    kim.person("Maya Torres", 5, json!({}))?;
    kim.look()?;
    expect("a card", kim.places()?, kim.cards()?.len() == 1)?;
    kim.ws
        .create("/tasks", json!({ "title": "Buy a gift for Maya" }))?;
    kim.hour()?;
    expect("a card with a plan", kim.places()?, kim.cards()?.is_empty())?;
    kim.ws.get("/asks")?.same("/paused", json!({}))
}

fn on_the_day(env: &Env) -> Outcome {
    let kim = Member::new(env)?;
    kim.person("Al A", 0, json!({}))?;
    kim.person("Bo B", 3, json!({}))?;
    kim.look()?;
    expect("both cards", kim.places()?, kim.cards()?.len() == 2)?;
    let told: Vec<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(array_agg(title::text), '{}') FROM notifications WHERE user_id = $1",
        )
        .bind(kim.ws.user_id),
    )?;
    expect(
        "one notification",
        &told,
        told == ["Al’s birthday is today"],
    )
}

fn encrypted(env: &Env) -> Outcome {
    let kim = Member::new(env)?;
    let maya = kim.person("Maya Torres", 5, json!({}))?;
    kim.look()?;
    expect("a card", kim.places()?, kim.cards()?.len() == 1)?;
    // Before that, a device takes no place for a moment.
    let ask = |keys: &[String]| {
        let moments: Vec<Value> = keys
            .iter()
            .map(|key| json!({ "kind": "dates", "key": key }))
            .collect();
        kim.ws.post("/asks", json!({ "moments": moments }))
    };
    let other = format!("birthday:{}:2030", uuid::Uuid::new_v4());
    let sent = ask(std::slice::from_ref(&other))?;
    sent.same("/taken", json!([]))?;
    super::keys::encrypt(env, &kim.ws, "people", "people")?;
    let left: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM asks a WHERE account_id = $1 AND to_jsonb(a)::text ~ '(Maya|Torres)'",
        )
        .bind(kim.ws.account_id),
    )?;
    expect("words of a card are left", left, left == 0)?;
    kim.look()?;
    expect("the server asks", kim.places()?, kim.cards()?.is_empty())?;
    // The card that waited is the device's now, and its place still counts.
    let device = kim.ws.get("/asks")?;
    device.same("/device", json!(true))?;
    let key = format!(
        "birthday:{maya}:{}",
        (kim.today()? + TimeDelta::days(5)).year()
    );
    device.same("/open/0/key", json!(key))?;
    let third = format!("birthday:{}:2030", uuid::Uuid::new_v4());
    let both = [key.clone(), other.clone(), third];
    let (one, two) = (ask(&both)?, ask(&both)?);
    expect(
        "two devices get the same two",
        (&one.body, &two.body),
        one.at("/taken") == &json!([key, other])
            && two.at("/open") == one.at("/open")
            && one.at("/open").as_array().is_some_and(|o| o.len() == 2),
    )?;
    ask(&["birthday:Maya Torres:2030".to_string()])?.status(422)
}
