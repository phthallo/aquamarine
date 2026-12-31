//! Collections that a member or an agent makes without an extension's code:
//! an install with the id `own-<8 hex>` whose declaration the server builds.
//! Its one collection is [`COLLECTION`]. A removed field keeps its values in
//! the records, where nothing shows them, until it is put back or gone.
use serde_json::{Map, Value, json};

use crate::untrusted;

/// What an own collection's id starts with. No new extension's id may.
pub const PREFIX: &str = "own-";
pub const COLLECTION: &str = "records";
/// The first field: a text that names the record.
pub const TITLE: &str = "title";

pub const MAX_FIELDS: usize = 30;
/// Every field a collection ever had, as no id is given out twice.
const MAX_IDS: usize = 500;
const MAX_NAME: usize = 40;
const MAX_FIELD_NAME: usize = 60;
const MAX_ICON: usize = 30;
const MAX_TEXT: usize = 2000;
const MAX_PERSON: usize = 120;
/// Leaves room for `_500` in the 31 characters that the app takes.
const MAX_SLUG: usize = 27;
/// Arguments that a record's tools take beside its fields, what a merge
/// reads, and a word that is a property of every JavaScript object.
const RESERVED: &[&str] = &[
    "id",
    "tags",
    "title",
    "name",
    "source",
    "about",
    "separate",
    "replaces_change",
    "other_names",
    "constructor",
];
const DATE: &str = r"^\d{4}-\d\d-\d\d$";

pub fn own(extension_id: &str) -> bool {
    extension_id
        .strip_prefix(PREFIX)
        .is_some_and(|id| id.len() == 8 && id.bytes().all(|b| b.is_ascii_hexdigit()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Text,
    Person,
    Date,
    Number,
    Checkbox,
}

impl Kind {
    pub const ALL: [Self; 5] = [
        Self::Text,
        Self::Person,
        Self::Date,
        Self::Number,
        Self::Checkbox,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Person => "person",
            Self::Date => "date",
            Self::Number => "number",
            Self::Checkbox => "checkbox",
        }
    }

    pub fn parse(text: &str) -> Result<Self, String> {
        Self::ALL
            .into_iter()
            .find(|kind| kind.as_str() == text)
            .ok_or_else(|| "A field's type is text, person, date, number or checkbox".into())
    }

    /// The type of a declared property.
    pub fn of(property: &Value) -> Self {
        match property["type"].as_str() {
            Some("number") => Self::Number,
            Some("boolean") => Self::Checkbox,
            _ if property.get("x-ref").is_some() => Self::Person,
            _ if property["format"] == "date" => Self::Date,
            _ => Self::Text,
        }
    }

    fn property(self, name: &str, due: bool) -> Value {
        let mut property = match self {
            Self::Text => json!({ "type": "string", "maxLength": MAX_TEXT }),
            Self::Person => {
                json!({ "type": "string", "maxLength": MAX_PERSON, "x-ref": "people/people" })
            }
            Self::Date => json!({ "type": "string", "format": "date", "pattern": DATE }),
            Self::Number => json!({ "type": "number" }),
            Self::Checkbox => json!({ "type": "boolean" }),
        };
        if due {
            property["x-due"] = json!(true);
        }
        property["title"] = json!(name);
        property
    }

    /// What is wrong with `value` in a field called `name`.
    fn problem(self, name: &str, value: &Value) -> Option<String> {
        let long = |max: usize| {
            value
                .as_str()
                .map_or(Some(format!("{name} must be text")), |text| {
                    (text.chars().count() > max)
                        .then(|| format!("{name} can have at most {max} characters"))
                })
        };
        match self {
            Self::Text => long(MAX_TEXT),
            Self::Person => long(MAX_PERSON),
            Self::Date => (!value.as_str().is_some_and(is_date))
                .then(|| format!("{name} must be a date like 2027-01-31")),
            Self::Number => (!value.is_number()).then(|| format!("{name} must be a number")),
            Self::Checkbox => {
                (!value.is_boolean()).then(|| format!("{name} must be true or false"))
            }
        }
    }
}

/// `YYYY-MM-DD`, a day that exists.
fn is_date(text: &str) -> bool {
    text.len() == 10
        && text.bytes().enumerate().all(|(at, b)| match at {
            4 | 7 => b == b'-',
            _ => b.is_ascii_digit(),
        })
        && chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d").is_ok()
}

/// `text` on one line, without what a reader would not see.
fn one_line(text: &str) -> String {
    let text = untrusted::clean(text);
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn named(text: &str, max: usize, what: &str) -> Result<String, String> {
    let name = one_line(text);
    if name.is_empty() {
        return Err(format!("{what} can't be blank"));
    }
    if name.chars().count() > max {
        return Err(format!("{what} can have at most {max} characters"));
    }
    Ok(name)
}

fn icon(text: &str) -> Result<String, String> {
    let known = (1..=MAX_ICON).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if known {
        Ok(text.into())
    } else {
        Err("Icon must be an icon's name, such as book".into())
    }
}

/// The part of a new field's id that comes from its name; empty when the
/// name has no letter from a to z.
fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('_') {
            out.push('_');
        }
    }
    let from = out.trim_start_matches(|c: char| !c.is_ascii_lowercase());
    let cut: String = from.chars().take(MAX_SLUG).collect();
    cut.trim_end_matches('_').to_string()
}

fn same_name(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// What an own collection declares, between reading its install and saving
/// it. Every message names the collection or the field in the member's words.
#[derive(Clone, Debug, PartialEq)]
pub struct Shape {
    pub name: String,
    pub singular: String,
    pub icon: String,
    properties: Map<String, Value>,
    /// jsonb keeps no order of keys.
    order: Vec<String>,
    /// By id: the `property`, `at` when it was removed and the field it came
    /// `after`. One that is gone for good has neither property nor time, and
    /// keeps its id.
    removed: Map<String, Value>,
}

impl Shape {
    pub fn new(name: &str, singular: &str) -> Result<Self, String> {
        Ok(Self {
            name: named(name, MAX_NAME, "The collection's name")?,
            singular: named(singular, MAX_NAME, "The name of one record")?,
            icon: "box".into(),
            properties: Map::new(),
            order: Vec::new(),
            removed: Map::new(),
        })
    }

    /// The shape an install with this name and declaration has.
    pub fn of(name: &str, declaration: &Value) -> Option<Self> {
        let declared = &declaration["collections"][COLLECTION];
        let text = |key: &str| Some(declared["listing"][key].as_str()?.to_string());
        Some(Self {
            name: name.to_string(),
            singular: text("singular")?,
            icon: text("icon")?,
            properties: declared["schema"]["properties"].as_object()?.clone(),
            order: declared["order"]
                .as_array()?
                .iter()
                .filter_map(|id| id.as_str().map(str::to_string))
                .collect(),
            removed: declared["removed"].as_object().cloned().unwrap_or_default(),
        })
    }

    pub fn declaration(&self) -> Value {
        let subtitle = self
            .order
            .iter()
            .skip(1)
            .find(|id| matches!(Kind::of(&self.properties[*id]), Kind::Person | Kind::Text));
        let mut listing = json!({
            "name": self.name, "singular": self.singular, "icon": self.icon,
            "view": "list", "title": TITLE, "new": "new",
        });
        if let Some(subtitle) = subtitle {
            listing["subtitle"] = json!(subtitle);
        }
        let (many, one) = (&self.name, &self.singular);
        let tool = |action: &str, description: String| {
            json!({
                "name": action, "action": action, "collection": COLLECTION,
                "description": description,
            })
        };
        json!({
            "collections": { COLLECTION: {
                "schema": {
                    "type": "object",
                    "required": [TITLE],
                    "properties": self.properties,
                },
                "listing": listing,
                "order": self.order,
                "removed": self.removed,
            } },
            "tools": [
                tool("list", format!("List or search the records of the collection \"{many}\". Each is a \"{one}\".")),
                tool("create", format!("Add a \"{one}\" to the collection \"{many}\". Leave out what you don't know. Dates are YYYY-MM-DD; a person is people/<id> or a name.")),
                tool("update", format!("Change fields of a \"{one}\" in the collection \"{many}\"; the others stay.")),
                tool("delete", format!("Delete a \"{one}\" from the collection \"{many}\".")),
            ],
            "workflows": [],
            "scopes": [],
            "references": [{
                "prefix": "@", "collection": COLLECTION, "title": TITLE, "view": "list",
            }],
        })
    }

    pub fn order(&self) -> &[String] {
        &self.order
    }

    pub fn removed(&self) -> &Map<String, Value> {
        &self.removed
    }

    pub fn rename(&mut self, name: &str) -> Result<(), String> {
        self.name = named(name, MAX_NAME, "The collection's name")?;
        Ok(())
    }

    pub fn call_one(&mut self, singular: &str) -> Result<(), String> {
        self.singular = named(singular, MAX_NAME, "The name of one record")?;
        Ok(())
    }

    pub fn draw(&mut self, name: &str) -> Result<(), String> {
        self.icon = icon(name)?;
        Ok(())
    }

    pub fn field_name<'a>(&'a self, id: &'a str) -> &'a str {
        let property = self
            .properties
            .get(id)
            .or_else(|| self.removed.get(id).map(|gone| &gone["property"]));
        property
            .and_then(|property| property["title"].as_str())
            .unwrap_or(id)
    }

    /// The field called `name`, whatever the case of its letters.
    fn called(&self, name: &str) -> Option<&String> {
        self.order
            .iter()
            .find(|id| same_name(self.field_name(id), name))
    }

    fn free(&self, name: &str, but: Option<&str>) -> Result<(), String> {
        match self.called(name) {
            Some(id) if Some(id.as_str()) != but => {
                Err(format!("{} already has {}", self.name, self.field_name(id)))
            }
            _ => Ok(()),
        }
    }

    fn has_room(&self) -> Result<(), String> {
        if self.order.len() >= MAX_FIELDS {
            return Err(format!("{} has {MAX_FIELDS} fields already", self.name));
        }
        Ok(())
    }

    /// That `id` is a field now.
    fn declared(&self, id: &str) -> Result<(), String> {
        if self.properties.contains_key(id) {
            return Ok(());
        }
        Err(if self.removed.contains_key(id) {
            format!("{} was removed from {}", self.field_name(id), self.name)
        } else {
            self.unknown(id)
        })
    }

    fn unknown(&self, id: &str) -> String {
        let id: String = one_line(id).chars().take(MAX_FIELD_NAME).collect();
        format!("{} has no field \"{id}\"", self.name)
    }

    fn new_id(&self, name: &str) -> Result<String, String> {
        if self.order.len() + self.removed.len() >= MAX_IDS {
            return Err(format!(
                "{} has had {MAX_IDS} fields, so it takes no more",
                self.name
            ));
        }
        let free = |id: &String| {
            !RESERVED.contains(&id.as_str())
                && !self.properties.contains_key(id)
                && !self.removed.contains_key(id)
        };
        let slug = slug(name);
        let numbered = |word: &str, from: usize| {
            (from..)
                .map(|n| format!("{word}_{n}"))
                .find(|id| free(id))
                .unwrap_or_default()
        };
        Ok(if slug.is_empty() {
            numbered("field", 1)
        } else if free(&slug) {
            slug
        } else {
            numbered(&slug, 2)
        })
    }

    /// Adds a field at the end, the first of them as the title. One with the
    /// name and type of a field that is there, as when two devices add it at
    /// once, is that field.
    pub fn add(&mut self, name: &str, kind: Kind, due: bool) -> Result<(), String> {
        let name = named(name, MAX_FIELD_NAME, "A field's name")?;
        if due && kind != Kind::Date {
            return Err(format!("{name} must be a date to be due"));
        }
        if self.order.is_empty() {
            if kind != Kind::Text {
                return Err(format!("{name} names a record, so it must be text"));
            }
            let mut property = kind.property(&name, false);
            property["minLength"] = json!(1);
            self.properties.insert(TITLE.into(), property);
            self.order.push(TITLE.into());
            return Ok(());
        }
        if self
            .called(&name)
            .is_some_and(|id| Kind::of(&self.properties[id]) == kind)
        {
            return Ok(());
        }
        self.free(&name, None)?;
        self.has_room()?;
        let id = self.new_id(&name)?;
        self.properties
            .insert(id.clone(), kind.property(&name, due));
        self.order.push(id);
        Ok(())
    }

    pub fn rename_field(&mut self, id: &str, name: &str) -> Result<(), String> {
        self.declared(id)?;
        let name = named(name, MAX_FIELD_NAME, "A field's name")?;
        self.free(&name, Some(id))?;
        self.properties[id]["title"] = json!(name);
        Ok(())
    }

    pub fn set_due(&mut self, id: &str, due: bool) -> Result<(), String> {
        self.declared(id)?;
        let property = &self.properties[id];
        if due && Kind::of(property) != Kind::Date {
            return Err(format!("{} must be a date to be due", self.field_name(id)));
        }
        let name = self.field_name(id).to_string();
        if Kind::of(property) == Kind::Date {
            self.properties[id] = Kind::Date.property(&name, due);
        }
        Ok(())
    }

    pub fn kind(&self, id: &str) -> Result<Kind, String> {
        self.declared(id)?;
        Ok(Kind::of(&self.properties[id]))
    }

    /// Puts the field after another, or right after the title.
    pub fn place(&mut self, id: &str, after: Option<&str>) -> Result<(), String> {
        self.declared(id)?;
        let after = after.unwrap_or(TITLE);
        self.declared(after)?;
        if id == after {
            return Ok(());
        }
        self.stays_first(id)?;
        self.order.retain(|other| other != id);
        self.insert(id, after);
        Ok(())
    }

    fn stays_first(&self, id: &str) -> Result<(), String> {
        if id == TITLE {
            return Err(format!(
                "{} names a record, so it stays the first field",
                self.field_name(TITLE)
            ));
        }
        Ok(())
    }

    /// Puts `id` after `after`, or at the end where that is no field now.
    fn insert(&mut self, id: &str, after: &str) {
        let at = self
            .order
            .iter()
            .position(|other| other == after)
            .map_or(self.order.len(), |at| at + 1);
        self.order.insert(at, id.into());
    }

    /// Takes the field out at the time `at`. Its values stay in the records.
    /// One that was removed already stays as it is.
    pub fn remove(&mut self, id: &str, at: &str) -> Result<(), String> {
        if self.removed.contains_key(id) {
            return Ok(());
        }
        self.declared(id)?;
        self.stays_first(id)?;
        let place = self.order.iter().position(|other| other == id);
        let after = place
            .and_then(|place| place.checked_sub(1))
            .map_or(TITLE, |before| &self.order[before])
            .to_string();
        self.order.retain(|other| other != id);
        if let Some(property) = self.properties.remove(id) {
            self.removed.insert(
                id.into(),
                json!({ "property": property, "at": at, "after": after }),
            );
        }
        Ok(())
    }

    /// Puts a removed field back in its place, with the values the records
    /// have kept. One that is there stays as it is.
    pub fn restore(&mut self, id: &str) -> Result<(), String> {
        if self.properties.contains_key(id) {
            return Ok(());
        }
        let gone = self.restorable(id)?;
        let name = self.field_name(id).to_string();
        self.free(&name, None)?;
        self.has_room()?;
        self.properties.insert(id.into(), gone["property"].clone());
        self.removed.remove(id);
        let after = self.place_of(&gone);
        self.insert(id, &after);
        Ok(())
    }

    fn restorable(&self, id: &str) -> Result<Value, String> {
        match self.removed.get(id) {
            None => Err(self.unknown(id)),
            Some(gone) if gone.get("property").is_none() => Err(format!(
                "This field of {} was removed more than 30 days ago, so it is gone",
                self.name
            )),
            Some(gone) => Ok(gone.clone()),
        }
    }

    /// The field that a removed one comes after now: the one before it then,
    /// or where that one is removed too, the one before that.
    fn place_of(&self, gone: &Value) -> String {
        let mut after = gone["after"].as_str().unwrap_or(TITLE);
        for _ in 0..self.removed.len() {
            match self.removed.get(after) {
                Some(before) => after = before["after"].as_str().unwrap_or(TITLE),
                None => break,
            }
        }
        after.to_string()
    }

    /// The removed fields whose time `at` is before `before`, or all of them.
    pub fn removed_before(&self, before: Option<&str>) -> Vec<String> {
        self.removed
            .iter()
            .filter(|(_, gone)| gone.get("property").is_some())
            .filter(|(_, gone)| {
                before.is_none_or(|before| gone["at"].as_str().is_none_or(|at| at < before))
            })
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// Forgets removed fields for good, but for their ids.
    pub fn forget(&mut self, ids: &[String]) {
        for id in ids {
            if let Some(Value::Object(gone)) = self.removed.get_mut(id) {
                gone.retain(|key, _| key == "after");
            }
        }
    }

    /// Whether `id` is a field, or a removed one that can come back.
    pub fn knows(&self, id: &str) -> bool {
        self.properties.contains_key(id)
            || self
                .removed
                .get(id)
                .is_some_and(|gone| gone.get("property").is_some())
    }

    /// A list of values in the order of the fields, as a record's data. A
    /// null or an empty text is left out.
    pub fn row(&self, values: &[Value]) -> Result<Map<String, Value>, String> {
        if values.len() > self.order.len() {
            return Err(format!(
                "A record has {} values, and {} has {} fields",
                values.len(),
                self.name,
                self.order.len()
            ));
        }
        Ok(self
            .order
            .iter()
            .zip(values)
            .filter(|(_, value)| !value.is_null() && *value != "")
            .map(|(id, value)| (id.clone(), value.clone()))
            .collect())
    }

    /// What a write of `sent`, the whole data as its writer knows it, leaves
    /// in the record that holds `stored`. What is stored of removed fields
    /// stays, and a writer that doesn't know of the removal yet still
    /// changes it.
    pub fn settle(
        &self,
        stored: &Map<String, Value>,
        sent: Map<String, Value>,
    ) -> Result<Map<String, Value>, Vec<String>> {
        let kept = |id: &str| self.removed.get(id).and_then(|gone| gone.get("property"));
        let mut hidden: Map<String, Value> = stored
            .iter()
            .filter(|(id, _)| kept(id).is_some())
            .map(|(id, value)| (id.clone(), value.clone()))
            .collect();
        let mut out = Map::new();
        let mut wrong = Vec::new();
        for (id, value) in sent {
            let live = self.properties.get(&id);
            let Some(property) = live.or_else(|| kept(&id)) else {
                if !value.is_null() {
                    wrong.push(self.unknown(&id));
                }
                continue;
            };
            let into = if live.is_some() {
                &mut out
            } else {
                &mut hidden
            };
            if value.is_null() {
                into.remove(&id);
                continue;
            }
            wrong.extend(Kind::of(property).problem(self.field_name(&id), &value));
            into.insert(id, value);
        }
        let title = out.get(TITLE).and_then(Value::as_str).unwrap_or_default();
        if one_line(title).is_empty() {
            wrong.push(format!("{} can't be blank", self.field_name(TITLE)));
        }
        if !wrong.is_empty() {
            return Err(wrong);
        }
        out.extend(hidden);
        Ok(out)
    }
}
