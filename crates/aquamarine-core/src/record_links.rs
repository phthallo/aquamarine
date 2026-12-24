//! The links an extension record holds, read from what its collection's
//! schema declares. A stored reference is `<extension>/<record id>`, or
//! `aquamarine/<kind>-<id>` for the app's own records. Neither names a
//! collection: a record id is unique, so its row says which one it is in.
use std::collections::{HashMap, HashSet};
use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The extension id the app keeps for its own records.
const CORE: &str = "aquamarine";
const CORE_KINDS: [&str; 5] = ["note", "task", "event", "project", "routine"];
/// A reference's part after the slash.
const MAX_ID: usize = 64;
/// An app record's id, which shares that part with its kind.
const MAX_CORE_ID: usize = 57;

/// `[a-z0-9][a-z0-9-]{1,63}`, an extension's id.
pub fn extension_id(text: &str) -> bool {
    let bytes = text.as_bytes();
    (2..=64).contains(&bytes.len())
        && bytes[0] != b'-'
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// `[a-z][a-z0-9_]{0,30}`, a collection's or a tool's name.
pub fn collection_name(text: &str) -> bool {
    let bytes = text.as_bytes();
    (1..=31).contains(&bytes.len())
        && bytes[0].is_ascii_lowercase()
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_')
}

/// `[\w-]{1,64}`.
pub fn record_id(text: &str) -> bool {
    (1..=MAX_ID).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `<extension>/<record id>`.
pub fn reference(text: &str) -> bool {
    text.split_once('/')
        .is_some_and(|(extension, id)| extension_id(extension) && record_id(id))
}

/// What a field may point to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Target<'a> {
    /// A full reference to any kind of record.
    Any,
    Core(&'a str),
    Records {
        extension: &'a str,
        collection: &'a str,
    },
}

impl<'a> Target<'a> {
    fn parse(text: &'a str) -> Option<Self> {
        if text == "any" {
            return Some(Self::Any);
        }
        if CORE_KINDS.contains(&text) {
            return Some(Self::Core(text));
        }
        let (extension, collection) = text.split_once('/')?;
        (extension != CORE && extension_id(extension) && collection_name(collection)).then_some(
            Self::Records {
                extension,
                collection,
            },
        )
    }

    /// The target `schema` declares. `x-input` says it for the note and
    /// record pickers.
    fn of(schema: &'a Map<String, Value>) -> Option<Self> {
        if let Some(declared) = schema.get("x-ref") {
            return Self::parse(declared.as_str()?);
        }
        match schema.get("x-input")?.as_str()? {
            "note" => Some(Self::Core("note")),
            "records" => Some(Self::Any),
            _ => None,
        }
    }

    /// The reference `stored` stands for: itself when it is a full one of
    /// this kind, or with the extension put before a bare id.
    fn reference(self, stored: &str) -> Option<String> {
        let Some((extension, id)) = stored.split_once('/') else {
            return match self {
                Self::Any => None,
                Self::Core(kind) => (stored.len() <= MAX_CORE_ID)
                    .then(|| format!("{CORE}/{kind}-{stored}"))
                    .filter(|made| !stored.is_empty() && reference(made)),
                Self::Records { extension, .. } => {
                    record_id(stored).then(|| format!("{extension}/{stored}"))
                }
            };
        };
        let core = (extension == CORE).then(|| core_kind(id));
        let fits = match self {
            Self::Any => core != Some(None),
            Self::Core(kind) => core == Some(Some(kind)),
            Self::Records {
                extension: wanted, ..
            } => extension == wanted,
        };
        (fits && reference(stored)).then(|| stored.to_string())
    }
}

impl fmt::Display for Target<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Any => f.write_str("any"),
            Self::Core(kind) => f.write_str(kind),
            Self::Records {
                extension,
                collection,
            } => write!(f, "{extension}/{collection}"),
        }
    }
}

/// The kind in `<kind>-<id>`.
fn core_kind(text: &str) -> Option<&str> {
    let (kind, id) = text.split_once('-')?;
    (CORE_KINDS.contains(&kind) && record_id(id) && id.len() <= MAX_CORE_ID).then_some(kind)
}

/// One link a record holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Link {
    /// The reference of the record that holds it.
    pub from: String,
    /// Where it is, such as `course_id` or `relationships.person_id`.
    pub field: String,
    /// The reference of the record it points to.
    pub to: String,
    /// The collection the field declares, for an extension's record.
    pub collection: Option<String>,
}

/// The links `data`, the record `from`, holds in the fields `schema`
/// declares, whether or not their targets exist (see `found`). A field
/// links one record once, and a record never links itself.
///
/// It checks no permission: a caller shows a link only to someone who may
/// read its target.
pub fn links(from: &str, schema: &Value, data: &Value) -> Vec<Link> {
    let mut reader = Reader {
        from,
        seen: HashSet::new(),
        links: Vec::new(),
    };
    reader.read(schema, data, "", None);
    reader.links
}

struct Reader<'a> {
    from: &'a str,
    seen: HashSet<(String, String)>,
    links: Vec<Link>,
}

impl Reader<'_> {
    fn read(&mut self, schema: &Value, data: &Value, field: &str, outer: Option<Target>) {
        let empty = Map::new();
        let schema = schema.as_object().unwrap_or(&empty);
        let target = Target::of(schema).or(outer);
        match data {
            Value::String(stored) => {
                if let Some(target) = target {
                    self.add(target, stored, field);
                }
            }
            Value::Array(items) => {
                let each = schema.get("items").unwrap_or(&Value::Null);
                for item in items {
                    self.read(each, item, field, target);
                }
            }
            Value::Object(data) => {
                let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
                    return;
                };
                for (key, property) in properties {
                    if let Some(value) = data.get(key) {
                        self.read(property, value, &under(field, key), None);
                    }
                }
            }
            _ => {}
        }
    }

    fn add(&mut self, target: Target, stored: &str, field: &str) {
        let Some(to) = target.reference(stored).filter(|to| to != self.from) else {
            return;
        };
        if !self.seen.insert((field.to_string(), to.clone())) {
            return;
        }
        let collection = match target {
            Target::Records { collection, .. } => Some(collection.to_string()),
            _ => None,
        };
        self.links.push(Link {
            from: self.from.to_string(),
            field: field.to_string(),
            to,
            collection,
        });
    }
}

fn under(field: &str, key: &str) -> String {
    if field.is_empty() {
        key.to_string()
    } else {
        format!("{field}.{key}")
    }
}

/// The links whose target exists and is in the collection its field
/// declares. `targets` holds each record that was found, by reference,
/// with its collection, or `None` for one of the app's own.
pub fn found(links: Vec<Link>, targets: &HashMap<String, Option<String>>) -> Vec<Link> {
    links
        .into_iter()
        .filter(|link| {
            targets
                .get(&link.to)
                .is_some_and(|actual| link.collection.is_none() || link.collection == *actual)
        })
        .collect()
}

/// Whether a record under `schema` can link `to`, which is in `collection`
/// when it is an extension's record. A collection that can't need not be
/// read to find what links `to`.
pub fn may_link(schema: &Value, to: &str, collection: Option<&str>) -> bool {
    let Some(schema) = schema.as_object() else {
        return false;
    };
    let fits = Target::of(schema).is_some_and(|target| match target {
        Target::Records {
            collection: wanted, ..
        } => collection == Some(wanted) && target.reference(to).is_some(),
        _ => target.reference(to).is_some(),
    });
    fits || schema
        .get("items")
        .is_some_and(|items| may_link(items, to, collection))
        || schema
            .get("properties")
            .and_then(Value::as_object)
            .is_some_and(|fields| fields.values().any(|f| may_link(f, to, collection)))
}

/// What is wrong with the links `extension`'s collections declare. A
/// collection of another extension may be missing: that extension may not
/// be installed yet.
pub fn problems(extension: &str, collections: &Map<String, Value>) -> Vec<String> {
    let mut problems = Vec::new();
    for (name, collection) in collections {
        if let Some(schema) = collection.get("schema") {
            Check {
                extension,
                collections,
                name,
                problems: &mut problems,
            }
            .schema(schema, "", true, None);
        }
    }
    problems
}

const UNREAD: &str = "must be under properties or items";

struct Check<'a> {
    extension: &'a str,
    collections: &'a Map<String, Value>,
    name: &'a str,
    problems: &'a mut Vec<String>,
}

impl Check<'_> {
    /// `read` is false in a part of the schema `links` does not look at.
    /// `list` is the target of the list `schema` is the items of.
    fn schema(&mut self, schema: &Value, field: &str, read: bool, list: Option<Target>) {
        let Some(schema) = schema.as_object() else {
            return;
        };
        let target = Target::of(schema);
        let (keyword, problem) = match schema.get("x-ref") {
            Some(declared) => ("x-ref", self.declared(declared, schema, read)),
            None => (
                "x-input",
                (target.is_some() && !read).then(|| UNREAD.to_string()),
            ),
        };
        let problem = problem.or_else(|| match (target, list) {
            (Some(target), Some(list)) if list != Target::Any && target != list => {
                Some(format!("names {target}, but its list names {list}"))
            }
            _ => None,
        });
        if let Some(problem) = problem {
            let place = if field.is_empty() {
                String::new()
            } else {
                format!(" on {field}")
            };
            self.problems.push(format!(
                "collection {}'s {keyword}{place} {problem}",
                self.name
            ));
        }
        for (keyword, value) in schema {
            match keyword.as_str() {
                "properties" => self.named(value, field, read),
                "items" => self.schema(value, field, read, target.or(list)),
                "patternProperties" | "$defs" | "definitions" | "dependentSchemas" => {
                    self.named(value, field, false);
                }
                "additionalProperties"
                | "propertyNames"
                | "contains"
                | "not"
                | "if"
                | "then"
                | "else"
                | "unevaluatedItems"
                | "unevaluatedProperties" => self.schema(value, field, false, None),
                "prefixItems" | "allOf" | "anyOf" | "oneOf" => {
                    for schema in value.as_array().into_iter().flatten() {
                        self.schema(schema, field, false, None);
                    }
                }
                _ => {}
            }
        }
    }

    fn named(&mut self, schemas: &Value, field: &str, read: bool) {
        for (key, schema) in schemas.as_object().into_iter().flatten() {
            self.schema(schema, &under(field, key), read, None);
        }
    }

    fn declared(
        &self,
        declared: &Value,
        schema: &Map<String, Value>,
        read: bool,
    ) -> Option<String> {
        let Some(target) = declared.as_str().and_then(Target::parse) else {
            return Some(format!(
                "must be {}, any or <extension>/<collection>",
                CORE_KINDS.join(", ")
            ));
        };
        if !read {
            return Some(UNREAD.into());
        }
        if !holds_text(schema) {
            return Some("must be on text or a list of text".into());
        }
        if schema.get("x-input").and_then(Value::as_str) == Some("note")
            && target != Target::Core("note")
        {
            return Some("must be note, as its x-input is".into());
        }
        match target {
            Target::Records {
                extension,
                collection,
            } if extension == self.extension && !self.collections.contains_key(collection) => Some(
                format!("names {collection}, a collection the extension does not declare"),
            ),
            _ => None,
        }
    }
}

/// Whether a schema's value can be text or a list of text.
fn holds_text(schema: &Map<String, Value>) -> bool {
    let is = |schema: &Map<String, Value>, wanted: &str| match schema.get("type") {
        Some(Value::String(name)) => name == wanted,
        Some(Value::Array(names)) => names.iter().any(|name| name == wanted),
        _ => false,
    };
    is(schema, "string")
        || is(schema, "array")
            && schema
                .get("items")
                .and_then(Value::as_object)
                .is_some_and(|items| is(items, "string"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn read(schema: Value, data: Value) -> Vec<(String, String)> {
        links("study/a1", &json!({ "properties": schema }), &data)
            .into_iter()
            .map(|l| (l.field, l.to))
            .collect()
    }

    fn pairs(expected: &[(&str, &str)]) -> Vec<(String, String)> {
        expected
            .iter()
            .map(|(field, to)| ((*field).to_string(), (*to).to_string()))
            .collect()
    }

    #[test]
    fn a_stored_value_becomes_the_reference_its_field_declares() {
        let long = "x".repeat(58);
        for (declared, stored, to) in [
            ("study/courses", "c1", Some("study/c1")),
            ("study/courses", "study/c1", Some("study/c1")),
            ("study/courses", "people/p1", None),
            ("study/courses", "aquamarine/task-t1", None),
            ("task", "t1", Some("aquamarine/task-t1")),
            ("task", "aquamarine/task-t1", Some("aquamarine/task-t1")),
            ("task", "aquamarine/note-n1", None),
            ("task", "people/p1", None),
            (
                "project",
                "aquamarine/project-x",
                Some("aquamarine/project-x"),
            ),
            ("any", "people/p1", Some("people/p1")),
            ("any", "aquamarine/event-e1", Some("aquamarine/event-e1")),
            ("any", "aquamarine/person-p1", None),
            ("any", "p1", None),
            // From an install that a later version's check would refuse.
            ("person", "people/p1", None),
            ("note", "", None),
            ("note", "two words", None),
            ("note", &long, None),
            (
                "note",
                &long[1..],
                Some(&format!("aquamarine/note-{}", &long[1..])),
            ),
            // `project-` leaves room for 56, as a reference's id is 64.
            ("project", &long[1..], None),
            (
                "project",
                &long[2..],
                Some(&format!("aquamarine/project-{}", &long[2..])),
            ),
            ("study/courses", &long, Some(&format!("study/{long}"))),
            ("study/courses", "study/c1/x", None),
            ("study/courses", "attachment:c1", None),
        ] {
            assert_eq!(
                read(
                    json!({ "f": { "type": "string", "x-ref": declared } }),
                    json!({ "f": stored })
                ),
                pairs(&to.map(|to| ("f", to)).into_iter().collect::<Vec<_>>()),
                "{declared} {stored}"
            );
        }
    }

    #[test]
    fn links_are_read_from_lists_and_nested_records() {
        let person = json!({ "type": "string", "x-ref": "people/people" });
        let schema = json!({
            "title": { "type": "string" },
            "story": { "type": "string", "x-input": "note" },
            "client": { "type": "array", "x-input": "records", "items": { "type": "string" } },
            "person_ids": { "type": "array", "x-ref": "people/people", "items": { "type": "string" } },
            "with": { "type": "array", "items": person },
            "relationships": { "type": "array", "items": {
                "type": "object", "properties": { "person_id": person, "kind": { "type": "string" } } } },
            "gone": person,
        });
        let data = json!({
            "title": "people/p9", "story": "n1", "client": ["people/p1", 4],
            "person_ids": ["p1", "p2", "p1"], "with": ["p3"], "undeclared": "p4", "gone": null,
            "relationships": [{ "person_id": "p1", "kind": "sister" }, { "person_id": "p2" }, "p5"],
        });
        let mut got = read(schema, data);
        got.sort();
        assert_eq!(
            got,
            pairs(&[
                ("client", "people/p1"),
                ("person_ids", "people/p1"),
                ("person_ids", "people/p2"),
                ("relationships.person_id", "people/p1"),
                ("relationships.person_id", "people/p2"),
                ("story", "aquamarine/note-n1"),
                ("with", "people/p3"),
            ])
        );
    }

    #[test]
    fn a_link_needs_a_target_that_exists_in_the_declared_collection() {
        let schema = json!({ "properties": {
            "self": { "type": "string", "x-ref": "study/assessments" },
            "course_id": { "type": "array", "x-ref": "study/courses", "items": { "type": "string" } },
            "task_id": { "type": "string", "x-ref": "task" },
            "refs": { "type": "array", "x-ref": "any", "items": { "type": "string" } },
        } });
        let data = json!({
            "self": "a1", "course_id": ["c1", "deleted", "s1"], "task_id": "t1",
            "refs": ["people/p1", "people/deleted"],
        });
        let targets = [
            ("study/a1", Some("assessments")),
            ("study/c1", Some("courses")),
            ("study/s1", Some("syllabi")),
            ("aquamarine/task-t1", None),
            ("people/p1", Some("people")),
        ]
        .into_iter()
        .map(|(to, collection)| (to.to_string(), collection.map(str::to_string)))
        .collect();
        let mut got: Vec<String> = found(links("study/a1", &schema, &data), &targets)
            .into_iter()
            .map(|l| l.to)
            .collect();
        got.sort();
        assert_eq!(got, ["aquamarine/task-t1", "people/p1", "study/c1"]);
    }

    #[test]
    fn a_schema_may_link_only_what_one_of_its_fields_declares() {
        let field = |declared: &str| json!({ "type": "string", "x-ref": declared });
        let nested = json!({ "type": "array", "items": {
            "type": "object", "properties": { "person_id": field("people/people") } } });
        let person = ("people/p1", Some("people"));
        let note = ("aquamarine/note-n1", None);
        for (property, (to, collection), expected) in [
            (field("people/people"), person, true),
            (field("people/people"), ("people/g1", Some("gifts")), false),
            (field("people/people"), note, false),
            (field("note"), note, true),
            (field("note"), ("aquamarine/task-t1", None), false),
            (field("note"), person, false),
            (field("any"), person, true),
            (field("any"), note, true),
            (nested, person, true),
            (
                json!({ "type": "array", "x-input": "records", "items": { "type": "string" } }),
                person,
                true,
            ),
            (json!({ "type": "string" }), person, false),
        ] {
            let schema = json!({ "properties": { "title": { "type": "string" }, "f": property } });
            assert_eq!(may_link(&schema, to, collection), expected, "{schema} {to}");
        }
    }

    #[test]
    fn the_records_of_bundled_extensions_link_what_they_name() {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../community");
        let records = [
            (
                "entities/entities",
                json!({ "name": "Cafe", "part_of": "entities/e2", "people": ["people/p1"] }),
                vec![("part_of", "entities/e2"), ("people", "people/p1")],
            ),
            (
                "flashcards/cards",
                json!({ "front": "Tide", "back": "Marea", "note_id": "n1" }),
                vec![("note_id", "aquamarine/note-n1")],
            ),
            (
                "goals/goals",
                json!({ "title": "Swim", "project": "aquamarine/project-pr1" }),
                vec![("project", "aquamarine/project-pr1")],
            ),
            (
                "goals/reviews",
                json!({ "page_id": "n1" }),
                vec![("page_id", "aquamarine/note-n1")],
            ),
            (
                "people/people",
                json!({ "name": "Lee", "introduced_by": "p2",
                    "relationships": [{ "person_id": "p3", "kind": "sister" }] }),
                vec![
                    ("introduced_by", "people/p2"),
                    ("relationships.person_id", "people/p3"),
                ],
            ),
            (
                "people/gifts",
                json!({ "title": "Mug", "person_id": "p1", "person_ids": ["p1", "p2"] }),
                vec![
                    ("person_id", "people/p1"),
                    ("person_ids", "people/p1"),
                    ("person_ids", "people/p2"),
                ],
            ),
            (
                "people/debts",
                json!({ "amount": 20, "person_id": "p1", "with_ids": ["p2"] }),
                vec![("person_id", "people/p1"), ("with_ids", "people/p2")],
            ),
            (
                "people/interactions",
                json!({ "kind": "meal", "person_ids": ["p1"], "event_id": "ev1", "refs": ["recipes/r1"] }),
                vec![
                    ("event_id", "aquamarine/event-ev1"),
                    ("person_ids", "people/p1"),
                    ("refs", "recipes/r1"),
                ],
            ),
            (
                "personal/pages",
                json!({ "refs": ["people/p1"], "sources": ["aquamarine/note-n1"] }),
                vec![("refs", "people/p1"), ("sources", "aquamarine/note-n1")],
            ),
            (
                "personal/relationships",
                json!({ "ref": "people/p1", "sources": ["aquamarine/note-n1"] }),
                vec![("ref", "people/p1"), ("sources", "aquamarine/note-n1")],
            ),
            (
                "recipes/recipes",
                json!({ "name": "Soup", "credits": ["people/p1"] }),
                vec![("credits", "people/p1")],
            ),
            (
                "saved/items",
                json!({ "title": "Tides", "note": "aquamarine/note-n1" }),
                vec![("note", "aquamarine/note-n1")],
            ),
            (
                "studio/commissions",
                json!({ "client": ["entities/e1"], "references": ["aquamarine/note-n1"] }),
                vec![
                    ("client", "entities/e1"),
                    ("references", "aquamarine/note-n1"),
                ],
            ),
            (
                "studio/boards",
                json!({ "note_id": "n1" }),
                vec![("note_id", "aquamarine/note-n1")],
            ),
            (
                "studio/characters",
                json!({ "name": "Wren", "story": "n1" }),
                vec![("story", "aquamarine/note-n1")],
            ),
            (
                "study/assessments",
                json!({ "course_id": "c1", "task_id": "t1", "event_id": "ev1", "session_ids": ["t2"] }),
                vec![
                    ("course_id", "study/c1"),
                    ("event_id", "aquamarine/event-ev1"),
                    ("session_ids", "aquamarine/task-t2"),
                    ("task_id", "aquamarine/task-t1"),
                ],
            ),
            (
                "study/syllabi",
                json!({ "course_id": "c1" }),
                vec![("course_id", "study/c1")],
            ),
            (
                "subscriptions/subscriptions",
                json!({ "name": "Radio", "shared_with": ["people/p1"], "reminder_task_id": "t1" }),
                vec![
                    ("reminder_task_id", "aquamarine/task-t1"),
                    ("shared_with", "people/p1"),
                ],
            ),
            (
                "trackers/months",
                json!({ "tracker_id": "tr1" }),
                vec![("tracker_id", "trackers/tr1")],
            ),
        ];
        let mut unread: HashSet<String> = records.iter().map(|r| r.0.to_string()).collect();
        for entry in std::fs::read_dir(folder).unwrap() {
            let Ok(text) = std::fs::read_to_string(entry.unwrap().path().join("manifest.json"))
            else {
                continue;
            };
            let manifest: Value = serde_json::from_str(&text).unwrap();
            let id = manifest["id"].as_str().unwrap();
            let Some(collections) = manifest["collections"].as_object() else {
                continue;
            };
            assert_eq!(problems(id, collections), Vec::<String>::new(), "{id}");
            for (name, collection) in collections {
                let place = format!("{id}/{name}");
                let Some((_, record, expected)) = records.iter().find(|r| r.0 == place) else {
                    let declares = collection.to_string().contains("\"x-ref\"");
                    assert!(!declares, "add a record of {place} with its links");
                    continue;
                };
                let mut got: Vec<_> = links(&format!("{id}/self"), &collection["schema"], record)
                    .into_iter()
                    .map(|l| (l.field, l.to))
                    .collect();
                got.sort();
                assert_eq!(got, pairs(expected), "{place}");
                unread.remove(&place);
            }
        }
        assert_eq!(unread, HashSet::new(), "collections that are gone");
    }

    #[test]
    fn a_declaration_the_reader_would_not_follow_is_a_problem() {
        let problem = |property: Value| {
            let collections = json!({
                "courses": { "schema": { "type": "object" } },
                "assessments": { "schema": { "type": "object", "properties": { "f": property } } },
            });
            problems("study", collections.as_object().unwrap())
        };
        let text = |declared: Value| json!({ "type": "string", "x-ref": declared });
        for fine in [
            text(json!("study/courses")),
            text(json!("people/not_installed")),
            text(json!("routine")),
            json!({ "type": ["array", "null"], "x-ref": "any", "items": { "type": "string" } }),
            json!({ "type": "object", "properties": { "x-ref": { "type": "string" } } }),
            json!({ "type": "array", "x-ref": "task", "items": text(json!("task")) }),
            json!({ "type": "array", "x-input": "records", "items": text(json!("people/people")) }),
        ] {
            assert_eq!(problem(fine.clone()), Vec::<String>::new(), "{fine}");
        }
        let kinds = "must be note, task, event, project, routine, any or <extension>/<collection>";
        let unread = "must be under properties or items";
        for (wrong, why) in [
            (
                text(json!("study/tutors")),
                "names tutors, a collection the extension does not declare",
            ),
            (text(json!("person")), kinds),
            (text(json!(["note"])), kinds),
            (text(json!("aquamarine/notes")), kinds),
            (
                json!({ "type": "integer", "x-ref": "task" }),
                "must be on text or a list of text",
            ),
            (
                json!({ "type": "string", "x-ref": "task", "x-input": "note" }),
                "must be note, as its x-input is",
            ),
            (
                json!({ "anyOf": [text(json!("task")), { "type": "null" }] }),
                unread,
            ),
            (
                json!({ "additionalProperties": text(json!("task")) }),
                unread,
            ),
            (
                json!({ "type": "array", "x-ref": "task", "items": text(json!("note")) }),
                "names note, but its list names task",
            ),
        ] {
            assert_eq!(
                problem(wrong.clone()),
                [format!("collection assessments's x-ref on f {why}")],
                "{wrong}"
            );
        }
        let note = json!({ "type": "string", "x-input": "note" });
        let records =
            json!({ "type": "array", "x-input": "records", "items": { "type": "string" } });
        for (wrong, why) in [
            (json!({ "oneOf": [note] }), unread),
            (json!({ "additionalProperties": records }), unread),
            (
                json!({ "type": "array", "x-ref": "task", "items": note }),
                "names note, but its list names task",
            ),
        ] {
            assert_eq!(
                problem(wrong.clone()),
                [format!("collection assessments's x-input on f {why}")],
                "{wrong}"
            );
        }
    }
}
