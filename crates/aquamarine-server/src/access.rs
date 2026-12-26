//! The level an outside client has in each area of a workspace: none, read,
//! suggest or change. A level is stored as the scopes it stands for, so every
//! check reads `sessions.scopes`; this module turns one into the other for
//! Settings and the OAuth connect page.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::auth::{THEME_SCOPE, extension_scope, known_scope, suggest_scope};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    None,
    Read,
    Suggest,
    Change,
}

impl Level {
    pub fn parse(text: &str) -> Option<Self> {
        serde_json::from_value(text.into()).ok()
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Read => "read",
            Self::Suggest => "suggest",
            Self::Change => "change",
        }
    }
}

pub struct Area {
    pub key: &'static str,
    pub name: &'static str,
    read: Option<&'static str>,
    change: &'static str,
    /// Left out of the client's main level: it has none here unless the
    /// member says so.
    asked: bool,
    /// Whether a token that carries keys may hold it.
    keys: bool,
}

const fn area(
    key: &'static str,
    name: &'static str,
    read: Option<&'static str>,
    change: &'static str,
) -> Area {
    Area {
        key,
        name,
        read,
        change,
        asked: false,
        keys: false,
    }
}

const fn keyed(area: Area) -> Area {
    Area { keys: true, ..area }
}

const fn asked(area: Area) -> Area {
    Area {
        asked: true,
        ..area
    }
}

pub const AREAS: &[Area] = &[
    keyed(area("notes", "Notes", Some("read:notes"), "write:notes")),
    area("tasks", "Tasks", Some("read:tasks"), "write:tasks"),
    area(
        "projects",
        "Projects",
        Some("read:projects"),
        "write:projects",
    ),
    area("tags", "Tags", Some("read:tags"), "write:tags"),
    area(
        "routines",
        "Routines",
        Some("read:routines"),
        "write:routines",
    ),
    keyed(area(
        "calendar",
        "Calendar",
        Some("read:calendar"),
        "write:calendar",
    )),
    area("focus", "Focus", Some("read:focus"), "write:focus"),
    area(
        "notifications",
        "Notifications",
        Some("read:notifications"),
        "write:notifications",
    ),
    keyed(area(
        EXTENSIONS,
        "Extensions",
        Some("read:extensions"),
        "write:extensions",
    )),
    asked(area("publishing", "Publishing", None, "publish:notes")),
    asked(area("workflows", "Workflows", None, "run:workflows")),
    asked(area("browser", "Browser tasks", None, "browser:tasks")),
    asked(area(
        "workspace",
        "Workspace",
        Some("read:workspace"),
        "write:workspace",
    )),
    asked(area(
        "settings",
        "Settings",
        Some("read:settings"),
        "write:settings",
    )),
];

const EXTENSIONS: &str = "extensions";

impl Area {
    fn suggest(&self) -> Option<String> {
        suggest_scope(self.change)
    }

    /// The levels the area can have, lowest first.
    pub fn levels(&self) -> Vec<Level> {
        let mut levels = vec![Level::None];
        levels.extend(self.read.map(|_| Level::Read));
        levels.extend(self.suggest().map(|_| Level::Suggest));
        levels.push(Level::Change);
        levels
    }

    pub fn asked(&self) -> bool {
        self.asked
    }

    /// The area's level when the client's main level is `main`.
    fn under(&self, main: Level) -> Level {
        if self.asked {
            return Level::None;
        }
        self.levels()
            .into_iter()
            .rfind(|level| *level <= main)
            .unwrap_or(Level::None)
    }

    fn scopes(&self, level: Level) -> Vec<String> {
        let own = match level {
            Level::None => return Vec::new(),
            Level::Read => None,
            Level::Suggest => self.suggest(),
            Level::Change => Some(self.change.to_string()),
        };
        let read = self.read.map(str::to_string);
        // Starting workflows doesn't cover suggesting them.
        let also = (level == Level::Change && self.key == "workflows")
            .then(|| self.suggest())
            .flatten();
        read.into_iter().chain(also).chain(own).collect()
    }

    fn owns(&self, scope: &str) -> bool {
        self.read == Some(scope) || self.change == scope || self.suggest().as_deref() == Some(scope)
    }

    fn level_in(&self, scopes: &[String]) -> Level {
        let has = |scope: &str| scopes.iter().any(|s| s == scope);
        if has(self.change) {
            Level::Change
        } else if self.suggest().is_some_and(|s| has(&s)) {
            Level::Suggest
        } else if self.read.is_some_and(has) {
            Level::Read
        } else {
            Level::None
        }
    }
}

/// What the scopes of one extension's records allow, as an area of its own
/// named `extensions:<id>`.
fn one_extension(scope: &str) -> Option<(&str, Level)> {
    let (verb, area) = scope.split_once(':')?;
    let id = area.strip_prefix("extensions:")?;
    let level = match verb {
        "read" => Level::Read,
        "suggest" => Level::Suggest,
        "write" => Level::Change,
        _ => return None,
    };
    (!id.is_empty()).then_some((area, level))
}

/// A client's main level and the areas that differ from it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Access {
    pub level: Level,
    #[serde(default)]
    pub areas: BTreeMap<String, Level>,
}

fn areas(key_token: bool) -> impl Iterator<Item = &'static Area> {
    AREAS.iter().filter(move |area| area.keys || !key_token)
}

impl Access {
    /// `scopes` as the main level that leaves the fewest areas different; of
    /// two that leave as many, the lower one.
    pub fn of(scopes: &[String], key_token: bool) -> Self {
        let mut single: BTreeMap<String, Level> = BTreeMap::new();
        for (area, level) in scopes.iter().filter_map(|s| one_extension(s)) {
            let held = single.entry(area.into()).or_insert(level);
            *held = level.max(*held);
        }
        let with = |level: Level| {
            let mut different: BTreeMap<String, Level> = areas(key_token)
                .map(|area| (area, area.level_in(scopes)))
                .filter(|(area, held)| area.under(level) != *held)
                .map(|(area, held)| (area.key.to_string(), held))
                .collect();
            different.extend(single.clone());
            Self {
                level,
                areas: different,
            }
        };
        [Level::None, Level::Read, Level::Suggest, Level::Change]
            .map(with)
            .into_iter()
            .min_by_key(|access| access.areas.len())
            .unwrap_or_else(|| with(Level::None))
    }

    /// The scopes this access stands for. An area whose level stays as it is
    /// in `current` keeps the scopes it has.
    pub fn scopes(&self, current: &[String], key_token: bool) -> Result<Vec<String>, String> {
        let mut out: Vec<String> = Vec::new();
        for (key, level) in &self.areas {
            let known = match AREAS.iter().find(|area| area.key == key) {
                Some(area) => (area.keys || !key_token) && area.levels().contains(level),
                None => known_scope(&format!("read:{key}")) && key.starts_with("extensions:"),
            };
            if !known {
                return Err(format!("{key} can't have the level {}", level.as_str()));
            }
        }
        for area in areas(key_token) {
            let wanted = self
                .areas
                .get(area.key)
                .copied()
                .unwrap_or_else(|| area.under(self.level));
            if wanted == area.level_in(current) {
                out.extend(current.iter().filter(|s| area.owns(s)).cloned());
            } else {
                out.extend(area.scopes(wanted));
            }
        }
        for (key, level) in &self.areas {
            let Some(id) = key.strip_prefix("extensions:") else {
                continue;
            };
            let held: Vec<&String> = current
                .iter()
                .filter(|s| one_extension(s).is_some_and(|(area, _)| area == key))
                .collect();
            let holds = held.iter().filter_map(|s| one_extension(s)).map(|(_, l)| l);
            if holds.max() == Some(*level) {
                out.extend(held.into_iter().cloned());
                continue;
            }
            let area = AREAS.iter().find(|area| area.key == EXTENSIONS);
            let broad = area.map(|area| area.scopes(*level)).unwrap_or_default();
            out.extend(broad.iter().map(|scope| extension_scope(scope, id)));
        }
        out.extend(current.iter().filter(|s| *s == THEME_SCOPE).cloned());
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(scopes: &[&str]) -> Vec<String> {
        scopes.iter().map(|s| s.to_string()).collect()
    }

    fn access(level: Level, areas: &[(&str, Level)]) -> Access {
        Access {
            level,
            areas: areas.iter().map(|(k, l)| (k.to_string(), *l)).collect(),
        }
    }

    #[test]
    fn every_area_names_known_scopes() {
        for area in AREAS {
            for level in area.levels() {
                for scope in area.scopes(level) {
                    assert!(known_scope(&scope), "{scope}");
                }
                assert_eq!(area.level_in(&area.scopes(level)), level, "{}", area.key);
            }
        }
    }

    #[test]
    fn suggest_reads_everywhere_and_changes_nothing() {
        let scopes = access(Level::Suggest, &[]).scopes(&[], false).unwrap();
        assert!(scopes.contains(&"read:tasks".into()) && scopes.contains(&"suggest:tasks".into()));
        // Tags have no suggestions, so they are read only.
        assert!(scopes.contains(&"read:tags".into()));
        for never in ["write:", "publish:", "run:", "propose:", "browser:"] {
            assert!(!scopes.iter().any(|s| s.starts_with(never)), "{never}");
        }
        assert!(!scopes.iter().any(|s| s.ends_with(":settings")));
        assert_eq!(Access::of(&scopes, false), access(Level::Suggest, &[]));
    }

    #[test]
    fn an_unchanged_area_keeps_its_scopes() {
        // Writes tasks without reading them, as a token could be made before.
        let old = list(&[
            "write:tasks",
            "read:notes",
            "run:workflows",
            "read:extensions:people",
        ]);
        let seen = Access::of(&old, false);
        assert_eq!(seen.level, Level::None);
        let mut same = seen.scopes(&old, false).unwrap();
        same.sort();
        let mut sorted = old.clone();
        sorted.sort();
        assert_eq!(same, sorted);

        let mut lower = seen;
        lower.areas.insert("tasks".into(), Level::Suggest);
        let lowered = lower.scopes(&old, false).unwrap();
        assert!(!lowered.contains(&"write:tasks".into()));
        assert!(lowered.contains(&"suggest:tasks".into()));
        assert!(lowered.contains(&"run:workflows".into()));
    }

    #[test]
    fn a_level_an_area_lacks_is_refused() {
        for (key, level) in [
            ("tags", Level::Suggest),
            ("publishing", Level::Read),
            ("secrets", Level::Read),
            ("extensions:", Level::Read),
        ] {
            let sent = access(Level::Read, &[(key, level)]);
            assert!(sent.scopes(&[], false).is_err(), "{key}");
        }
        let keys = access(Level::Read, &[("tasks", Level::Read)]);
        assert!(keys.scopes(&[], true).is_err());
        let scopes = access(Level::Change, &[]).scopes(&[], true).unwrap();
        assert_eq!(scopes.len(), 6, "{scopes:?}");
    }
}
