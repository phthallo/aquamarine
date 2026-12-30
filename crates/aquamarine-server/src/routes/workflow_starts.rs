//! What starts a workflow: its rows of `workflow_starts`. Any one of them
//! starts it. A workflow with none starts only from "Run now".
use std::collections::{BTreeSet, HashMap};

use aquamarine_core::api::ai::{WorkflowBlocks, WorkflowRecord};
use chrono::{Datelike, NaiveDateTime, NaiveTime, TimeDelta, Timelike};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::extensions::{self, CORE};
use super::workflow_conditions::{self, Clock};
use crate::changes::{Changes, EXTENSION_RECORD};
use crate::{ApiError, params, presence, tags, time};

/// The kinds of trigger `GET /ai/settings` answers as `workflow_triggers`.
/// `manual` is a workflow with no start.
pub(crate) const TRIGGERS: &[&str] = &[
    "manual", "schedule", "interval", "change", "call", "relative", "presence",
];

/// The kinds a start may have. `Call` lets an outside client ask the
/// workflow to run (`workflows::ask`). `Relative` starts a set time before
/// or after a record's date ([`ANCHORS`]). `Presence` starts when the
/// owner's presence changes ([`presence::CHANGES`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Schedule,
    Interval,
    Change,
    Call,
    Relative,
    Presence,
}

impl Kind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Schedule => "schedule",
            Self::Interval => "interval",
            Self::Change => "change",
            Self::Call => "call",
            Self::Relative => "relative",
            Self::Presence => "presence",
        }
    }

    pub(crate) fn parse(text: &str) -> Option<Self> {
        match text {
            "schedule" => Some(Self::Schedule),
            "interval" => Some(Self::Interval),
            "change" => Some(Self::Change),
            "call" => Some(Self::Call),
            "relative" => Some(Self::Relative),
            "presence" => Some(Self::Presence),
            _ => None,
        }
    }

    /// Whether time starts it.
    pub(crate) fn timed(self) -> bool {
        matches!(self, Self::Schedule | Self::Interval)
    }
}
/// The record kinds a change start may watch, as `changes.record_type` names
/// them, each with the scope a token needs to write one, its label and the
/// collection whose sealing hides its text.
pub(crate) const RECORDS: [(&str, &str, &str, &str); 3] = [
    ("Task", "write:tasks", "task", "tasks"),
    (
        "CalendarEvent",
        "write:calendar",
        "calendar event",
        "calendar_events",
    ),
    ("Page", "write:notes", "note", "pages"),
];
/// A project, whose only start is one made by hand in the app
/// (`workflows::MATCHES`). The form's menu doesn't offer it (`blocks`): the
/// ready-made Kickoff brings it.
pub(crate) const PROJECT: &str = "Project";
/// What a change start may watch for, as `changes.action` names it.
const ACTIONS: [&str; 3] = ["created", "updated", "deleted"];
/// A task's update that finished it: a `changes` row with `action` `updated`
/// and `finished` set.
pub(crate) const COMPLETED: &str = "completed";
/// What a run's prompt names a change that gave a record a tag. A start's
/// `on_action` for it is this, a colon and the tag's name ([`tag_of`]): an
/// older app sends an `on_action` it does not know back as it is, and would
/// drop a field.
pub(crate) const TAGGED: &str = "tagged";
pub(crate) const MAX_STARTS: usize = 5;
/// The codes `days` may list, Monday first.
const DAY_CODES: [&str; 7] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
/// An interval is at least an hour and at most a week.
const MAX_EVERY_HOURS: i64 = 168;

pub(crate) const NOT_A_RECORD: &str = "On record must be Task, CalendarEvent or Page";
const NOT_A_START_RECORD: &str =
    "On record must be Task, CalendarEvent, Page, Project or ExtensionRecord";
const NO_COLLECTION: &str =
    "A start on ExtensionRecord needs the extension_id and collection of an installed extension";
pub(crate) const OLD_FIELDS: &str =
    "Send starts in place of trigger, days, run_at, every_hours, on_record and on_action";
/// The fields a workflow had before it had starts, which a write may no
/// longer send.
pub(crate) const OLD_FIELD_NAMES: [&str; 6] = [
    "trigger",
    "days",
    "run_at",
    "every_hours",
    "on_record",
    "on_action",
];

/// What a relative start counts from, each with the record kind it fires
/// for and the action a run's prompt names: an event's start, an event's
/// end (not a task's block), a task's due time (its scheduled time, or its
/// due day when work starts), and the midnight after its due day, on the
/// workspace's clock. Done tasks and all-day events never fire.
pub(crate) const ANCHORS: [(&str, &str, &str); 4] = [
    ("event_start", "CalendarEvent", "starting"),
    ("event_end", "CalendarEvent", "ended"),
    ("task_due", "Task", "due"),
    ("task_overdue", "Task", "overdue"),
];
/// A relative start is at most a week before or after its record's date.
pub(crate) const MAX_OFFSET_MINUTES: i64 = 7 * 24 * 60;
/// How far back a relative start looks after the server was down or the
/// workflow paused: a reminder for something long past is no use.
const RELATIVE_LOOKBACK: TimeDelta = TimeDelta::hours(1);

/// Whether a relative start fires for `record` with `action`.
pub(crate) fn reached(record: &str, action: &str) -> bool {
    ANCHORS
        .iter()
        .any(|(_, kind, named)| *kind == record && *named == action)
}

/// The actions a change start on `record` may watch for.
pub(crate) fn actions_of(record: &str) -> Vec<&'static str> {
    if record == PROJECT {
        return vec!["created"];
    }
    let mut actions = ACTIONS.to_vec();
    if record == "Task" {
        actions.push(COMPLETED);
    }
    actions
}

/// The tag that a change start's `on_action` waits for.
pub(crate) fn tag_of(action: &str) -> Option<&str> {
    action.strip_prefix(TAGGED)?.strip_prefix(':')
}

fn tagged(tag: &str) -> String {
    format!("{TAGGED}:{}", tags::normalize(tag))
}

/// Whether a change start may watch `record`.
fn known(record: &str) -> bool {
    RECORDS.iter().any(|(kind, ..)| *kind == record)
        || [PROJECT, EXTENSION_RECORD].contains(&record)
}

/// Whether a change start may watch `record` for `action`.
pub(crate) fn watchable(record: &str, action: &str) -> bool {
    known(record)
        && match tag_of(action) {
            Some(_) if record == PROJECT => false,
            Some(tag) => (1..=40).contains(&tag.chars().count()) && !tag.contains(','),
            None => actions_of(record).contains(&action),
        }
}

/// What a change start watches: the record kind, the action, and for an
/// extension record its extension and collection.
pub(crate) type Watch = (String, String, Option<String>, Option<String>);

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Start {
    pub(crate) id: Uuid,
    pub(crate) kind: Kind,
    /// `schedule`: `daily`, `weekdays`, or day codes in week order.
    pub(crate) days: Option<String>,
    /// `schedule`: `HH:MM` on the workspace's clock.
    pub(crate) run_at: Option<String>,
    /// `interval`.
    pub(crate) every_hours: Option<i64>,
    /// `change`: one of [`RECORDS`], [`PROJECT`] or an extension record.
    pub(crate) on_record: Option<String>,
    /// `change`: one of [`actions_of`] the record, or [`TAGGED`] with a tag.
    pub(crate) on_action: Option<String>,
    /// `change` on `ExtensionRecord`: the extension and its collection.
    pub(crate) extension_id: Option<String>,
    pub(crate) collection: Option<String>,
    /// `relative`: one of [`ANCHORS`], and minutes after it, negative for
    /// before.
    pub(crate) anchor: Option<String>,
    pub(crate) offset_minutes: Option<i64>,
    /// `presence`: one of [`presence::CHANGES`].
    pub(crate) on_presence: Option<String>,
    /// UTC; for a schedule or an interval only. Kept while the workflow is
    /// paused, which the job leaves out, and worked out again on resume.
    pub(crate) next_run_at: Option<NaiveDateTime>,
    /// As read: the extension is no longer installed or no longer declares
    /// the collection, or the tag was deleted, so the start cannot fire. A
    /// proposal's tag is made at its review.
    pub(crate) missing: bool,
}

impl Start {
    /// A start of `kind` with nothing else set.
    pub(crate) fn of_kind(kind: Kind) -> Self {
        Self {
            id: Uuid::nil(),
            kind,
            days: None,
            run_at: None,
            every_hours: None,
            on_record: None,
            on_action: None,
            extension_id: None,
            collection: None,
            anchor: None,
            offset_minutes: None,
            on_presence: None,
            next_run_at: None,
            missing: false,
        }
    }

    /// The same start, whatever its id and next start.
    pub(crate) fn same_as(&self, other: &Start) -> bool {
        self.kind == other.kind
            && self.days == other.days
            && self.run_at == other.run_at
            && self.every_hours == other.every_hours
            && self.on_record == other.on_record
            && self.on_action == other.on_action
            && self.extension_id == other.extension_id
            && self.collection == other.collection
            && self.anchor == other.anchor
            && self.offset_minutes == other.offset_minutes
            && self.on_presence == other.on_presence
    }

    /// What a change start watches.
    pub(crate) fn watched(&self) -> Option<Watch> {
        let record = self.on_record.as_deref()?;
        let action = self.on_action.as_deref()?;
        (self.kind == Kind::Change && watchable(record, action)).then(|| {
            (
                record.to_string(),
                action.to_string(),
                self.extension_id.clone(),
                self.collection.clone(),
            )
        })
    }

    /// When time starts the workflow; `None` for another kind.
    fn timing(&self) -> Option<Timing> {
        match self.kind {
            Kind::Schedule => Some(Timing::Days {
                days: parse_days(self.days.as_deref()?)?,
                at: parse_clock(self.run_at.as_deref()?)?,
            }),
            Kind::Interval => self
                .every_hours
                .filter(|hours| (1..=MAX_EVERY_HOURS).contains(hours))
                .map(Timing::Hours),
            _ => None,
        }
    }

    pub(crate) fn json(&self) -> Value {
        json!({
            "id": self.id.to_string(),
            "kind": self.kind,
            "days": self.days,
            "run_at": self.run_at,
            "every_hours": self.every_hours,
            "on_record": self.on_record,
            "on_action": self.on_action,
            "extension_id": self.extension_id,
            "collection": self.collection,
            "anchor": self.anchor,
            "offset_minutes": self.offset_minutes,
            "on_presence": self.on_presence,
            "missing": self.missing,
        })
    }
}

/// A start as a write sends it. `id` and `missing` are not read.
#[derive(Deserialize)]
struct Sent {
    kind: Option<String>,
    #[serde(default)]
    days: Option<String>,
    #[serde(default)]
    run_at: Option<String>,
    #[serde(default)]
    every_hours: Option<i64>,
    #[serde(default)]
    on_record: Option<String>,
    #[serde(default)]
    on_action: Option<String>,
    #[serde(default)]
    extension_id: Option<String>,
    #[serde(default)]
    collection: Option<String>,
    #[serde(default)]
    anchor: Option<String>,
    #[serde(default)]
    offset_minutes: Option<i64>,
    #[serde(default)]
    on_presence: Option<String>,
}

/// The starts a write sends as `starts`, checked. The fields a kind does not
/// use are cleared, and `days` is put in week order. Null is no start.
pub(crate) fn parse(sent: &Value) -> Result<Vec<Start>, Vec<String>> {
    let items = match sent {
        Value::Null => return Ok(Vec::new()),
        Value::Array(items) => items,
        _ => return Err(vec!["Starts must be a list".to_string()]),
    };
    let mut errors: Vec<String> = Vec::new();
    let mut add = |message: &str| {
        if !errors.iter().any(|known| known == message) {
            errors.push(message.to_string());
        }
    };
    if items.len() > MAX_STARTS {
        add(&format!("A workflow can have at most {MAX_STARTS} starts"));
    }
    let mut starts: Vec<Start> = Vec::new();
    for item in items {
        let Ok(sent) = serde_json::from_value::<Sent>(item.clone()) else {
            add("Starts has the wrong type");
            continue;
        };
        let Some(kind) = sent.kind.as_deref().and_then(Kind::parse) else {
            add("Start kind must be schedule, interval, change, call, relative or presence");
            continue;
        };
        let mut start = Start::of_kind(kind);
        match kind {
            Kind::Schedule => {
                match sent.days.as_deref().and_then(parse_days) {
                    Some(days) => start.days = Some(week_order(sent.days.as_deref(), days)),
                    None => add("Days must be daily, weekdays or day codes such as MO,WE"),
                }
                match sent.run_at.as_deref().and_then(parse_clock) {
                    Some(_) => start.run_at = sent.run_at,
                    None => add("Run at must be a time such as 07:00"),
                }
            }
            Kind::Interval => match sent.every_hours {
                Some(hours) if (1..=MAX_EVERY_HOURS).contains(&hours) => {
                    start.every_hours = Some(hours);
                }
                _ => add("Every hours must be a whole number from 1 to 168"),
            },
            Kind::Change => {
                let record = sent.on_record.unwrap_or_default();
                let action = sent.on_action.unwrap_or_default();
                // A record's tags lose a leading # too (`tags::split`).
                let action = tag_of(&action)
                    .map(params::strip)
                    .map_or(action.clone(), |tag| {
                        tagged(tag.strip_prefix('#').unwrap_or(tag))
                    });
                if !known(&record) {
                    add(NOT_A_START_RECORD);
                } else if !watchable(&record, &action) {
                    add(
                        "On action must be created, updated, deleted or tagged:<tag>, or completed \
                         for a task",
                    );
                }
                if record == EXTENSION_RECORD {
                    let extension_id = sent.extension_id.filter(|id| extensions::routable(id));
                    let collection = sent.collection.filter(|name| extensions::is_name(name));
                    match (extension_id, collection) {
                        (Some(extension_id), Some(collection)) if extension_id != CORE => {
                            start.extension_id = Some(extension_id);
                            start.collection = Some(collection);
                        }
                        _ => add(NO_COLLECTION),
                    }
                }
                start.on_record = Some(record);
                start.on_action = Some(action);
            }
            Kind::Call => {}
            Kind::Relative => {
                match sent
                    .anchor
                    .filter(|anchor| ANCHORS.iter().any(|(known, ..)| known == anchor))
                {
                    Some(anchor) => start.anchor = Some(anchor),
                    None => add("Anchor must be event_start, event_end, task_due or task_overdue"),
                }
                match sent.offset_minutes {
                    Some(minutes) if minutes.abs() <= MAX_OFFSET_MINUTES => {
                        start.offset_minutes = Some(minutes);
                    }
                    _ => add(&format!(
                        "Offset minutes must be a whole number from -{MAX_OFFSET_MINUTES} to \
                         {MAX_OFFSET_MINUTES}"
                    )),
                }
            }
            Kind::Presence => match sent
                .on_presence
                .filter(|on| presence::CHANGES.contains(&on.as_str()))
            {
                Some(on) => start.on_presence = Some(on),
                None => add("On presence must be back, away, asleep, focus_start or focus_end"),
            },
        }
        if starts.iter().any(|known| known.same_as(&start)) {
            add("The same start can't be added twice");
        }
        starts.push(start);
    }
    if errors.is_empty() {
        Ok(starts)
    } else {
        Err(errors)
    }
}

/// `daily` and `weekdays` as sent, and day codes in week order.
fn week_order(sent: Option<&str>, days: [bool; 7]) -> String {
    match sent {
        Some(named @ ("daily" | "weekdays")) => named.to_string(),
        _ => DAY_CODES
            .into_iter()
            .zip(days)
            .filter_map(|(code, chosen)| chosen.then_some(code))
            .collect::<Vec<_>>()
            .join(","),
    }
}

/// The starts of `workflows`, each in its order.
pub(crate) async fn of(
    conn: &mut PgConnection,
    workflows: &[Uuid],
) -> Result<HashMap<Uuid, Vec<Start>>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT s.id, s.workflow_id, s.kind, s.days, s.run_at, s.every_hours, s.on_record, \
         s.on_action, s.extension_id, s.collection, s.next_run_at, s.anchor, s.offset_minutes, \
         s.on_presence, s.extension_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM extension_installs i \
         WHERE i.account_id = w.account_id AND i.extension_id = s.extension_id \
         AND i.extension_id <> '{CORE}' AND i.declaration -> 'collections' ? s.collection) \
         OR COALESCE(s.on_action LIKE '{TAGGED}:%', false) AND w.proposed_by IS NULL \
         AND NOT EXISTS (SELECT 1 FROM tags t \
         WHERE t.account_id = w.account_id AND '{TAGGED}:' || t.name = s.on_action) AS missing \
         FROM workflow_starts s JOIN workflows w ON w.id = s.workflow_id \
         WHERE s.workflow_id = ANY($1) ORDER BY s.position, s.id"
    ))
    .bind(workflows)
    .fetch_all(&mut *conn)
    .await?;
    let mut out: HashMap<Uuid, Vec<Start>> = HashMap::new();
    for row in rows {
        out.entry(row.try_get("workflow_id")?)
            .or_default()
            .push(Start {
                on_record: row.try_get("on_record")?,
                on_action: row.try_get("on_action")?,
                extension_id: row.try_get("extension_id")?,
                collection: row.try_get("collection")?,
                anchor: row.try_get("anchor")?,
                offset_minutes: row
                    .try_get::<Option<i32>, _>("offset_minutes")?
                    .map(i64::from),
                on_presence: row.try_get("on_presence")?,
                next_run_at: row.try_get("next_run_at")?,
                missing: row.try_get("missing")?,
                ..timed_of(&row)?
            });
    }
    Ok(out)
}

/// A row's start with its id, kind and timing columns only.
fn timed_of(row: &PgRow) -> Result<Start, sqlx::Error> {
    let kind = Kind::parse(row.try_get("kind")?).ok_or_else(|| sqlx::Error::ColumnDecode {
        index: "kind".into(),
        source: "not a start kind".into(),
    })?;
    Ok(Start {
        id: row.try_get("id")?,
        days: row.try_get("days")?,
        run_at: row
            .try_get::<Option<NaiveTime>, _>("run_at")?
            .map(|at| at.format("%H:%M").to_string()),
        every_hours: row.try_get::<Option<i32>, _>("every_hours")?.map(i64::from),
        ..Start::of_kind(kind)
    })
}

/// Why the starts can't be saved in the workspace: a start on an extension
/// collection that no installed extension declares, or on a deleted tag. A
/// `new` workflow, or a proposal at its review, makes the tag it waits for. A
/// save of an existing one does not: its form or version may be from before a
/// rename or a merge.
pub(crate) async fn problems(
    conn: &mut PgConnection,
    account: Uuid,
    starts: &[Start],
    new: bool,
) -> Result<Vec<String>, ApiError> {
    for start in starts {
        if let Some(tag) = start.on_action.as_deref().and_then(tag_of)
            && let Some(problem) = tag_problem(conn, account, tag, new).await?
        {
            return Ok(vec![problem]);
        }
        let (Some(extension_id), Some(collection)) = (&start.extension_id, &start.collection)
        else {
            continue;
        };
        if declaration_of(conn, account, extension_id, collection)
            .await?
            .is_none()
        {
            return Ok(vec![NO_COLLECTION.to_string()]);
        }
    }
    Ok(Vec::new())
}

/// Why a start or a condition can't name `tag`: it was deleted since a saved
/// workflow named it, which a waiting proposal is not, or it is not there and
/// `make` is off. Otherwise a tag no record has yet is made, so a workflow can
/// wait for its first use. Made inside the caller's transaction, so a refused
/// save leaves no tag.
pub(crate) async fn tag_problem(
    conn: &mut PgConnection,
    account: Uuid,
    tag: &str,
    make: bool,
) -> Result<Option<String>, ApiError> {
    let (found, named): (bool, bool) = sqlx::query_as(&format!(
        "SELECT EXISTS (SELECT 1 FROM tags WHERE account_id = $1 AND name = $2), \
         EXISTS (SELECT 1 FROM workflows w WHERE w.account_id = $1 AND w.proposed_by IS NULL \
         AND (jsonb_path_exists(w.conditions, '$.** ? (@.kind == \"tag\" && @.tag == $t)', \
         jsonb_build_object('t', $2::text)) OR EXISTS (SELECT 1 FROM workflow_starts s \
         WHERE s.workflow_id = w.id AND s.on_action = '{TAGGED}:' || $2)))"
    ))
    .bind(account)
    .bind(tag)
    .fetch_one(&mut *conn)
    .await?;
    if found {
        return Ok(None);
    }
    if named || !make {
        return Ok(Some(format!(
            "There is no tag named {tag} in this workspace"
        )));
    }
    let mut changes = Changes::new(account);
    tags::find_or_create(conn, &mut changes, account, &[tag.to_string()]).await?;
    // A tag's change starts no webhook or provider push.
    let _ = changes.save(&mut *conn).await?;
    Ok(None)
}

/// Moves the workspace's starts on the tag `from` to `into`, after a rename or
/// a merge, and answers which; with `only`, no others. One whose workflow
/// already waits for `into` stays, and so does a proposal's: its client reads
/// it back and may not learn the workspace's tags.
pub(crate) async fn retag(
    conn: &mut PgConnection,
    account: Uuid,
    from: &str,
    into: &str,
    only: Option<&[Uuid]>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    // The workflows first, in the order a workflow's save takes them.
    let workflows: Vec<Uuid> = sqlx::query_scalar(
        "SELECT w.id FROM workflows w WHERE w.account_id = $1 AND w.proposed_by IS NULL \
         AND EXISTS (SELECT 1 \
         FROM workflow_starts s WHERE s.workflow_id = w.id AND s.on_action = $2) \
         ORDER BY w.id FOR UPDATE",
    )
    .bind(account)
    .bind(tagged(from))
    .fetch_all(&mut *conn)
    .await?;
    sqlx::query_scalar(
        "UPDATE workflow_starts s SET on_action = $3 WHERE s.workflow_id = ANY($1) \
         AND s.on_action = $2 AND ($4::uuid[] IS NULL OR s.id = ANY($4)) \
         AND NOT EXISTS (SELECT 1 FROM workflow_starts o \
         WHERE o.workflow_id = s.workflow_id AND o.on_action = $3 AND o.on_record = s.on_record \
         AND (o.extension_id, o.collection) IS NOT DISTINCT FROM (s.extension_id, s.collection)) \
         RETURNING s.id",
    )
    .bind(workflows)
    .bind(tagged(from))
    .bind(tagged(into))
    .bind(only)
    .fetch_all(&mut *conn)
    .await
}

/// An installed extension's declaration of one of its collections, and
/// whether that collection is end-to-end encrypted. The app's own
/// collections are not extension records.
pub(crate) async fn declaration_of(
    conn: &mut PgConnection,
    account: Uuid,
    extension_id: &str,
    collection: &str,
) -> Result<Option<(Value, bool)>, sqlx::Error> {
    let found: Option<(Option<Value>, bool)> = sqlx::query_as(&format!(
        "SELECT declaration -> 'collections' -> $3, encrypted_collections ? $3 \
         FROM extension_installs WHERE account_id = $1 AND extension_id = $2 \
         AND extension_id <> '{CORE}'"
    ))
    .bind(account)
    .bind(extension_id)
    .bind(collection)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(found.and_then(|(declared, sealed)| declared.map(|declared| (declared, sealed))))
}

/// The starts of one workflow.
pub(crate) async fn of_one(
    conn: &mut PgConnection,
    workflow: Uuid,
) -> Result<Vec<Start>, sqlx::Error> {
    Ok(of(conn, &[workflow])
        .await?
        .remove(&workflow)
        .unwrap_or_default())
}

/// What a workflow's change starts watch, leaving out those on a collection
/// no installed extension declares.
pub(crate) fn watched(starts: &[Start]) -> BTreeSet<Watch> {
    starts
        .iter()
        .filter(|start| !start.missing)
        .filter_map(Start::watched)
        .collect()
}

/// Whether two sets of starts watch the same changes. `missing` is left out:
/// it follows what is installed, not what the member saved, so a start read
/// back as missing and the same start sent again are the same watch.
pub(crate) fn same_watches(a: &[Start], b: &[Start]) -> bool {
    let all = |starts: &[Start]| -> BTreeSet<Watch> {
        starts.iter().filter_map(Start::watched).collect()
    };
    all(a) == all(b)
}

/// When a workflow next starts: the earliest of its time starts, and never
/// while it is paused.
pub(crate) fn next_run_at(starts: &[Start], enabled: bool) -> Option<NaiveDateTime> {
    starts
        .iter()
        .filter(|start| enabled && start.timing().is_some())
        .filter_map(|start| start.next_run_at)
        .min()
}

/// Saves `after` as the workflow's starts in place of `before`. A start that
/// was there already keeps its id and next start, so that an edit elsewhere
/// does not put off an interval; a new one, and every one when `recount`, is
/// counted from `now`. Next starts skip the times `clock` holds back.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn save(
    conn: &mut PgConnection,
    workflow: Uuid,
    before: &[Start],
    after: &mut [Start],
    clock: &[Clock],
    zone: Tz,
    now: NaiveDateTime,
    recount: bool,
) -> Result<(), sqlx::Error> {
    let mut unused: Vec<&Start> = before.iter().collect();
    for start in after.iter_mut() {
        match unused.iter().position(|old| old.same_as(start)) {
            Some(found) => {
                let old = unused.remove(found);
                start.id = old.id;
                start.next_run_at = old.next_run_at;
            }
            None => {
                start.id = Uuid::new_v4();
                start.next_run_at = None;
            }
        }
        match start.timing() {
            Some(timing) if recount || start.next_run_at.is_none() => {
                start.next_run_at = Some(next_start(&timing, zone, now, clock));
            }
            Some(_) => {}
            None => start.next_run_at = None,
        }
    }
    let kept: Vec<Uuid> = after.iter().map(|start| start.id).collect();
    sqlx::query("DELETE FROM workflow_starts WHERE workflow_id = $1 AND NOT id = ANY($2)")
        .bind(workflow)
        .bind(&kept)
        .execute(&mut *conn)
        .await?;
    for (position, start) in after.iter().enumerate() {
        sqlx::query(
            "INSERT INTO workflow_starts (id, workflow_id, position, kind, days, run_at, \
             every_hours, on_record, on_action, next_run_at, created_at, extension_id, \
             collection, anchor, offset_minutes, checked_through, on_presence) VALUES ($1, $2, \
             $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, \
             CASE WHEN $14 IS NULL THEN NULL ELSE $11 END, $17) \
             ON CONFLICT (id) DO UPDATE SET position = EXCLUDED.position, \
             next_run_at = EXCLUDED.next_run_at, checked_through = CASE \
             WHEN $16 THEN EXCLUDED.checked_through ELSE workflow_starts.checked_through END",
        )
        .bind(start.id)
        .bind(workflow)
        .bind(i32::try_from(position).unwrap_or(i32::MAX))
        .bind(start.kind.as_str())
        .bind(&start.days)
        .bind(start.run_at.as_deref().and_then(parse_clock))
        .bind(start.every_hours.and_then(|h| i32::try_from(h).ok()))
        .bind(&start.on_record)
        .bind(&start.on_action)
        .bind(start.next_run_at)
        .bind(now)
        .bind(&start.extension_id)
        .bind(&start.collection)
        .bind(&start.anchor)
        .bind(start.offset_minutes.and_then(|m| i32::try_from(m).ok()))
        .bind(recount)
        .bind(&start.on_presence)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Sets when the time starts that `scope` matches next start, counted from
/// `after`: those that came due at or before `due_by`, or all of them.
/// `scope` reads `s` (`workflow_starts`), `w` (its enabled workflow) and
/// `$1`. An interval keeps its phase: it steps from its scheduled slot, so a
/// job that runs late or a run that takes long does not push it later.
async fn reschedule(
    conn: &mut PgConnection,
    scope: &str,
    id: Uuid,
    due_by: Option<NaiveDateTime>,
    after: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT s.id, s.kind, s.days, s.run_at, s.every_hours, s.next_run_at, a.preferences, \
         w.conditions FROM workflow_starts s JOIN workflows w ON w.id = s.workflow_id \
         JOIN accounts a ON a.id = w.account_id \
         WHERE w.enabled AND s.kind IN ('schedule', 'interval') AND {scope} \
         AND ($2::timestamp IS NULL OR s.next_run_at <= $2) \
         ORDER BY s.workflow_id, s.id FOR UPDATE OF s"
    ))
    .bind(id)
    .bind(due_by)
    .fetch_all(&mut *conn)
    .await?;
    for row in rows {
        let start = timed_of(&row)?;
        let zone = time::zone_of(&row.try_get("preferences")?);
        // Unreadable conditions hold nothing back here: such a workflow does
        // not start anyway (`begin`).
        let clock = workflow_conditions::of_row(&row)?
            .ok()
            .flatten()
            .map_or_else(Vec::new, |c| c.clock);
        let slot: Option<NaiveDateTime> = row.try_get("next_run_at")?;
        sqlx::query("UPDATE workflow_starts SET next_run_at = $2 WHERE id = $1")
            .bind(start.id)
            .bind(start.timing().map(|timing| {
                // Past the real time, not the minute `after` may be cut to:
                // a slot at that minute would come due again at once.
                let now = due_by.map_or(after, |due_by| due_by.max(after));
                let from = match (&timing, slot) {
                    (Timing::Hours(hours), Some(slot)) => last_slot(slot, *hours, now),
                    _ => after,
                };
                next_start(&timing, zone, from, &clock)
            }))
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// The latest time at or before `after` that is a whole number of `hours`
/// from `slot`, before or after it. The slot is taken to its minute, so that
/// starts stay on the minute.
fn last_slot(slot: NaiveDateTime, hours: i64, after: NaiveDateTime) -> NaiveDateTime {
    let slot = slot
        .with_second(0)
        .and_then(|at| at.with_nanosecond(0))
        .unwrap_or(slot);
    let step = TimeDelta::hours(hours.max(1)).num_milliseconds();
    let steps = (after - slot).num_milliseconds().div_euclid(step);
    slot + TimeDelta::milliseconds(steps * step)
}

/// Moves on the workflow's time starts that came due at or before
/// `due_by`, counting their next start from `after`.
pub(crate) async fn move_on(
    conn: &mut PgConnection,
    workflow: Uuid,
    due_by: NaiveDateTime,
    after: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    // A session's next run is due once, like a start: whether it ran or was
    // skipped, the session goes on only if that run asks again.
    sqlx::query(
        "UPDATE workflows SET session_id = NULL, session_next_at = NULL \
         WHERE id = $1 AND session_next_at <= $2",
    )
    .bind(workflow)
    .bind(due_by)
    .execute(&mut *conn)
    .await?;
    reschedule(conn, "w.id = $1", workflow, Some(due_by), after).await
}

/// After the workspace's time zone changes, its schedules start at their
/// time on the new clock, and its intervals, phase kept, at the first slot
/// their clock conditions let through on the new clock. The workflows are
/// locked before their starts, in the order a workflow's save takes them.
pub(crate) async fn rezone(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1 FROM workflows WHERE account_id = $1 ORDER BY id FOR UPDATE")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    reschedule(conn, "w.account_id = $1", account, None, time::now()).await
}

/// `workflow_blocks` of `GET /ai/settings` for a workspace.
pub(crate) async fn blocks(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<WorkflowBlocks, ApiError> {
    let mut records = Vec::new();
    for (record, _, label, _) in RECORDS {
        records.push(WorkflowRecord {
            record: record.to_string(),
            label: label.to_string(),
            actions: actions_of(record).into_iter().map(String::from).collect(),
            tagged: true,
            extension_id: None,
            collection: None,
            sealed: workflow_conditions::sealed_kind(conn, account, record).await?,
            fields: None,
        });
    }
    let installs: Vec<(String, String, Value, Value)> = sqlx::query_as(&format!(
        "SELECT extension_id, name, declaration -> 'collections', encrypted_collections \
         FROM extension_installs WHERE account_id = $1 AND extension_id <> '{CORE}' \
         ORDER BY name, extension_id"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    for (extension_id, name, collections, encrypted) in installs {
        let Some(collections) = collections.as_object() else {
            continue;
        };
        for (collection, declared) in collections {
            let sealed = encrypted.get(collection).is_some();
            let schema = declared.get("schema").unwrap_or(&Value::Null);
            let title = schema
                .get("title")
                .and_then(Value::as_str)
                .map_or_else(|| collection.replace('_', " "), str::to_string);
            records.push(WorkflowRecord {
                record: EXTENSION_RECORD.to_string(),
                label: format!("{title} ({name})"),
                actions: actions_of(EXTENSION_RECORD)
                    .into_iter()
                    .map(String::from)
                    .collect(),
                tagged: true,
                extension_id: Some(extension_id.clone()),
                collection: Some(collection.clone()),
                sealed,
                fields: (!sealed).then(|| workflow_conditions::schema_fields(schema)),
            });
        }
    }
    Ok(WorkflowBlocks {
        records,
        conditions: workflow_conditions::blocks(),
    })
}

/// A record a relative start fired for: its kind, the action its prompt
/// names, and its id.
pub(crate) type ReachedRecord = (String, String, Uuid);

/// The relative starts of enabled workflows that run on the server, each
/// workflow with the records whose time, the anchor moved by the start's
/// offset, came after the start last looked and at or before `now`, at most
/// [`RELATIVE_LOOKBACK`] back. Also the ids of every start looked at, which
/// the caller marks as looked through `now`. Read without locks.
pub(crate) async fn reached_records(
    conn: &mut PgConnection,
    now: NaiveDateTime,
) -> Result<(Vec<(Uuid, Vec<ReachedRecord>)>, Vec<Uuid>), sqlx::Error> {
    let rows = sqlx::query(
        "SELECT s.id, s.workflow_id, s.anchor, s.offset_minutes, s.checked_through, w.account_id \
         FROM workflow_starts s JOIN workflows w ON w.id = s.workflow_id \
         WHERE s.kind = 'relative' AND w.enabled AND w.proposed_by IS NULL \
         AND w.runs_on = 'server' ORDER BY s.workflow_id, s.position, s.id",
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut zones: HashMap<Uuid, (Tz, NaiveTime)> = HashMap::new();
    let mut fired: Vec<(Uuid, Vec<ReachedRecord>)> = Vec::new();
    let mut looked = Vec::new();
    for row in rows {
        looked.push(row.try_get::<Uuid, _>("id")?);
        let workflow: Uuid = row.try_get("workflow_id")?;
        let account: Uuid = row.try_get("account_id")?;
        let (Some(anchor), Some(offset)) = (
            row.try_get::<Option<String>, _>("anchor")?,
            row.try_get::<Option<i32>, _>("offset_minutes")?,
        ) else {
            continue;
        };
        let checked: Option<NaiveDateTime> = row.try_get("checked_through")?;
        let from = checked.unwrap_or(now).max(now - RELATIVE_LOOKBACK);
        if from >= now {
            continue;
        }
        let (zone, day_start) = match zones.get(&account) {
            Some(found) => *found,
            None => {
                let stored = crate::preferences::of_account(conn, account).await?;
                let found = (
                    time::zone_of(&stored),
                    crate::reminders::work_start(&stored),
                );
                zones.insert(account, found);
                found
            }
        };
        // The record's own date falls in this window when its time does in
        // `from..=now`.
        let shift = TimeDelta::minutes(i64::from(offset));
        let window = (from - shift, now - shift);
        let records = anchored(conn, account, &anchor, window, zone, day_start).await?;
        if records.is_empty() {
            continue;
        }
        match fired.iter_mut().find(|(id, _)| *id == workflow) {
            Some((_, known)) => {
                for record in records {
                    if !known.contains(&record) {
                        known.push(record);
                    }
                }
            }
            None => fired.push((workflow, records)),
        }
    }
    Ok((fired, looked))
}

/// The records of `account` whose `anchor` falls after `from` and at or
/// before `to`.
async fn anchored(
    conn: &mut PgConnection,
    account: Uuid,
    anchor: &str,
    (from, to): (NaiveDateTime, NaiveDateTime),
    zone: Tz,
    day_start: NaiveTime,
) -> Result<Vec<ReachedRecord>, sqlx::Error> {
    let Some((_, kind, action)) = ANCHORS.iter().find(|(known, ..)| *known == anchor) else {
        return Ok(Vec::new());
    };
    let record = |id: Uuid| (kind.to_string(), action.to_string(), id);
    let within = |at: NaiveDateTime| from < at && at <= to;
    if anchor == "event_start" {
        return Ok(super::calendar::starting(conn, account, (from, to), zone)
            .await?
            .into_iter()
            .filter(|event| !event.all_day && within(event.starts_at))
            .map(|event| record(event.id))
            .collect());
    }
    if anchor == "event_end" {
        return Ok(super::calendar::ending(conn, account, (from, to), zone)
            .await?
            .into_iter()
            .map(record)
            .collect());
    }
    let days = (
        time::date_in(from, zone) - TimeDelta::days(1),
        time::date_in(to, zone) + TimeDelta::days(1),
    );
    let rows: Vec<(Uuid, Option<NaiveDateTime>, Option<chrono::NaiveDate>)> = sqlx::query_as(
        "SELECT id, scheduled_at, due_on FROM tasks WHERE account_id = $1 \
         AND status NOT IN ('done', 'wont_do') \
         AND ((due_on BETWEEN $2 AND $3) OR (scheduled_at > $4 AND scheduled_at <= $5)) \
         ORDER BY id",
    )
    .bind(account)
    .bind(days.0)
    .bind(days.1)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|(_, scheduled_at, due_on)| {
            let at = match anchor {
                "task_due" => crate::reminders::due_at(*scheduled_at, *due_on, 0, zone, day_start),
                _ => due_on
                    .and_then(|day| day.succ_opt())
                    .map(|next| time::local(zone, next.and_time(NaiveTime::MIN))),
            };
            at.is_some_and(within)
        })
        .map(|(id, ..)| record(id))
        .collect())
}

/// Marks relative starts as looked through `now`.
pub(crate) async fn checked(
    conn: &mut PgConnection,
    starts: &[Uuid],
    now: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    if starts.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "UPDATE workflow_starts SET checked_through = $2 WHERE id = ANY($1) \
         AND (checked_through IS NULL OR checked_through < $2)",
    )
    .bind(starts)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// A change of the owner's presence that a presence start fired for.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PresenceChange {
    /// One of [`presence::CHANGES`].
    pub(crate) on: String,
    pub(crate) from: presence::State,
    pub(crate) to: presence::State,
    /// Since when the owner was away ([`presence::Presence::away_since`]), in
    /// the workspace's zone as [`time::json`] gives it.
    pub(crate) since: Option<String>,
}

/// Each enabled, reviewed workflow that runs on the server with the
/// changes of its owner's presence since its presence starts last looked.
/// Also every presence start looked at with the state seen, which the
/// caller saves with [`presence_seen`]. A start that has not looked yet
/// only records the state. Paused workflows, proposals and device
/// workflows are looked at too, so that a resume, a review or a move to the
/// server does not fire on a change from before it. Read without locks;
/// presence is read once per owner.
pub(crate) async fn presence_changes(
    conn: &mut PgConnection,
    now: NaiveDateTime,
) -> Result<(Vec<(Uuid, Vec<PresenceChange>)>, Vec<(Uuid, &'static str)>), sqlx::Error> {
    let rows = sqlx::query(
        "SELECT s.id, s.workflow_id, s.on_presence, s.last_presence, w.account_id, w.user_id, \
         w.enabled AND w.proposed_by IS NULL AND w.runs_on = 'server' AS live \
         FROM workflow_starts s JOIN workflows w ON w.id = s.workflow_id \
         WHERE s.kind = 'presence' ORDER BY s.workflow_id, s.position, s.id",
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut owners: HashMap<(Uuid, Uuid), (presence::Presence, Tz)> = HashMap::new();
    let mut fired: Vec<(Uuid, Vec<PresenceChange>)> = Vec::new();
    let mut looked = Vec::new();
    for row in rows {
        let account: Uuid = row.try_get("account_id")?;
        let user: Uuid = row.try_get("user_id")?;
        let (person, zone) = match owners.get(&(account, user)) {
            Some(found) => found.clone(),
            None => {
                let person = presence::of(conn, account, user, now).await?;
                let stored = crate::preferences::of_account(conn, account).await?;
                let found = (person, time::zone_of(&stored));
                owners.insert((account, user), found.clone());
                found
            }
        };
        looked.push((row.try_get::<Uuid, _>("id")?, person.state.as_str()));
        let before = row
            .try_get::<Option<String>, _>("last_presence")?
            .as_deref()
            .and_then(presence::State::parse);
        let on: Option<String> = row.try_get("on_presence")?;
        let (Some(before), Some(on), true) = (before, on, row.try_get::<bool, _>("live")?) else {
            continue;
        };
        if !presence::changed(&on, before, person.state) {
            continue;
        }
        let change = PresenceChange {
            on,
            from: before,
            to: person.state,
            since: person.away_since.map(|at| time::json(at, zone)),
        };
        let workflow: Uuid = row.try_get("workflow_id")?;
        match fired.iter_mut().find(|(id, _)| *id == workflow) {
            Some((_, known)) => known.push(change),
            None => fired.push((workflow, vec![change])),
        }
    }
    Ok((fired, looked))
}

/// Saves the state each presence start saw.
pub(crate) async fn presence_seen(
    conn: &mut PgConnection,
    looked: &[(Uuid, &'static str)],
) -> Result<(), sqlx::Error> {
    if looked.is_empty() {
        return Ok(());
    }
    let (ids, states): (Vec<Uuid>, Vec<&str>) = looked.iter().copied().unzip();
    sqlx::query(
        "UPDATE workflow_starts s SET last_presence = seen.state \
         FROM UNNEST($1::uuid[], $2::varchar[]) AS seen(id, state) \
         WHERE s.id = seen.id AND s.last_presence IS DISTINCT FROM seen.state",
    )
    .bind(&ids)
    .bind(&states)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// When time starts a workflow.
enum Timing {
    /// On the days of the week marked, Monday first, at a time on the
    /// workspace's clock.
    Days { days: [bool; 7], at: NaiveTime },
    /// Every so many hours.
    Hours(i64),
}

/// `daily`, `weekdays`, or one to seven different day codes.
fn parse_days(text: &str) -> Option<[bool; 7]> {
    match text {
        "daily" => return Some([true; 7]),
        "weekdays" => return Some([true, true, true, true, true, false, false]),
        _ => {}
    }
    let mut days = [false; 7];
    for code in text.split(',') {
        let day = DAY_CODES.iter().position(|known| *known == code)?;
        if days[day] {
            return None;
        }
        days[day] = true;
    }
    Some(days)
}

/// `HH:MM`, both of two digits.
pub(crate) fn parse_clock(text: &str) -> Option<NaiveTime> {
    let (hour, minute) = text.split_once(':')?;
    let two_digits = |part: &str| part.len() == 2 && part.bytes().all(|b| b.is_ascii_digit());
    if !two_digits(hour) || !two_digits(minute) {
        return None;
    }
    NaiveTime::from_hms_opt(hour.parse().ok()?, minute.parse().ok()?, 0)
}

/// The first start after `after`, in UTC. A schedule's time is on the clock
/// of `zone`: a time that a clock change skips runs an hour later, and one
/// that it repeats runs the first time only, as [`time::local`] reads them.
fn next_run(timing: &Timing, zone: Tz, after: NaiveDateTime) -> NaiveDateTime {
    match timing {
        Timing::Hours(hours) => after + TimeDelta::hours(*hours),
        Timing::Days { days, at } => time::date_in(after, zone)
            .iter_days()
            // A week and a day reaches every weekday after today's slot.
            .take(8)
            .filter(|date| days[date.weekday().num_days_from_monday() as usize])
            .map(|date| time::local(zone, date.and_time(*at)))
            .find(|slot| *slot > after)
            .unwrap_or(after + TimeDelta::days(1)),
    }
}

/// How far ahead a start is looked for that the clock conditions let
/// through. Eight weeks hold every weekday of a schedule and nearly every
/// phase of an interval against the clock.
const LOOK_AHEAD: TimeDelta = TimeDelta::weeks(8);

/// The first start after `after` that the clock conditions let through;
/// `None` when none does within `LOOK_AHEAD`.
fn next_allowed(
    timing: &Timing,
    zone: Tz,
    after: NaiveDateTime,
    clock: &[Clock],
) -> Option<NaiveDateTime> {
    let mut at = after;
    loop {
        at = next_run(timing, zone, at);
        if at > after + LOOK_AHEAD {
            return None;
        }
        if workflow_conditions::allows(clock, at, zone) {
            return Some(at);
        }
    }
}

/// The next start after `after`, skipping the times the clock conditions
/// hold back. A start they always hold back keeps its next time, which the
/// job then skips.
fn next_start(timing: &Timing, zone: Tz, after: NaiveDateTime, clock: &[Clock]) -> NaiveDateTime {
    next_allowed(timing, zone, after, clock).unwrap_or_else(|| next_run(timing, zone, after))
}

/// The time starts that the clock conditions never let through.
pub(crate) fn held_back<'a>(
    starts: &'a [Start],
    clock: &[Clock],
    zone: Tz,
    now: NaiveDateTime,
) -> Vec<&'a Start> {
    if clock.is_empty() {
        return Vec::new();
    }
    starts
        .iter()
        .filter(|start| {
            start
                .timing()
                .is_some_and(|timing| next_allowed(&timing, zone, now, clock).is_none())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_interval_steps_from_its_slot_not_from_when_it_ran() {
        let slot = utc("2026-12-09 08:00");
        assert_eq!(last_slot(slot, 2, utc("2026-12-09 08:00")), slot);
        assert_eq!(
            last_slot(slot, 2, utc("2026-12-09 11:59")),
            utc("2026-12-09 10:00")
        );
        // A slot still ahead, as a time zone change finds it.
        assert_eq!(
            last_slot(slot, 2, utc("2026-12-09 07:30")),
            utc("2026-12-09 06:00")
        );
        let timing = Timing::Hours(2);
        let from = last_slot(slot, 2, utc("2026-12-09 08:45"));
        assert_eq!(
            next_start(&timing, Tz::UTC, from, &[]),
            utc("2026-12-09 10:00")
        );
    }

    #[test]
    fn a_start_read_back_as_missing_watches_what_it_watched_when_sent() {
        let watch = |collection: &str, missing: bool| Start {
            on_record: Some("ExtensionRecord".into()),
            on_action: Some("created".into()),
            extension_id: Some("crm".into()),
            collection: Some(collection.into()),
            missing,
            ..Start::of_kind(Kind::Change)
        };
        let task = Start {
            on_record: Some("Task".into()),
            on_action: Some("created".into()),
            ..Start::of_kind(Kind::Change)
        };
        let read = [task.clone(), watch("contacts", true)];
        assert!(same_watches(
            &read,
            &[task.clone(), watch("contacts", false)]
        ));
        assert!(!same_watches(&read, &[task.clone(), watch("deals", false)]));
        assert!(!same_watches(&read, &[task]));
    }

    fn utc(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    /// The next start of a schedule after `after`, both in UTC.
    fn after(days: &str, at: &str, zone: &str, after: &str) -> NaiveDateTime {
        let timing = Timing::Days {
            days: parse_days(days).unwrap(),
            at: parse_clock(at).unwrap(),
        };
        next_run(&timing, time::zone(zone), utc(after))
    }

    // 7 December 2026 is a Monday, and Sydney is then at +11:00.
    #[test]
    fn a_schedule_starts_at_its_time_on_the_workspace_clock_on_its_days() {
        let sydney = "Australia/Sydney";
        assert_eq!(
            after("daily", "07:00", sydney, "2026-12-06 19:00"),
            utc("2026-12-06 20:00")
        );
        // Exactly at the time: that start is this one, so the next is tomorrow's.
        assert_eq!(
            after("daily", "07:00", sydney, "2026-12-06 20:00"),
            utc("2026-12-07 20:00")
        );
        // From Friday morning, after the time, to Monday.
        assert_eq!(
            after("weekdays", "07:00", sydney, "2026-12-10 21:00"),
            utc("2026-12-13 20:00")
        );
        assert_eq!(
            after("MO,TH", "09:30", "UTC", "2026-12-07 10:00"),
            utc("2026-12-10 09:30")
        );
        assert_eq!(
            after("MO,TH", "09:30", "UTC", "2026-12-10 10:00"),
            utc("2026-12-14 09:30")
        );
        // One day a week, asked just after its time.
        assert_eq!(
            after("SU", "00:00", "UTC", "2026-12-06 00:01"),
            utc("2026-12-13 00:00")
        );
        // Los Angeles is then at -08:00: just past midnight UTC on Tuesday it
        // is still Monday afternoon there.
        let los_angeles = "America/Los_Angeles";
        assert_eq!(
            after("daily", "17:00", los_angeles, "2026-12-08 00:05"),
            utc("2026-12-08 01:00")
        );
        assert_eq!(
            after("daily", "07:00", los_angeles, "2026-12-08 00:05"),
            utc("2026-12-08 15:00")
        );
        assert_eq!(
            after("MO", "17:00", los_angeles, "2026-12-08 00:05"),
            utc("2026-12-08 01:00")
        );
        assert_eq!(
            after("TU", "07:00", los_angeles, "2026-12-08 00:05"),
            utc("2026-12-08 15:00")
        );
    }

    #[test]
    fn a_time_the_clock_skips_runs_an_hour_later_and_a_repeated_one_runs_once() {
        let sydney = "Australia/Sydney";
        // On 4 October 2026 the clock goes from 02:00 to 03:00.
        assert_eq!(
            after("daily", "02:30", sydney, "2026-10-03 03:00"),
            utc("2026-10-03 16:30")
        );
        assert_eq!(
            after("daily", "02:30", sydney, "2026-10-03 16:30"),
            utc("2026-10-04 15:30")
        );
        // On 4 April 2027 the clock goes from 03:00 back to 02:00.
        assert_eq!(
            after("daily", "02:30", sydney, "2027-04-03 00:00"),
            utc("2027-04-03 15:30")
        );
        assert_eq!(
            after("daily", "02:30", sydney, "2027-04-03 15:30"),
            utc("2027-04-04 16:30")
        );
    }

    #[test]
    fn next_starts_skip_the_times_the_clock_conditions_hold_back() {
        let clock = |from: &str, to: &str| {
            vec![Clock::Between {
                from: parse_clock(from).unwrap(),
                to: parse_clock(to).unwrap(),
            }]
        };
        let zone = time::zone("UTC");
        let office = clock("09:00", "17:00");
        assert_eq!(
            next_start(&Timing::Hours(6), zone, utc("2026-12-07 21:15"), &office),
            utc("2026-12-08 09:15")
        );
        let start = |kind, days, run_at, every_hours| Start {
            id: Uuid::from_u128(1),
            days,
            run_at,
            every_hours,
            ..Start::of_kind(kind)
        };
        let at_seven = start(
            Kind::Schedule,
            Some("daily".into()),
            Some("07:00".into()),
            None,
        );
        let at_ten = start(
            Kind::Schedule,
            Some("daily".into()),
            Some("10:00".into()),
            None,
        );
        // Every 24 hours from 21:15 stays at 21:15.
        let daily = start(Kind::Interval, None, None, Some(24));
        let starts = [at_seven.clone(), at_ten, daily.clone()];
        let now = utc("2026-12-07 21:15");
        assert_eq!(
            held_back(&starts, &office, zone, now),
            vec![&at_seven, &daily]
        );
        assert!(held_back(&starts, &[], zone, now).is_empty());
        // A held-back schedule keeps its next time, which the job skips.
        let timing = at_seven.timing().unwrap();
        assert_eq!(
            next_start(&timing, zone, now, &office),
            utc("2026-12-08 07:00")
        );
    }

    #[test]
    fn days_and_times_are_read_strictly() {
        assert_eq!(parse_days("daily"), Some([true; 7]));
        assert_eq!(
            parse_days("weekdays"),
            Some([true, true, true, true, true, false, false])
        );
        assert_eq!(
            parse_days("MO,WE"),
            Some([true, false, true, false, false, false, false])
        );
        for refused in ["", "MO,MO", "mo", "MO, WE", "MO,", "Daily", "XX"] {
            assert_eq!(parse_days(refused), None, "{refused:?}");
        }
        assert_eq!(parse_clock("07:05"), NaiveTime::from_hms_opt(7, 5, 0));
        for refused in ["7:05", "24:00", "07:60", "07:05:00", "0705", "+7:05", ""] {
            assert_eq!(parse_clock(refused), None, "{refused:?}");
        }
    }
}
