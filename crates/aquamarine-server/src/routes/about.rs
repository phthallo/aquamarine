//! What is connected to one record: `GET /about?ref=<reference or name>`,
//! the `about` tool of the assistant, workflows and MCP, and the
//! connections in a run's first message.
//!
//! The answer is one step in both directions: what links the record, what it
//! links, and what holds the same thing, such as a web address, with the facts
//! in the record's own fields. A kind the
//! reader has no scope for is never queried, so no name, id or count of it
//! can show. What is out of scope, deleted or in another workspace gets the
//! same answer: not found.
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock};

use aquamarine_core::facts::{self, Own};
use aquamarine_core::identity::Merges;
use aquamarine_core::record_links::{self, Link};
use aquamarine_core::web_address;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeDelta};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use tokio::sync::{Semaphore, SemaphorePermit};
use uuid::Uuid;

use super::calendar;
use super::extension_encryptions::{REMOVED, UNTOLD, removed};
use super::extension_records::{self, Opened, Records};
use super::extensions::{self, Install};
use super::facts::{self as stated, Stated};
use super::identity::{self, PROJECT_SHOWN};
use super::pages::{canvas, like_escape};
use super::tasks::Ws;
use super::web_read::marked_untrusted;
use crate::auth::{Controller, Ctx, Rule, extension_scope};
use crate::params::{self, Params};
use crate::{ApiError, AppState, at_rest, encryption, recurrence, time};

mod shared;

pub(crate) use shared::notes_sharing;
use shared::{Shared, Things, Written};

pub struct AboutController;

impl Controller for AboutController {
    const PATH: &'static str = "about";
    const READ: Rule = Rule::AnyRead;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/about", get(show))
}

pub(crate) const TOOL: &str = "about";
pub(crate) const DESCRIPTION: &str = "What is connected to one record, one step away in both directions: the notes, tasks, events, projects, routines and extension records that link it, and those it links; for a task also the tasks that block it, those it blocks, its parent task and its subtasks; and those that hold the same web address or file, which have `through` and may have nothing else to do with each other; and, where workflows can be read, the workflows with a step that names it. Use it for questions about a person, project or other record, such as what is planned with someone or which notes mention a course; `search` finds words. `record` is `note:<id>`, `task:<id>`, `event:<id>`, `project:<id>`, `routine:<id>`, `folder:<id>`, `workflow:<id>`, `<extension id>/<record id>`, a web address, a name, or `me` for the person you work for, of whom something is known only where the workspace never had a second member. A name that fits several records, or only part of a word in one, answers `candidates` and no connections: ask again with the `kind` and `id` of one. Each connection has `how` it is connected; a note may have the `passage` with the link. A task has its `status`, and a task or event that repeats has its rule as `repeats` and its next day as `date`. Of each kind, what is coming up is first, nearest first, then open tasks without a day, then the rest, newest first; `more` counts those left out by kind. `encrypted` names the kinds that are end-to-end encrypted, whose links are missing here. Only the kinds the token can read are included. `facts` is what is known about the record itself, such as where a person works: `relation` and `value`, `from` and `to` when a date is known, and `source`, the record or note that says so. One from a note always has `unsure`, with the line as `quote` and the day it was written as `said_on`. It is only what that line says: give it as \"a note from <said_on> says\", never as something you know, and never propose a change from it. The note may mean someone else of that name, or not mean it at all. What the record's own fields or the memory note say counts above it. Lines that disagree are all given, the newest first. One with `earlier` is over, and one with `coming` holds from its date. One with `maybe_outdated` was written before what `because` says, which is so since the day in `since`, and may no longer be true: don't rely on it, say when it was written, and change nothing because of it. One with `disagrees_with` can't be true together with what that says, and nobody knows which holds: give both. A `life_event` happened on the day in `from`; the newest are given, in order.";

pub(crate) fn properties() -> Value {
    json!({ "record": { "type": "string", "description": "A record's reference, or its name" } })
}

/// The most connections of one kind in an answer.
const EACH: usize = 20;
/// The app draws a longer list, folded.
const EACH_IN_APP: usize = 200;
/// Of each kind, in a run's first message.
const EACH_AT_START: usize = 5;
const CANDIDATES: usize = 10;
const PASSAGE_CHARS: usize = 240;
const TITLE_CHARS: usize = 120;
const CURRENT_FACTS: usize = 20;
const EARLIER_FACTS: usize = 10;
/// The most characters the tool answers, below where a model's copy is cut.
const ANSWER_CHARS: usize = 19_000;
/// The name by which someone asks for what is known about themselves.
pub(crate) const ME: &str = "me";
/// The extension id of the app's own records.
const CORE: &str = "aquamarine";

/// The lookups from requests that hold a connection at once.
static LOOKUPS: Semaphore = Semaphore::const_new(3);

/// A turn to look something up, taken before the request's connection.
pub(crate) async fn turn() -> Option<SemaphorePermit<'static>> {
    LOOKUPS.acquire().await.ok()
}

/// Who asks: the asker's own preferences, for the extensions they turned
/// on, and which scopes they hold.
pub(crate) struct Reader<'a> {
    pub(crate) user: Uuid,
    pub(crate) preferences: &'a Value,
    pub(crate) allows: &'a (dyn Fn(&str) -> bool + Send + Sync),
}

impl Reader<'_> {
    fn reads(&self, kind: Kind) -> bool {
        kind.entry().scope.is_none_or(|scope| (self.allows)(scope))
    }

    fn reads_install(&self, install: &Install) -> bool {
        !install.core()
            && extensions::enabled_for(self.preferences, &install.extension_id)
            && (self.allows)(&extension_scope("read:extensions", &install.extension_id))
    }
}

/// How much of an answer is wanted.
#[derive(Clone, Copy)]
struct Limits {
    each: usize,
    passages: bool,
    /// Only what links the record, not what it links.
    inward: bool,
    facts: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Kind {
    Note,
    Task,
    Event,
    Project,
    Routine,
    Folder,
    Workflow,
    Address,
    File,
}

impl Rows {
    /// `columns`, where a kind has its rows for each member, for `reader`.
    fn columns(&self, reader: Uuid) -> String {
        self.columns.replace(":reader", &format!("'{reader}'"))
    }
}

impl Kind {
    pub(crate) fn name(self) -> &'static str {
        self.entry().name
    }

    fn of(name: &str) -> Option<Self> {
        let found = listed().find(|(kind, _)| kind.name() == name);
        found.map(|(kind, _)| kind)
    }

    fn entry(self) -> &'static Entry {
        let found = KINDS.iter().find(|entry| entry.kind == self);
        found.expect("each kind is in the table")
    }

    fn rows(self) -> &'static Rows {
        let found = listed().find(|(kind, _)| *kind == self);
        found.expect("its records are listed").1
    }
}

/// What `about` has to know of a kind. A later kind is one more entry.
struct Entry {
    kind: Kind,
    name: &'static str,
    /// A reader without it is told nothing of the kind, and it isn't queried.
    /// `None` for what only the scopes of the records that hold it cover.
    scope: Option<&'static str>,
    reads: Reads,
}

/// How the links of a kind are read, in both directions.
enum Reads {
    /// From and to records, which an answer lists.
    Rows(Rows),
    /// Between the records that share something, which is no record itself.
    Shared(Shared),
}

/// The kinds of the app's own records.
fn listed() -> impl Iterator<Item = (Kind, &'static Rows)> {
    KINDS.iter().filter_map(|entry| match &entry.reads {
        Reads::Rows(rows) => Some((entry.kind, rows)),
        Reads::Shared(_) => None,
    })
}

/// The records of a kind. SQL binds the workspace as `$1`.
struct Rows {
    /// The table, and what each row is called, ordered and dated by.
    columns: &'static str,
    /// The rows a list may name.
    shown: &'static str,
    /// Which rows are ahead and which are undated, as `Named::from_row`
    /// places them. `$6` is the start of today, `$7` its date and `$8` now.
    places: [&'static str; 2],
    /// The rows named `$2`, with `$3` in their name, or called so, and those
    /// of them that are called exactly `$2`. `None` for a kind that is only
    /// found by its reference.
    called: Option<[&'static str; 2]>,
    /// What links a record, from rows of this kind.
    inward: Inward,
    /// What the row `$2` links: `title`, `refs`, `notes` and `project`.
    outward: &'static str,
    /// How it has its `refs` and its `notes`.
    of: [Field; 2],
    /// Where its rows hold what they may share with others.
    written: Option<Written>,
}

/// Queries for the ids of a kind's rows that link a record, whose references
/// are `$2` and id `$3`. Sealed and archived ones may be among them.
struct Inward {
    /// By a reference to a record of any kind, with how.
    by_reference: Option<(&'static str, &'static str)>,
    /// By the id of a record of one kind, each with how.
    by_id: &'static [(Kind, &'static str, &'static str)],
}

const NEVER: [&str; 2] = ["false", "false"];

/// Every kind, in the order in which an answer has them.
static KINDS: LazyLock<[Entry; 9]> = LazyLock::new(|| {
    [
        Entry {
            kind: Kind::Note,
            name: "note",
            scope: Some("read:notes"),
            reads: Reads::Rows(Rows {
                columns: "id, title, coalesce(edited_at, updated_at) AS at, note_date AS day, \
                 ciphertext IS NOT NULL AS sealed, kind = 'canvas' AS canvas, body, \
                 false AS untrusted FROM pages",
                shown: "archived_at IS NULL AND ciphertext IS NULL AND kind IN ('page', 'canvas')",
                places: NEVER,
                called: Some([
                    "(title ILIKE $3 OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = lower($2)))",
                    "(lower(title) = lower($2) OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = lower($2)))",
                ]),
                inward: Inward {
                    by_reference: Some((
                        "SELECT id FROM pages WHERE account_id = $1 AND record_refs && $2::varchar[]",
                        LINKS,
                    )),
                    by_id: &[(
                        Kind::Note,
                        "SELECT p.id FROM page_links l JOIN pages p ON p.id = l.source_page_id \
                     WHERE p.account_id = $1 AND l.target_page_id = $3",
                        LINKS,
                    )],
                },
                outward: "SELECT CASE WHEN ciphertext IS NULL THEN title ELSE '' END AS title, \
                 record_refs AS refs, ARRAY(SELECT target_page_id FROM page_links \
                 WHERE source_page_id = pages.id) AS notes, NULL::uuid AS project \
                 FROM pages WHERE account_id = $1 AND id = $2",
                of: [Field::Text, Field::Text],
                written: Some(Written {
                    table: "pages",
                    text: "body",
                    canvas: "kind = 'canvas'",
                }),
            }),
        },
        Entry {
            kind: Kind::Task,
            name: "task",
            scope: Some("read:tasks"),
            reads: Reads::Rows(Rows {
                columns: "id, title, coalesce(scheduled_at, due_on::timestamp, updated_at) AS at, \
                 CASE WHEN scheduled_at IS NULL THEN due_on::text END AS day, \
                 false AS sealed, false AS canvas, '' AS body, false AS untrusted, \
                 status, recurrence, scheduled_at IS NOT NULL OR due_on IS NOT NULL AS dated \
                 FROM tasks",
                shown: "true",
                places: [
                    "(status NOT IN ('done', 'wont_do') AND dated \
                 AND at >= CASE WHEN day IS NULL THEN $6 ELSE $7 END)",
                    "(status NOT IN ('done', 'wont_do') AND NOT dated)",
                ],
                called: Some(["title ILIKE $3", "lower(title) = lower($2)"]),
                inward: Inward {
                    by_reference: Some((
                        "SELECT id FROM tasks WHERE account_id = $1 AND record_refs && $2::varchar[]",
                        LINKS,
                    )),
                    by_id: &[
                        (
                            Kind::Note,
                            "SELECT id FROM tasks WHERE account_id = $1 AND page_id = $3",
                            HAS_AS_NOTE,
                        ),
                        (
                            Kind::Project,
                            "SELECT id FROM tasks WHERE account_id = $1 AND project_id = $3",
                            "is in it",
                        ),
                        (
                            Kind::Task,
                            "SELECT id FROM tasks WHERE account_id = $1 AND parent_id = $3",
                            SUBTASK,
                        ),
                        (
                            Kind::Task,
                            "SELECT id FROM tasks WHERE account_id = $1 AND $3 = ANY(blocked_by)",
                            "is blocked by it",
                        ),
                    ],
                },
                outward: "SELECT title, record_refs AS refs, array_remove(ARRAY[page_id], NULL) AS notes, \
                 project_id AS project, parent_id, blocked_by FROM tasks WHERE account_id = $1 AND id = $2",
                of: [Field::Text, Field::Note],
                written: Some(Written {
                    table: "tasks",
                    text: "title || E'\\n' || notes",
                    canvas: "false",
                }),
            }),
        },
        Entry {
            kind: Kind::Event,
            name: "event",
            scope: Some("read:calendar"),
            reads: Reads::Rows(Rows {
                columns: "id, title, starts_at AS at, NULL AS day, ciphertext IS NOT NULL AS sealed, \
                 false AS canvas, '' AS body, false AS untrusted, \
                 coalesce(ends_at, starts_at) AS ends, all_day, recurrence, excluded_dates, timezone \
                 FROM calendar_events",
                shown: "ciphertext IS NULL",
                places: ["(ends > $8)", "false"],
                called: Some(["title ILIKE $3", "lower(title) = lower($2)"]),
                inward: Inward {
                    by_reference: Some((
                        "SELECT id FROM calendar_events WHERE account_id = $1 \
                     AND string_to_array(record_refs, ',') && $2::text[]",
                        LINKS,
                    )),
                    by_id: &[],
                },
                outward: "SELECT CASE WHEN ciphertext IS NULL THEN title ELSE '' END AS title, \
                 string_to_array(record_refs, ',')::varchar[] AS refs, '{}'::uuid[] AS notes, \
                 NULL::uuid AS project FROM calendar_events WHERE account_id = $1 AND id = $2",
                of: [Field::Text, Field::Note],
                written: Some(Written {
                    table: "calendar_events",
                    text: "title || E'\\n' || coalesce(description, '') || E'\\n' || coalesce(location, '') || E'\\n' || coalesce(meeting_url, '')",
                    canvas: "false",
                }),
            }),
        },
        Entry {
            kind: Kind::Project,
            name: "project",
            scope: Some("read:projects"),
            reads: Reads::Rows(Rows {
                columns: "id, name AS title, updated_at AS at, NULL AS day, false AS sealed, \
                 false AS canvas, '' AS body, false AS untrusted FROM projects",
                shown: &PROJECTS_SHOWN,
                places: NEVER,
                called: Some([
                    "(name ILIKE $3 OR EXISTS (SELECT 1 FROM unnest(other_names) n WHERE lower(n) = lower($2)))",
                    &PROJECTS_EXACTLY,
                ]),
                inward: Inward {
                    by_reference: None,
                    by_id: &[(
                        Kind::Note,
                        "SELECT id FROM projects WHERE account_id = $1 AND page_id = $3",
                        HAS_AS_NOTE,
                    )],
                },
                outward: "SELECT name AS title, '{}'::varchar[] AS refs, \
                 array_remove(ARRAY[page_id], NULL) AS notes, \
                 NULL::uuid AS project FROM projects WHERE account_id = $1 AND id = $2",
                of: [Field::Text, Field::Note],
                written: None,
            }),
        },
        Entry {
            kind: Kind::Routine,
            name: "routine",
            scope: Some("read:routines"),
            reads: Reads::Rows(Rows {
                columns: "id, name AS title, updated_at AS at, NULL AS day, false AS sealed, \
                 false AS canvas, '' AS body, false AS untrusted FROM routines",
                shown: "archived_at IS NULL",
                places: NEVER,
                called: Some(["name ILIKE $3", "lower(name) = lower($2)"]),
                inward: Inward {
                    by_reference: None,
                    by_id: &[(
                        Kind::Note,
                        "SELECT DISTINCT routine_id FROM routine_steps WHERE account_id = $1 AND page_id = $3",
                        "a step has it as its note",
                    )],
                },
                outward: "SELECT name AS title, '{}'::varchar[] AS refs, ARRAY(SELECT page_id FROM routine_steps \
                 WHERE routine_id = routines.id AND page_id IS NOT NULL) AS notes, \
                 NULL::uuid AS project FROM routines WHERE account_id = $1 AND id = $2",
                of: [Field::Text, Field::Step],
                written: None,
            }),
        },
        Entry {
            kind: Kind::Folder,
            name: "folder",
            scope: Some("read:notes"),
            reads: Reads::Rows(Rows {
                columns: "id, title, updated_at AS at, NULL AS day, ciphertext IS NOT NULL AS sealed, \
                     false AS canvas, '' AS body, false AS untrusted \
                     FROM (SELECT * FROM pages WHERE kind IN ('folder', 'section')) folders",
                shown: "archived_at IS NULL AND ciphertext IS NULL",
                places: NEVER,
                called: None,
                inward: Inward {
                    by_reference: None,
                    by_id: &[],
                },
                outward: "SELECT title, '{}'::varchar[] AS refs, '{}'::uuid[] AS notes, \
                     NULL::uuid AS project FROM pages WHERE account_id = $1 AND id = $2",
                of: [Field::Text, Field::Note],
                written: None,
            }),
        },
        // A workflow is its owner's alone. No token holds this scope: like
        // the workflows' own routes, it takes a full session.
        Entry {
            kind: Kind::Workflow,
            name: "workflow",
            scope: Some("read:workflows"),
            reads: Reads::Rows(Rows {
                columns: "id, name AS title, updated_at AS at, NULL AS day, false AS sealed, \
                     false AS canvas, '' AS body, proposed_by IS NOT NULL AS untrusted \
                     FROM (SELECT * FROM workflows WHERE user_id = :reader) workflows",
                shown: "proposed_by IS NULL",
                places: NEVER,
                called: None,
                inward: Inward {
                    by_reference: Some((
                        "SELECT id FROM workflows WHERE account_id = $1 AND EXISTS (\
                         SELECT 1 FROM unnest($2::text[]) link WHERE strpos(lower(concat_ws(' ', \
                         instructions, tool_arguments::text, steps::text)), right(link, 36)) > 0)",
                        "a step names it",
                    )),
                    by_id: &[],
                },
                // Each id in its steps, of whatever kind of record.
                outward: "SELECT name AS title, ARRAY(SELECT DISTINCT found[1] FROM regexp_matches( \
                     lower(concat_ws(' ', instructions, tool_arguments::text, steps::text)), \
                     '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', 'g') found)::varchar[] AS refs, \
                     '{}'::uuid[] AS notes, NULL::uuid AS project \
                     FROM workflows WHERE account_id = $1 AND id = $2",
                of: [Field::InStep, Field::Note],
                written: None,
            }),
        },
        Entry {
            kind: Kind::Address,
            name: "address",
            scope: None,
            reads: Reads::Shared(shared::ADDRESS),
        },
        Entry {
            kind: Kind::File,
            name: "file",
            scope: Some("read:notes"),
            reads: Reads::Shared(shared::FILE),
        },
    ]
});

static PROJECTS_SHOWN: LazyLock<String> =
    LazyLock::new(|| format!("archived_at IS NULL AND {PROJECT_SHOWN}"));

static PROJECTS_EXACTLY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "(lower(name) = lower($2) OR (EXISTS (SELECT 1 FROM unnest(other_names) n WHERE lower(n) = lower($2)) \
         AND NOT EXISTS (SELECT 1 FROM projects own WHERE own.account_id = $1 \
         AND own.archived_at IS NULL AND lower(own.name) = lower($2) AND {})))",
        PROJECT_SHOWN.replace("projects.", "own.")
    )
});

/// One of the app's own records, or an extension's by its extension, or what
/// records share.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Key {
    Core(Kind, Uuid),
    Record(String, Uuid),
    /// A web address, as [`web_address::key`] has it.
    Address(String),
}

impl Key {
    /// `aquamarine/note-<id>`, `note:<id>`, `<extension>/<record id>` or a
    /// web address.
    fn parse(text: &str) -> Option<Self> {
        if let Some(address) = web_address::key(text) {
            return Some(Self::Address(address));
        }
        let core = |kind: &str, id: &str| Some(Self::Core(Kind::of(kind)?, id.parse().ok()?));
        if let Some((kind, id)) = text.split_once(':') {
            return core(kind, id);
        }
        let (extension, id) = text.split_once('/')?;
        if extension == CORE {
            let (kind, id) = id.split_once('-')?;
            return core(kind, id);
        }
        record_links::extension_id(extension)
            .then(|| Some(Self::Record(extension.to_string(), id.parse().ok()?)))?
    }

    fn of(row: &Named) -> Result<Self, ApiError> {
        match (Kind::of(&row.kind), row.kind.split_once('/')) {
            (Some(kind), _) => Ok(Self::Core(kind, row.id)),
            (None, Some((extension, _))) => Ok(Self::Record(extension.to_string(), row.id)),
            _ => Err(ApiError::internal()),
        }
    }

    /// The reference other records store for it.
    fn reference(&self) -> String {
        match self {
            Self::Core(kind, id) => format!("{CORE}/{}-{id}", kind.name()),
            Self::Record(extension, id) => format!("{extension}/{id}"),
            Self::Address(address) => format!("https://{address}"),
        }
    }

    fn id(&self) -> Uuid {
        match self {
            Self::Core(_, id) | Self::Record(_, id) => *id,
            Self::Address(_) => Uuid::nil(),
        }
    }
}

/// Where a record stands among those of its kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Place {
    /// Still to come: the nearest first.
    Ahead,
    /// An open task without a day: the newest first, like what follows.
    Undated,
    Past,
}

/// How far ahead a repeating event's next time is looked for, in days, the
/// nearest first: a yearly one on 29 February can skip eight years.
const NEXT_WITHIN: [i64; 3] = [35, 400, 3_000];

/// When an event is next, or was last, and which of the two it is.
fn placed(
    row: &PgRow,
    starts: NaiveDateTime,
    rule: Option<&str>,
    zone: Tz,
) -> Result<(NaiveDateTime, Place), sqlx::Error> {
    let ends: NaiveDateTime = row.try_get("ends")?;
    let now = time::now();
    if rule.is_none() {
        let place = if ends > now {
            Place::Ahead
        } else {
            Place::Past
        };
        return Ok((starts, place));
    }
    let excluded: String = row.try_get("excluded_dates")?;
    let own: Option<String> = row.try_get("timezone")?;
    let zone = recurrence::zone(own.as_deref(), zone);
    let all_day: bool = row.try_get("all_day")?;
    let between = |from, to| {
        recurrence::occurrences(rule, &excluded, (starts, ends), all_day, (from, to), zone)
            .into_iter()
    };
    let next = NEXT_WITHIN
        .into_iter()
        .find_map(|days| between(now, now + TimeDelta::days(days)).next());
    if let Some((next, _)) = next {
        return Ok((next, Place::Ahead));
    }
    if starts > now {
        return Ok((starts, Place::Ahead));
    }
    let last = between(now - TimeDelta::days(400), now).next_back();
    Ok((last.map_or(starts, |(last, _)| last), Place::Past))
}

/// A record as an answer names it.
#[derive(Clone, Debug)]
pub(crate) struct Named {
    /// `note`, or `<extension>/<collection>`.
    kind: String,
    id: Uuid,
    pub(crate) title: String,
    at: NaiveDateTime,
    date: NaiveDate,
    place: Place,
    /// A task's, as it is stored.
    status: Option<String>,
    /// The rule of a task or event that repeats.
    repeats: Option<String>,
    /// Its text is end-to-end encrypted: the title is empty.
    sealed: bool,
    /// It is a clip, or a record that a public form filled in. A run finds
    /// synced tasks and events by their ids (`Outside::synced`).
    untrusted: bool,
    /// The record it belongs to, for one that has no screen of its own, such
    /// as the person of a gift.
    of: Option<String>,
    how: Vec<String>,
    passage: Option<String>,
}

impl Named {
    fn from_row(kind: Kind, row: &PgRow, ws: &Ws) -> Result<Self, sqlx::Error> {
        let zone = ws.zone;
        let mut at: NaiveDateTime = row.try_get("at")?;
        let day: Option<String> = row.try_get("day")?;
        let body: &str = row.try_get("body")?;
        let sealed: bool = row.try_get("sealed")?;
        let title: &str = row.try_get("title")?;
        let repeats = match kind {
            Kind::Task | Kind::Event => row
                .try_get::<Option<String>, _>("recurrence")?
                .filter(|rule| !params::blank(rule)),
            _ => None,
        };
        let mut place = Place::Past;
        let mut day = day.and_then(|day| day.parse().ok());
        if kind == Kind::Event {
            let all_day: bool = row.try_get("all_day")?;
            let own: Option<String> = row.try_get("timezone")?;
            let home = if all_day { ws.home } else { zone };
            (at, place) = placed(row, at, repeats.as_deref(), home)?;
            day = Some(recurrence::first_day(at, all_day, own.as_deref(), home));
        }
        let date = day.unwrap_or_else(|| time::date_in(at, zone));
        let mut status = None;
        if kind == Kind::Task {
            let stored: String = row.try_get("status")?;
            if !matches!(stored.as_str(), "done" | "wont_do") {
                if !row.try_get::<bool, _>("dated")? {
                    place = Place::Undated;
                } else if date >= time::today(zone) {
                    place = Place::Ahead;
                }
            }
            status = Some(stored);
        }
        Ok(Self {
            kind: kind.name().to_string(),
            id: row.try_get("id")?,
            title: if sealed { String::new() } else { short(title) },
            at,
            date,
            place,
            status,
            repeats,
            sealed,
            untrusted: row.try_get::<bool, _>("untrusted")? || marked_untrusted(body),
            of: None,
            how: Vec::new(),
            passage: None,
        })
    }

    /// Those that only share something last. By its place, then the nearest
    /// first or the newest first.
    fn order(&self) -> (bool, Place, i64, Uuid) {
        let at = self.at.and_utc().timestamp_micros();
        let at = if self.place == Place::Ahead { at } else { -at };
        let shares = shared::through(&self.how).is_some();
        (shares, self.place, at, self.id)
    }

    fn because(&mut self, how: &str) {
        if !self.how.iter().any(|h| h == how) {
            self.how.push(how.to_string());
        }
    }

    fn only_subtask(&self) -> bool {
        matches!(&self.how[..], [how] if how == SUBTASK)
    }

    fn blocks(&self) -> bool {
        self.how.iter().any(|how| how == BLOCKS)
    }

    fn json(&self) -> Value {
        if self.kind == Kind::Address.name() {
            return json!({ "kind": self.kind, "title": self.title });
        }
        let mut json = json!({
            "kind": self.kind,
            "id": self.id,
            "title": self.title,
            "date": self.date,
        });
        if self.sealed {
            json["title"] = Value::Null;
            json["encrypted"] = json!(true);
        }
        if let Some(status) = &self.status {
            json["status"] = json!(status);
        }
        if let Some(rule) = &self.repeats {
            json["repeats"] = json!(rule);
        }
        if self.untrusted {
            json["untrusted"] = json!(true);
        }
        if let Some(of) = &self.of {
            json["of"] = json!(of);
        }
        if !self.how.is_empty() {
            json["how"] = json!(self.how.join("; "));
        }
        if let Some(through) = shared::through(&self.how) {
            json["through"] = json!(through);
        }
        if let Some(passage) = &self.passage {
            json["passage"] = json!(passage);
        }
        json
    }
}

fn short(title: &str) -> String {
    let title = title.trim();
    match title.char_indices().nth(TITLE_CHARS) {
        Some((end, _)) => format!("{}…", &title[..end]),
        None if title.is_empty() => "Untitled".to_string(),
        None => title.to_string(),
    }
}

/// The connections of one kind, in their order, and how many there are.
struct Group {
    kind: String,
    rows: Vec<Named>,
    whole: usize,
}

impl Group {
    /// The first `each` of `rows`, out of `whole`. Rows that are only
    /// subtasks get half the places, and those that the others leave. A
    /// blocker takes the place of the last row that is neither.
    fn new(kind: String, mut rows: Vec<Named>, whole: usize, each: usize) -> Self {
        rows.sort_by_key(Named::order);
        let others = rows.iter().filter(|row| !row.only_subtask()).count();
        let places = each.saturating_sub(others).max(each / 2);
        let mut subtasks = 0;
        rows.retain(|row| {
            subtasks += usize::from(row.only_subtask());
            !row.only_subtask() || subtasks <= places
        });
        let left = rows.split_off(each.min(rows.len()));
        for blocker in left.into_iter().filter(Named::blocks) {
            let Some(last) = rows
                .iter()
                .rposition(|row| !row.blocks() && !row.only_subtask())
            else {
                break;
            };
            rows.remove(last);
            rows.push(blocker);
        }
        Self { kind, rows, whole }
    }
}

/// What is known about the subject itself.
struct Fact {
    json: Value,
    /// It ended, or happened on a day.
    earlier: bool,
}

impl From<Stated> for Fact {
    fn from(stated: Stated) -> Self {
        let doubt = stated.maybe_outdated();
        let Stated {
            mut json,
            earlier,
            clashes,
            ..
        } = stated;
        if !clashes.is_empty() {
            json["disagrees_with"] = json!(clashes);
        }
        if let Some(doubt) = doubt {
            json["maybe_outdated"] = doubt;
        }
        let quote = json["quote"].as_str().unwrap_or_default();
        json["quote"] = json!(LINK.replace_all(quote, "$1$2"));
        Self { json, earlier }
    }
}

/// Those that hold now and then the earlier ones, as many as an answer has.
fn fitting(facts: impl Iterator<Item = Fact>) -> Vec<Fact> {
    let (mut earlier, mut now): (Vec<Fact>, Vec<Fact>) = facts.partition(|fact| fact.earlier);
    now.truncate(CURRENT_FACTS);
    earlier.truncate(EARLIER_FACTS);
    now.append(&mut earlier);
    now
}

struct Connections {
    subject: Named,
    /// Those that hold now first.
    facts: Vec<Fact>,
    groups: Vec<Group>,
    /// The kinds the server holds only as ciphertext, which may link it.
    encrypted: Vec<String>,
}

impl Connections {
    fn more(&self) -> Map<String, Value> {
        self.groups
            .iter()
            .filter(|group| group.whole > group.rows.len())
            .map(|group| (group.kind.clone(), json!(group.whole - group.rows.len())))
            .collect()
    }

    fn json(&self) -> Value {
        let rows: Vec<Value> = self
            .groups
            .iter()
            .flat_map(|group| group.rows.iter().map(Named::json))
            .collect();
        let mut json = json!({ "record": self.subject.json(), "connections": rows });
        if !self.facts.is_empty() {
            let facts: Vec<&Value> = self.facts.iter().map(|fact| &fact.json).collect();
            json["facts"] = json!(facts);
        }
        let more = self.more();
        if !more.is_empty() {
            json["more"] = Value::Object(more);
        }
        if !self.encrypted.is_empty() {
            json["encrypted"] = json!(self.encrypted);
        }
        json
    }

    /// Takes rows off until the answer fits, so that a cut in the middle can't
    /// drop a row's `untrusted`: first the earlier facts, then the last rows of
    /// the largest kinds, then the other facts.
    fn fit(&mut self, chars: usize) {
        let size = |row: &Named| row.json().to_string().chars().count() + 1;
        let mut sizes: Vec<usize> = self
            .groups
            .iter()
            .map(|group| group.rows.iter().map(size).sum())
            .collect();
        let fact = |fact: &Fact| fact.json.to_string().chars().count() + 1;
        let mut facts: usize = self.facts.iter().map(fact).sum();
        while sizes.iter().sum::<usize>() + facts > chars {
            let Some(last) = self.facts.pop_if(|fact| fact.earlier) else {
                break;
            };
            facts -= fact(&last);
        }
        while sizes.iter().sum::<usize>() + facts > chars {
            let Some(largest) = (0..sizes.len()).max_by_key(|n| sizes[*n]) else {
                break;
            };
            let Some(row) = self.groups[largest].rows.pop() else {
                break;
            };
            sizes[largest] -= size(&row);
        }
        while facts > chars {
            let Some(last) = self.facts.pop() else { break };
            facts -= fact(&last);
        }
    }
}

enum Found {
    One(Box<Connections>),
    /// The records a name fits, and how many more there are.
    Several(Vec<Named>, usize),
}

impl Found {
    fn json(&self) -> Value {
        match self {
            Self::One(connections) => connections.json(),
            Self::Several(rows, more) => {
                let rows: Vec<Value> = rows.iter().map(Named::json).collect();
                let mut json = json!({ "candidates": rows });
                if *more > 0 {
                    json["more"] = json!(more);
                }
                json
            }
        }
    }
}

/// `GET /about?ref=`. `linking` leaves out what the record itself links.
async fn show(
    ctx: Ctx<AboutController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let ws = Ws::of(&ctx);
    let allows = |scope: &str| ctx.session.allows(scope);
    let reader = Reader {
        user: ctx.user.id,
        preferences: &ctx.account.preferences,
        allows: &allows,
    };
    let reference = params.text("ref");
    let _turn = turn().await;
    let mut conn = state.pool.acquire().await?;
    if params.present("linking") {
        return Ok(Json(linking(&mut conn, &ws, &reader, &reference).await?));
    }
    let limits = Limits {
        each: EACH,
        passages: true,
        inward: false,
        facts: true,
    };
    let found = about(&mut conn, &ws, &reader, &reference, limits).await?;
    Ok(Json(found.json()))
}

/// What links the record `reference`, for the app's screens.
pub(crate) async fn linking(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: &Reader<'_>,
    reference: &str,
) -> Result<Value, ApiError> {
    let limits = Limits {
        each: EACH_IN_APP,
        passages: false,
        inward: true,
        facts: false,
    };
    Ok(about(conn, ws, reader, reference, limits).await?.json())
}

/// The `LIKE` patterns of a transcript that holds a connection of
/// `collection`, from the tool's answer or a run's first message. Either is
/// JSON inside a JSON string, so `_` stands for the backslash of each quote.
pub(crate) fn kept_in_transcripts(extension: &str, collection: &str) -> Vec<String> {
    let kinds = match (extension, collection) {
        (CORE, "pages") => vec![Kind::Note.name().into(), Kind::Folder.name().into()],
        (CORE, "calendar_events") => vec![Kind::Event.name().into()],
        (CORE, _) => Vec::new(),
        _ => vec![like_escape(&format!("{extension}/{collection}"))],
    };
    let pattern = |kind: String| format!("%\"kind_\":_\"{kind}_\"%");
    kinds.into_iter().map(pattern).collect()
}

/// A record whose title a run was told.
struct Told {
    extension: String,
    collection: String,
    id: Uuid,
    /// By the tool, and not in the run's first message.
    asked: bool,
}

impl Told {
    /// `None` for a row without a title, and for a kind that is never
    /// encrypted.
    fn of(row: &Value, asked: bool) -> Option<Self> {
        row["title"].as_str()?;
        let kind = row["kind"].as_str()?;
        let (extension, collection) = match Kind::of(kind) {
            Some(Kind::Note | Kind::Folder) => (CORE, "pages"),
            Some(Kind::Event) => (CORE, "calendar_events"),
            Some(_) => return None,
            None => kind.split_once('/')?,
        };
        Some(Self {
            extension: extension.to_string(),
            collection: collection.to_string(),
            id: row["id"].as_str()?.parse().ok()?,
            asked,
        })
    }
}

/// Adds what `about` told in `stored`, a transcript or a question.
fn told(stored: &Value, found: &mut Vec<Told>) {
    let text = match stored {
        Value::Array(items) => return items.iter().for_each(|item| told(item, found)),
        Value::Object(map) => return map.values().for_each(|item| told(item, found)),
        Value::String(text) => text,
        _ => return,
    };
    let mut add = |json: &str, asked: bool| {
        // What follows the JSON is no part of it.
        let first = serde_json::Deserializer::from_str(json).into_iter().next();
        let Some(Ok::<Value, _>(mut answer)) = first else {
            return;
        };
        if !asked {
            answer = answer["connections"].take();
        }
        let rows = ["connections", "candidates"]
            .into_iter()
            .filter_map(|list| answer[list].as_array())
            .flatten();
        let sources = answer["facts"].as_array().into_iter().flatten();
        let sources = sources.map(|fact| &fact["source"]);
        found.extend(
            rows.chain([&answer["record"]])
                .chain(sources)
                .filter_map(|row| Told::of(row, asked)),
        );
    };
    if text.contains("<context>\n") {
        for context in text.split("<context>\n").skip(1) {
            add(context, false);
        }
    } else if (text.contains("\"connections\"") || text.contains("\"candidates\""))
        && let Some(start) = text.find('{')
    {
        add(&text[start..], true);
    }
}

/// Takes from `run`, which has ended, what `about` told it of records that
/// are end-to-end encrypted by now. A collection encrypted while the run
/// went on had nothing stored yet to clear. An answer that looked such a
/// record up goes too; one that was only told of it at the start stays.
pub(crate) async fn forget_sealed(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    let stored: Option<(Value, Option<Value>, Option<Value>)> = sqlx::query_as(
        "SELECT r.transcript, r.question, (SELECT jsonb_object_agg(i.extension_id, \
         jsonb_build_object('name', i.name, 'sealed', i.encrypted_collections)) \
         FROM extension_installs i WHERE i.account_id = r.account_id \
         AND i.encrypted_collections <> '{}'::jsonb) FROM ai_runs r \
         WHERE r.id = $1 AND r.status <> 'running'",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((transcript, question, Some(installs))) = stored else {
        return Ok(());
    };
    let mut found = Vec::new();
    told(&transcript, &mut found);
    told(&question.unwrap_or_default(), &mut found);
    let sealed = |t: &Told| !installs[&t.extension]["sealed"][&t.collection].is_null();
    found.retain(sealed);
    // One still in plain text, such as an event from Google Calendar, may stay.
    for table in ["pages", "calendar_events", "extension_records"] {
        let kept_in = |t: &Told| match t.extension.as_str() {
            CORE => t.collection == table,
            _ => table == "extension_records",
        };
        let ids: Vec<Uuid> = found.iter().filter(|t| kept_in(t)).map(|t| t.id).collect();
        if ids.is_empty() {
            continue;
        }
        let plain: Vec<Uuid> = sqlx::query_scalar(&format!(
            "SELECT id FROM {table} WHERE id = ANY($1) AND (ciphertext IS NULL OR ciphertext = '')"
        ))
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?;
        found.retain(|t| !kept_in(t) || !plain.contains(&t.id));
    }
    if let Some(looked_up) = found.iter().find(|t| t.asked) {
        let name = installs[&looked_up.extension]["name"].as_str();
        sqlx::query(&format!("UPDATE ai_runs SET {REMOVED} WHERE id = $1"))
            .bind(run)
            .bind(removed(name.unwrap_or_default()))
            .bind(time::now())
            .execute(&mut *conn)
            .await?;
    } else if !found.is_empty() {
        sqlx::query(&format!("UPDATE ai_runs SET {UNTOLD} WHERE id = $1"))
            .bind(run)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// The tool's answer.
pub(crate) async fn answer(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: &Reader<'_>,
    args: &Map<String, Value>,
) -> Result<Value, ApiError> {
    let subject = args.get("record").map(params::to_s).unwrap_or_default();
    let limits = Limits {
        each: EACH,
        passages: true,
        inward: false,
        facts: true,
    };
    let mut found = about(conn, ws, reader, &subject, limits).await?;
    if let Found::One(connections) = &mut found {
        connections.fit(ANSWER_CHARS);
    }
    Ok(found.json())
}

/// The connections of the record a run starts from, for its first message.
/// `None` when it has none, or the run may not read it.
pub(crate) async fn at_start(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: &Reader<'_>,
    reference: &str,
) -> Result<Option<Value>, ApiError> {
    let Some(key) = Key::parse(reference) else {
        return Ok(None);
    };
    let limits = Limits {
        each: EACH_AT_START,
        passages: false,
        inward: false,
        facts: false,
    };
    let mut lookup = Lookup::new(conn, ws, reader).await?;
    let key = lookup.kept(key);
    let Some(subject) = lookup.subject(&key).await? else {
        return Ok(None);
    };
    let found = lookup.connections(&key, subject, limits).await?;
    Ok((!found.groups.is_empty()).then(|| found.json()))
}

/// What the app's list of facts shows of a record.
#[derive(Default)]
pub(crate) struct Noted {
    /// The references that stand for the record.
    pub(crate) subjects: Vec<String>,
    pub(crate) title: String,
    /// What its own fields say.
    pub(crate) own: Vec<Own>,
    pub(crate) stated: Vec<Stated>,
    pub(crate) merges: Arc<Merges>,
}

/// What the notes say about `reference`, a record or `me`. Nothing for one that
/// is encrypted, or that the reader can't see. `unread` as in [`stated::of`].
pub(crate) async fn noted(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: &Reader<'_>,
    reference: &str,
    unread: bool,
) -> Result<Noted, ApiError> {
    let mut lookup = Lookup::new(conn, ws, reader).await?;
    let (subjects, title, own) = if reference == ME {
        let subjects = vec![stated::of_member(reader.user)];
        (subjects, String::new(), Vec::new())
    } else {
        let Some(key) = Key::parse(reference).map(|key| lookup.kept(key)) else {
            return Ok(Noted::default());
        };
        let subject = lookup
            .subject(&key)
            .await?
            .filter(|subject| !subject.sealed);
        let Some(subject) = subject else {
            return Ok(Noted::default());
        };
        let own = lookup.own(&key, &subject).await?;
        let subjects = lookup.merges.links(&key.reference());
        (subjects, subject.title, own)
    };
    let stated = lookup.stated(&subjects, unread).await?;
    Ok(Noted {
        subjects,
        title,
        own,
        stated,
        merges: lookup.merges,
    })
}

async fn about(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: &Reader<'_>,
    subject: &str,
    limits: Limits,
) -> Result<Found, ApiError> {
    let subject = params::strip(subject);
    let mut lookup = Lookup::new(conn, ws, reader).await?;
    if limits.facts && subject.eq_ignore_ascii_case(ME) {
        return Ok(Found::One(Box::new(lookup.me().await?)));
    }
    let key = match Key::parse(subject) {
        Some(key) => lookup.kept(key),
        None => {
            let Names { rows, whole, exact } = lookup.named(subject).await?;
            match &rows[..] {
                [] => return Err(ApiError::not_found()),
                [only] if whole == 1 && (exact || has_words(&only.title, subject)) => {
                    Key::of(only)?
                }
                _ => {
                    let more = whole - rows.len();
                    return Ok(Found::Several(rows, more));
                }
            }
        }
    };
    let row = lookup
        .subject(&key)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let found = lookup.connections(&key, row, limits).await?;
    // Nobody is told of an address that only others hold.
    if matches!(key, Key::Address(_)) && found.groups.is_empty() && found.encrypted.is_empty() {
        return Err(ApiError::not_found());
    }
    Ok(Found::One(Box::new(found)))
}

/// The records a name fits: the newest of them, and how many there are.
struct Names {
    rows: Vec<Named>,
    whole: usize,
    /// They are called so. Otherwise the name is only in theirs.
    exact: bool,
}

/// Whether `title` holds `name` as whole words, as "Lee Park" does "Lee" and
/// "Planning" doesn't "Ann".
fn has_words(title: &str, name: &str) -> bool {
    let (title, name) = (title.to_lowercase(), name.to_lowercase());
    title.match_indices(&name).any(|(at, _)| {
        let before = title[..at].chars().next_back();
        let after = title[at + name.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
    })
}

struct Lookup<'a> {
    conn: &'a mut PgConnection,
    ws: &'a Ws,
    reader: &'a Reader<'a>,
    at_rest: at_rest::Key,
    /// The extensions the reader may read.
    installs: Vec<Install>,
    /// The app's own encrypted collections.
    sealed: Vec<Kind>,
    merges: Arc<Merges>,
}

impl<'a> Lookup<'a> {
    async fn new(
        conn: &'a mut PgConnection,
        ws: &'a Ws,
        reader: &'a Reader<'a>,
    ) -> Result<Self, ApiError> {
        let mut installs = extensions::all(conn, ws.account_id).await?;
        let sealed = [(Kind::Note, "pages"), (Kind::Event, "calendar_events")]
            .into_iter()
            .filter(|(kind, collection)| {
                reader.reads(*kind) && installs.iter().any(|i| i.core() && i.encrypted(collection))
            })
            .map(|(kind, _)| kind)
            .collect();
        installs.retain(|install| reader.reads_install(install));
        let merges = Arc::new(identity::standing(conn, ws.account_id).await?);
        Ok(Self {
            conn,
            ws,
            reader,
            at_rest: encryption::key()?.clone(),
            installs,
            sealed,
            merges,
        })
    }

    /// The key of the record that `key` stands for.
    fn kept(&self, key: Key) -> Key {
        match key {
            Key::Core(kind, id) => Key::Core(kind, identity::kept_id(&self.merges, id)),
            Key::Record(extension, id) => {
                Key::Record(extension, identity::kept_id(&self.merges, id))
            }
            Key::Address(_) => key,
        }
    }

    fn records(&self, install: &Install, collection: &str) -> Records {
        Records {
            account_id: self.ws.account_id,
            zone: self.ws.zone,
            install: install.clone(),
            collection: collection.to_string(),
            keys: None,
            at_rest: self.at_rest.clone(),
            merges: self.merges.clone(),
        }
    }

    /// The record `key` names, or `None` when it is gone or not the
    /// reader's to see. An archived one is still found by its reference.
    async fn subject(&mut self, key: &Key) -> Result<Option<Named>, ApiError> {
        match key {
            Key::Core(kind, id) => {
                if !self.reader.reads(*kind) {
                    return Ok(None);
                }
                core_row(self.conn, self.ws, self.reader.user, *kind, *id).await
            }
            Key::Record(extension, id) => {
                let Some((install, collection)) = self.collection_of(extension, *id).await? else {
                    return Ok(None);
                };
                let kind = format!("{extension}/{collection}");
                if install.encrypted(&collection) {
                    return Ok(Some(Named {
                        kind,
                        id: *id,
                        title: String::new(),
                        at: NaiveDateTime::default(),
                        date: time::today(self.ws.zone),
                        place: Place::Past,
                        status: None,
                        repeats: None,
                        sealed: true,
                        untrusted: false,
                        of: None,
                        how: Vec::new(),
                        passage: None,
                    }));
                }
                let mut rows = self.opened(&install, &collection, &[*id]).await?;
                Ok(rows.pop())
            }
            Key::Address(address) => Ok(Some(Named {
                kind: Kind::Address.name().into(),
                id: key.id(),
                title: short(address),
                at: NaiveDateTime::default(),
                date: time::today(self.ws.zone),
                place: Place::Past,
                status: None,
                repeats: None,
                sealed: false,
                untrusted: false,
                of: None,
                how: Vec::new(),
                passage: None,
            })),
        }
    }

    /// The install and collection of an extension's record, when the reader
    /// may read them.
    async fn collection_of(
        &mut self,
        extension: &str,
        id: Uuid,
    ) -> Result<Option<(Install, String)>, ApiError> {
        let Some(install) = self
            .installs
            .iter()
            .find(|install| install.extension_id == extension)
            .cloned()
        else {
            return Ok(None);
        };
        let collection: Option<String> = sqlx::query_scalar(
            "SELECT collection FROM extension_records \
             WHERE account_id = $1 AND extension_id = $2 AND id = $3",
        )
        .bind(self.ws.account_id)
        .bind(extension)
        .bind(id)
        .fetch_optional(&mut *self.conn)
        .await?;
        Ok(collection
            .filter(|collection| install.collection(collection))
            .map(|collection| (install, collection)))
    }

    async fn opened(
        &mut self,
        install: &Install,
        collection: &str,
        ids: &[Uuid],
    ) -> Result<Vec<Named>, ApiError> {
        let shape = Shape::new(install, collection, self.ws.zone);
        let records = self.records(install, collection);
        extension_records::scan(self.conn, &records, Some(ids), None, move |record| {
            Some(shape.named(&record))
        })
        .await
    }

    /// The records called `name`, or when none is, those with `name` in
    /// theirs.
    async fn named(&mut self, name: &str) -> Result<Names, ApiError> {
        if name.is_empty() {
            return Err(ApiError::not_found());
        }
        let mut found: Vec<(bool, Named)> = Vec::new();
        let mut counts = [0_usize; 2];
        let once = calendar::shown(self.conn, self.ws.account_id, "id").await?;
        for (kind, rows) in listed() {
            let Some([called, exactly]) = rows.called else {
                continue;
            };
            if !self.reader.reads(kind) {
                continue;
            }
            let rows = sqlx::query(&format!(
                "SELECT *, count(*) FILTER (WHERE exact) OVER () AS exacts, \
                 count(*) FILTER (WHERE NOT exact) OVER () AS others \
                 FROM (SELECT {exactly} AS exact, {columns} \
                       WHERE account_id = $1 AND {shown} AND {called} {once}) named \
                 ORDER BY exact DESC, at DESC, id LIMIT {CANDIDATES}",
                columns = rows.columns(self.reader.user),
                shown = rows.shown,
                once = if kind == Kind::Event { &once } else { "" },
            ))
            .bind(self.ws.account_id)
            .bind(name)
            .bind(format!("%{}%", like_escape(name)))
            .fetch_all(&mut *self.conn)
            .await?;
            if let Some(row) = rows.first() {
                counts[0] += row.try_get::<i64, _>("exacts")? as usize;
                counts[1] += row.try_get::<i64, _>("others")? as usize;
            }
            for row in &rows {
                let named = Named::from_row(kind, row, self.ws)?;
                found.push((row.try_get("exact")?, named));
            }
        }
        for install in self.installs.clone() {
            for (collection, _) in titled(&install) {
                if install.encrypted(&collection) {
                    continue;
                }
                let shape = Shape::new(&install, &collection, self.ws.zone);
                let records = self.records(&install, &collection);
                let wanted = name.to_lowercase();
                let rows = extension_records::scan(
                    self.conn,
                    &records,
                    None,
                    None,
                    move |record: Opened| {
                        let title = shape.title(&record.data)?.trim().to_lowercase();
                        title
                            .contains(&wanted)
                            .then(|| (title == wanted, shape.named(&record)))
                    },
                )
                .await?;
                for (exact, named) in rows {
                    counts[usize::from(!exact)] += 1;
                    found.push((exact, named));
                }
            }
        }
        let exact = counts[0] > 0;
        let mut rows: Vec<Named> = found
            .into_iter()
            .filter(|(is, _)| *is == exact)
            .map(|(_, row)| row)
            .collect();
        rows.sort_by_key(|row| (Reverse(row.at), row.id));
        rows.truncate(CANDIDATES);
        Ok(Names {
            rows,
            whole: counts[usize::from(!exact)],
            exact,
        })
    }

    async fn connections(
        &mut self,
        key: &Key,
        subject: Named,
        limits: Limits,
    ) -> Result<Connections, ApiError> {
        let mut links = Links::default();
        let mut records: HashMap<String, HashMap<Uuid, Named>> = HashMap::new();
        let sealed = self.sealed.iter();
        let mut encrypted: Vec<String> = sealed.map(|kind| kind.name().to_string()).collect();
        let held = self.shared(key, &subject, &mut links).await?;
        for install in self.installs.clone() {
            let found = (&mut records, &mut encrypted);
            self.records_linking(&install, key, &subject, &held, limits, found)
                .await?;
        }
        if !limits.inward && !subject.sealed {
            let outward = self.outward(key, &subject).await?;
            for (reference, how) in self.of_any_kind(outward).await? {
                match Key::parse(&reference) {
                    Some(to) if to == *key => {}
                    Some(Key::Core(kind, id)) => {
                        let (ids, hows) = links.core.entry(kind).or_default();
                        ids.push(id);
                        hows.push(how);
                    }
                    Some(Key::Record(_, id)) => links.records.push((reference, id, how)),
                    _ => {}
                }
            }
            self.records_linked(&links.records, &mut records).await?;
        }

        let facts = match limits.facts && !subject.sealed {
            true => self.facts(key, &subject, &records).await?,
            false => Vec::new(),
        };

        let mut groups = Vec::new();
        for (kind, _) in listed() {
            if !self.reader.reads(kind) {
                continue;
            }
            let linked = links.core.remove(&kind).unwrap_or_default();
            if linked.0.is_empty() && inward(kind, key).is_empty() {
                continue;
            }
            let passage_of = limits
                .passages
                .then(|| Mention::new(key, &subject, &self.merges))
                .filter(|_| kind == Kind::Note);
            let group = self.group(kind, linked, key, limits, passage_of);
            groups.push(group.await?);
        }
        let mut kinds: Vec<_> = records.into_iter().collect();
        kinds.sort_by(|a, b| a.0.cmp(&b.0));
        for (kind, rows) in kinds {
            let rows: Vec<Named> = rows.into_values().collect();
            let whole = rows.len();
            groups.push(Group::new(kind, rows, whole, limits.each));
        }
        groups.retain(|group| group.whole > 0);
        Ok(Connections {
            subject,
            facts,
            groups,
            encrypted,
        })
    }

    /// What the notes say about the reader.
    async fn me(&mut self) -> Result<Connections, ApiError> {
        let subjects = [stated::of_member(self.reader.user)];
        Ok(Connections {
            subject: Named {
                kind: "member".into(),
                id: self.reader.user,
                title: "You".into(),
                at: NaiveDateTime::default(),
                date: time::today(self.ws.zone),
                place: Place::Past,
                status: None,
                repeats: None,
                sealed: false,
                untrusted: false,
                of: None,
                how: Vec::new(),
                passage: None,
            },
            facts: fitting(
                self.stated(&subjects, false)
                    .await?
                    .into_iter()
                    .map(Fact::from),
            ),
            groups: Vec::new(),
            encrypted: self.sealed.iter().map(|kind| kind.name().into()).collect(),
        })
    }

    /// What the notes say about the record that `subjects` stand for.
    async fn stated(&mut self, subjects: &[String], unread: bool) -> Result<Vec<Stated>, ApiError> {
        if !self.reader.reads(Kind::Note) {
            return Ok(Vec::new());
        }
        let today = time::today(self.ws.zone);
        let account = self.ws.account_id;
        let found = stated::of(self.conn, account, subjects, &self.merges, today, unread).await?;
        Ok(found)
    }

    /// What the fields of `subject` say about it.
    async fn own(&mut self, key: &Key, subject: &Named) -> Result<Vec<Own>, ApiError> {
        Ok(match key {
            Key::Core(Kind::Project, id) => {
                let names: Vec<String> = sqlx::query_scalar(
                    "SELECT unnest(other_names) FROM projects WHERE account_id = $1 AND id = $2",
                )
                .bind(self.ws.account_id)
                .bind(id)
                .fetch_all(&mut *self.conn)
                .await?;
                let own = |name: String| Own {
                    relation: "other_name",
                    value: facts::one_line(&name),
                    from: None,
                    event: false,
                };
                names.into_iter().map(own).collect()
            }
            Key::Core(..) | Key::Address(_) => return Ok(Vec::new()),
            // Whoever filled in the form wrote its fields.
            Key::Record(..) if subject.untrusted => Vec::new(),
            Key::Record(extension, id) => {
                let of = |install: &&Install| &install.extension_id == extension;
                let install = self.installs.iter().find(of).cloned();
                let (Some(install), Some((_, collection))) =
                    (install, subject.kind.split_once('/'))
                else {
                    return Ok(Vec::new());
                };
                let kind = subject.kind.clone();
                let records = self.records(&install, collection);
                let read = move |record: Opened| Some(facts::of_record(&kind, &record.data));
                let own =
                    extension_records::scan(self.conn, &records, Some(&[*id]), None, read).await?;
                own.into_iter().flatten().collect()
            }
        })
    }

    /// What the fields of `subject` and the notes say about it. `records` are
    /// those it links, for their names.
    async fn facts(
        &mut self,
        key: &Key,
        subject: &Named,
        records: &HashMap<String, HashMap<Uuid, Named>>,
    ) -> Result<Vec<Fact>, ApiError> {
        let own = self.own(key, subject).await?;
        let source = json!({ "kind": subject.kind, "id": subject.id, "title": subject.title });
        let found = own.into_iter().filter_map(|mut own| {
            if own.relation == "part_of" {
                let (_, id) = own.value.split_once('/')?;
                let id: Uuid = id.parse().ok()?;
                let named = records.values().find_map(|rows| rows.get(&id))?;
                own.value = named.title.clone();
            }
            let mut json = json!({ "relation": own.relation, "value": own.value });
            if let Some(from) = own.from {
                json["from"] = json!(from);
            }
            json["source"] = source.clone();
            Some(Fact {
                json,
                earlier: own.event,
            })
        });
        let subjects = self.merges.links(&key.reference());
        let stated = self.stated(&subjects, false).await?;
        Ok(fitting(found.chain(stated.into_iter().map(Fact::from))))
    }

    /// The app's own records that link `key`, and those in `linked`, which it
    /// links, less the subject itself.
    async fn group(
        &mut self,
        kind: Kind,
        (ids, hows): (Vec<Uuid>, Vec<String>),
        key: &Key,
        limits: Limits,
        mention: Option<Mention>,
    ) -> Result<Group, ApiError> {
        let each = limits.each;
        let found: String = inward(kind, key)
            .into_iter()
            // The screens list a note's and a project's own tasks apart,
            // and get neither a task's subtasks nor those it blocks.
            .filter(|(_, how)| kind != Kind::Task || *how == LINKS || !limits.inward)
            .zip(-3_i64..)
            .map(|((sql, how), n)| {
                format!("SELECT id, {n} AS n, '{how}' AS how FROM ({sql}) l (id) UNION ALL ")
            })
            .collect();
        let not_own = match key {
            Key::Core(of, _) if *of == kind => "WHERE id <> $3",
            _ => "",
        };
        // `Group::new` needs the first rows of each share.
        let sharing: Vec<&str> = shared::kinds().map(|(.., shared)| shared.how).collect();
        let (share, uncut) = match kind {
            Kind::Task => (
                format!("hows <@ ARRAY['{SUBTASK}'], '{BLOCKS}' = ANY(hows)"),
                "",
            ),
            // The row of a repeating event has only its first day.
            Kind::Event => ("recurrence IS NULL".into(), "OR recurrence IS NOT NULL"),
            _ => ("true".into(), ""),
        };
        let columns = kind.rows().columns(self.reader.user);
        let Rows {
            shown,
            places: [ahead, undated],
            ..
        } = kind.rows();
        let today = time::today(self.ws.zone).and_time(NaiveTime::MIN);
        let rows = sqlx::query(&format!(
            "SELECT * FROM (SELECT *, count(*) OVER () AS whole, row_number() OVER ( \
                 PARTITION BY {share}, hows <@ $9 ORDER BY {ahead} DESC, {undated} DESC, \
                 CASE WHEN {ahead} THEN at END, at DESC, id) AS nth \
               FROM (SELECT {columns} WHERE account_id = $1 AND {shown}) named \
               JOIN (SELECT id, array_agg(how ORDER BY n) AS hows FROM ( \
                   {found} SELECT id, n, how \
                   FROM unnest($4::uuid[], $5::text[]) WITH ORDINALITY l (id, how, n) \
                 ) found {not_own} GROUP BY id) found USING (id)) ranked \
             WHERE nth <= {each} {uncut}"
        ))
        .bind(self.ws.account_id)
        .bind(self.merges.links(&key.reference()))
        .bind(key.id())
        .bind(&ids)
        .bind(&hows)
        .bind(time::local(self.ws.zone, today))
        .bind(today)
        .bind(time::now())
        .bind(&sharing)
        .fetch_all(&mut *self.conn)
        .await?;
        let whole = match rows.first() {
            Some(row) => row.try_get::<i64, _>("whole")? as usize,
            None => 0,
        };
        let mut named = Vec::with_capacity(rows.len());
        for row in &rows {
            let mut one = Named::from_row(kind, row, self.ws)?;
            for how in row.try_get::<Vec<String>, _>("hows")? {
                one.because(&how);
            }
            if let Some(mention) = &mention {
                let body: &str = row.try_get("body")?;
                one.passage = if row.try_get("canvas")? {
                    mention.passage(&canvas::search_text(body))
                } else {
                    mention.passage(body)
                };
            }
            named.push(one);
        }
        Ok(Group::new(kind.name().to_string(), named, whole, each))
    }

    /// The records of `install` that link `key` or hold any of `held`. Opens only the collections
    /// with a field that can. A screen gets none that belong to the subject,
    /// such as a person's own gifts, which their page lists.
    async fn records_linking(
        &mut self,
        install: &Install,
        key: &Key,
        subject: &Named,
        held: &Things,
        limits: Limits,
        (records, encrypted): (&mut HashMap<String, HashMap<Uuid, Named>>, &mut Vec<String>),
    ) -> Result<(), ApiError> {
        let to = key.reference();
        let within = match key {
            Key::Record(..) => subject
                .kind
                .split_once('/')
                .map(|(_, collection)| collection),
            Key::Core(..) | Key::Address(_) => None,
        };
        for collection in install.collection_names() {
            let Some(schema) = install.schema_for(collection) else {
                continue;
            };
            let links = record_links::may_link(schema, &to, within);
            let shares = held.may_be_in(schema);
            if !links && !shares {
                continue;
            }
            let kind = format!("{}/{collection}", install.extension_id);
            if install.encrypted(collection) {
                encrypted.push(kind);
                continue;
            }
            let shape = Shape::new(install, collection, self.ws.zone);
            let (to, within) = (to.clone(), within.map(str::to_string));
            let opened = self.records(install, collection);
            let mut holding = Some(self.merges.group(&key.id().to_string()));
            let held = if shares {
                held.clone()
            } else {
                Things::default()
            };
            if shares {
                holding = holding
                    .zip(held.needles())
                    .map(|(ids, held)| [ids, held].concat());
            }
            let own = key.id();
            let rows = extension_records::scan(self.conn, &opened, None, holding, move |record| {
                let fields: Vec<String> = shape
                    .links(&record)
                    .into_iter()
                    .filter(|link| link.to == to)
                    .filter(|link| !limits.inward || !shape.belongs(link))
                    .filter(|link| link.collection.is_none() || link.collection == within)
                    .map(|link| format!("links to it in {}", link.field))
                    .collect();
                let both = match record.id == own {
                    true => Vec::new(),
                    false => shape.shares(&held, &record),
                };
                (!fields.is_empty() || !both.is_empty()).then(|| {
                    let mut named = shape.named(&record);
                    named.how = fields;
                    (named, both)
                })
            })
            .await?;
            let all = matches!(key, Key::Address(_));
            let sharing: HashMap<Uuid, _> = shared::connected(&rows, all)
                .map(|(named, hows)| (named.id, hows))
                .collect();
            let rows: Vec<(Uuid, Named)> = rows
                .into_iter()
                .filter_map(|(mut named, _)| {
                    for how in sharing.get(&named.id).into_iter().flatten() {
                        named.because(how);
                    }
                    (!named.how.is_empty()).then_some((named.id, named))
                })
                .collect();
            if !rows.is_empty() {
                records.entry(kind).or_default().extend(rows);
            }
        }
        Ok(())
    }

    /// The references `subject` holds, each with how it is connected.
    async fn outward(
        &mut self,
        key: &Key,
        subject: &Named,
    ) -> Result<Vec<(String, String)>, ApiError> {
        match key {
            Key::Core(kind, id) => {
                let holder = held(self.conn, self.ws.account_id, *kind, *id).await?;
                Ok(holder
                    .into_iter()
                    .flat_map(|holder| holder.held)
                    .map(|held| (held.reference, held.field.how().to_string()))
                    .collect())
            }
            Key::Record(extension, id) => {
                let install = self
                    .installs
                    .iter()
                    .find(|install| &install.extension_id == extension)
                    .cloned();
                let (Some(install), Some((_, collection))) =
                    (install, subject.kind.split_once('/'))
                else {
                    return Ok(Vec::new());
                };
                let shape = Shape::new(&install, collection, self.ws.zone);
                let records = self.records(&install, collection);
                let links = extension_records::scan(
                    self.conn,
                    &records,
                    Some(&[*id]),
                    None,
                    move |record| Some(shape.links(&record)),
                )
                .await?;
                self.in_their_collections(links.into_iter().flatten().collect())
                    .await
            }
            Key::Address(_) => Ok(Vec::new()),
        }
    }

    /// The links, with those that are an id alone, as a workflow's step has it,
    /// as links to a record of each kind that the reader may read. Those that
    /// are none are never found.
    async fn of_any_kind(
        &mut self,
        links: Vec<(String, String)>,
    ) -> Result<Vec<(String, String)>, ApiError> {
        let (bare, mut links): (Vec<_>, Vec<_>) = links
            .into_iter()
            .partition(|(reference, _)| Uuid::parse_str(reference).is_ok());
        if bare.is_empty() {
            return Ok(links);
        }
        let ids: Vec<(Uuid, String)> = bare
            .into_iter()
            .filter_map(|(id, how)| Some((identity::kept_id(&self.merges, id.parse().ok()?), how)))
            .collect();
        let extensions: Vec<&String> = self.installs.iter().map(|i| &i.extension_id).collect();
        let records: Vec<(Uuid, String)> = sqlx::query_as(
            "SELECT id, extension_id FROM extension_records \
             WHERE account_id = $1 AND id = ANY($2) AND extension_id = ANY($3)",
        )
        .bind(self.ws.account_id)
        .bind(ids.iter().map(|(id, _)| *id).collect::<Vec<_>>())
        .bind(&extensions)
        .fetch_all(&mut *self.conn)
        .await?;
        for (id, how) in ids {
            links.extend(listed().map(|(kind, _)| (Key::Core(kind, id).reference(), how.clone())));
            let of = records.iter().filter(|(of, _)| *of == id);
            links.extend(of.map(|(_, extension)| (format!("{extension}/{id}"), how.clone())));
        }
        Ok(links)
    }

    /// The links whose target is in the collection its field declares.
    async fn in_their_collections(
        &mut self,
        links: Vec<Link>,
    ) -> Result<Vec<(String, String)>, ApiError> {
        let mut targets: HashMap<String, Option<String>> = HashMap::new();
        for link in &links {
            match Key::parse(&link.to) {
                Some(Key::Core(..)) => {
                    targets.insert(link.to.clone(), None);
                }
                Some(Key::Record(extension, id)) => {
                    if let Some((_, collection)) = self.collection_of(&extension, id).await? {
                        targets.insert(link.to.clone(), Some(collection));
                    }
                }
                Some(Key::Address(_)) | None => {}
            }
        }
        Ok(record_links::found(links, &targets)
            .into_iter()
            .map(|link| (link.to, format!("it links to this in {}", link.field)))
            .collect())
    }

    /// Adds the records the subject links, of extensions the reader may read.
    async fn records_linked(
        &mut self,
        linked: &[(String, Uuid, String)],
        records: &mut HashMap<String, HashMap<Uuid, Named>>,
    ) -> Result<(), ApiError> {
        if linked.is_empty() {
            return Ok(());
        }
        let ids: Vec<Uuid> = linked.iter().map(|(_, id, _)| *id).collect();
        let places: Vec<(String, String, Vec<Uuid>)> = sqlx::query_as(
            "SELECT extension_id, collection, array_agg(id) FROM extension_records \
             WHERE account_id = $1 AND id = ANY($2) GROUP BY extension_id, collection",
        )
        .bind(self.ws.account_id)
        .bind(&ids)
        .fetch_all(&mut *self.conn)
        .await?;
        for (extension, collection, ids) in places {
            let install = self
                .installs
                .iter()
                .find(|install| {
                    install.extension_id == extension && install.collection(&collection)
                })
                .cloned();
            let Some(install) = install.filter(|install| !install.encrypted(&collection)) else {
                continue;
            };
            let ids: Vec<Uuid> = ids
                .into_iter()
                .filter(|id| {
                    let reference = format!("{extension}/{id}");
                    linked.iter().any(|(to, ..)| *to == reference)
                })
                .collect();
            for named in self.opened(&install, &collection, &ids).await? {
                let kind = records.entry(named.kind.clone()).or_default();
                let row = kind.entry(named.id).or_insert(named);
                for (_, id, how) in linked {
                    if *id == row.id {
                        row.because(how);
                    }
                }
            }
        }
        Ok(())
    }
}

/// What the subject links, each with how it is connected.
#[derive(Default)]
struct Links {
    core: HashMap<Kind, (Vec<Uuid>, Vec<String>)>,
    /// Those of extensions.
    records: Vec<(String, Uuid, String)>,
}

/// One of the app's own records, archived or not.
async fn core_row(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: Uuid,
    kind: Kind,
    id: Uuid,
) -> Result<Option<Named>, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {} WHERE account_id = $1 AND id = $2",
        kind.rows().columns(reader)
    ))
    .bind(ws.account_id)
    .bind(id)
    .fetch_optional(conn)
    .await?;
    Ok(row.map(|row| Named::from_row(kind, &row, ws)).transpose()?)
}

const LINKS: &str = "links to it";
const SUBTASK: &str = "is a subtask of it";
const BLOCKS: &str = "blocks it";
const HAS_AS_NOTE: &str = "has it as its note";

/// The queries of [`Inward`] for the `kind` rows that link `to`, each with how.
fn inward(kind: Kind, to: &Key) -> Vec<(&'static str, &'static str)> {
    let Inward {
        by_reference,
        by_id,
    } = &kind.rows().inward;
    if matches!(to, Key::Address(_)) {
        return Vec::new();
    }
    let of = |wanted: Kind| matches!(to, Key::Core(kind, _) if *kind == wanted);
    let by_id = by_id.iter().filter(|(target, ..)| of(*target));
    by_reference
        .iter()
        .copied()
        .chain(by_id.map(|(_, sql, how)| (*sql, *how)))
        .collect()
}

/// The notes that hold `reference`, by id, sealed or archived ones too.
pub(crate) async fn notes_holding(
    conn: &mut PgConnection,
    account: Uuid,
    reference: &str,
) -> Result<Vec<Uuid>, sqlx::Error> {
    match Key::parse(reference) {
        Some(key) => holding(conn, account, &[Kind::Note], &key).await,
        None => Ok(Vec::new()),
    }
}

/// Whether a note, a task or an event links the app's own record `id`, or
/// has it as its parent or blocker.
pub(crate) async fn linked(
    conn: &mut PgConnection,
    account: Uuid,
    kind: Kind,
    id: Uuid,
) -> Result<bool, sqlx::Error> {
    let from = [Kind::Note, Kind::Task, Kind::Event];
    let found = holding(conn, account, &from, &Key::Core(kind, id)).await?;
    Ok(!found.is_empty())
}

async fn holding(
    conn: &mut PgConnection,
    account: Uuid,
    from: &[Kind],
    key: &Key,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let links = identity::standing(conn, account)
        .await?
        .links(&key.reference());
    let mut found = Vec::new();
    for (sql, _) in from.iter().flat_map(|kind| inward(*kind, key)) {
        let ids: Vec<Uuid> = sqlx::query_scalar(sql)
            .bind(account)
            .bind(&links)
            .bind(key.id())
            .fetch_all(&mut *conn)
            .await?;
        found.extend(ids);
    }
    Ok(found)
}

/// Where one of the app's own records keeps a reference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Field {
    Text,
    Note,
    Project,
    Step,
    Parent,
    Blocker,
    InStep,
}

impl Field {
    fn how(self) -> &'static str {
        match self {
            Self::Text => "it links to this",
            Self::Note => "its note",
            Self::Project => "its project",
            Self::Step => "the note of one of its steps",
            Self::Parent => "its parent task",
            Self::Blocker => BLOCKS,
            Self::InStep => "one of its steps names this",
        }
    }
}

#[derive(Debug)]
pub(crate) struct Held {
    pub(crate) field: Field,
    pub(crate) reference: String,
}

pub(crate) struct Holder {
    /// Empty when it is end-to-end encrypted.
    pub(crate) title: String,
    pub(crate) held: Vec<Held>,
}

/// One of the app's own records and the references it holds, each to the kept
/// record where it was made to one that a merge hides.
pub(crate) async fn held(
    conn: &mut PgConnection,
    account: Uuid,
    kind: Kind,
    id: Uuid,
) -> Result<Option<Holder>, sqlx::Error> {
    let Some(row) = sqlx::query(kind.rows().outward)
        .bind(account)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Ok(None);
    };
    let mut refs: Vec<String> = row.try_get("refs")?;
    if !refs.is_empty() {
        let merges = identity::standing(conn, account).await?;
        identity::follow_refs(&merges, &mut refs);
    }
    let notes: Vec<Uuid> = row.try_get("notes")?;
    let project: Option<Uuid> = row.try_get("project")?;
    let [of_ref, of_note] = kind.rows().of;
    let core = |field: Field, kind: Kind, id: Uuid| Held {
        field,
        reference: Key::Core(kind, id).reference(),
    };
    let mut held: Vec<Held> = refs
        .into_iter()
        .map(|reference| Held {
            field: of_ref,
            reference: reference.trim().to_string(),
        })
        .collect();
    held.extend(notes.into_iter().map(|id| core(of_note, Kind::Note, id)));
    held.extend(project.map(|id| core(Field::Project, Kind::Project, id)));
    if kind == Kind::Task {
        let parent: Option<Uuid> = row.try_get("parent_id")?;
        let blockers: Vec<Uuid> = row.try_get("blocked_by")?;
        held.extend(parent.map(|id| core(Field::Parent, Kind::Task, id)));
        held.extend(
            blockers
                .into_iter()
                .map(|id| core(Field::Blocker, Kind::Task, id)),
        );
    }
    Ok(Some(Holder {
        title: row.try_get("title")?,
        held,
    }))
}

/// The collections a manifest's `references` names records of, each with
/// its title field.
fn titled(install: &Install) -> Vec<(String, String)> {
    let mut seen = HashSet::new();
    install
        .declaration
        .get("references")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let collection = entry.get("collection")?.as_str()?;
            let title = entry.get("title")?.as_str()?;
            (install.collection(collection) && seen.insert(collection))
                .then(|| (collection.to_string(), title.to_string()))
        })
        .collect()
}

/// How a collection's records are named and what they link.
struct Shape {
    extension: String,
    collection: String,
    schema: Value,
    title: Option<String>,
    /// The extension's collections whose records have a title of their own.
    titled: HashSet<String>,
    zone: Tz,
}

/// Where a record without a declared title keeps what names it.
const TITLES: [&str; 3] = ["title", "name", "summary"];

impl Shape {
    fn new(install: &Install, collection: &str, zone: Tz) -> Self {
        let titled = titled(install);
        Self {
            extension: install.extension_id.clone(),
            collection: collection.to_string(),
            schema: install.schema_for(collection).cloned().unwrap_or_default(),
            title: titled
                .iter()
                .find(|(of, _)| of == collection)
                .map(|(_, title)| title.clone()),
            titled: titled.into_iter().map(|(of, _)| of).collect(),
            zone,
        }
    }

    fn title<'d>(&self, data: &'d Value) -> Option<&'d str> {
        let declared = self.title.as_deref();
        declared
            .into_iter()
            .chain(TITLES)
            .filter_map(|field| data.get(field)?.as_str())
            .find(|title| !title.trim().is_empty())
    }

    fn links(&self, record: &Opened) -> Vec<Link> {
        let from = format!("{}/{}", self.extension, record.id);
        record_links::links(&from, &self.schema, &record.data)
    }

    /// Whether `link` says which record this one belongs to, such as the
    /// person of a gift: this one has no page of its own, and the field takes
    /// only records of its extension that have one.
    fn belongs(&self, link: &Link) -> bool {
        let collection = link.collection.as_ref();
        !self.titled.contains(&self.collection)
            && collection.is_some_and(|of| self.titled.contains(of))
            && link.to.starts_with(&format!("{}/", self.extension))
    }

    fn named(&self, record: &Opened) -> Named {
        // A record's own day, such as when an interaction happened, says more
        // than when it was last edited.
        let day: Option<NaiveDate> = record
            .data
            .get("date")
            .and_then(Value::as_str)
            .and_then(|day| day.get(..10)?.parse().ok());
        let mut links = self.links(record).into_iter();
        let of = links.find(|link| self.belongs(link)).map(|link| link.to);
        Named {
            kind: format!("{}/{}", self.extension, self.collection),
            id: record.id,
            title: match self.title(&record.data) {
                Some(title) => short(title),
                None => self.collection.replace('_', " "),
            },
            at: day
                .and_then(|day| day.and_hms_opt(0, 0, 0))
                .map_or(record.updated_at, |at| time::local(self.zone, at)),
            date: day.unwrap_or_else(|| time::date_in(record.updated_at, self.zone)),
            place: if day.is_some_and(|day| day >= time::today(self.zone)) {
                Place::Ahead
            } else {
                Place::Past
            },
            status: None,
            repeats: None,
            sealed: false,
            untrusted: record.untrusted,
            of,
            how: Vec::new(),
            passage: None,
        }
    }
}

/// Finds the line of a note that links the subject.
struct Mention {
    needles: Vec<String>,
    /// The web address, when the subject is one.
    address: Option<String>,
}

static LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!?\[([^\]]*)\]\([^)]*\)|\[\[(?:[^\]|]*\|)?([^\]]*)\]\]").unwrap()
});

impl Mention {
    fn new(key: &Key, subject: &Named, merges: &Merges) -> Self {
        let links = merges.links(&key.reference());
        let mut needles: Vec<String> = links.iter().map(|to| format!("aquamarine:{to}")).collect();
        if matches!(key, Key::Core(Kind::Note, _)) && !subject.sealed {
            let title = subject.title.to_lowercase();
            match title.strip_suffix('…') {
                Some(start) => needles.push(format!("[[{start}")),
                None => needles.extend(["]]", "|", "#"].map(|end| format!("[[{title}{end}"))),
            }
        }
        let address = match key {
            Key::Address(address) => Some(address.clone()),
            _ => None,
        };
        Self { needles, address }
    }

    fn passage(&self, body: &str) -> Option<String> {
        if let Some(address) = &self.address {
            return of_address(address, body);
        }
        let line = body.lines().find(|line| {
            let line = line.to_lowercase();
            self.needles.iter().any(|needle| line.contains(needle))
        })?;
        let lower = line.to_lowercase();
        let at = self.needles.iter().find_map(|needle| lower.find(needle))?;
        let before = lower[..at]
            .chars()
            .count()
            .saturating_sub(PASSAGE_CHARS / 3);
        // Cut the line near the link first: a line can be a whole document.
        let near: String = line.chars().skip(before).take(PASSAGE_CHARS * 3).collect();
        let text = LINK.replace_all(&near, "$1$2");
        let text = text.trim_start_matches(['#', '-', '*', '>', ' ']).trim();
        Some(match text.char_indices().nth(PASSAGE_CHARS) {
            Some((end, _)) => format!("{}…", &text[..end]),
            None => text.to_string(),
        })
    }
}

/// The user name in an address, and the scheme before it.
static USER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(https?://)[^/\s?#]*@").unwrap());

/// The line of `body` with the address, cut as [`Mention::passage`] cuts one.
fn of_address(address: &str, body: &str) -> Option<String> {
    let line = body.lines().find(|line| {
        let keys = web_address::keys_in(line);
        keys.iter().any(|key| key == address)
    })?;
    let text = USER.replace_all(line, "$1");
    let text = LINK.replace_all(&text, "$1$2");
    let text = text.trim_start_matches(['#', '-', '*', '>', ' ']).trim();
    Some(match text.char_indices().nth(PASSAGE_CHARS) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_subject_is_a_reference_only_when_it_ends_in_a_record_id() {
        let id = Uuid::from_u128(7);
        let note = Some(Key::Core(Kind::Note, id));
        for (text, expected) in [
            (format!("aquamarine/note-{id}"), note.clone()),
            (format!("note:{id}"), note),
            (
                format!("people/{id}"),
                Some(Key::Record("people".into(), id)),
            ),
            (format!("person:{id}"), None),
            (format!("aquamarine/{id}"), None),
            ("note: buy milk".into(), None),
            ("and/or".into(), None),
            (
                "https://Tides.example/moon/".into(),
                Some(Key::Address("tides.example/moon".into())),
            ),
            ("Lee Park".into(), None),
        ] {
            assert_eq!(Key::parse(&text), expected, "{text}");
        }
    }

    #[test]
    fn a_passage_is_the_text_of_the_line_with_the_link() {
        let id = Uuid::from_u128(7);
        let mention = Mention {
            needles: vec![format!("aquamarine:people/{id}"), "[[trip|".into()],
            address: None,
        };
        let link = format!("[@Lee](aquamarine:people/{id})");
        for (body, expected) in [
            (
                format!("# Week\n- Lunch with {link} on [the pier](https://a.test)\n"),
                Some("Lunch with @Lee on the pier".to_string()),
            ),
            (
                "Before\nSee [[Trip|our trip]] soon".into(),
                Some("See our trip soon".into()),
            ),
            ("Lee came by".into(), None),
        ] {
            assert_eq!(mention.passage(&body), expected, "{body}");
        }
        let long = format!("{} {link} {}", "é".repeat(5_000), "after ".repeat(100));
        let passage = mention.passage(&long).unwrap();
        assert!(passage.chars().count() <= PASSAGE_CHARS + 1, "{passage}");
        assert!(passage.contains("é @Lee after"), "{passage}");
    }

    #[test]
    fn a_link_to_a_longer_title_is_no_link_to_the_note() {
        let id = Uuid::from_u128(7);
        let link = |title: &str, body: &str| {
            let subject = named(Kind::Note.name(), id, title);
            Mention::new(&Key::Core(Kind::Note, id), &subject, &Merges::default()).passage(body)
        };
        for body in ["[[Trip]]", "[[Trip|Trip]]"] {
            assert_eq!(link("Trip", body).as_deref(), Some("Trip"), "{body}");
        }
        assert!(link("Trip", "[[Trip#Food]]").is_some());
        assert_eq!(link("Trip", "[[Trip to Rome]]"), None);
        assert!(link("Trip to…", "[[Trip to Rome]]").is_some());
    }

    fn named(kind: &str, id: Uuid, title: &str) -> Named {
        Named {
            kind: kind.into(),
            id,
            title: title.into(),
            at: NaiveDateTime::default(),
            date: NaiveDate::default(),
            place: Place::Past,
            status: None,
            repeats: None,
            sealed: false,
            untrusted: true,
            of: None,
            how: Vec::new(),
            passage: None,
        }
    }

    #[test]
    fn an_answer_too_long_for_a_model_drops_the_last_of_the_largest_kind_and_counts_them() {
        let row = |kind: &str, n: u32| Named {
            at: NaiveDateTime::default() + TimeDelta::days(i64::from(n)),
            ..named(kind, Uuid::from_u128(u128::from(n)), &"t".repeat(100))
        };
        let group = |kind: &str, n: u32| {
            let rows = (0..n).map(|n| row(kind, n)).collect();
            Group::new(kind.into(), rows, n as usize, 20)
        };
        let mut found = Connections {
            subject: row("project", 99),
            facts: Vec::new(),
            groups: vec![group("note", 30), group("task", 2)],
            encrypted: Vec::new(),
        };
        found.fit(2_000);
        let json = found.json();
        assert!(json["connections"].to_string().chars().count() <= 2_002);
        let kept = found.groups[0].rows.len();
        assert_eq!(json["more"], json!({ "note": 30 - kept }));
        assert_eq!(found.groups[0].rows[0].id, Uuid::from_u128(29));
        assert_eq!(found.groups[1].rows.len(), 2);
    }
}
