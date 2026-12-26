//! Whether two records may be one person, organisation or place. A match is
//! only something to ask about: it never merges or picks a record.
use std::collections::{HashMap, HashSet};

use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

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
        .map(|email| email.trim().to_lowercase())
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
        .filter_map(|handle| {
            let handle = handle.trim().to_lowercase();
            let name = handle
                .split_once("github.com/")
                .map_or(handle.as_str(), |(_, path)| path);
            let name = name.trim_start_matches('@').split(['/', '?', '#']).next()?;
            (!name.is_empty()).then(|| name.to_string())
        })
        .collect()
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
    fn holds(value: &Value, id: &str) -> bool {
        match value {
            Value::String(text) => text.rsplit('/').next() == Some(id),
            Value::Array(items) => items.iter().any(|item| holds(item, id)),
            Value::Object(fields) => fields.values().any(|field| holds(field, id)),
            _ => false,
        }
    }
    !to.id.is_empty() && holds(from.data, to.id)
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
}
