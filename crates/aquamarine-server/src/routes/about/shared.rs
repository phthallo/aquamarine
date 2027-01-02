//! What connects two records because both hold it: the same web address or
//! the same file. No link to it is stored: the indexes on `record_ties` find the
//! texts that may hold what the subject does, and each is then read here. No
//! address is ever opened.
use std::collections::{HashMap, HashSet};

use aquamarine_core::web_address;
use serde_json::Value;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{Entry, KINDS, Key, Kind, Links, Lookup, Named, Reads, Rows, Shape};
use crate::ApiError;
use crate::routes::extension_records::{self, Opened};
use crate::routes::pages::{canvas, text};

/// How records hold something of a kind, and how that connects two of them.
pub(super) struct Shared {
    pub(super) how: &'static str,
    /// What a text holds, each in the form in which two are equal.
    in_text: fn(&str) -> Vec<String>,
    /// Whether a field of an extension's record holds one, as its name and
    /// its schema say.
    field: fn(&str, &Value) -> bool,
    /// The one in such a field's value.
    in_value: fn(&str) -> Option<String>,
    /// A text that the stored data of each record with this one has. `None`
    /// when there is none to tell it by.
    needle: fn(&str) -> Option<String>,
}

pub(super) const ADDRESS: Shared = Shared {
    how: "has the same web address",
    in_text: web_address::keys_in,
    field: |name, schema| {
        let says = |key: &str| schema[key].as_str().unwrap_or_default();
        says("format") == "uri"
            || says("pattern").starts_with("^http")
            || name == "url"
            || name.ends_with("_url")
    },
    in_value: web_address::key,
    needle: |address| {
        let (_, path) = address.split_once('/')?;
        let path = path.split(['?', '#']).next()?;
        // Letters, digits, "-" and "_" are in an address as they are written,
        // but for the two digits behind a "%".
        let runs = path.split('%').enumerate().flat_map(|(n, part)| {
            let part = if n == 0 { part } else { part.get(2..)? };
            Some(part.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_')))
        });
        let longest = runs.flatten().max_by_key(|run| run.len())?;
        (!longest.is_empty()).then(|| longest.to_string())
    },
};

pub(super) const FILE: Shared = Shared {
    how: "has the same file",
    // By its name, as `![[photo.png]]` has it. `of_files` finds the file.
    in_text: |text| {
        let names = text::wikilink_titles(text).into_iter();
        names
            .filter_map(|title| {
                let name = title.rsplit('/').next()?.trim();
                Some(name.to_lowercase())
            })
            .collect()
    },
    field: |name, schema| {
        matches!(name, "attachment" | "file") || schema["x-input"].as_str() == Some("image")
    },
    // Its id, or its name.
    in_value: |value| {
        let value = value.strip_prefix("attachment:").unwrap_or(value).trim();
        (!value.is_empty()).then(|| value.to_lowercase())
    },
    needle: |file| (!file.contains(['"', '\\'])).then(|| file.to_string()),
};

/// The text in which a kind's rows hold what they share.
pub(super) struct Written {
    pub(super) table: &'static str,
    /// As the kind's index in the migration `20270225000000` has it.
    pub(super) text: &'static str,
    /// Whether the text is a canvas.
    pub(super) canvas: &'static str,
}

/// Something that more records of a kind hold than this, such as a home page,
/// says nothing about any two of them.
const COMMON: usize = 50;
/// The most of one record that are looked for.
const MOST: usize = 100;

/// The kinds of things that records share.
pub(super) fn kinds() -> impl Iterator<Item = (Kind, &'static Entry, &'static Shared)> {
    KINDS.iter().filter_map(|entry| match &entry.reads {
        Reads::Shared(shared) => Some((entry.kind, entry, shared)),
        Reads::Rows(_) => None,
    })
}

/// The name of the kind of thing through which alone a row is connected.
pub(super) fn through(hows: &[String]) -> Option<&'static str> {
    let kind = |how: &String| {
        kinds()
            .find(|(.., shared)| shared.how == how)
            .map(|(_, entry, _)| entry.name)
    };
    let found: Option<Vec<&str>> = hows.iter().map(kind).collect();
    found?.first().copied()
}

/// One thing that a record holds.
type Thing = (Kind, String);

/// The things that a record holds and others may hold too.
#[derive(Clone, Debug, Default)]
pub(super) struct Things(Vec<Thing>);

impl Things {
    fn in_text(text: &str, canvas: bool) -> Self {
        let text = match canvas {
            true => canvas::held_text(text),
            false => text.to_string(),
        };
        let of = |(kind, _, shared): (Kind, _, &Shared)| {
            let found = (shared.in_text)(&text);
            found.into_iter().map(move |one| (kind, one))
        };
        Self(kinds().flat_map(of).collect())
    }

    fn in_record(schema: &Value, data: &Value) -> Self {
        let mut held = Vec::new();
        each(schema, Some(data), "", &mut |name, schema, value| {
            let Some(value) = value.and_then(Value::as_str) else {
                return;
            };
            for (kind, _, shared) in kinds() {
                if (shared.field)(name, schema) {
                    held.extend((shared.in_value)(value).map(|one| (kind, one)));
                }
            }
        });
        Self(held)
    }

    /// A text that holds all of it, for `record_ties`.
    fn text(&self) -> String {
        let of = |(kind, one): &Thing| match kind {
            Kind::File => format!("[[{one}]]"),
            _ => format!("https://{one}"),
        };
        self.0.iter().map(of).collect::<Vec<_>>().join("\n")
    }

    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Whether a record whose fields `schema` declares can hold any of it.
    pub(super) fn may_be_in(&self, schema: &Value) -> bool {
        let mut may = false;
        each(schema, None, "", &mut |name, schema, _| {
            may |= kinds().any(|(kind, _, shared)| {
                (shared.field)(name, schema) && self.0.iter().any(|(of, _)| *of == kind)
            });
        });
        may
    }

    /// Texts of which the stored data of a record with any of it has one.
    pub(super) fn needles(&self) -> Option<Vec<String>> {
        let of = |(kind, one): &Thing| {
            let (.., shared) = kinds().find(|(of, ..)| of == kind)?;
            (shared.needle)(one)
        };
        self.0.iter().map(of).collect()
    }

    fn both(&self, other: &Self) -> Vec<Thing> {
        let mut both: Vec<Thing> = Vec::new();
        for one in &other.0 {
            if self.0.contains(one) && !both.contains(one) {
                both.push(one.clone());
            }
        }
        both
    }
}

/// Calls `found` with each field of `schema` that holds no others, its name
/// and, when there is `data`, each value that it has.
fn each(
    schema: &Value,
    data: Option<&Value>,
    name: &str,
    found: &mut dyn FnMut(&str, &Value, Option<&Value>),
) {
    if let Some(properties) = schema["properties"].as_object() {
        for (name, schema) in properties {
            let value = data.map(|data| &data[name]);
            if value.is_none_or(|value| !value.is_null()) {
                each(schema, value, name, found);
            }
        }
    } else if schema["items"].is_object() {
        match data.map(Value::as_array) {
            None => each(&schema["items"], None, name, found),
            Some(values) => {
                for value in values.into_iter().flatten() {
                    each(&schema["items"], Some(value), name, found);
                }
            }
        }
    } else {
        found(name, schema, data);
    }
}

/// How each of `rows`, which hold these things too, is connected. `all`: the
/// subject is the thing itself, so that it may be a common one.
pub(super) fn connected<T>(
    rows: &[(T, Vec<Thing>)],
    all: bool,
) -> impl Iterator<Item = (&T, Vec<&'static str>)> {
    let mut holding: HashMap<&Thing, usize> = HashMap::new();
    for one in rows.iter().flat_map(|(_, both)| both) {
        *holding.entry(one).or_default() += 1;
    }
    rows.iter().filter_map(move |(row, both)| {
        let telling = |one: &&Thing| all || holding[one] <= COMMON;
        let through: HashSet<Kind> = both.iter().filter(telling).map(|(kind, _)| *kind).collect();
        let hows: Vec<&str> = kinds()
            .filter(|(kind, ..)| through.contains(kind))
            .map(|(.., shared)| if all { super::LINKS } else { shared.how })
            .collect();
        (!hows.is_empty()).then_some((row, hows))
    })
}

/// Leaves of the files in `held` those that the workspace has, each by its id
/// and by its name, in lower case and as it is written.
async fn of_files(
    conn: &mut PgConnection,
    account: Uuid,
    held: &mut Things,
) -> Result<(), sqlx::Error> {
    let files = held.0.extract_if(.., |(kind, _)| *kind == Kind::File);
    let files: Vec<String> = files.map(|(_, file)| file).collect();
    if files.is_empty() {
        return Ok(());
    }
    let ids: Vec<Uuid> = files.iter().filter_map(|file| file.parse().ok()).collect();
    let found: Vec<(Uuid, Option<String>)> = sqlx::query_as(
        "SELECT id, name FROM attachments WHERE account_id = $1 \
         AND (lower(name) = ANY($2) OR id = ANY($3))",
    )
    .bind(account)
    .bind(&files)
    .bind(&ids)
    .fetch_all(conn)
    .await?;
    for (id, name) in found {
        let name = name.unwrap_or_default();
        for file in [id.to_string(), name.to_lowercase(), name] {
            let file = (Kind::File, file);
            if !file.1.is_empty() && !held.0.contains(&file) {
                held.0.push(file);
            }
        }
    }
    Ok(())
}

/// The app's own records of the kinds in `of` that hold what the subject `key`
/// does, by kind, each with how that connects the two, and what it holds.
/// `known`: what it holds, for one that isn't the app's own.
async fn holding(
    conn: &mut PgConnection,
    account: Uuid,
    key: &Key,
    mut known: Option<Things>,
    reads: impl Fn(Kind) -> bool,
    of: impl Fn(Kind) -> bool,
) -> Result<(Things, Vec<(Kind, Uuid, &'static str)>), sqlx::Error> {
    let own = match key {
        Key::Core(kind, _) => match &kind.rows().written {
            Some(Written {
                table,
                text,
                canvas,
            }) => format!(
                "SELECT {canvas} AS canvas, {text} AS text FROM {table} \
                 WHERE account_id = $1 AND id = $3"
            ),
            None => return Ok(Default::default()),
        },
        _ => "SELECT false AS canvas, $2::text AS text".into(),
    };
    let own_kinds = |held: &mut Things| {
        held.0.retain(|(kind, _)| reads(*kind));
        held.0.truncate(MOST);
    };
    if let Some(known) = &mut known {
        own_kinds(known);
        of_files(conn, account, known).await?;
        if known.is_empty() {
            return Ok(Default::default());
        }
    }
    let mut sql = format!(
        "WITH own AS MATERIALIZED \
         (SELECT canvas, text, record_ties($1, text) AS ties FROM ({own}) own) \
         SELECT '' AS kind, $3::uuid AS id, canvas, text FROM own"
    );
    for (kind, rows) in super::listed().filter(|(kind, _)| of(*kind)) {
        let Rows { shown, written, .. } = rows;
        if let Some(Written {
            table,
            text,
            canvas,
        }) = written
        {
            sql.push_str(&format!(
                " UNION ALL SELECT '{}', id, {canvas}, {text} FROM {table} \
                 WHERE account_id = $1 AND {shown} AND id <> $3 \
                 AND record_ties(account_id, {text}) && (SELECT ties FROM own)",
                kind.name()
            ));
        }
    }
    let rows = sqlx::query(&sql)
        .bind(account)
        .bind(known.as_ref().map(Things::text))
        .bind(key.id())
        .fetch_all(&mut *conn)
        .await?;
    let mut read: HashMap<&str, Vec<(Uuid, Things)>> = HashMap::new();
    for row in &rows {
        let held = Things::in_text(row.try_get("text")?, row.try_get("canvas")?);
        let of_kind = read.entry(row.try_get("kind")?).or_default();
        of_kind.push((row.try_get("id")?, held));
    }
    let own = read.remove("").and_then(|mut own| own.pop());
    let held = match known {
        Some(known) => known,
        None => {
            let mut held = own.map(|(_, held)| held).unwrap_or_default();
            own_kinds(&mut held);
            of_files(conn, account, &mut held).await?;
            held
        }
    };
    let mut found = Vec::new();
    for (kind, rows) in read {
        let Some(kind) = Kind::of(kind) else { continue };
        let rows: Vec<(Uuid, Vec<Thing>)> = rows
            .into_iter()
            .map(|(id, other)| (id, held.both(&other)))
            .collect();
        for (id, hows) in connected(&rows, matches!(key, Key::Address(_))) {
            found.extend(hows.into_iter().map(|how| (kind, *id, how)));
        }
    }
    Ok((held, found))
}

/// The notes that hold what the task or event `reference` does.
pub(crate) async fn notes_sharing(
    conn: &mut PgConnection,
    account: Uuid,
    reference: &str,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let Some(key) = Key::parse(reference) else {
        return Ok(Vec::new());
    };
    let of = |kind| kind == Kind::Note;
    let (_, found) = holding(conn, account, &key, None, |_| true, of).await?;
    Ok(found.into_iter().map(|(_, id, _)| id).collect())
}

impl Lookup<'_> {
    /// What `subject` holds that others may hold too. Those of the app's own
    /// records that do go to `links`.
    pub(super) async fn shared(
        &mut self,
        key: &Key,
        subject: &Named,
        links: &mut Links,
    ) -> Result<Things, ApiError> {
        if subject.sealed {
            return Ok(Things::default());
        }
        let known = match key {
            Key::Address(address) => Some(Things(vec![(Kind::Address, address.clone())])),
            Key::Record(..) => Some(self.in_record(key, subject).await?),
            Key::Core(..) => None,
        };
        let reads = |kind| self.reader.reads(kind);
        let account = self.ws.account_id;
        let (held, found) = holding(self.conn, account, key, known, reads, reads).await?;
        for (kind, id, how) in found {
            let (ids, hows) = links.core.entry(kind).or_default();
            ids.push(id);
            hows.push(how.to_string());
        }
        Ok(held)
    }

    async fn in_record(&mut self, key: &Key, subject: &Named) -> Result<Things, ApiError> {
        let Some((extension, collection)) = subject.kind.split_once('/') else {
            return Ok(Things::default());
        };
        let of = self.installs.iter().find(|i| i.extension_id == extension);
        let Some(install) = of.cloned() else {
            return Ok(Things::default());
        };
        let schema = install.schema_for(collection).cloned().unwrap_or_default();
        let records = self.records(&install, collection);
        let read = move |record: Opened| Some(Things::in_record(&schema, &record.data));
        let ids = [key.id()];
        let held = extension_records::scan(self.conn, &records, Some(&ids), None, read).await?;
        Ok(held.into_iter().next().unwrap_or_default())
    }
}

impl Shape {
    /// What `record` holds of `held`.
    pub(super) fn shares(&self, held: &Things, record: &Opened) -> Vec<Thing> {
        match held.is_empty() {
            true => Vec::new(),
            false => held.both(&Things::in_record(&self.schema, &record.data)),
        }
    }
}
