//! What a run is told when a connected service can't answer. The services and
//! the model are stand-ins on this machine.
use aquamarine_contract::{Env, Outcome};
use serde_json::json;

use super::ai::{enabled, finished};
use super::sources::{Services, workflow};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("services/refused", refused),
    case("services/signed-out", signed_out),
];

/// A service that is out of requests, or refuses permission, says so to the
/// run, which can then tell the member the reason.
fn refused(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    for (service, status, told) in [
        ("gmail", 429, "Gmail allows no more requests for now."),
        ("gmail", 403, "Gmail refused permission."),
        ("github", 429, "allows no more requests for now."),
        ("github", 403, "refused permission."),
    ] {
        services.change(|w| w.refuses = Some((service, status)));
        let read = match service {
            "gmail" => servers.mail("t-ping"),
            _ => servers.pulls(),
        };
        services.run(&ws, &morning, vec![read])?;
        let answer = services.told();
        if !answer.contains(told) {
            return Err(format!("{service} answered {status}, told {answer}"));
        }
    }
    Ok(())
}

/// A chat and a workflow are both told which service isn't signed in, and
/// only that one.
fn signed_out(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    env.exec(
        sqlx::query("UPDATE remote_mcp_servers SET auth_kind = 'oauth' WHERE id = $1")
            .bind(servers.github),
    )?;
    for run in ["chat", "workflow"] {
        if run == "chat" {
            let id = ws.create("/ai/runs", json!({ "prompt": "What needs me?" }))?;
            finished(&ws, &id)?;
        } else {
            services.run(&ws, &morning, vec![])?;
        }
        let asked = services.last_asked();
        let system = asked["messages"][0]["content"].as_str().unwrap_or_default();
        if !system.contains("aren't signed in, so their tools are missing: GitHub. ") {
            return Err(format!("the {run} isn't told: {system}"));
        }
    }
    Ok(())
}
