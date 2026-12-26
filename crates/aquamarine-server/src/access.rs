//! The level an outside client has in each area of a workspace: none, read,
//! suggest or change. A level is stored as the scopes it stands for, so every
//! check reads `sessions.scopes`; this module turns one into the other for
//! Settings and the OAuth connect page.
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::auth::{
    EXCEPT_EXTENSION, THEME_SCOPE, extension_scope, holds, known_scope, suggest_scope,
};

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

/// The extension whose records alone `scope` is about.
fn one_extension(scope: &str) -> Option<&str> {
    let (_, area) = scope.split_once(':')?;
    area.strip_prefix("extensions:").filter(|id| !id.is_empty())
}

/// The level that `scopes` give in the records of the extension `id`.
fn extension_level(scopes: &[String], id: &str) -> Level {
    let has = |broad: &str| holds(scopes, &extension_scope(broad, id));
    if has("write:extensions") {
        Level::Change
    } else if has("suggest:extensions") {
        Level::Suggest
    } else if has("read:extensions") {
        Level::Read
    } else {
        Level::None
    }
}

fn extensions_area() -> &'static Area {
    AREAS
        .iter()
        .find(|area| area.key == EXTENSIONS)
        .expect("extensions is an area")
}

/// A client's main level and the areas that differ from it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Access {
    pub level: Level,
    #[serde(default)]
    pub areas: BTreeMap<String, Level>,
}

/// One change of a client's access: the level or the areas it names, and
/// nothing else. An area without a level is no longer an exception.
#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Edit {
    pub level: Option<Level>,
    pub areas: BTreeMap<String, Option<Level>>,
}

fn areas(key_token: bool) -> impl Iterator<Item = &'static Area> {
    AREAS.iter().filter(move |area| area.keys || !key_token)
}

impl Access {
    /// `scopes` as the main level that leaves the fewest areas different; of
    /// two that leave as many, the lower one.
    pub fn of(scopes: &[String], key_token: bool) -> Self {
        let broad = extensions_area().level_in(scopes);
        let single: BTreeMap<String, Level> = scopes
            .iter()
            .filter_map(|scope| one_extension(scope))
            .map(|id| (format!("extensions:{id}"), extension_level(scopes, id)))
            .filter(|(_, level)| *level != broad)
            .collect();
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

    /// The access as the member last set it, when `scopes` still stand for
    /// it: an exception on the main level is in no scope.
    pub fn shown(set: Option<Self>, scopes: &[String], key_token: bool) -> Self {
        let sorted = |scopes: &[String]| scopes.iter().cloned().collect::<BTreeSet<_>>();
        set.filter(|set| {
            set.scopes(scopes, key_token)
                .is_ok_and(|same| sorted(&same) == sorted(scopes))
        })
        .unwrap_or_else(|| Self::of(scopes, key_token))
    }

    pub fn edited(mut self, edit: Edit) -> Self {
        self.level = edit.level.unwrap_or(self.level);
        for (key, level) in edit.areas {
            match level {
                Some(level) => self.areas.insert(key, level),
                None => self.areas.remove(&key),
            };
        }
        self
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
        let level_of = |area: &Area| {
            let own = self.areas.get(area.key).copied();
            own.unwrap_or_else(|| area.under(self.level))
        };
        for area in areas(key_token) {
            let wanted = level_of(area);
            if wanted == area.level_in(current) {
                out.extend(current.iter().filter(|s| area.owns(s)).cloned());
            } else {
                out.extend(area.scopes(wanted));
            }
        }
        let extensions = extensions_area();
        let broad = level_of(extensions);
        let named = self
            .areas
            .keys()
            .filter_map(|k| k.strip_prefix("extensions:"));
        let held = current.iter().filter_map(|s| one_extension(s));
        for id in named.chain(held).collect::<BTreeSet<_>>() {
            let own = self.areas.get(&format!("extensions:{id}")).copied();
            let wanted = own.unwrap_or(broad);
            if wanted == extension_level(current, id) && broad == extensions.level_in(current) {
                let same = current.iter().filter(|s| one_extension(s) == Some(id));
                out.extend(same.cloned());
            } else if wanted != broad {
                // The broad scopes would cover a lower level.
                out.extend((wanted < broad).then(|| format!("{EXCEPT_EXTENSION}{id}")));
                let scopes = extensions.scopes(wanted);
                out.extend(scopes.iter().map(|scope| extension_scope(scope, id)));
            }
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

    const LEVELS: [Level; 4] = [Level::None, Level::Read, Level::Suggest, Level::Change];

    /// What `scopes` let a token do with each verb of `area`, or of one
    /// extension's records.
    fn enforced(scopes: &[String], area: &Area, id: Option<&str>) -> Level {
        let scope = |scope: &str| match id {
            Some(id) => extension_scope(scope, id),
            None => scope.to_string(),
        };
        let has = |wanted: &str| holds(scopes, &scope(wanted));
        if has(area.change) {
            Level::Change
        } else if area.suggest().is_some_and(|s| has(&s)) {
            Level::Suggest
        } else if area.read.is_some_and(has) {
            Level::Read
        } else {
            Level::None
        }
    }

    #[test]
    fn every_exception_of_an_area_is_enforced() {
        for main in LEVELS {
            for area in AREAS {
                for level in area.levels() {
                    let set = access(main, &[(area.key, level)]);
                    let scopes = set.scopes(&[], false).unwrap();
                    assert!(scopes.iter().all(|s| known_scope(s)));
                    for other in AREAS {
                        let want = if other.key == area.key {
                            level
                        } else {
                            other.under(main)
                        };
                        let got = enforced(&scopes, other, None);
                        assert_eq!(got, want, "{main:?} {} {level:?}: {}", area.key, other.key);
                    }
                    assert_eq!(Access::shown(Some(set.clone()), &scopes, false), set);
                }
            }
        }
    }

    #[test]
    fn every_exception_of_one_extension_is_enforced() {
        let area = extensions_area();
        let mut before = Vec::new();
        for main in LEVELS {
            for broad in [
                None,
                Some(Level::None),
                Some(Level::Read),
                Some(Level::Suggest),
                Some(Level::Change),
            ] {
                for level in LEVELS {
                    let mut set = access(main, &[("extensions:people", level)]);
                    if let Some(broad) = broad {
                        set.areas.insert(EXTENSIONS.into(), broad);
                    }
                    let broad = broad.unwrap_or(main);
                    let named = format!("{main:?} {broad:?} {level:?}");
                    // From nothing, and from each level set before.
                    for current in [Vec::new(), before] {
                        let scopes = set.scopes(&current, false).unwrap();
                        assert!(scopes.iter().all(|s| known_scope(s)), "{named}");
                        let people = enforced(&scopes, area, Some("people"));
                        assert_eq!(people, level, "{named} from {current:?}");
                        assert_eq!(enforced(&scopes, area, Some("recipes")), broad, "{named}");
                        // The scope of every extension's records reaches the
                        // lower of the two.
                        assert_eq!(enforced(&scopes, area, None), broad.min(level), "{named}");
                        assert_eq!(Access::shown(Some(set.clone()), &scopes, false), set);
                        let read_back = Access::of(&scopes, false);
                        let shown = read_back.areas.get("extensions:people");
                        assert_eq!(shown, (level != broad).then_some(&level), "{named}");
                    }
                    before = set.scopes(&[], false).unwrap();
                }
            }
        }
    }

    #[test]
    fn an_edit_changes_only_what_it_names() {
        let edit = |sent: serde_json::Value| serde_json::from_value::<Edit>(sent).unwrap();
        let set = access(Level::Change, &[("notes", Level::Read)]);
        let lower = set.edited(edit(serde_json::json!({ "level": "read" })));
        assert_eq!(lower, access(Level::Read, &[("notes", Level::Read)]));
        let scopes = lower.scopes(&[], false).unwrap();
        // The scopes alone can't say that Notes is an exception.
        assert_eq!(Access::of(&scopes, false), access(Level::Read, &[]));
        assert_eq!(Access::shown(Some(lower.clone()), &scopes, false), lower);
        // Scopes changed since are shown as they are.
        let since = list(&["read:tasks"]);
        let shown = Access::shown(Some(lower.clone()), &since, false);
        assert_eq!(shown, access(Level::None, &[("tasks", Level::Read)]));
        let more = lower.edited(edit(
            serde_json::json!({ "areas": { "tasks": "none", "notes": null } }),
        ));
        assert_eq!(more, access(Level::Read, &[("tasks", Level::None)]));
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
