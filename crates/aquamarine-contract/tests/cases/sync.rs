//! What the app's outbox and change feed rely on: retried creates, the
//! change feed's reset and page saves checked against what a device read.
use aquamarine_contract::{Env, Outcome};
use serde_json::json;

use super::{Case, case};

pub const CASES: &[Case] = &[case(
    "sync/page-update-refuses-stale-base",
    page_stale_base,
)];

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
