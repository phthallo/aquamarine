//! An extension's `manifest.json`, checked before any of its code runs.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use crate::{APP_VERSION, Error};

/// Every scope a manifest may ask for (`docs/extensions/api.md`).
pub const SCOPES: &[&str] = &[
    "read:notes",
    "write:notes",
    "read:tasks",
    "write:tasks",
    "read:projects",
    "write:projects",
    "read:routines",
    "write:routines",
    "read:tags",
    "write:tags",
    "read:calendar",
    "write:calendar",
    "read:focus",
    "write:focus",
    "read:notifications",
    "write:notifications",
    "read:workspace",
    "write:workspace",
    "read:settings",
    "write:settings",
    "publish:notes",
    "read:extensions",
    "write:extensions",
];

#[derive(Clone, Debug, PartialEq)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub min_app_version: String,
    pub description: String,
    pub author: String,
    pub scopes: Vec<String>,
    pub main: String,
    /// Collection name to its JSON Schema, which the server checks in full.
    pub collections: BTreeMap<String, Value>,
    /// MCP tools over the collections, registered with the server.
    pub tools: Vec<Value>,
    /// Kept as written for the reference picker and backlinks, which read
    /// them.
    pub references: Vec<Value>,
    pub links: Vec<Value>,
}

impl Manifest {
    pub fn has_scope(&self, scope: &str) -> bool {
        self.scopes.iter().any(|s| s == scope)
    }

    /// Parses and checks `manifest.json`; the error names the first
    /// problem.
    pub fn parse(json: &str) -> Result<Manifest, Error> {
        let raw: Value = serde_json::from_str(json)
            .map_err(|e| bad(format!("manifest.json is not JSON: {e}")))?;
        let Value::Object(m) = raw else {
            return Err(bad("manifest.json must be an object"));
        };
        let id = text(&m, "id", 64, true)?;
        if !is_id(&id) {
            return Err(bad(
                "manifest.json \"id\" must be lowercase letters, digits and dashes",
            ));
        }
        if id == "aquamarine" {
            return Err(bad(
                "manifest.json \"id\" cannot be \"aquamarine\", which the app keeps for itself",
            ));
        }
        let name = text(&m, "name", 60, true)?;
        let version = text(&m, "version", 20, true)?;
        if parse_version(&version).is_none() {
            return Err(bad("manifest.json \"version\" must be like 1.0.0"));
        }
        let min_app_version = text(&m, "minAppVersion", 20, true)?;
        let Some(needs) = parse_version(&min_app_version) else {
            return Err(bad("manifest.json \"minAppVersion\" must be like 0.1.0"));
        };
        if Some(needs) > parse_version(APP_VERSION) {
            return Err(bad(format!(
                "{name} needs Aquamarine {min_app_version}; this is {APP_VERSION}"
            )));
        }
        let mut scopes: Vec<String> = Vec::new();
        match m.get("scopes") {
            None | Some(Value::Null) => {}
            Some(Value::Array(list)) => {
                for scope in list {
                    match scope.as_str() {
                        Some(s) if SCOPES.contains(&s) => {
                            if !scopes.iter().any(|x| x == s) {
                                scopes.push(s.to_string());
                            }
                        }
                        _ => {
                            return Err(bad(format!(
                                "manifest.json asks for an unknown scope {scope}"
                            )));
                        }
                    }
                }
            }
            Some(_) => return Err(bad("manifest.json \"scopes\" must be a list")),
        }
        let main = match text(&m, "main", 100, false)? {
            s if s.is_empty() => "main.js".to_string(),
            s => s,
        };
        let main_ok = main.len() > 3
            && main.ends_with(".js")
            && !main.starts_with('.')
            && main
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b));
        if !main_ok {
            return Err(bad(
                "manifest.json \"main\" must be a .js file in the extension folder",
            ));
        }
        let mut collections = BTreeMap::new();
        match m.get("collections") {
            None | Some(Value::Null) => {}
            Some(Value::Object(map)) => {
                for (key, value) in map {
                    if !is_name(key) {
                        return Err(bad(format!(
                            "manifest.json collection \"{key}\" must be lowercase letters, digits and underscores"
                        )));
                    }
                    match value.get("schema") {
                        Some(schema @ Value::Object(_)) => {
                            collections.insert(key.clone(), schema.clone());
                        }
                        _ => {
                            return Err(bad(format!(
                                "manifest.json collection \"{key}\" needs a schema"
                            )));
                        }
                    }
                }
            }
            Some(_) => return Err(bad("manifest.json \"collections\" must be an object")),
        }
        let tools = list(&m, "tools")?;
        for tool in &tools {
            let name = tool.get("name").and_then(Value::as_str).unwrap_or("");
            let collection = tool.get("collection").and_then(Value::as_str).unwrap_or("");
            if !is_name(name) || !collections.contains_key(collection) {
                return Err(bad(format!(
                    "manifest.json tool {} must name a declared collection",
                    tool.get("name").unwrap_or(&Value::Null)
                )));
            }
        }
        let references = list(&m, "references")?;
        let links = list(&m, "links")?;
        if links.len() > 10 {
            return Err(bad("manifest.json \"links\" must be a list of at most 10"));
        }
        Ok(Manifest {
            id,
            name,
            version,
            min_app_version,
            description: text(&m, "description", 300, false)?,
            author: text(&m, "author", 100, false)?,
            scopes,
            main,
            collections,
            tools,
            references,
            links,
        })
    }
}

fn bad(message: impl Into<String>) -> Error {
    Error::Manifest(message.into())
}

fn text(m: &Map<String, Value>, key: &str, max: usize, required: bool) -> Result<String, Error> {
    match m.get(key) {
        None | Some(Value::Null) => {
            if required {
                Err(bad(format!("manifest.json needs \"{key}\"")))
            } else {
                Ok(String::new())
            }
        }
        Some(Value::String(s)) if s.is_empty() && required => {
            Err(bad(format!("manifest.json needs \"{key}\"")))
        }
        Some(Value::String(s)) if s.chars().count() > max => Err(bad(format!(
            "manifest.json \"{key}\" is longer than {max} characters"
        ))),
        Some(Value::String(s)) => Ok(s.clone()),
        Some(_) => Err(bad(format!("manifest.json \"{key}\" must be a string"))),
    }
}

fn list(m: &Map<String, Value>, key: &str) -> Result<Vec<Value>, Error> {
    match m.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => Ok(items.clone()),
        Some(_) => Err(bad(format!("manifest.json \"{key}\" must be a list"))),
    }
}

/// `major.minor.patch`.
pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let mut parts = text.split('.').map(|p| {
        (!p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
            .then(|| p.parse::<u64>().ok())
            .flatten()
    });
    let version = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(version)
}

/// An extension id: 2 to 64 lowercase letters, digits and dashes, not
/// starting with a dash.
pub(crate) fn is_id(id: &str) -> bool {
    (2..=64).contains(&id.len())
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A collection or tool name: a lowercase letter, then up to 30 lowercase
/// letters, digits and underscores.
fn is_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    matches!(bytes.next(), Some(b) if b.is_ascii_lowercase())
        && name.len() <= 31
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}
