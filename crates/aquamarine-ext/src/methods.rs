//! The `aquamarine.*` methods and the checks every call passes before the
//! app's `Host` sees it.

use serde_json::Value;

use crate::manifest::Manifest;

/// Each method and the scope it needs; `None` needs no scope.
pub const METHODS: &[(&str, Option<&str>)] = &[
    ("notes.list", Some("read:notes")),
    ("notes.get", Some("read:notes")),
    ("notes.search", Some("read:notes")),
    ("notes.mentioning", Some("read:notes")),
    ("notes.create", Some("write:notes")),
    ("notes.update", Some("write:notes")),
    ("tasks.list", Some("read:tasks")),
    ("tasks.get", Some("read:tasks")),
    ("tasks.create", Some("write:tasks")),
    ("tasks.update", Some("write:tasks")),
    ("tasks.complete", Some("write:tasks")),
    ("tasks.reopen", Some("write:tasks")),
    ("calendar.list", Some("read:calendar")),
    ("calendar.create", Some("write:calendar")),
    ("calendar.update", Some("write:calendar")),
    ("calendar.delete", Some("write:calendar")),
    ("routines.list", Some("read:routines")),
    ("routines.get", Some("read:routines")),
    ("routines.start", Some("write:routines")),
    ("tags.list", Some("read:tags")),
    ("workspace.info", Some("read:workspace")),
    ("workspace.layout", Some("read:workspace")),
    ("workspace.view", Some("read:workspace")),
    ("workspace.open", None),
    ("settings.get", None),
    ("settings.set", None),
    ("records.list", None),
    ("records.get", None),
    ("records.create", None),
    ("records.update", None),
    ("records.delete", None),
    ("files.put", None),
    ("files.get", None),
    ("files.delete", None),
];

/// Saved settings of one extension, as JSON.
pub const SETTINGS_LIMIT: usize = 64 * 1024;

/// Arguments of one call, as JSON.
pub const ARGS_LIMIT: usize = 2 * 1024 * 1024;

/// Why a call was refused before it reached the host.
#[derive(Clone, Debug, PartialEq)]
pub enum Refusal {
    Unknown,
    /// The manifest does not ask for this scope.
    Scope(&'static str),
    /// Anything else, as a message for the extension.
    Bad(String),
}

impl Refusal {
    pub fn message(&self, extension: &str, method: &str) -> String {
        match self {
            Refusal::Unknown => format!("unknown method \"{method}\""),
            Refusal::Scope(scope) => format!("{extension} does not have the {scope} scope"),
            Refusal::Bad(message) => message.clone(),
        }
    }
}

/// Checks `method` with `args` against `manifest`. `command` is whether one
/// of the extension's commands, which the person started, is running.
pub fn check(
    manifest: &Manifest,
    method: &str,
    args: &[Value],
    command: bool,
) -> Result<(), Refusal> {
    let Some((_, scope)) = METHODS.iter().find(|(name, _)| *name == method) else {
        return Err(Refusal::Unknown);
    };
    if let Some(scope) = scope
        && !manifest.has_scope(scope)
    {
        return Err(Refusal::Scope(scope));
    }
    match method {
        "workspace.open" if !command => Err(Refusal::Bad(
            "workspace.open works only while one of the extension's commands runs".into(),
        )),
        "workspace.open" => match args.first().and_then(Value::as_str) {
            Some(route) if is_route(route) => Ok(()),
            _ => Err(Refusal::Bad(
                "workspace.open needs a route such as \"today\"".into(),
            )),
        },
        "settings.set" => match args.first() {
            Some(values @ Value::Object(_)) if values.to_string().len() <= SETTINGS_LIMIT => Ok(()),
            Some(Value::Object(_)) => Err(Refusal::Bad("settings are larger than 64 KB".into())),
            _ => Err(Refusal::Bad("settings.set needs an object".into())),
        },
        _ if method.starts_with("records.") => match args.first().and_then(Value::as_str) {
            Some(name) if manifest.collections.contains_key(name) => Ok(()),
            Some(name) => Err(Refusal::Bad(format!(
                "\"{name}\" is not a collection {} declares",
                manifest.name
            ))),
            None => Err(Refusal::Bad(format!("{method} needs a collection name"))),
        },
        _ => Ok(()),
    }
}

/// Segments of letters, digits, dashes and underscores split by `/`.
fn is_route(route: &str) -> bool {
    !route.is_empty()
        && route.split('/').all(|segment| {
            !segment.is_empty()
                && segment
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
}
