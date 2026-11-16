// Round-trips responses and requests captured from the Rails API
// (tests/api/capture.rb writes tests/api/*.json) through the types in
// `aquamarine_core::api`, and checks every API route has a fixture or a
// reason it has none.
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use aquamarine_core::api::{
    Empty, ErrorBody, Reorder, ai, calendar, changes, extensions, focus, keys, notifications,
    pages, projects, routines, session, settings, tasks, workspace,
};
use aquamarine_core::sealed::{EventText, PageText};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

type Check = fn(&Value) -> Result<Value, String>;

fn round_trip<T: Serialize + DeserializeOwned>(json: &Value) -> Result<Value, String> {
    let typed: T = serde_json::from_value(json.clone()).map_err(|e| format!("read: {e}"))?;
    serde_json::to_value(typed).map_err(|e| format!("write: {e}"))
}

enum Request {
    /// A GET or DELETE: no body.
    None,
    Json(Check),
    /// A file upload; the fixture records only the part names.
    Multipart,
}

struct Shape {
    request: Request,
    /// `None` when the server answers with no body.
    response: Option<Check>,
}

fn get<R: Serialize + DeserializeOwned>() -> Shape {
    Shape {
        request: Request::None,
        response: Some(round_trip::<R>),
    }
}

fn send<Q: Serialize + DeserializeOwned, R: Serialize + DeserializeOwned>() -> Shape {
    Shape {
        request: Request::Json(round_trip::<Q>),
        response: Some(round_trip::<R>),
    }
}

fn send_no_answer<Q: Serialize + DeserializeOwned>() -> Shape {
    Shape {
        request: Request::Json(round_trip::<Q>),
        response: None,
    }
}

fn shape(fixture: &str) -> Option<Shape> {
    use pages::{Page, PageInput};
    use tasks::Task;
    Some(match fixture {
        "server_show" => get::<session::Server>(),
        "session_code" => send_no_answer::<session::CodeRequest>(),
        "session_create" => send::<session::CodeSignIn, session::SignedIn>(),
        "session_github_web" => send::<session::GithubWebRequest, ErrorBody>(),
        "session_github_web_token" => send::<session::CodeSignIn, ErrorBody>(),
        "unauthenticated" => get::<ErrorBody>(),
        "profile_create" => send::<session::ProfileRequest, session::Profile>(),
        "accounts_create" => send::<session::NewAccount, aquamarine_core::api::AccountRef>(),

        "me_show" => get::<workspace::Me>(),
        "me_update" => send::<workspace::MeUpdate, workspace::Me>(),
        "onboarding_show" => get::<workspace::Onboarding>(),
        "onboarding_update" => send::<workspace::OnboardingUpdate, workspace::Onboarding>(),
        "today_show" => get::<workspace::Today>(),
        "search_show" => get::<workspace::Search>(),
        "report_show" => get::<workspace::Report>(),
        "changes_index" | "changes_index_sealed" => get::<changes::Changes>(),

        "tasks_index" | "tasks_index_reference" => get::<Vec<Task>>(),
        "tasks_show" => get::<tasks::TaskDetail>(),
        "tasks_create" | "tasks_update" => send::<tasks::TaskInput, Task>(),
        "tasks_complete" | "tasks_reopen" | "tasks_pause" | "tasks_resume" | "tasks_unschedule" => {
            send::<Empty, Task>()
        }
        "tasks_destroy" => Shape {
            request: Request::None,
            response: None,
        },
        "tasks_reorder" | "projects_reorder" => send_no_answer::<Reorder>(),
        "tasks_autoplan" | "tasks_autoplan_preview" => {
            send::<tasks::AutoplanRequest, tasks::Autoplan>()
        }
        "parses_create" => send::<tasks::CaptureText, tasks::Parsed>(),
        "captures_create" => send::<tasks::CaptureText, tasks::Captured>(),

        "projects_index" => get::<Vec<projects::Project>>(),
        "projects_show" => get::<projects::Project>(),
        "projects_create" | "projects_update" => {
            send::<projects::ProjectInput, projects::Project>()
        }
        "projects_archive" | "projects_restore" => send::<Empty, projects::Project>(),

        "pages_index" | "pages_index_reference" => get::<Vec<pages::ListedPage>>(),
        "pages_show_legacy" | "pages_show_sealed" => get::<Page>(),
        "pages_daily" => get::<pages::DailyPage>(),
        "pages_create"
        | "pages_create_folder"
        | "pages_create_sealed"
        | "pages_update"
        | "pages_update_sealed" => send::<PageInput, Page>(),
        "pages_update_locked" => send::<PageInput, ErrorBody>(),
        "pages_archive" | "pages_restore" | "pages_favorite" | "pages_duplicate" => {
            send::<Empty, Page>()
        }
        "pages_duplicate_locked" => send::<Empty, ErrorBody>(),
        "pages_archive_conflict" => send::<Empty, pages::ConfirmationNeeded>(),
        "publication_show" => get::<pages::Publication>(),
        "publication_publish" | "publication_update" => {
            send::<pages::PublicationInput, pages::Publication>()
        }
        "publication_publish_conflict" => {
            send::<pages::PublicationInput, pages::PublicationCheck>()
        }
        "publication_unpublish" => send::<pages::ConfirmTakedown, pages::Publication>(),
        "publication_check" => get::<pages::PublicationCheck>(),
        "publication_check_sealed" => send::<pages::OpenedText, pages::PublicationCheck>(),
        "publishing_domains_index" => get::<Vec<pages::PublishingDomain>>(),
        "publishing_domains_show" => get::<pages::PublishingDomain>(),
        "publishing_domains_create" => send::<pages::NewDomain, pages::PublishingDomain>(),
        "publishing_domains_check" => send::<Empty, pages::PublishingDomain>(),
        "publishing_domains_destroy" => send::<pages::RemoveDomain, pages::DomainRemoved>(),

        "calendar_show" => get::<calendar::Calendar>(),
        "calendar_events_index_extension"
        | "calendar_events_index_reference"
        | "calendar_events_index_tag" => get::<Vec<calendar::CalendarEvent>>(),
        "calendar_events_index_missing" => get::<ErrorBody>(),
        "calendar_events_show_legacy" | "calendar_events_show_sealed" => {
            get::<calendar::CalendarEvent>()
        }
        "calendar_events_create"
        | "calendar_events_create_sealed"
        | "calendar_events_update"
        | "calendar_events_update_sealed" => {
            send::<calendar::EventInput, calendar::CalendarEvent>()
        }

        "routines_index" => get::<Vec<routines::Routine>>(),
        "routines_show" => get::<routines::RoutineDetail>(),
        "routines_create" | "routines_update" => {
            send::<routines::RoutineInput, routines::Routine>()
        }
        "routines_archive" | "routines_restore" => send::<Empty, routines::Routine>(),
        "routine_runs_create" => send::<routines::StartRun, routines::RoutineRun>(),
        "routine_runs_show" => get::<routines::RoutineRun>(),
        "routine_runs_advance" => send::<routines::Advance, routines::RoutineRun>(),
        "routine_runs_defer" | "routine_runs_abandon" => send::<Empty, routines::RoutineRun>(),

        "focus_sessions_index" => get::<Vec<focus::FocusSession>>(),
        "focus_sessions_show" => get::<focus::FocusSession>(),
        "focus_sessions_create" => send::<focus::StartFocus, focus::FocusSession>(),
        "focus_sessions_update" => send::<focus::UpdateFocus, focus::FocusSession>(),
        "focus_sessions_finish" => send::<focus::FinishFocus, focus::FocusSession>(),

        "notifications_index" => get::<Vec<notifications::Notification>>(),
        "notifications_update" => send::<notifications::MarkRead, notifications::Notification>(),
        "notifications_read_all" => send::<Empty, Vec<notifications::Notification>>(),

        "identity_key_show" => get::<keys::IdentityIndex>(),
        "identity_key_create" => send::<keys::CreateIdentityKey, keys::IdentityKey>(),
        "identity_key_rotate" => send::<keys::RotateIdentityKey, keys::IdentityKey>(),
        "identity_key_grants" => send::<keys::GrantsRequest, Vec<keys::IdentityGrant>>(),
        "identity_key_signatures" => send::<keys::SignaturesRequest, Vec<keys::KeySignature>>(),
        "collection_keys_index" => get::<keys::CollectionIndex>(),
        "collection_keys_create" => {
            send::<keys::CollectionGrantsRequest, Vec<keys::CollectionGrant>>()
        }
        "collection_keys_countersign" => send::<keys::Countersign, Vec<keys::CollectionGrant>>(),
        "collection_keys_device" => send::<keys::DeviceKey, settings::Session>(),

        "extensions_index" => get::<Vec<extensions::ExtensionInstall>>(),
        "extensions_update" => send::<extensions::InstallRequest, extensions::ExtensionInstall>(),
        "extension_records_index"
        | "extension_records_index_ids"
        | "extension_records_index_sealed" => get::<Vec<extensions::ExtensionRecord>>(),
        "extension_records_index_stamps" => get::<Vec<extensions::RecordStamp>>(),
        "extension_records_show" => get::<extensions::ExtensionRecord>(),
        "extension_records_create"
        | "extension_records_create_sealed"
        | "extension_records_update" => {
            send::<extensions::RecordInput, extensions::ExtensionRecord>()
        }
        "extension_records_destroy" => Shape {
            request: Request::None,
            response: None,
        },
        "extension_files_create" => send::<extensions::NewFile, extensions::ExtensionFile>(),
        "extension_files_show" => get::<extensions::ExtensionFile>(),
        "encryption_core_records_pages" => get::<Vec<extensions::CoreRecord<PageText>>>(),
        "encryption_core_records_calendar_events" => {
            get::<Vec<extensions::CoreRecord<EventText>>>()
        }
        "encryption_update_pages"
        | "encryption_update_calendar_events"
        | "encryption_update_recipes" => {
            send::<extensions::EncryptionUpdate, extensions::ExtensionInstall>()
        }

        "ai_settings_show" => get::<ai::AiSettings>(),
        "ai_settings_update" => send::<ai::AiSettingsInput, ai::AiSettings>(),
        "ai_providers_index" => get::<Vec<ai::Provider>>(),
        "ai_providers_create" | "ai_providers_update" => send::<ai::ProviderInput, ai::Provider>(),
        "ai_web_search_update" => send::<ai::WebSearchInput, ai::WebSearch>(),
        "ai_servers_index" => get::<Vec<ai::McpServer>>(),
        "ai_servers_create" | "ai_servers_update" => send::<ai::McpServerInput, ai::McpServer>(),
        "ai_servers_refresh" => send::<Empty, ai::RefreshFailed>(),
        "ai_servers_sign_in" => send::<Empty, ai::SignIn>(),
        "ai_runs_index" => get::<Vec<ai::Conversation>>(),
        "ai_runs_show" => get::<ai::Run>(),
        "ai_runs_conversation" => get::<Vec<ai::Run>>(),
        "ai_actions_index" => get::<Vec<ai::Action>>(),
        "ai_actions_apply" => send::<ai::ApplyAction, ai::Action>(),
        "ai_actions_reject" | "ai_actions_undo" => send::<Empty, ai::Action>(),
        "ask_create" => send::<ai::AskRequest, ai::Answer>(),

        "settings_devices_index" => get::<Vec<settings::Session>>(),
        "settings_devices_create" | "settings_devices_create_key_token" => {
            send::<settings::SessionInput, settings::NewSession>()
        }
        "settings_members_index" => get::<settings::Members>(),
        "settings_invitations_create" => send::<settings::NewInvitation, settings::Members>(),
        "settings_passkeys_index" => get::<Vec<settings::Passkey>>(),
        "settings_passkeys_options" => send::<Empty, settings::PasskeyOptions>(),
        "settings_passkeys_update" => send::<settings::RenamePasskey, settings::Passkey>(),
        "settings_tags_index" => get::<Vec<settings::TagUse>>(),
        "settings_tags_update" => send::<settings::TagInput, settings::TagUse>(),
        "settings_webhooks_index" => get::<Vec<settings::Webhook>>(),
        "settings_webhooks_create" | "settings_webhooks_update" => {
            send::<settings::WebhookInput, settings::Webhook>()
        }
        "settings_connections_index" => get::<Vec<settings::Connection>>(),
        "settings_connections_create" => send::<settings::Connect, ErrorBody>(),
        "settings_connections_update" => send::<settings::ConnectionUpdate, settings::Connection>(),
        "settings_ask_show" => get::<settings::AskSettings>(),
        "settings_ask_update" => send::<settings::AskSettingsInput, settings::AskSettings>(),
        "settings_import" => Shape {
            request: Request::Multipart,
            response: Some(round_trip::<settings::Imported>),
        },
        _ => return None,
    })
}

// Identity and collection grants leave out the ids and signatures they do
// not carry, where the server writes null.
fn drop_grant_nulls(value: &mut Value) {
    match value {
        Value::Object(map) => {
            if map.contains_key("wrapped_key") {
                map.retain(|_, v| !v.is_null());
            }
            map.values_mut().for_each(drop_grant_nulls);
        }
        Value::Array(items) => items.iter_mut().for_each(drop_grant_nulls),
        _ => {}
    }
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

fn check(name: &str, part: &str, check: Check, json: &Value, failures: &mut Vec<String>) {
    match check(json) {
        Err(e) => failures.push(format!("{name} {part}: {e}")),
        Ok(mut back) => {
            let mut sent = json.clone();
            drop_grant_nulls(&mut sent);
            drop_grant_nulls(&mut back);
            let mut diffs = vec![];
            differences(part, &sent, &back, &mut diffs);
            failures.extend(diffs.into_iter().map(|d| format!("{name} {d}")));
        }
    }
}

struct Fixture {
    name: String,
    method: String,
    path: String,
    request: Value,
    response: Value,
}

fn fixtures() -> Vec<Fixture> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/api");
    let mut out: Vec<Fixture> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|e| e == "json"))
        .map(|path| {
            let json: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
            Fixture {
                name: path.file_stem().unwrap().to_string_lossy().into_owned(),
                method: json["method"].as_str().unwrap().to_string(),
                path: json["path"].as_str().unwrap().to_string(),
                request: json["request"].clone(),
                response: json["response"].clone(),
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[test]
fn every_fixture_round_trips_through_its_types() {
    let fixtures = fixtures();
    assert!(fixtures.len() > 100, "the fixtures are missing");
    let mut failures = vec![];
    for fixture in &fixtures {
        let Some(shape) = shape(&fixture.name) else {
            failures.push(format!("{}: no types for this fixture", fixture.name));
            continue;
        };
        match shape.request {
            Request::None => assert!(fixture.request.is_null(), "{} sends a body", fixture.name),
            Request::Multipart => assert!(
                fixture.request.get("multipart").is_some(),
                "{} is not an upload",
                fixture.name
            ),
            Request::Json(c) => check(&fixture.name, "request", c, &fixture.request, &mut failures),
        }
        match shape.response {
            None => assert!(
                fixture.response.is_null(),
                "{} answers a body",
                fixture.name
            ),
            Some(c) => check(
                &fixture.name,
                "response",
                c,
                &fixture.response,
                &mut failures,
            ),
        }
    }
    assert!(
        failures.is_empty(),
        "{} differences:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

const EMPTY_204: &str = "answers 204 with no body, as tasks_destroy shows";
const GITHUB: &str = "needs GitHub OAuth credentials on the server";
const NETWORK: &str = "calls the model or search provider over the network";

// Every route under /api/v1 in config/routes.rb, which covers every call
// the clients make: (method, path, why there is no fixture).
const ENDPOINTS: &[(&str, &str, Option<&str>)] = &[
    ("GET", "/server", None),
    ("POST", "/session", None),
    ("DELETE", "/session", Some(EMPTY_204)),
    ("POST", "/session/code", None),
    ("POST", "/session/github/device", Some(GITHUB)),
    ("POST", "/session/github/token", Some(GITHUB)),
    ("POST", "/session/github/web", None),
    ("POST", "/session/github/web/token", None),
    ("GET", "/onboarding", None),
    ("PATCH", "/onboarding", None),
    ("POST", "/profile", None),
    ("POST", "/accounts", None),
    ("DELETE", "/accounts/:id", Some(EMPTY_204)),
    ("GET", "/me", None),
    ("PATCH", "/me", None),
    ("GET", "/changes", None),
    ("GET", "/tasks", None),
    ("GET", "/tasks/:id", None),
    ("POST", "/tasks", None),
    ("PATCH", "/tasks/:id", None),
    ("DELETE", "/tasks/:id", None),
    ("POST", "/tasks/:id/complete", None),
    ("POST", "/tasks/:id/reopen", None),
    ("POST", "/tasks/:id/pause", None),
    ("POST", "/tasks/:id/resume", None),
    ("POST", "/tasks/:id/unschedule", None),
    ("POST", "/tasks/reorder", None),
    ("POST", "/tasks/autoplan", None),
    ("GET", "/projects", None),
    ("GET", "/projects/:id", None),
    ("POST", "/projects", None),
    ("PATCH", "/projects/:id", None),
    ("DELETE", "/projects/:id", Some(EMPTY_204)),
    ("POST", "/projects/:id/archive", None),
    ("POST", "/projects/:id/restore", None),
    ("POST", "/projects/reorder", None),
    ("GET", "/pages/daily", None),
    ("GET", "/pages", None),
    ("GET", "/pages/:id", None),
    ("POST", "/pages", None),
    ("PATCH", "/pages/:id", None),
    ("POST", "/pages/:id/archive", None),
    ("POST", "/pages/:id/restore", None),
    ("POST", "/pages/:id/favorite", None),
    ("POST", "/pages/:id/duplicate", None),
    ("GET", "/pages/:id/publication", None),
    ("PUT", "/pages/:id/publication", None),
    ("PATCH", "/pages/:id/publication", None),
    ("DELETE", "/pages/:id/publication", None),
    ("GET", "/pages/:id/publication/check", None),
    ("POST", "/pages/:id/publication/check", None),
    ("GET", "/publishing_domains", None),
    ("GET", "/publishing_domains/:id", None),
    ("POST", "/publishing_domains", None),
    ("DELETE", "/publishing_domains/:id", None),
    ("POST", "/publishing_domains/:id/check", None),
    ("POST", "/captures", None),
    ("POST", "/parse", None),
    ("GET", "/routines", None),
    ("GET", "/routines/:id", None),
    ("POST", "/routines", None),
    ("PATCH", "/routines/:id", None),
    ("DELETE", "/routines/:id", Some(EMPTY_204)),
    ("POST", "/routines/:id/archive", None),
    ("POST", "/routines/:id/restore", None),
    ("POST", "/routines/:id/runs", None),
    ("GET", "/routines/:id/runs/:id", None),
    ("POST", "/routines/:id/runs/:id/advance", None),
    ("POST", "/routines/:id/runs/:id/defer", None),
    ("POST", "/routines/:id/runs/:id/abandon", None),
    ("GET", "/today", None),
    ("GET", "/calendar", None),
    ("GET", "/calendar_events", None),
    ("GET", "/calendar_events/:id", None),
    ("POST", "/calendar_events", None),
    ("PATCH", "/calendar_events/:id", None),
    ("DELETE", "/calendar_events/:id", Some(EMPTY_204)),
    ("GET", "/focus_sessions", None),
    ("GET", "/focus_sessions/:id", None),
    ("POST", "/focus_sessions", None),
    ("PATCH", "/focus_sessions/:id", None),
    ("POST", "/focus_sessions/:id/finish", None),
    ("GET", "/notifications", None),
    ("PATCH", "/notifications/:id", None),
    ("POST", "/notifications/read_all", None),
    ("GET", "/collection_keys", None),
    ("POST", "/collection_keys", None),
    ("PUT", "/collection_keys/device", None),
    ("POST", "/collection_keys/countersign", None),
    ("GET", "/identity_key", None),
    ("POST", "/identity_key", None),
    ("DELETE", "/identity_key", Some(EMPTY_204)),
    ("PUT", "/identity_key/rotate", None),
    ("POST", "/identity_key/grants", None),
    ("POST", "/identity_key/signatures", None),
    ("GET", "/search", None),
    ("GET", "/report", None),
    ("POST", "/ask", None),
    ("GET", "/extensions", None),
    ("PUT", "/extensions/:id", None),
    ("DELETE", "/extensions/:id", Some(EMPTY_204)),
    ("PUT", "/extensions/:id/encryption/:id", None),
    ("GET", "/extensions/aquamarine/encryption/:id/records", None),
    ("GET", "/extensions/:id/records/:id", None),
    ("POST", "/extensions/:id/records/:id", None),
    ("GET", "/extensions/:id/records/:id/:id", None),
    ("PATCH", "/extensions/:id/records/:id/:id", None),
    ("DELETE", "/extensions/:id/records/:id/:id", None),
    ("POST", "/extensions/:id/files", None),
    ("GET", "/extensions/:id/files/:id", None),
    ("DELETE", "/extensions/:id/files/:id", Some(EMPTY_204)),
    ("GET", "/ai/settings", None),
    ("PATCH", "/ai/settings", None),
    ("GET", "/ai/providers", None),
    ("POST", "/ai/providers", None),
    ("PATCH", "/ai/providers/:id", None),
    ("DELETE", "/ai/providers/:id", Some(EMPTY_204)),
    ("POST", "/ai/providers/:id/test", Some(NETWORK)),
    ("PATCH", "/ai/web_search", None),
    ("DELETE", "/ai/web_search", Some(EMPTY_204)),
    ("POST", "/ai/web_search/test", Some(NETWORK)),
    ("GET", "/ai/servers", None),
    ("POST", "/ai/servers", None),
    ("PATCH", "/ai/servers/:id", None),
    ("DELETE", "/ai/servers/:id", Some(EMPTY_204)),
    ("POST", "/ai/servers/:id/refresh", None),
    ("POST", "/ai/servers/:id/sign_in", None),
    ("GET", "/ai/runs", None),
    ("GET", "/ai/runs/:id", None),
    ("POST", "/ai/runs", Some(NETWORK)),
    ("DELETE", "/ai/runs/:id", Some(EMPTY_204)),
    ("GET", "/ai/runs/:id/conversation", None),
    ("GET", "/ai/actions", None),
    ("POST", "/ai/actions/:id/apply", None),
    ("POST", "/ai/actions/:id/reject", None),
    ("POST", "/ai/actions/:id/undo", None),
    ("GET", "/settings/passkeys", None),
    (
        "POST",
        "/settings/passkeys",
        Some("needs a WebAuthn attestation from an authenticator"),
    ),
    ("PATCH", "/settings/passkeys/:id", None),
    ("DELETE", "/settings/passkeys/:id", Some(EMPTY_204)),
    ("POST", "/settings/passkeys/options", None),
    ("GET", "/settings/devices", None),
    ("POST", "/settings/devices", None),
    ("DELETE", "/settings/devices/:id", Some(EMPTY_204)),
    ("GET", "/settings/webhooks", None),
    ("POST", "/settings/webhooks", None),
    ("PATCH", "/settings/webhooks/:id", None),
    ("DELETE", "/settings/webhooks/:id", Some(EMPTY_204)),
    ("GET", "/settings/members", None),
    ("DELETE", "/settings/members/:id", Some(EMPTY_204)),
    ("POST", "/settings/invitations", None),
    ("DELETE", "/settings/invitations/:id", Some(EMPTY_204)),
    ("GET", "/settings/export", Some("a zip download, not JSON")),
    ("POST", "/settings/import", None),
    ("GET", "/settings/ask", None),
    ("PATCH", "/settings/ask", None),
    ("GET", "/settings/tags", None),
    ("PATCH", "/settings/tags/:id", None),
    ("DELETE", "/settings/tags/:id", Some(EMPTY_204)),
    ("GET", "/settings/connections", None),
    ("POST", "/settings/connections", None),
    ("PATCH", "/settings/connections/:id", None),
    (
        "DELETE",
        "/settings/connections/:id",
        Some("answers 204 with no body; needs a connected provider"),
    ),
    (
        "POST",
        "/settings/connections/:id/sync",
        Some("answers 202 with no body; needs a connected provider"),
    ),
];

// The endpoint a path matches; a literal segment beats `:id`, so
// /pages/daily is not /pages/:id.
fn endpoint(method: &str, path: &str) -> Option<usize> {
    let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    ENDPOINTS
        .iter()
        .enumerate()
        .filter(|(_, (m, pattern, _))| {
            let parts: Vec<&str> = pattern.trim_start_matches('/').split('/').collect();
            *m == method
                && parts.len() == segments.len()
                && parts
                    .iter()
                    .zip(&segments)
                    .all(|(p, s)| *p == ":id" || p == s)
        })
        .max_by_key(|(_, (_, pattern, _))| {
            pattern.split('/').filter(|p| !p.starts_with(':')).count()
        })
        .map(|(i, _)| i)
}

#[test]
fn every_endpoint_has_a_fixture_or_a_reason() {
    let mut covered: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    for fixture in fixtures() {
        let i = endpoint(&fixture.method, &fixture.path).unwrap_or_else(|| {
            panic!(
                "{} ({} {}) is no known endpoint",
                fixture.name, fixture.method, fixture.path
            )
        });
        covered.entry(i).or_default().push(fixture.name);
    }
    for (i, (method, path, reason)) in ENDPOINTS.iter().enumerate() {
        match (covered.get(&i), reason) {
            (None, None) => panic!("{method} {path} has no fixture and no reason"),
            (Some(names), Some(_)) => {
                panic!("{method} {path} has fixtures {names:?}; drop its reason")
            }
            _ => {}
        }
    }
}
