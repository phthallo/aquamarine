//! What a run is told when a connected service can't answer. The services and
//! the model are stand-ins on this machine.
use aquamarine_contract::{Env, Outcome};
use serde_json::json;

use super::ai::enabled;
use super::sources::{Services, workflow};
use super::{Case, case};

pub const CASES: &[Case] = &[case("services/refused", refused)];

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
