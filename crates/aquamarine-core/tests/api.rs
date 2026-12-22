// Round-trips the recorded responses in tests/api/*.json through the types
// in `aquamarine_core::api` that the server answers with. The contract suite
// checks the live server against the same files; this catches a type that
// drops or adds a field without a database.
use std::fs;
use std::path::Path;

use aquamarine_core::api::{
    AccountRef, ai, focus, notifications, projects, routines, session, settings, tasks, workspace,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

type Check = fn(&Value) -> Result<Value, String>;

fn round_trip<T: Serialize + DeserializeOwned>(json: &Value) -> Result<Value, String> {
    let typed: T = serde_json::from_value(json.clone()).map_err(|e| format!("read: {e}"))?;
    serde_json::to_value(typed).map_err(|e| format!("write: {e}"))
}

fn response_type(fixture: &str) -> Option<Check> {
    use tasks::Task;
    Some(match fixture {
        "server_show" => round_trip::<session::Server>,
        "session_create" => round_trip::<session::SignedIn>,
        "profile_create" => round_trip::<session::Profile>,
        "accounts_create" => round_trip::<AccountRef>,

        "me_show" | "me_update" => round_trip::<workspace::Me>,
        "onboarding_show" | "onboarding_update" => round_trip::<workspace::Onboarding>,

        "tasks_index" | "tasks_index_reference" => round_trip::<Vec<Task>>,
        "tasks_show" => round_trip::<tasks::TaskDetail>,
        "tasks_create" | "tasks_update" | "tasks_complete" | "tasks_reopen" | "tasks_pause"
        | "tasks_resume" | "tasks_unschedule" => round_trip::<Task>,

        "projects_index" => round_trip::<Vec<projects::Project>>,
        "projects_show" | "projects_create" | "projects_update" | "projects_archive"
        | "projects_restore" => round_trip::<projects::Project>,

        "routines_index" => round_trip::<Vec<routines::Routine>>,
        "routines_show" => round_trip::<routines::RoutineDetail>,
        "routines_create" | "routines_update" | "routines_archive" | "routines_restore" => {
            round_trip::<routines::Routine>
        }
        "routine_runs_create"
        | "routine_runs_show"
        | "routine_runs_advance"
        | "routine_runs_defer"
        | "routine_runs_abandon" => round_trip::<routines::RoutineRun>,

        "focus_sessions_index" => round_trip::<Vec<focus::FocusSession>>,
        "focus_sessions_show"
        | "focus_sessions_create"
        | "focus_sessions_update"
        | "focus_sessions_finish" => round_trip::<focus::FocusSession>,

        "notifications_index" | "notifications_read_all" => {
            round_trip::<Vec<notifications::Notification>>
        }
        "notifications_update" => round_trip::<notifications::Notification>,

        "collection_keys_device" => round_trip::<settings::Session>,
        "settings_devices_index" => round_trip::<Vec<settings::Session>>,
        "settings_devices_create" | "settings_devices_create_key_token" => {
            round_trip::<settings::NewSession>
        }
        "settings_passkeys_index" => round_trip::<Vec<settings::Passkey>>,
        "settings_passkeys_update" => round_trip::<settings::Passkey>,
        "settings_sign_in_methods_show" => round_trip::<settings::SignInMethodList>,
        "settings_tags_index" => round_trip::<Vec<settings::TagUse>>,
        "settings_tags_update" => round_trip::<settings::TagUse>,
        "settings_webhooks_index" => round_trip::<Vec<settings::Webhook>>,
        "settings_webhooks_create" | "settings_webhooks_update" => round_trip::<settings::Webhook>,
        "settings_connections_index" => round_trip::<Vec<settings::Connection>>,
        "settings_connections_update" => round_trip::<settings::Connection>,
        "settings_ask_show" => round_trip::<settings::AskSettings>,

        "ai_settings_show" | "ai_settings_update" => round_trip::<ai::AiSettings>,
        "ai_providers_index" => round_trip::<Vec<ai::Provider>>,
        "ai_providers_create" | "ai_providers_update" => round_trip::<ai::Provider>,
        "ai_web_search_update" => round_trip::<ai::WebSearch>,
        "ai_servers_index" => round_trip::<Vec<ai::McpServer>>,
        "ai_servers_create" | "ai_servers_update" => round_trip::<ai::McpServer>,
        "ai_servers_refresh" => round_trip::<ai::RefreshFailed>,
        "ai_servers_sign_in" => round_trip::<ai::SignIn>,
        "ai_services_index" => round_trip::<Vec<ai::Service>>,
        _ => return None,
    })
}

fn differences(path: &str, sent: &Value, back: &Value, out: &mut Vec<String>) {
    match (sent, back) {
        (Value::Object(a), Value::Object(b)) => {
            for key in a.keys().chain(b.keys().filter(|k| !a.contains_key(*k))) {
                match (a.get(key), b.get(key)) {
                    (Some(x), Some(y)) => differences(&format!("{path}.{key}"), x, y, out),
                    (Some(x), None) => out.push(format!("{path}.{key}: dropped {x}")),
                    (None, Some(y)) => out.push(format!("{path}.{key}: added {y}")),
                    (None, None) => {}
                }
            }
        }
        (Value::Array(a), Value::Array(b)) if a.len() == b.len() => {
            for (i, (x, y)) in a.iter().zip(b).enumerate() {
                differences(&format!("{path}[{i}]"), x, y, out);
            }
        }
        _ if sent != back => out.push(format!("{path}: {sent} became {back}")),
        _ => {}
    }
}

#[test]
fn server_response_types_round_trip_their_fixtures() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/api");
    let mut checked = 0;
    let mut failures = vec![];
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_none_or(|e| e != "json") {
            continue;
        }
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        let Some(check) = response_type(&name) else {
            continue;
        };
        let json: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let response = &json["response"];
        checked += 1;
        match check(response) {
            Err(e) => failures.push(format!("{name}: {e}")),
            Ok(back) => {
                let mut diffs = vec![];
                differences("response", response, &back, &mut diffs);
                failures.extend(diffs.into_iter().map(|d| format!("{name} {d}")));
            }
        }
    }
    assert!(checked > 50, "the fixtures are missing: {checked} checked");
    assert!(
        failures.is_empty(),
        "{} differences:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
