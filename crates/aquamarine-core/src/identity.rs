//! Whether two records may be one person, organisation or place, what a
//! merge gives the one that is kept, and how the links to the other one are
//! read. A match is only something to ask about: it never merges or picks a
//! record.
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};
use unicode_normalization::UnicodeNormalization;

use crate::record_links;

pub const MAX_OTHER_NAMES: usize = 20;

/// Mailboxes that a role answers, not one person.
const ROLES: &[&str] = &[
    "accounts",
    "admin",
    "billing",
    "careers",
    "contact",
    "do-not-reply",
    "donotreply",
    "enquiries",
    "family",
    "feedback",
    "hello",
    "help",
    "hi",
    "hr",
    "info",
    "inquiries",
    "jobs",
    "kontakt",
    "mail",
    "marketing",
    "no-reply",
    "noreply",
    "notifications",
    "office",
    "orders",
    "postmaster",
    "press",
    "privacy",
    "reception",
    "reservations",
    "sales",
    "security",
    "service",
    "support",
    "team",
    "webmaster",
];
/// An address on this many people is a household's or a group's.
const SHARED_BY: usize = 3;

/// `name` to compare exactly: case, spacing and how its letters are encoded
/// don't count. Accents and typos do.
pub fn name_key(name: &str) -> String {
    let folded = name.nfkc().collect::<String>().to_lowercase();
    folded.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The other names in a record's data.
pub fn other_names(data: &Value) -> impl Iterator<Item = &str> {
    data["other_names"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
}

/// `names` as they are kept: without empty ones, repeats and `own`, the
/// record's own name.
pub fn clean_other_names(names: &[String], own: &str) -> Vec<String> {
    let mut seen = HashSet::from([String::new(), name_key(own)]);
    names
        .iter()
        .filter(|name| seen.insert(name_key(name)))
        .map(|name| name.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Person,
    /// An organisation or a place, as its `kind` says.
    Entity,
}

/// A record of People or of Organisations and places. One not saved yet has
/// an empty `id`.
#[derive(Clone, Copy)]
pub struct Record<'a> {
    pub id: &'a str,
    pub data: &'a Value,
}

/// What two records share that few others have.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Shared {
    FullName,
    Email(String),
    GithubName(String),
}

/// Why to ask if `a` and `b` are the same: the full name, email address or
/// GitHub name they share. Two people can share the last two. A phone
/// number, a nickname and a website alone are no reason. `ignored` holds the
/// addresses of `shared_addresses`.
pub fn may_be_same(kind: Kind, a: Record, b: Record, ignored: &HashSet<String>) -> Option<Shared> {
    if a.data["kind"] != b.data["kind"]
        || birthdays_differ(a.data, b.data)
        || links(a, b)
        || links(b, a)
    {
        return None;
    }
    if !full_names(kind, a.data).is_disjoint(&full_names(kind, b.data)) {
        return Some(Shared::FullName);
    }
    let both = |a: HashSet<String>, b| a.intersection(&b).min().cloned();
    let mut emails = emails(a.data);
    emails.retain(|email| !ignored.contains(email));
    both(emails, self::emails(b.data))
        .map(Shared::Email)
        .or_else(|| both(github_names(a.data), github_names(b.data)).map(Shared::GithubName))
}

/// The email addresses that tell no two people apart: those an organisation
/// or place has, and those on three or more people.
pub fn shared_addresses<'a>(
    people: impl IntoIterator<Item = &'a Value>,
    entities: impl IntoIterator<Item = &'a Value>,
) -> HashSet<String> {
    let mut on: HashMap<String, usize> = HashMap::new();
    for email in people.into_iter().flat_map(emails) {
        *on.entry(email).or_default() += 1;
    }
    let on_many = on.into_iter().filter(|(_, people)| *people >= SHARED_BY);
    on_many
        .map(|(email, _)| email)
        .chain(entities.into_iter().flat_map(emails))
        .collect()
}

fn full_names(kind: Kind, data: &Value) -> HashSet<String> {
    data["name"]
        .as_str()
        .into_iter()
        .chain(other_names(data))
        .map(name_key)
        .filter(|name| !name.is_empty() && (kind == Kind::Entity || name.contains(' ')))
        .collect()
}

/// The addresses in a person's `contacts` or an entity's `email`, without
/// those of a role.
fn emails(data: &Value) -> HashSet<String> {
    items(data, "contacts")
        .filter(|contact| contact["type"] == "email")
        .filter_map(|contact| contact["value"].as_str())
        .chain(data["email"].as_str())
        .map(email_key)
        .filter(|email| {
            email
                .split_once('@')
                .is_some_and(|(mailbox, _)| !mailbox.is_empty() && !ROLES.contains(&mailbox))
        })
        .collect()
}

fn github_names(data: &Value) -> HashSet<String> {
    items(data, "socials")
        .filter(|social| social["network"] == "github")
        .filter_map(|social| social["handle"].as_str())
        .map(github_name)
        .filter(|name| !name.is_empty())
        .collect()
}

fn email_key(email: &str) -> String {
    email.trim().to_lowercase()
}

/// The name in a GitHub handle or address; empty when it has none.
fn github_name(handle: &str) -> String {
    let handle = handle.trim().to_lowercase();
    let name = handle
        .split_once("github.com/")
        .map_or(handle.as_str(), |(_, path)| path);
    let name = name.trim_start_matches('@');
    name.split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .into()
}

fn items<'a>(data: &'a Value, field: &str) -> impl Iterator<Item = &'a Value> {
    data[field].as_array().into_iter().flatten()
}

/// Birthdays are `YYYY-MM-DD`, or `--MM-DD` without a year, which any year
/// fits.
fn birthdays_differ(a: &Value, b: &Value) -> bool {
    let parts = |data: &'_ Value| {
        let text = data["birthday"].as_str()?;
        let (year, day) = text.split_at_checked(text.len().checked_sub(5)?)?;
        Some((year.trim_end_matches('-').to_string(), day.to_string()))
    };
    let (Some((a_year, a_day)), Some((b_year, b_day))) = (parts(a), parts(b)) else {
        return false;
    };
    a_day != b_day || (!a_year.is_empty() && !b_year.is_empty() && a_year != b_year)
}

/// Whether `from` links `to`, by its id or `<extension>/<id>`.
fn links(from: Record, to: Record) -> bool {
    !to.id.is_empty() && holds(from.data, to.id)
}

fn holds(value: &Value, id: &str) -> bool {
    match value {
        Value::String(text) => text.rsplit('/').next() == Some(id),
        Value::Array(items) => items.iter().any(|item| holds(item, id)),
        Value::Object(fields) => fields.values().any(|field| holds(field, id)),
        _ => false,
    }
}

/// The new value of each field of `into` that merging `from` into it
/// changes: an empty field is filled, and a list gets the items it lacks.
/// Any other value stays on `from` alone, as does its link to `into`.
pub fn merged(from: &Value, into: Record) -> Map<String, Value> {
    let mut changed = Map::new();
    for (field, theirs) in from.as_object().into_iter().flatten() {
        let own = &into.data[field];
        let joined = match (theirs, own) {
            (Value::Array(theirs), Value::Null | Value::Array(_)) => {
                let mut items = own.as_array().cloned().unwrap_or_default();
                let before = items.len();
                for item in theirs {
                    let own_name = field == "other_names" && same(field, item, &into.data["name"]);
                    if !own_name
                        && !holds(item, into.id)
                        && !items.iter().any(|kept| same(field, kept, item))
                    {
                        items.push(item.clone());
                    }
                }
                (items.len() > before).then_some(Value::Array(items))
            }
            _ => (empty(own) && !empty(theirs) && !holds(theirs, into.id)).then(|| theirs.clone()),
        };
        changed.extend(joined.map(|value| (field.clone(), value)));
    }
    changed
}

/// The merges of a workspace that stand. A stored link keeps the id it was
/// made with: [`Merges::follow`] makes it name the kept record as it is read,
/// and [`Merges::unfollow`] puts the stored id back as it is saved, so that
/// Undo gives every link back.
#[derive(Clone, Debug, Default)]
pub struct Merges {
    /// Each hidden record's id, with that of the last record of its chain.
    kept: HashMap<String, String>,
}

impl Merges {
    /// `merges` are the hidden and the kept record's id of each.
    pub fn new(merges: impl IntoIterator<Item = (String, String)>) -> Self {
        let direct: HashMap<String, String> = merges.into_iter().collect();
        let last = |id: &String| {
            let mut last = id;
            // No chain is longer than all merges, so a loop ends too.
            for _ in 0..direct.len() {
                let Some(next) = direct.get(last) else { break };
                last = next;
            }
            (id.clone(), last.clone())
        };
        let kept = direct.keys().map(last).collect();
        Self { kept }
    }

    pub fn is_empty(&self) -> bool {
        self.kept.is_empty()
    }

    /// The ids of the hidden records and of those they are merged into.
    pub fn ids(&self) -> HashSet<&str> {
        let ids = self.kept.iter().flat_map(|(id, kept)| [id, kept]);
        ids.map(String::as_str).collect()
    }

    /// The id of the record that `id` stands for: its own, unless it is hidden.
    pub fn kept<'a>(&'a self, id: &'a str) -> &'a str {
        self.kept.get(id).map_or(id, String::as_str)
    }

    /// The ids that stand for the same record as `id`: the kept one's first.
    pub fn group(&self, id: &str) -> Vec<String> {
        let kept = self.kept(id);
        let mut group = vec![kept.to_string()];
        let mut hidden: Vec<&String> = self
            .kept
            .iter()
            .filter(|(_, into)| *into == kept)
            .map(|(id, _)| id)
            .collect();
        hidden.sort();
        group.extend(hidden.into_iter().cloned());
        group
    }

    /// `link` as each record of its group would be linked, to find what links
    /// any of them.
    pub fn links(&self, link: &str) -> Vec<String> {
        let (place, id) = link_parts(link);
        let group = self.group(id);
        group.iter().map(|id| format!("{place}{id}")).collect()
    }

    /// `link` as [`Merges::follow`] reads it.
    pub fn link<'a>(&self, link: &'a str) -> Cow<'a, str> {
        self.followed(link).map_or(Cow::Borrowed(link), Cow::Owned)
    }

    /// The kept record's link when `link` is one to a hidden record: a whole
    /// text that is an id, `<extension>/<id>` or `aquamarine/project-<id>`.
    fn followed(&self, link: &str) -> Option<String> {
        let (place, id) = link_parts(link);
        let kept = self.kept.get(id)?;
        Some(format!("{place}{kept}"))
    }

    /// `text` with the kept record's id in every link address to a hidden
    /// one, for a reader that finds records by the links in a text.
    pub fn follow_text<'a>(&self, text: &'a str) -> Cow<'a, str> {
        let mut out = Cow::Borrowed(text);
        for (hidden, kept) in &self.kept {
            if out.contains(hidden.as_str()) {
                out = Cow::Owned(out.replace(&format!("/{hidden}"), &format!("/{kept}")));
            }
        }
        out
    }

    /// Makes the links in `data`, a record's fields or a list of links, name
    /// the kept records. A list loses the repeats this makes. A link of the
    /// record `own` to itself goes, with the list item it is in.
    pub fn follow(&self, own: &str, data: &mut Value) {
        if !self.is_empty() {
            *data = self.read(own, data).unwrap_or(Value::Null);
        }
    }

    /// Puts the stored ids back in `sent`, what someone who read `stored`
    /// through [`Merges::follow`] saves in its place: a link that they left
    /// as they read it is stored as it was, and so is one that they were not
    /// shown.
    pub fn unfollow(&self, own: &str, stored: &Value, sent: &mut Value) {
        if self.is_empty() || sent == stored {
            return;
        }
        if self.read(own, stored).as_ref() == Some(&*sent) {
            sent.clone_from(stored);
            return;
        }
        match (stored, sent) {
            (Value::Object(stored), Value::Object(sent)) => {
                self.unfollow_fields(own, stored, sent);
            }
            (Value::Array(stored), Value::Array(sent)) => {
                *sent = self.unfollow_items(own, stored, std::mem::take(sent));
            }
            _ => {}
        }
    }

    /// `stored` as a reader gets it, or none for a link to `own`.
    fn read(&self, own: &str, stored: &Value) -> Option<Value> {
        Some(match stored {
            Value::String(text) => match self.followed(text) {
                Some(link) if link_parts(&link).1 == own => return None,
                Some(link) => Value::String(link),
                None => stored.clone(),
            },
            Value::Array(items) => {
                let mut read: Vec<(Value, bool)> = Vec::with_capacity(items.len());
                for item in items {
                    let Some(value) = self.read_item(own, item) else {
                        continue;
                    };
                    let followed = value != *item;
                    let repeat = read
                        .iter()
                        .any(|(other, changed)| (followed || *changed) && *other == value);
                    if !repeat {
                        read.push((value, followed));
                    }
                }
                Value::Array(read.into_iter().map(|(value, _)| value).collect())
            }
            Value::Object(fields) => Value::Object(
                fields
                    .iter()
                    .filter_map(|(field, value)| Some((field.clone(), self.read(own, value)?)))
                    .collect(),
            ),
            _ => stored.clone(),
        })
    }

    /// [`Merges::read`] of a list's item, which goes whole with a field that
    /// links `own`.
    fn read_item(&self, own: &str, item: &Value) -> Option<Value> {
        let read = self.read(own, item)?;
        let fields = |value: &Value| value.as_object().map(Map::len);
        (fields(&read) == fields(item)).then_some(read)
    }

    fn unfollow_fields(
        &self,
        own: &str,
        stored: &Map<String, Value>,
        sent: &mut Map<String, Value>,
    ) {
        for (field, was) in stored {
            let unseen = self.read(own, was).is_none();
            match sent.get_mut(field) {
                Some(now) if unseen && empty(now) => now.clone_from(was),
                Some(now) => self.unfollow(own, was, now),
                None if unseen => {
                    sent.insert(field.clone(), was.clone());
                }
                None => {}
            }
        }
    }

    fn unfollow_items(&self, own: &str, stored: &[Value], sent: Vec<Value>) -> Vec<Value> {
        let mut left: Vec<(&Value, Option<Value>)> = stored
            .iter()
            .map(|item| (item, self.read_item(own, item)))
            .collect();
        let mut out = Vec::with_capacity(stored.len());
        for mut item in sent {
            let same = |(was, read): &(&Value, Option<Value>)| {
                **was == item || read.as_ref() == Some(&item)
            };
            let (same, rest): (Vec<_>, Vec<_>) = left.into_iter().partition(same);
            left = rest;
            if !same.is_empty() {
                out.extend(same.into_iter().map(|(was, _)| was.clone()));
                continue;
            }
            // An item that was edited is known by the link it still has.
            let edited = left.iter().position(|(was, read)| {
                let read = read.as_ref().and_then(Value::as_object);
                read.into_iter()
                    .flatten()
                    .any(|(field, value)| was[field] != *value && item[field] == *value)
            });
            if let Some(at) = edited {
                self.unfollow(own, left.remove(at).0, &mut item);
            }
            out.push(item);
        }
        let unseen = left.into_iter().filter(|(_, read)| read.is_none());
        out.extend(unseen.map(|(was, _)| was.clone()));
        out
    }
}

/// What comes before the id in a link, and the id.
fn link_parts(link: &str) -> (&str, &str) {
    let of_record = link
        .split_once('/')
        .filter(|(extension, _)| record_links::extension_id(extension));
    let id = match of_record {
        Some((extension, id)) => match (extension, id.strip_prefix("project-")) {
            ("aquamarine", Some(project)) => project,
            _ => id,
        },
        None => link,
    };
    (&link[..link.len() - id.len()], id)
}

fn empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.trim().is_empty(),
        Value::Array(items) => items.is_empty(),
        Value::Object(fields) => fields.is_empty(),
        _ => false,
    }
}

/// Whether two items of the list `field` say the same. A contact's or an
/// account's label doesn't count.
fn same(field: &str, a: &Value, b: &Value) -> bool {
    let by = |kind: &str, value: &str, key: fn(&Value, &str) -> String| {
        a[kind] == b[kind]
            && match (a[value].as_str(), b[value].as_str()) {
                (Some(x), Some(y)) => key(&a[kind], x) == key(&b[kind], y),
                _ => a == b,
            }
    };
    match (field, a, b) {
        ("other_names", Value::String(a), Value::String(b)) => name_key(a) == name_key(b),
        ("contacts", ..) => by("type", "value", |kind, value| match kind.as_str() {
            Some("email") => email_key(value),
            _ => value.trim().into(),
        }),
        ("socials", ..) => by("network", "handle", |network, handle| {
            match network.as_str() {
                Some("github") => github_name(handle),
                _ => handle.trim().into(),
            }
        }),
        _ => a == b,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn names_are_equal_but_for_case_spacing_and_encoding() {
        for (a, b, same) in [
            ("Jordan Blake", "  jordan   BLAKE ", true),
            ("Jordan Blake", "Jordon Blake", false),
            ("José Ruiz", "Jose\u{301} Ruiz", true),
            ("José Ruiz", "Jose Ruiz", false),
            ("Ｍｉｋａ　Ｓａｔｏ", "Mika Sato", true),
            ("ΝΙΚΟΣ", "νικος", true),
            ("Анна Белл", "анна белл", true),
            ("राम", "रीम", false),
            ("王小明", "王小朋", false),
        ] {
            assert_eq!(name_key(a) == name_key(b), same, "{a:?} {b:?}");
        }
    }

    #[test]
    fn other_names_are_kept_once_without_the_own_name() {
        let long = "x".repeat(500);
        let names = [
            "",
            " \u{a0} ",
            "Bell  Labs",
            "bell labs",
            "ACME",
            "ベル",
            &long,
        ];
        let kept = clean_other_names(&names.map(String::from), "Acme");
        assert_eq!(kept, ["Bell Labs", "ベル", &long]);
        let data = json!({ "other_names": [" Bell ", "", 5] });
        assert_eq!(other_names(&data).collect::<Vec<_>>(), ["Bell"]);
        assert_eq!(other_names(&json!({})).count(), 0);
    }

    #[test]
    fn some_shared_details_suggest_a_match_and_others_never_do() {
        let full_name = Some(Shared::FullName);
        let address = |email: &str| Some(Shared::Email(email.into()));
        let person = |name: &str, more: Value| {
            let mut data = json!({ "name": name });
            for (key, value) in more.as_object().unwrap() {
                data[key] = value.clone();
            }
            data
        };
        let contact =
            |kind: &str, value: &str| json!({ "contacts": [{ "type": kind, "value": value }] });
        let email = |value: &str| contact("email", value);
        let social = |network: &str, handle: &str| json!({ "socials": [{ "network": network, "handle": handle }] });
        let place = |name: &str| json!({ "name": name, "kind": "place" });
        let ignored = shared_addresses(
            [
                &person("A", email("home@example.com")),
                &person("B", email("Home@example.com")),
                &person("C", email("home@example.com")),
                &person("D", email("two@example.com")),
                &person("E", email("two@example.com")),
            ],
            [&json!({ "name": "Bell", "kind": "organisation", "email": "Desk@Bell.example" })],
        );
        for (a, b, expected) in [
            (
                person("Ana Bell", json!({})),
                person("ana  bell", json!({})),
                full_name.clone(),
            ),
            (person("Ana", json!({})), person("Ana", json!({})), None),
            (
                person("Jordan Blake", json!({})),
                person("Jordon Blake", json!({})),
                None,
            ),
            (
                person("Ana Bell", json!({ "other_names": ["Ana Ruiz"] })),
                person("Ana Ruiz", json!({})),
                full_name.clone(),
            ),
            (
                person("Ana Bell", json!({ "other_names": ["Annie"] })),
                person("Annie", json!({})),
                None,
            ),
            (
                person("Ana", json!({ "nickname": "The Bell" })),
                person("B", json!({ "nickname": "The Bell" })),
                None,
            ),
            (
                person("A", email("ana@example.com")),
                person("B", email(" ANA@Example.com")),
                address("ana@example.com"),
            ),
            (
                person("A", email("two@example.com")),
                person("B", email("two@example.com")),
                address("two@example.com"),
            ),
            (
                person("A", email("home@example.com")),
                person("B", email("home@example.com")),
                None,
            ),
            (
                person("A", email("desk@bell.example")),
                person("B", email("desk@bell.example")),
                None,
            ),
            (
                person("A", email("info@example.com")),
                person("B", email("info@example.com")),
                None,
            ),
            (
                person("A", email("family@bell.example")),
                person("B", email("family@bell.example")),
                None,
            ),
            (
                person("A", email("noreply@example.com")),
                person("B", email("noreply@example.com")),
                None,
            ),
            (person("A", email("ana")), person("B", email("ana")), None),
            (
                person("A", contact("phone", "555 0100")),
                person("B", contact("phone", "555 0100")),
                None,
            ),
            (
                person("A", social("github", "@AnaBell")),
                person("B", social("github", "https://github.com/anabell/")),
                Some(Shared::GithubName("anabell".into())),
            ),
            (
                person("A", social("website", "ana.example")),
                person("B", social("website", "ana.example")),
                None,
            ),
            (
                person("Ana Bell", json!({ "birthday": "1990-04-12" })),
                person("Ana Bell", json!({ "birthday": "1991-04-12" })),
                None,
            ),
            (
                person("Ana Bell", json!({ "birthday": "1990-04-12" })),
                person("Ana Bell", json!({ "birthday": "--04-13" })),
                None,
            ),
            (
                person("Ana Bell", json!({ "birthday": "1990-04-12" })),
                person("Ana Bell", json!({ "birthday": "--04-12" })),
                full_name.clone(),
            ),
            (
                person(
                    "Ana Bell",
                    json!({ "relationships": [{ "person_id": "b", "kind": "parent" }] }),
                ),
                person("Ana Bell", json!({})),
                None,
            ),
        ] {
            let (a, b) = (Record { id: "a", data: &a }, Record { id: "b", data: &b });
            for (a, b) in [(a, b), (b, a)] {
                let same = may_be_same(Kind::Person, a, b, &ignored);
                assert_eq!(same, expected, "{} and {}", a.data, b.data);
            }
        }
        for (b, expected) in [
            (place("rosa"), full_name.clone()),
            (json!({ "name": "Rosa", "kind": "organisation" }), None),
            (
                json!({ "name": "Rosa", "kind": "place", "part_of": "entities/a" }),
                None,
            ),
            (
                json!({ "name": "Café", "kind": "place", "other_names": ["Rosa"] }),
                full_name.clone(),
            ),
        ] {
            let (a, b) = (
                Record {
                    id: "a",
                    data: &place("Rosa"),
                },
                Record { id: "", data: &b },
            );
            let same = may_be_same(Kind::Entity, a, b, &HashSet::new());
            assert_eq!(same, expected, "{}", b.data);
        }
    }

    #[test]
    fn a_merge_fills_empty_fields_and_joins_lists_without_repeats() {
        let into = json!({
            "name": "Ana Bell",
            "job": " ",
            "company": "Bell Labs",
            "favorite": false,
            "other_names": ["Ana Ruiz"],
            "contacts": [{ "type": "email", "value": "ana@example.com" }],
            "socials": [{ "network": "github", "handle": "anabell" }],
        });
        let from = json!({
            "name": "Ana B",
            "job": "Baker",
            "company": "Ruiz & Co",
            "favorite": true,
            "nickname": "",
            "birthday": "--04-12",
            "introduced_by": "into",
            "other_names": ["ANA  bell", "ana ruiz", "Annie Bell"],
            "contacts": [
                { "type": "email", "value": " Ana@Example.com", "label": "home" },
                { "type": "phone", "value": "555 0100" },
                { "type": "phone", "value": "555 0100", "label": "work" },
            ],
            "socials": [
                { "network": "github", "handle": "https://github.com/AnaBell/" },
                { "network": "x", "handle": "anabell" },
            ],
            "relationships": [
                { "person_id": "into", "kind": "friend" },
                { "person_id": "lee", "kind": "friend" },
            ],
            "pets": [],
        });
        let record = |data| Record { id: "into", data };
        let changed = merged(&from, record(&into));
        let expected = json!({
            "job": "Baker",
            "birthday": "--04-12",
            "other_names": ["Ana Ruiz", "Annie Bell"],
            "contacts": [
                { "type": "email", "value": "ana@example.com" },
                { "type": "phone", "value": "555 0100" },
            ],
            "socials": [
                { "network": "github", "handle": "anabell" },
                { "network": "x", "handle": "anabell" },
            ],
            "relationships": [{ "person_id": "lee", "kind": "friend" }],
        });
        assert_eq!(Value::Object(changed), expected);
        assert!(merged(&into, record(&into)).is_empty());
        // A list and a text under one name are no list to join.
        let odd = json!({ "pets": "a cat" });
        assert!(merged(&json!({ "pets": ["Rex"] }), record(&odd)).is_empty());
    }

    #[test]
    fn a_link_to_a_hidden_record_reads_as_one_to_the_last_of_its_chain() {
        let merges = Merges::new(
            [("a", "b"), ("b", "k"), ("p", "q")].map(|(from, into)| (from.into(), into.into())),
        );
        for (stored, read) in [
            (json!("a"), json!("k")),
            (json!("people/b"), json!("people/k")),
            (json!("aquamarine/project-p"), json!("aquamarine/project-q")),
            (json!("aquamarine/note-p"), json!("aquamarine/note-p")),
            (json!("Lunch with a"), json!("Lunch with a")),
            (json!("https://a.test/a"), json!("https://a.test/a")),
            (json!(["a", "l", "k", "b", "l"]), json!(["k", "l", "l"])),
            (
                json!({ "person_id": "a", "with": [{ "person_id": "b", "kind": "friend" }] }),
                json!({ "person_id": "k", "with": [{ "person_id": "k", "kind": "friend" }] }),
            ),
        ] {
            let mut data = stored.clone();
            merges.follow("", &mut data);
            assert_eq!(data, read, "{stored}");
        }
        // The kept record's own links to what was merged into it.
        let mut own = json!({ "introduced_by": "a", "name": "Ana",
            "relationships": [{ "person_id": "b", "kind": "friend" },
                { "person_id": "l", "kind": "friend" }] });
        merges.follow("k", &mut own);
        let left =
            json!({ "name": "Ana", "relationships": [{ "person_id": "l", "kind": "friend" }] });
        assert_eq!(own, left);

        assert_eq!(merges.group("b"), ["k", "a", "b"]);
        assert_eq!(
            merges.links("people/k"),
            ["people/k", "people/a", "people/b"]
        );
        assert_eq!(merges.links("people/l"), ["people/l"]);
        assert_eq!(merges.kept("a"), "k");
        let line = "[Ana](aquamarine:people/a) and a cat";
        assert_eq!(
            merges.follow_text(line),
            "[Ana](aquamarine:people/k) and a cat"
        );
    }

    #[test]
    fn a_save_of_what_was_read_keeps_the_stored_links() {
        let merges = Merges::new([("a".to_string(), "k".to_string())]);
        let friend = |id: &str, kind: &str| json!({ "person_id": id, "kind": kind });
        for (stored, sent, saved) in [
            // Unchanged, with one added, with the followed one taken off.
            (
                json!(["a", "l", "k"]),
                json!(["k", "l"]),
                json!(["a", "l", "k"]),
            ),
            (json!(["a"]), json!(["k", "m"]), json!(["a", "m"])),
            (json!(["a", "l"]), json!(["l"]), json!(["l"])),
            // A device that has the stored id, and a link that is new.
            (json!(["a", "l"]), json!(["a"]), json!(["a"])),
            (json!(["l"]), json!(["l", "k"]), json!(["l", "k"])),
            (
                json!({ "person_id": "a", "title": "Tea" }),
                json!({ "person_id": "k", "title": "Green tea" }),
                json!({ "person_id": "a", "title": "Green tea" }),
            ),
            (
                json!({ "person_id": "a" }),
                json!({ "person_id": "l" }),
                json!({ "person_id": "l" }),
            ),
            (
                json!([friend("l", "friend"), friend("a", "friend")]),
                json!([friend("l", "friend"), friend("k", "sibling")]),
                json!([friend("l", "friend"), friend("a", "sibling")]),
            ),
        ] {
            let mut data = sent.clone();
            merges.unfollow("", &stored, &mut data);
            assert_eq!(data, saved, "{sent} over {stored}");
        }
        // The kept record doesn't show its links to the hidden one, so a save
        // can't mean to take them off.
        let stored = json!({ "introduced_by": "a", "relationships": [friend("a", "friend")] });
        let mut sent = json!({ "introduced_by": null, "relationships": [friend("l", "friend")] });
        merges.unfollow("k", &stored, &mut sent);
        let both = json!([friend("l", "friend"), friend("a", "friend")]);
        assert_eq!(sent, json!({ "introduced_by": "a", "relationships": both }));
    }
}
