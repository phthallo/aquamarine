//! The vectors of notes for search by meaning. The suite's own server makes
//! none, so the case starts one with a stand-in for the service.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::interrupted_runs::Holding;
use super::keys::encrypt_pages;
use super::mcp::{rpc, structured};
use super::recurring::Site;
use super::runner::wait_for;
use super::{Case, case};

pub const CASES: &[Case] = &[
    case(
        "meaning/encryption-leaves-no-vector",
        encryption_leaves_no_vector,
    ),
    case(
        "meaning/unreadable-notes-never-show",
        unreadable_never_shows,
    ),
];

/// A note last edited `hours` ago: the indexer takes the newest first.
fn note(env: &Env, ws: &Workspace, body: &str, hours: i32) -> Outcome {
    let id = ws.create("/pages", json!({ "title": "Note", "body": body }))?;
    env.exec(
        sqlx::query(
            "UPDATE pages SET updated_at = updated_at - make_interval(hours => $2), \
             edited_at = edited_at - make_interval(hours => $2) WHERE id = $1::uuid",
        )
        .bind(id)
        .bind(hours),
    )?;
    Ok(())
}

fn vectors(env: &Env, account: Uuid) -> Result<i64, String> {
    env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM page_passages WHERE account_id = $1")
            .bind(account),
    )
}

/// Turning on encryption deletes the vectors of the workspace's notes, and
/// one that was being made at that moment is not saved afterwards.
fn encryption_leaves_no_vector(main: &Env) -> Outcome {
    let mut site = Site::new(main)?;
    let env = site.restart(1)?;
    let (ws, other) = (env.workspace()?, env.workspace()?);
    note(&env, &ws, "Indexed before", 1)?;
    note(&env, &ws, "Held back", 2)?;
    note(&env, &other, "Indexed after", 3)?;

    let answer = json!({ "model": "stand-in", "vectors": [vec![0.5; 384]] }).to_string();
    let given = answer.clone();
    let service = Holding::new(move |body| (!body.contains("Held back")).then(|| given.clone()))?;
    site.settings = vec![
        (
            "AQUAMARINE_MEANING_URL",
            format!("http://127.0.0.1:{}", service.port),
        ),
        (
            "AQUAMARINE_MEANING_WORKSPACES",
            format!("{},{}", ws.account_id, other.account_id),
        ),
    ];
    let env = site.restart(1)?;
    let ws = Workspace { env: &env, ..ws };
    service.holds("Held back", 1)?;
    if vectors(&env, ws.account_id)? != 1 {
        return Err("the first note has no vector".into());
    }

    encrypt_pages(&env, &ws)?;
    if vectors(&env, ws.account_id)? != 0 {
        return Err("encryption left a vector".into());
    }
    service.release("Held back", &answer);
    wait_for("the note after the held one", || {
        Ok((vectors(&env, other.account_id)? == 1).then_some(()))
    })?;
    if vectors(&env, ws.account_id)? != 0 {
        return Err("a vector was saved after encryption".into());
    }
    Ok(())
}

/// Search by meaning gives a caller no note of another workspace, none that
/// was archived or changed since it was indexed, and none at all to a token
/// that can't read notes. Nothing in the answer tells of what was left out.
fn unreadable_never_shows(main: &Env) -> Outcome {
    let mut site = Site::new(main)?;
    let env = site.restart(1)?;
    let (ws, other) = (env.workspace()?, env.workspace()?);
    note(&env, &ws, "Shown text", 1)?;
    note(&env, &ws, "Archived text", 2)?;
    note(&env, &ws, "Changed text", 3)?;
    note(&env, &other, "Shown text", 4)?;

    // All notes are equally near to the question, which shares no word.
    let answer = json!({ "model": "stand-in", "vectors": [vec![0.5; 384]] }).to_string();
    let service = Holding::new(move |_| Some(answer.clone()))?;
    site.settings = vec![
        (
            "AQUAMARINE_MEANING_URL",
            format!("http://127.0.0.1:{}", service.port),
        ),
        (
            "AQUAMARINE_MEANING_WORKSPACES",
            format!("{},{}", ws.account_id, other.account_id),
        ),
    ];
    let env = site.restart(1)?;
    let ws = Workspace { env: &env, ..ws };
    wait_for("the vectors", || {
        let all = vectors(&env, ws.account_id)? + vectors(&env, other.account_id)?;
        Ok((all == 4).then_some(()))
    })?;
    env.exec(
        sqlx::query(
            "UPDATE pages SET archived_at = CASE WHEN body = 'Archived text' THEN now() END, \
             body = replace(body, 'Changed', 'New') WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;

    let ask = |token: &str, tool: &str| -> Result<Value, String> {
        let arguments = json!({ "query": "zebra" });
        let call = json!({ "name": tool, "arguments": arguments });
        structured(&rpc(&ws, token, "tools/call", call)?)
    };
    for (tool, list) in [("search", "pages"), ("notes_list", "items")] {
        let found = ask(&ws.token, tool)?;
        let notes = found[list].as_array().cloned().unwrap_or_default();
        if notes.len() != 1
            || notes[0]["passage"] != "Shown text"
            || notes[0]["match"] != "meaning"
            || !found["meaning"].is_null()
        {
            return Err(format!("{tool} answered {found}"));
        }
    }
    let found = ask(&ws.scoped(&["read:tasks"])?, "search")?;
    if found["pages"] != json!([]) || !found["inexact"].is_null() || !found["meaning"].is_null() {
        return Err(format!("a token without notes was answered {found}"));
    }
    Ok(())
}
