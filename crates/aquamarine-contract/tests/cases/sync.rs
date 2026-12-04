//! What the app's outbox and change feed rely on: retried creates, the
//! change feed's reset and page saves checked against what a device read.
use aquamarine_contract::{Env, Outcome};
use serde_json::json;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("sync/page-update-refuses-stale-base", page_stale_base),
    case("sync/changes-reset-after-prune", changes_reset),
];

/// A cursor whose change was pruned answers `reset`; one still kept does not.
fn changes_reset(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/projects", json!({ "name": "Garden" }))?;
    let cursor = ws.get("/me")?.at("/cursor").clone();
    let kept = ws.get(&format!("/changes?since={cursor}"))?;
    kept.same("/reset", json!(null))?;
    let newest = ws.create("/projects", json!({ "name": "Taxes" }))?;
    env.exec(
        sqlx::query("DELETE FROM changes WHERE account_id = $1 AND id <= $2")
            .bind(ws.account_id)
            .bind(cursor.as_i64().unwrap_or_default()),
    )?;
    let resp = ws.get(&format!("/changes?since={cursor}"))?;
    resp.same("/reset", json!(true))?;
    resp.same("/changes", json!([]))?;
    let after = ws.get("/changes?since=0")?;
    after.same("/changes/0/record_id", json!(newest))?;
    resp.same("/cursor", after.at("/cursor").clone())
}

fn page_stale_base(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let page = ws.made("POST", "/pages", json!({ "title": "Plan", "body": "a" }))?;
    let path = format!("/pages/{}", page["id"].as_str().unwrap_or_default());
    let resp = ws.patch(
        &path,
        json!({ "body": "b", "base_updated_at": "2000-01-01T00:00:00Z" }),
    )?;
    resp.status(409)?;
    resp.same("/page/body", json!("a"))?;
    let resp = ws.patch(
        &path,
        json!({ "body": "b", "base_updated_at": page["updated_at"] }),
    )?;
    resp.status(200)?;
    resp.same("/body", json!("b"))
}
