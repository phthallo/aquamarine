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

/// A time as a declaration keeps it. Texts of this form sort by time.
pub fn stamp(at: chrono::NaiveDateTime) -> String {
    at.format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string()
}

/// What a person is called, by the reference a field holds.
pub type Names<'a> = &'a dyn Fn(&str) -> Option<String>;

/// `value` of a field of type `from` as one of type `to`; `None` where it
/// can't be told without a guess.
pub fn convert(value: &Value, from: Kind, to: Kind, names: Names) -> Option<Value> {
    if from == to {
        return Some(value.clone());
    }
    if to == Kind::Text {
        return Some(json!(match value {
            Value::Bool(yes) => (if *yes { "Yes" } else { "No" }).to_string(),
            Value::Number(number) => decimal(number.as_f64()?)?,
            Value::String(text) if from == Kind::Person && text.starts_with(PERSON) => {
                names(text)?
            }
            other => other.as_str()?.to_string(),
        }));
    }
    let text = value.as_str().filter(|_| from == Kind::Text)?.trim();
    match to {
        Kind::Person => (!text.is_empty() && to.problem("", &json!(text)).is_none())
            .then(|| json!(one_line(text))),
        Kind::Date => is_date(text).then(|| json!(text)),
        Kind::Number => number(text),
        Kind::Checkbox => match text.to_lowercase().as_str() {
            "yes" | "true" | "1" => Some(json!(true)),
            "no" | "false" | "0" => Some(json!(false)),
            _ => None,
        },
        Kind::Text => None,
    }
}

const PERSON: &str = "people/";
/// Every whole number up to here is exact.
const EXACT: f64 = 9_007_199_254_740_992.0;

fn decimal(number: f64) -> Option<String> {
    number.is_finite().then(|| number.to_string())
}

/// A plain decimal such as -12.50. Not 007, which would lose its zeros, nor
/// one with more digits than a number keeps.
fn number(text: &str) -> Option<Value> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    let (whole, part) = digits.split_once('.').unwrap_or((digits, "0"));
    let plain = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    if !plain(whole) || !plain(part) || (whole.len() > 1 && whole.starts_with('0')) {
        return None;
    }
    if whole.len() + part.trim_end_matches('0').len() > 15 {
        return None;
    }
    let number: f64 = text.parse().ok().filter(|n: &f64| n.abs() < EXACT)?;
    if number.fract() == 0.0 {
        return Some(json!(number as i64));
    }
    Some(json!(number))
}

/// Whether a field that holds this is as good as empty.
fn nothing(value: &Value) -> bool {
    matches!(value, Value::Null | Value::Bool(false)) || *value == ""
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

/// What a change of the fields does to the values in each record.
#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    /// The field goes. Its values stay, unseen.
    Hide { field: String },
    /// The values of `from` go into the new field `to`, those that fit.
    Convert {
        from: (String, Kind),
        to: (String, Kind),
    },
    /// A field is back in the place of the one its values went into. `path` is
    /// the fields they went through, and `at` when each of them but the last
    /// changed into the next. Of a value that was edited on the way the newest
    /// comes back, if it fits.
    Return {
        path: Vec<(String, Kind)>,
        at: Vec<String>,
    },
}

impl Step {
    /// Whether it writes to records, which the server can't do to encrypted
    /// ones.
    pub fn writes(&self) -> bool {
        !matches!(self, Self::Hide { .. })
    }

    /// The field that the values go into; `None` where none move.
    pub fn into(&self) -> Option<&str> {
        match self {
            Self::Hide { .. } => None,
            Self::Convert { to, .. } => Some(&to.0),
            Self::Return { path, .. } => path.first().map(|field| field.0.as_str()),
        }
    }

    /// Changes `data`, a record's, last saved at `saved`, and answers whether
    /// a value that was seen there no longer is. `renamed` says whether the
    /// person of a reference may have had another name at a time.
    pub fn run(
        &self,
        data: &mut Map<String, Value>,
        saved: &str,
        names: Names,
        renamed: &dyn Fn(&str, &str) -> bool,
    ) -> bool {
        match self {
            Self::Hide { field } => data.get(field).is_some_and(|value| !nothing(value)),
            Self::Convert { from, to } => {
                let Some(value) = data.get(&from.0) else {
                    return false;
                };
                match convert(value, from.1, to.1, names) {
                    Some(value) => {
                        data.insert(to.0.clone(), value);
                        false
                    }
                    None => !nothing(value),
                }
            }
            Self::Return { path, at } => {
                let (Some(old), Some(new)) = (path.first(), path.last()) else {
                    return false;
                };
                let seen = data.get(&new.0).is_some_and(|value| !nothing(value));
                let edited = |step: &usize| {
                    let (from, to) = (&path[*step], &path[step + 1]);
                    let was = data
                        .get(&from.0)
                        .and_then(|value| convert(value, from.1, to.1, names));
                    saved > at[*step].as_str() && data.get(&to.0) != was.as_ref()
                };
                if let Some(step) = (0..at.len()).rev().find(edited) {
                    // Another name of the person is no edit. As the two can't be
                    // told apart, the reference stays: nothing else has it.
                    let person = data.get(&old.0).and_then(Value::as_str);
                    if step == 0
                        && person.is_some_and(|text| {
                            text.starts_with(PERSON) && renamed(text, &at[step])
                        })
                    {
                        return seen;
                    }
                    let (id, kind) = &path[step + 1];
                    let newest = data.get(id);
                    match newest.and_then(|value| convert(value, *kind, old.1, names)) {
                        Some(value) => data.insert(old.0.clone(), value),
                        None => data.remove(&old.0),
                    };
                }
                seen && !data.contains_key(&old.0)
            }
        }
    }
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
    /// By id: the `property`, `at` when it was removed, the field it came
    /// `after`, and for one whose type changed the field it went `into`. One
    /// that is gone for good has neither property nor time.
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
    pub fn remove(&mut self, id: &str, at: &str) -> Result<Option<Step>, String> {
        if self.removed.contains_key(id) {
            return Ok(None);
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
        Ok(Some(Step::Hide { field: id.into() }))
    }

    /// Gives the field another type: a new field takes its name and place,
    /// and the old one goes, so that a record which nobody converted, or a
    /// view that still names the old id, isn't read as the wrong type.
    pub fn retype(
        &mut self,
        id: &str,
        to: Kind,
        at: &str,
    ) -> Result<Option<(String, Step)>, String> {
        let from = self.kind(id)?;
        if from == to {
            return Ok(None);
        }
        if id == TITLE {
            return Err(format!(
                "{} names a record, so it must be text",
                self.field_name(TITLE)
            ));
        }
        let name = self.field_name(id).to_string();
        let new = self.new_id(&name)?;
        self.properties
            .insert(new.clone(), to.property(&name, false));
        self.insert(&new, id);
        self.remove(id, at)?;
        self.removed[id]["into"] = json!(new);
        let step = Step::Convert {
            from: (id.into(), from),
            to: (new.clone(), to),
        };
        Ok(Some((new, step)))
    }

    /// The field that `id` is now, through every change of its type.
    pub fn now<'a>(&'a self, id: &'a str) -> &'a str {
        let mut id = id;
        for _ in 0..self.removed.len() {
            match self.removed.get(id).and_then(|gone| gone["into"].as_str()) {
                Some(into) => id = into,
                None => break,
            }
        }
        id
    }

    /// The fields from the removed `id` to the one it is now, where that is a
    /// field and each on the way still has its type.
    fn path(&self, id: &str) -> Option<Vec<(String, Kind)>> {
        let mut path = Vec::new();
        let mut at = id;
        for _ in 0..=self.removed.len() {
            if let Some(property) = self.properties.get(at) {
                path.push((at.to_string(), Kind::of(property)));
                return (path.len() > 1).then_some(path);
            }
            let gone = self.removed.get(at)?;
            path.push((at.to_string(), Kind::of(gone.get("property")?)));
            at = gone["into"].as_str()?;
        }
        None
    }

    /// Puts a removed field back in its place, with the values the records
    /// have kept. One that is there stays as it is. A field whose type changed
    /// takes the name and place of the field its values are in now.
    pub fn restore(&mut self, id: &str, at: &str) -> Result<Option<Step>, String> {
        if self.properties.contains_key(id) {
            return Ok(None);
        }
        let gone = self.restorable(id)?;
        if let Some(path) = self.path(id) {
            let new = self.now(id).to_string();
            let name = self.field_name(&new).to_string();
            let due = gone["property"]["x-due"] == true;
            let kind = Kind::of(&gone["property"]);
            let changed = path.iter().take(path.len() - 1);
            let at_each = changed
                .map(|(id, _)| self.removed[id]["at"].as_str().unwrap_or_default().into())
                .collect();
            self.removed.remove(id);
            self.properties.insert(id.into(), kind.property(&name, due));
            self.insert(id, &new);
            self.remove(&new, at)?;
            self.removed[&new]["into"] = json!(id);
            return Ok(Some(Step::Return { path, at: at_each }));
        }
        let name = self.field_name(id).to_string();
        self.free(&name, None)?;
        self.has_room()?;
        self.properties.insert(id.into(), gone["property"].clone());
        self.removed.remove(id);
        let after = self.place_of(&gone);
        self.insert(id, &after);
        Ok(None)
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
    /// also with another type since, or where that one is removed too, the one
    /// before that.
    fn place_of(&self, gone: &Value) -> String {
        let mut after = gone["after"].as_str().unwrap_or(TITLE);
        for _ in 0..self.removed.len() {
            match self.removed.get(after) {
                Some(before) => {
                    let next = before["into"].as_str().or(before["after"].as_str());
                    after = next.unwrap_or(TITLE);
                }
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

    /// Forgets removed fields for good, but for their ids and what they went
    /// into, by which a view finds the field it names.
    pub fn forget(&mut self, ids: &[String]) {
        for id in ids {
            if let Some(Value::Object(gone)) = self.removed.get_mut(id) {
                gone.retain(|key, _| matches!(key.as_str(), "after" | "into"));
            }
        }
    }

    /// Whether [`Shape::settle`] may ask for a person's name.
    pub fn converts_people(&self) -> bool {
        self.removed
            .values()
            .any(|gone| gone.get("into").is_some() && Kind::of(&gone["property"]) == Kind::Person)
    }

    /// Adds the value of each field under the ids it had before its type
    /// changed, for what names a field by an earlier one.
    pub fn under_old_ids(&self, data: &mut Map<String, Value>) {
        for id in self.removed.keys() {
            if let Some(value) = data.get(self.now(id)).cloned() {
                data.insert(id.clone(), value);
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
    /// changes it: where the field's type changed, the ones it became too,
    /// as if the write had come before that change.
    pub fn settle(
        &self,
        stored: &Map<String, Value>,
        sent: Map<String, Value>,
        names: Names,
    ) -> Result<Map<String, Value>, Vec<String>> {
        let kept = |id: &str| self.removed.get(id).and_then(|gone| gone.get("property"));
        let mut hidden: Map<String, Value> = stored
            .iter()
            .filter(|(id, _)| kept(id).is_some())
            .map(|(id, value)| (id.clone(), value.clone()))
            .collect();
        let mut out = Map::new();
        let mut wrong = Vec::new();
        let (live, late): (Vec<_>, Vec<_>) = sent
            .into_iter()
            .partition(|(id, _)| self.properties.contains_key(id));
        for (id, value) in live.into_iter().chain(late) {
            let live = self.properties.get(&id);
            let Some(property) = live.or_else(|| kept(&id)) else {
                if !value.is_null() {
                    wrong.push(self.unknown(&id));
                }
                continue;
            };
            let mut now = Some(value.clone());
            for step in self.path(&id).unwrap_or_default().windows(2) {
                let ((_, from), (to, kind)) = (&step[0], &step[1]);
                now = now.and_then(|value| convert(&value, *from, *kind, names));
                let into = if self.properties.contains_key(to) {
                    &mut out
                } else {
                    &mut hidden
                };
                match &now {
                    Some(value) => into.insert(to.clone(), value.clone()),
                    None => into.remove(to),
                };
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn lee(reference: &str) -> Option<String> {
        (reference == "people/1").then(|| "Lee".into())
    }

    fn same(_: &str, _: &str) -> bool {
        false
    }

    #[test]
    fn each_type_becomes_another_only_without_a_guess() {
        use Kind::{Checkbox, Date, Number, Person, Text};
        let null = Value::Null;
        for (from, value, [text, person, date, number, checkbox]) in [
            (
                Text,
                json!("Lee"),
                [
                    json!("Lee"),
                    json!("Lee"),
                    null.clone(),
                    null.clone(),
                    null.clone(),
                ],
            ),
            (
                Text,
                json!(" 2027-01-31 "),
                [
                    json!(" 2027-01-31 "),
                    json!("2027-01-31"),
                    json!("2027-01-31"),
                    null.clone(),
                    null.clone(),
                ],
            ),
            (
                Text,
                json!("1"),
                [json!("1"), json!("1"), null.clone(), json!(1), json!(true)],
            ),
            (
                Text,
                json!("-12.50"),
                [
                    json!("-12.50"),
                    json!("-12.50"),
                    null.clone(),
                    json!(-12.5),
                    null.clone(),
                ],
            ),
            (
                Text,
                json!("NO"),
                [
                    json!("NO"),
                    json!("NO"),
                    null.clone(),
                    null.clone(),
                    json!(false),
                ],
            ),
            (
                Text,
                json!("2027-02-30"),
                [
                    json!("2027-02-30"),
                    json!("2027-02-30"),
                    null.clone(),
                    null.clone(),
                    null.clone(),
                ],
            ),
            (
                Person,
                json!("people/1"),
                [
                    json!("Lee"),
                    json!("people/1"),
                    null.clone(),
                    null.clone(),
                    null.clone(),
                ],
            ),
            (
                Person,
                json!("people/2"),
                [
                    null.clone(),
                    json!("people/2"),
                    null.clone(),
                    null.clone(),
                    null.clone(),
                ],
            ),
            (
                Person,
                json!("Bob"),
                [
                    json!("Bob"),
                    json!("Bob"),
                    null.clone(),
                    null.clone(),
                    null.clone(),
                ],
            ),
            (
                Date,
                json!("2027-01-31"),
                [
                    json!("2027-01-31"),
                    null.clone(),
                    json!("2027-01-31"),
                    null.clone(),
                    null.clone(),
                ],
            ),
            (
                Number,
                json!(1.5),
                [
                    json!("1.5"),
                    null.clone(),
                    null.clone(),
                    json!(1.5),
                    null.clone(),
                ],
            ),
            (
                Checkbox,
                json!(true),
                [
                    json!("Yes"),
                    null.clone(),
                    null.clone(),
                    null.clone(),
                    json!(true),
                ],
            ),
        ] {
            for (to, expected) in [
                (Text, text),
                (Person, person),
                (Date, date),
                (Number, number),
                (Checkbox, checkbox),
            ] {
                let made = convert(&value, from, to, &lee).unwrap_or_default();
                assert_eq!(made, expected, "{value} from {from:?} to {to:?}");
                if !made.is_null() && from != to {
                    assert_eq!(to.problem("It", &made), None);
                }
            }
        }
        for text in [
            "12 Nov",
            "007",
            "1,5",
            "1e3",
            "+1",
            ".5",
            "1.",
            "٣",
            "12345678901234567",
            "NaN",
            "",
        ] {
            assert_eq!(convert(&json!(text), Text, Number, &lee), None, "{text}");
        }
    }

    fn books() -> Shape {
        let mut books = Shape::new("Lent books", "book").unwrap();
        books.add("Book", Kind::Text, false).unwrap();
        books.add("Back by", Kind::Text, false).unwrap();
        books
    }

    fn data(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap()
    }

    #[test]
    fn a_type_changed_back_keeps_what_was_edited_since() {
        let mut books = books();
        let (new, there) = books
            .retype("back_by", Kind::Date, "2027-01-10")
            .unwrap()
            .unwrap();
        assert_eq!(
            (new.as_str(), books.order()),
            ("back_by_2", &["title".to_string(), new.clone()][..])
        );
        let mut records = [
            data(json!({ "title": "A", "back_by": "2027-01-31" })),
            data(json!({ "title": "B", "back_by": "soon" })),
            data(json!({ "title": "C", "back_by": "2027-02-01" })),
            data(json!({ "title": "D", "back_by": "2027-02-02" })),
        ];
        let lost = records
            .each_mut()
            .map(|data| there.run(data, "2027-01-09", &lee, &same));
        assert_eq!(lost, [false, true, false, false]);
        // C got another date since, and D none.
        records[2].insert(new.clone(), json!("2027-03-01"));
        records[3].remove(&new);
        books.rename_field(&new, "Due").unwrap();
        let back = books.restore("back_by", "2027-01-20").unwrap().unwrap();
        for (data, saved) in
            records
                .iter_mut()
                .zip(["2027-01-09", "2027-01-09", "2027-01-11", "2027-01-11"])
        {
            assert!(!back.run(data, saved, &lee, &same));
        }
        let now = records.map(|data| data.get("back_by").cloned());
        assert_eq!(
            now,
            [
                Some(json!("2027-01-31")),
                Some(json!("soon")),
                Some(json!("2027-03-01")),
                None
            ]
        );
        assert_eq!(
            (books.field_name("back_by"), books.now(&new)),
            ("Due", "back_by")
        );
    }

    #[test]
    fn the_newest_value_comes_back_through_two_changes_of_type() {
        let mut books = books();
        books.retype("back_by", Kind::Date, "2027-01-10").unwrap();
        books
            .retype("back_by_2", Kind::Number, "2027-01-20")
            .unwrap();
        let stored = |kept: &str| data(json!({ "back_by": "soon", "back_by_2": kept }));
        // The one on the way is written too by a device that knows of neither.
        let late = json!({ "title": "A", "back_by": "2027-05-05" });
        let late = books.settle(&stored("2027-03-03"), data(late), &lee);
        let edited = stored("2027-03-03");
        let back = books.restore("back_by", "2027-01-30").unwrap().unwrap();
        for (mut record, saved, now) in [
            (edited.clone(), "2027-01-15", "2027-03-03"),
            (data(json!({ "back_by": "soon" })), "2027-01-25", "soon"),
            (late.unwrap(), "2027-01-25", "2027-05-05"),
        ] {
            assert!(!back.run(&mut record, saved, &lee, &same));
            assert_eq!(record["back_by"], json!(now));
        }
        // A date again: the text doesn't fit, and that is said.
        let mut soon = data(json!({ "back_by": "soon" }));
        let date = books.restore("back_by_2", "2027-02-10").unwrap().unwrap();
        assert!(date.run(&mut soon, "2027-01-09", &lee, &same));
    }

    #[test]
    fn a_late_write_to_an_earlier_type_changes_the_field_as_it_is_now() {
        let mut books = books();
        books.retype("back_by", Kind::Date, "2027-01-10").unwrap();
        let stored = data(json!({ "title": "A", "back_by": "soon" }));
        let write = |sent: Value| books.settle(&stored, data(sent), &lee).map(Value::Object);
        assert_eq!(
            write(json!({ "title": "A", "back_by_2": "2027-01-01", "back_by": "2027-01-31" })),
            Ok(json!({ "title": "A", "back_by": "2027-01-31", "back_by_2": "2027-01-31" }))
        );
        assert_eq!(
            write(json!({ "title": "A", "back_by_2": "2027-01-01", "back_by": "later" })),
            Ok(json!({ "title": "A", "back_by": "later" }))
        );
        assert_eq!(
            write(json!({ "title": "A", "back_by_2": "2027-01-01", "back_by": null })),
            Ok(json!({ "title": "A" }))
        );
        assert_eq!(
            write(json!({ "title": "A", "shelf": 1 })),
            Err(vec!["Lent books has no field \"shelf\"".to_string()])
        );
        // Once the old field is gone for good, its id still isn't given out.
        books.forget(&["back_by".into()]);
        books.remove("back_by_2", "2027-01-11").unwrap();
        books.add("Back by", Kind::Date, true).unwrap();
        assert_eq!(books.order()[1], "back_by_3");
    }
}
