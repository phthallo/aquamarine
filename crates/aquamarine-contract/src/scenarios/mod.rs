//! Scenarios that show how a real model behaves with the server's
//! instructions and tools, and the runner that a person starts by hand
//! (`src/bin/scenarios.rs`). `docs/agent-scenarios.md` describes the files.
pub mod check;
pub mod live;
pub mod report;

use std::collections::HashMap;
use std::path::PathBuf;

use chrono::{DateTime, Days, TimeDelta, Utc};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::runs;
use check::Check;

/// The kinds of record a workspace holds, in the order they are made, so
/// that a record can name one made before it.
pub const KINDS: &[(&str, &str)] = &[
    ("projects", "/projects"),
    ("notes", "/pages"),
    ("tasks", "/tasks"),
    ("events", "/calendar_events"),
];

/// The words in braces that stand for a time ([`Scene::expand`]).
const TIMES: [&str; 3] = ["day", "weekday", "minutes"];

pub struct Scenario {
    pub name: String,
    /// Each record's kind (its place in [`KINDS`]), name and fields.
    pub records: Vec<(usize, String, Value)>,
    pub start: Start,
    /// How many runs one try makes.
    pub runs: usize,
    pub checks: Vec<Value>,
    /// Of the file's text, so that two reports can tell that it changed.
    pub hash: String,
}

pub enum Start {
    Message(String),
    /// A workflow of `community/agents/standing/<slug>.json`.
    Workflow {
        slug: String,
        id: String,
    },
}

/// `value` as an object that has none but the `known` keys, so that a
/// misspelt one fails instead of being ignored.
pub(crate) fn object<'a>(
    value: &'a Value,
    known: &[&str],
) -> Result<&'a Map<String, Value>, String> {
    let map = value
        .as_object()
        .ok_or_else(|| format!("{value} must be an object"))?;
    match map.keys().find(|key| !known.contains(&key.as_str())) {
        Some(key) => Err(format!("unknown key {key:?}")),
        None => Ok(map),
    }
}

impl Scenario {
    pub fn parse(name: &str, text: &str) -> Result<Self, String> {
        Self::read(name, text).map_err(|e| format!("scenario {name}: {e}"))
    }

    fn read(name: &str, text: &str) -> Result<Self, String> {
        let file: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        let file = object(&file, &["about", "workspace", "start", "runs", "checks"])?;
        if file.get("about").and_then(Value::as_str).is_none() {
            return Err("about must say what the scenario shows".into());
        }
        let kinds: Vec<&str> = KINDS.iter().map(|(kind, _)| *kind).collect();
        let workspace = object(file.get("workspace").unwrap_or(&Value::Null), &kinds)?;
        let mut scene = Scene::new(Utc::now());
        let mut records = Vec::new();
        for (at, kind) in kinds.iter().enumerate() {
            let Some(named) = workspace.get(*kind) else {
                continue;
            };
            let named = named
                .as_object()
                .ok_or_else(|| format!("{kind} must be an object of named records"))?;
            for (record, fields) in named {
                if TIMES.contains(&record.as_str()) {
                    return Err(format!("a record can't be named {record}, which is a time"));
                }
                scene.expand(fields)?;
                let id = format!("id of {record}");
                if scene.ids.insert(record.clone(), id).is_some() {
                    return Err(format!("two records are named {record}"));
                }
                records.push((at, record.clone(), fields.clone()));
            }
        }
        let start = object(
            file.get("start").unwrap_or(&Value::Null),
            &["message", "workflow"],
        )?;
        let start = match (start.get("message"), start.get("workflow")) {
            (Some(Value::String(message)), None) => {
                scene.expand(&json!(message))?;
                Start::Message(message.clone())
            }
            (None, Some(Value::String(workflow))) => {
                let (slug, id) = workflow
                    .split_once('/')
                    .ok_or("workflow must look like inbox-sorter/sort_the_inbox")?;
                runs::standing(slug, id)?;
                Start::Workflow {
                    slug: slug.into(),
                    id: id.into(),
                }
            }
            _ => return Err("start must have a message or a workflow".into()),
        };
        let runs = match file.get("runs") {
            None => 1,
            Some(runs) => runs
                .as_u64()
                .filter(|runs| (1..=3).contains(runs))
                .ok_or("runs must be 1, 2 or 3")? as usize,
        };
        if runs > 1 && matches!(start, Start::Message(_)) {
            return Err("only a workflow can have more than one run".into());
        }
        let checks = file
            .get("checks")
            .and_then(Value::as_array)
            .filter(|checks| !checks.is_empty())
            .ok_or("checks must be a list with at least one check")?;
        for check in checks {
            Check::parse(&scene.expand(check)?)
                .and_then(|parsed| parsed.names_known(&records))
                .map_err(|e| format!("{e} in {check}"))?;
        }
        Ok(Self {
            name: name.into(),
            records,
            start,
            runs,
            checks: checks.clone(),
            hash: format!("{:x}", Sha256::digest(text)),
        })
    }
}

/// Every scenario file of this crate whose name contains `filter`, by name.
pub fn load(filter: &str) -> Result<Vec<Scenario>, String> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("scenarios");
    let mut found = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let name = path.file_stem().unwrap_or_default().to_string_lossy();
        if path.extension().is_some_and(|e| e == "json") && name.contains(filter) {
            let text =
                std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            found.push(Scenario::parse(&name, &text)?);
        }
    }
    found.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(found)
}

/// What the words in braces in a scenario stand for during one try.
pub struct Scene {
    now: DateTime<Utc>,
    pub ids: HashMap<String, String>,
}

impl Scene {
    pub fn new(now: DateTime<Utc>) -> Self {
        Self {
            now,
            ids: HashMap::new(),
        }
    }

    pub fn now(&self) -> DateTime<Utc> {
        self.now
    }

    /// `value` with each `{record}` replaced by that record's id, `{day+1}`
    /// by a date, `{weekday+1}` by the name of its day and `{minutes-10}` by
    /// a time, all in UTC.
    pub fn expand(&self, value: &Value) -> Result<Value, String> {
        Ok(match value {
            Value::String(text) => json!(self.text(text)?),
            Value::Array(items) => Value::Array(
                items
                    .iter()
                    .map(|i| self.expand(i))
                    .collect::<Result<_, _>>()?,
            ),
            Value::Object(map) => Value::Object(
                map.iter()
                    .map(|(key, value)| Ok((key.clone(), self.expand(value)?)))
                    .collect::<Result<_, String>>()?,
            ),
            other => other.clone(),
        })
    }

    pub fn text(&self, text: &str) -> Result<String, String> {
        let mut out = String::new();
        let mut rest = text;
        while let Some((before, after)) = rest.split_once('{') {
            let (word, after) = after
                .split_once('}')
                .ok_or_else(|| format!("a brace is not closed in {text:?}"))?;
            out.push_str(before);
            out.push_str(&self.word(word)?);
            rest = after;
        }
        out.push_str(rest);
        Ok(out)
    }

    fn word(&self, word: &str) -> Result<String, String> {
        if let Some(id) = self.ids.get(word) {
            return Ok(id.clone());
        }
        let unknown = || format!("{{{word}}} is neither a record made before nor a time");
        let at = word.find(['+', '-']).unwrap_or(word.len());
        let (unit, offset) = word.split_at(at);
        let offset: i64 = match offset {
            "" => 0,
            offset => offset.parse().map_err(|_| unknown())?,
        };
        let day = || {
            let days = Days::new(offset.unsigned_abs());
            let today = self.now.date_naive();
            let day = if offset < 0 {
                today.checked_sub_days(days)
            } else {
                today.checked_add_days(days)
            };
            day.ok_or_else(unknown)
        };
        match unit {
            "day" => Ok(day()?.to_string()),
            "weekday" => Ok(day()?.format("%A").to_string()),
            "minutes" => {
                let at = TimeDelta::try_minutes(offset)
                    .and_then(|minutes| self.now.checked_add_signed(minutes))
                    .ok_or_else(unknown)?;
                Ok(at.format("%Y-%m-%dT%H:%M:%SZ").to_string())
            }
            _ => Err(unknown()),
        }
    }
}
