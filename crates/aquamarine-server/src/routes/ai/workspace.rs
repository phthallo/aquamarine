//! `McpWorkspace#run` for the tools the in-app assistant and MCP clients
//! call: the workspace's notes, tasks, events and routines. Reads run when
//! asked; writes run only from `Ai::Executor`, and the publication tools
//! run at once through `publication`. Extension tools run in
//! `extension_tools.rs`.
use std::collections::{HashMap, HashSet};

pub(super) use aquamarine_core::agent::array;
use aquamarine_core::api::tasks::{Status, TaskSource};
use aquamarine_core::dates::DateOrder;
use aquamarine_core::markdown::live_list;
use aquamarine_core::meetings::{self, Made};
use aquamarine_core::note_search::Query;
#[cfg(test)]
use aquamarine_core::note_write::NoSection;
use aquamarine_core::note_write::log;
pub(super) use aquamarine_core::note_write::with_section;
use aquamarine_core::note_write::{OUTLINE_TITLE_CHARS, headings, section};
use chrono::{Days, NaiveDate, NaiveTime};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

pub(crate) mod dev_agents;
pub(super) mod found;
pub(crate) mod handoff;
pub(crate) mod in_place;
pub(crate) mod people_pages;
pub(crate) mod research;
pub(crate) mod resurfacing;
#[cfg(test)]
mod search_quality;
pub(crate) mod studio_agents;
pub(crate) mod study_agents;
pub(crate) mod task_agents;
pub(crate) mod versions;

pub(super) use found::search;
use versions::{Overwrite, VERSION, version_of};

use super::browser::results;
use super::endpoint::{access, channel_tools};
use super::history;
use super::toolbox::RESULT_LIMIT;
use crate::changes::Changes;
use crate::key_ring::{KeySource, Keys};
use crate::meaning::Asked;
use crate::params::{self, Params, Patch};
use crate::queue::{Boxed, boxed};
use crate::reminders::{self, Choice};
use crate::routes::pages::publications::{self, DISPLAY, Publisher};
use crate::routes::pages::vault::file_name;
use crate::routes::pages::{self, archive_page, canvas, lock, restore_page, system_folder};
use crate::routes::tasks::{self, Ws};
use crate::routes::{
    ROLES, about, calendar, deleted_items, identity, notifications, projects, records, routines,
    sealed, views,
};
use crate::webhooks::Events;
use crate::{ApiError, recurrence, time};
use aquamarine_core::browser_task::results::{CARD_GAP, text_card};

/// A tool's answer: the text the model reads, the JSON an action keeps as
/// its result, and whether it failed.
pub(super) struct Reply {
    pub(super) text: String,
    pub(super) structured: Option<Value>,
    pub(super) error: bool,
    /// The tool refused because its caller has not read the note as it is.
    /// The refusal may hold the note's text, so a change keeps only its
    /// first line.
    pub(super) outdated: bool,
    /// The version the whole note had, once locked, before an overwrite.
    pub(super) replaced: Option<String>,
}

/// What a write leaves to do once it is kept: the change log, and pages
/// whose publication went offline, which are announced after it is saved.
pub(super) struct Writes {
    pub(super) changes: Changes,
    pub(super) announce: Vec<Uuid>,
    /// The MCP client or workflow the writes are for, named on the tasks
    /// they make; `None` for the app's own AI.
    pub(super) author: Option<tasks::Creator>,
    /// The member the tools run for: a task they make is theirs in a shared
    /// workspace, and `tasks_list` lists theirs unless asked for others'.
    pub(super) user: Option<Uuid>,
    /// The undo of a write that changes several records, which only the
    /// tool knows (`merges.rs`); the executor keeps it with the change.
    pub(super) undo: Option<Value>,
    /// The run whose change these writes save, when a run made it.
    pub(super) run: Option<Uuid>,
    /// Whether that run saves them itself (`Action::saved_by_run`).
    pub(super) by_run: bool,
    /// Whether a tool that replaces a note's text needs the version its
    /// caller read.
    pub(super) overwrite: Overwrite,
    /// Goes into the answer's [`Reply::outdated`].
    pub(super) outdated: bool,
    /// Goes into the answer's [`Reply::replaced`].
    pub(super) replaced: Option<String>,
    /// What the task that `tasks_create` makes is from.
    pub(super) source: Option<Box<TaskSource>>,
    /// The projects whose tasks `tasks_list` answers, for a caller that may read no
    /// others (`endpoint/access.rs`).
    pub(super) within: Option<Vec<Uuid>>,
}

impl Writes {
    pub(super) fn new(account: Uuid) -> Self {
        Self {
            changes: Changes::new(account),
            announce: Vec::new(),
            author: None,
            user: None,
            undo: None,
            run: None,
            by_run: false,
            overwrite: Overwrite::Checked {
                shows: false,
                fitted: false,
            },
            outdated: false,
            replaced: None,
            source: None,
            within: None,
        }
    }

    /// [`Writes::new`] for `user`.
    pub(super) fn of(account: Uuid, user: Uuid) -> Self {
        Self {
            user: Some(user),
            ..Self::new(account)
        }
    }
}

/// One of `McpWorkspace::AGENT_TOOLS`.
pub(super) struct Tool {
    pub(super) name: &'static str,
    /// The `ApiScope` an MCP token needs, several separated by spaces when
    /// it needs them all, or [`ANY_READ`] or [`ANY_WRITE`].
    pub(super) scope: &'static str,
    pub(super) write: bool,
    pub(super) description: &'static str,
    pub(super) input_schema: Value,
}

/// `ApiScope::ANY_READ`: any read scope will do.
pub(super) const ANY_READ: &str = "any read";
/// Any write scope, or `run:workflows`, will do. The tool
/// itself only reads.
pub(super) const ANY_WRITE: &str = "any write";
/// What `today` reads, as `GET /today` does, besides the workspace.
const TODAY_SCOPES: &str = "read:tasks read:calendar read:routines";
/// The oldest overdue tasks `today` lists.
const TODAY_OVERDUE: usize = 20;

/// The scopes of a [`Tool::scope`] that names them, all of which it needs.
pub(super) fn each_scope(scope: &str) -> impl Iterator<Item = &str> {
    scope.split(' ')
}

/// Whether the workspace tool `name` reads or writes calendar events, so it
/// opens them with a key ring where they are end-to-end encrypted.
pub(super) fn reads_events(name: &str) -> bool {
    name.starts_with("events_") || name == "today"
}

/// Served to MCP clients only, by `endpoint::call`; the app's own AI never
/// sees them, so no run can start a workflow, and no run marks the person's
/// notifications read before they have seen them.
pub(super) const MCP_TOOLS: &[&str] = &[
    "activity_list",
    "workflows_list",
    "workflows_run",
    "workflows_propose",
    "agents_list",
    "ask_agent",
    "notifications_list",
    "notifications_read",
    channel_tools::READ,
    channel_tools::POST,
    channel_tools::ASK,
    channel_tools::WAIT,
    channel_tools::CLAIM,
    channel_tools::ORCHESTRATE,
    access::TOOL,
];
/// Tools only the app's own AI is given; MCP clients never see them.
pub(super) const AI_TOOLS: &[&str] = &[
    "projects_archive",
    "tasks_pause",
    "tasks_resume",
    "tasks_unschedule",
    "routines_advance",
    "routines_defer",
    "routines_abandon",
    history::RECORDS_HISTORY,
    NOTIFY_ME,
    "notes_questions",
    "notes_draft_answer",
    "notes_check_watches",
    "notes_reading_digest",
    super::rule_passes::REPLACE_LINE,
    in_place::INSERT_AFTER,
    super::merges::NOTES_MERGE,
    super::merges::TASKS_MERGE,
    super::merges::TAGS_MERGE,
    handoff::TOOL,
    super::self_tuning::TOOL,
    super::auto_offer::TOOL,
    super::tool_offer::TOOL,
    super::old_instructions::TOOL,
    super::fact_doubts::TOOL,
    super::fact_tidy::MERGE,
    super::fact_tidy::RETIRE,
    super::saved_views::CREATE,
    super::saved_views::UPDATE,
    results::TOOL,
];
/// Tells the member a run works for something, as a notification; it
/// changes nothing in the workspace.
pub(in crate::routes) const NOTIFY_ME: &str = "notify_me";
/// Run at once by `publication`, outside the change list.
pub(super) const PUBLICATION_TOOLS: &[&str] =
    &["notes_publication_get", "notes_publish", "notes_unpublish"];

const STATUSES: [&str; 4] = ["inbox", "planned", "done", "wont_do"];
const RECORD_REFS_LIMIT: usize = 20;

/// `McpWorkspace::AGENT_TOOLS`: `TOOLS` in order, then `AI_TOOLS`.
pub(super) fn tools() -> Vec<Tool> {
    let text = json!({ "type": "string" });
    let id = json!({ "type": "string", "description": "The record's id" });
    let tags = json!({ "type": "array", "items": { "type": "string" }, "description": "Tag names; replaces the record's tags" });
    let record_refs = json!({
        "type": "array",
        "maxItems": RECORD_REFS_LIMIT,
        "items": { "type": "string" },
        "description": "Linked records, each \"<extension id>/<record id>\" (for example a person from the People extension, or \"aquamarine/note-<id>\" for a note); replaces the record's links",
    });
    let task_fields = json!({
        "title": text,
        "notes": { "type": "string", "description": "Markdown" },
        "priority": { "type": "integer", "minimum": 0, "maximum": 3 },
        "due_on": { "type": "string", "description": "YYYY-MM-DD. The day the task is for; set it whenever the user names one (\"tomorrow\", \"on Friday\"). A task without it shows on Today." },
        "scheduled_at": { "type": "string", "description": "ISO 8601 time" },
        "duration_minutes": { "type": "integer" },
        "reminder_minutes": { "type": ["integer", "null"], "minimum": 0, "maximum": tasks::MAX_REMINDER_MINUTES, "description": "Send a reminder this many minutes before the task's scheduled time, or before 09:00 on its due date; null removes it" },
        "assignee": { "type": ["string", "null"], "description": "The member or agent the task is for: their name (a first name alone will do), user id or \"me\"; null leaves it for anyone. A new task in a shared workspace is yours when this is left out." },
        "snoozed_until": { "type": ["string", "null"], "description": "ISO 8601 time. Until then the task stays off Today, the task lists and autoplan; null wakes it" },
        "blocked_by": { "type": "array", "maxItems": tasks::BLOCKER_LIMIT, "items": { "type": "string" }, "description": "Ids of the tasks to finish first; replaces the list. While one is open, tasks_complete needs `anyway` and autoplan skips the task" },
        "project_id": id,
        "page_id": id,
        "source_anchor": { "type": "string", "description": "HH:MM or HH:MM:SS stamp of the journal entry in page_id the task came from" },
        "parent_id": id,
        "tags": tags,
        "record_refs": record_refs,
    });
    let page_fields = json!({
        "title": text,
        "body": { "type": "string", "description": "Markdown; Obsidian frontmatter is kept" },
        "parent_id": id,
        "tags": tags,
    });
    let event_fields = json!({
        "title": text,
        "starts_at": { "type": "string", "description": "ISO 8601 time. For an all-day event, its first day" },
        "ends_at": { "type": "string", "description": "ISO 8601 time. For an all-day event, midnight after its last day, as in iCalendar: a one-day event on 15 December ends at midnight starting 16 December" },
        "all_day": { "type": "boolean", "description": "Whether the event is on whole days. True when only a day was given and no time, such as \"tomorrow\"" },
        "location": text,
        "meeting_url": text,
        "description": { "type": "string", "description": "Markdown" },
        "recurrence": { "type": "string", "description": "How the event repeats, as an iCalendar RRULE: FREQ (DAILY, WEEKLY, MONTHLY or YEARLY), then optionally INTERVAL, BYDAY (weekly only) and UNTIL (YYYYMMDD) or COUNT. A class on Mondays and Wednesdays until 12 December 2026 is FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261212. starts_at and ends_at are the first occurrence. BYDAY and UNTIL are days on the event's own clock (its `timezone`; the user's time zone for a new event), whatever zone other times are in: a class at 09:00 on Mondays in Sydney that is in America/New_York is BYDAY=SU, and UNTIL is a day there too. When a new starts_at changes the day on that clock, send the rule for the new day. An empty string stops the event repeating." },
        "excluded_dates": { "type": "array", "items": { "type": "string" }, "description": "The dates (YYYY-MM-DD) of the occurrences a repeating event skips, each its `occurrence_date` in events_list, a day on the event's own clock; send the whole list. To move one occurrence, add its date here and create a separate event at the new time with series_id and original_date." },
        "series_id": { "type": "string", "description": "On the separate event that replaces one occurrence of a repeating event: that event's id, so deleting the repeating event deletes this one too. Needs original_date." },
        "original_date": { "type": "string", "description": "With series_id: the `occurrence_date` (YYYY-MM-DD) in events_list of the occurrence this event replaces, as added to the repeating event's excluded_dates." },
        "reminder": { "type": ["string", "integer", "null"], "description": "When the member is reminded of the event: minutes before it starts, 0 to 10080, or \"off\" for no reminder. Each member has their own; null follows their Event reminders setting again, as an event does that was given none. An all-day event sends none" },
        "tags": tags,
        "record_refs": record_refs,
    });
    let project_fields = json!({
        "name": { "type": "string", "maxLength": 80 },
        "color": { "type": "string", "enum": projects::COLORS },
        "keyword": { "type": "string", "maxLength": 40, "description": "A word that files captured tasks into this project" },
    });
    let with_id = |fields: &Value| {
        let mut properties = Map::new();
        properties.insert("id".into(), id.clone());
        if let Value::Object(fields) = fields {
            properties.extend(fields.clone());
        }
        Value::Object(properties)
    };
    let with_source = |fields: &Value| {
        let mut fields = fields.clone();
        if let Value::Object(properties) = &mut fields {
            properties.insert(
                "source_text".into(),
                json!({ "type": "string", "description": "When the task is made from words in the note page_id, those words copied exactly, as they occur once in the note. The words that the title repeats become a link to the task; other words, such as a day, stay. If the title words it differently, the link goes after the line." }),
            );
        }
        fields
    };
    let display: Map<String, Value> = DISPLAY
        .iter()
        .map(|key| (key.to_string(), json!({ "type": "boolean" })))
        .collect();
    let publication_fields = json!({
        "display": { "type": "object", "description": "What the public page shows; each key is true or false", "properties": display },
        "password": { "type": "string", "description": "4 to 72 characters; an empty string removes it" },
        "expires_at": { "type": "string", "description": "ISO 8601 time; an empty string clears it" },
        "slug": { "type": "string", "description": "Lowercase a-z, 0-9 and dashes, 3 to 80 characters; the old address redirects here" },
        "domain_id": { "type": "string", "description": "A verified custom domain's id; an empty string is the main address" },
        "use_custom_css": { "type": "boolean", "description": "Whether the public page uses the publisher's custom CSS; off for a new publication" },
    });
    let mut publish_fields = json!({ "id": id, "confirm": { "type": "boolean" } });
    if let (Some(fields), Value::Object(extra)) =
        (publish_fields.as_object_mut(), &publication_fields)
    {
        fields.extend(extra.clone());
    }
    let only_id = json!({ "id": id });
    let body = json!({ "type": "string", "description": "Markdown" });
    let heading =
        json!({ "type": "string", "description": "The heading's text, without the leading #" });
    let version = json!({ "type": "string", "description": "The `version` from your last read or change of this note" });
    let confirm = json!({ "type": "boolean", "description": "Needed over MCP in an end-to-end encrypted workspace, where the change has no undo" });
    let tool = |name, scope, description, properties: Value, required: &[&str]| Tool {
        name,
        scope,
        // Every scope but a read is proposed, including ones added later.
        write: scope != ANY_READ && scope != ANY_WRITE && !scope.starts_with("read:"),
        description,
        input_schema: json!({ "type": "object", "properties": properties, "required": required }),
    };
    vec![
        tool(
            "notes_list",
            "read:notes",
            "List active notes, newest first, without bodies. `query` searches titles and bodies like `search`, best match first, with each note's `match`, `passage` and `heading`; when there is `inexact`, `absent`, `meaning` or `cut` to say, as in `search`, the answer is that and the notes as `items`; `archived: true` lists archived notes instead; `starred: true` lists only starred notes (`favorite` on a note).",
            json!({
                "query": text,
                "archived": { "type": "boolean" },
                "starred": { "type": "boolean" },
                "limit": { "type": "integer", "minimum": 1, "maximum": 200 },
            }),
            &[],
        ),
        tool(
            "notes_get",
            "read:notes",
            "A note with its body, tags and links. When the note is too long to read whole, `all_headings` lists its headings ahead of the body. With `heading`, only that section comes back, as `section`, up to the next heading of the same or a higher level. A canvas comes back as `canvas`, its cards and the connections between them, in place of a body; `text_cut` marks a card that shows only the start of its text, and `cards_left_out` counts the cards that didn't fit; some connections are then left out too. With `card`, only that card comes back, with all of its text, its connections and its own `version`. `version` names the text you read; send it when you replace that text.",
            json!({
                "id": id,
                "heading": heading,
                "card": { "type": "string", "description": "The id of one card of a canvas" },
            }),
            &["id"],
        ),
        tool(
            "notes_create",
            "write:notes",
            "Create a note, or a folder or section to hold notes. A folder can sit only in another folder, a section or the top level; a section only at the top level. In a workflow run, a new note with no parent_id goes in the top-level folder \"System\".",
            {
                let mut fields = page_fields.clone();
                if let Some(fields) = fields.as_object_mut() {
                    fields.insert(
                        "kind".into(),
                        json!({ "type": "string", "enum": ["page", "folder", "section"], "description": "page by default" }),
                    );
                    fields.insert(
                        "template".into(),
                        json!({ "type": "boolean", "description": "Make the note a template, which new notes can be made from" }),
                    );
                }
                fields
            },
            &["title"],
        ),
        tool(
            "notes_update",
            "write:notes",
            "Change a note's title, body, parent, tags or star. A new body replaces the whole note, so send `version` from notes_get with it. A canvas's body cannot be changed.",
            {
                let mut fields = with_id(&page_fields);
                if let Some(fields) = fields.as_object_mut() {
                    fields.insert(
                        VERSION.into(),
                        json!({ "type": "string", "description": "Needed with `body`: the `version` from your last read or change of this note" }),
                    );
                    fields.insert("confirm".into(), confirm.clone());
                    fields.insert(
                        "starred".into(),
                        json!({ "type": "boolean", "description": "Star or unstar the note, as the star in the app does; starred notes are listed at the top of the sidebar for everyone in the workspace" }),
                    );
                }
                fields
            },
            &["id"],
        ),
        tool(
            "notes_append",
            "write:notes",
            "Add Markdown to the end of a note, keeping what it holds. Text under a heading the note already has goes into that section instead, without the list items and paragraphs it already holds, as notes_upsert adds them. Name the note by `id`, or give `date` for a daily note.",
            json!({
                "id": id,
                "date": { "type": "string", "description": "In place of id: YYYY-MM-DD, or today, for that day's daily note, which is made when missing" },
                "text": body,
            }),
            &["text"],
        ),
        tool(
            "notes_upsert",
            "write:notes",
            "Add list items to one section of a note, leaving out each item the section already has: one that starts with a day the section has an entry for, however that day is written, or one with nearly the same words. Use it for anything dated or kept as a running list, such as what happened in a month. The section is found by what its heading means, so \"December so far\" and \"December 2026\" are one section; a missing one is added. Write a month's heading as \"December 2026\", never with \"so far\", and start a dated item with its day's link, as \"[[2026-12-10|10 December]]: ...\". Lines already in the note are never changed: `results` in the answer says which items were added and gives the line kept in place of each one that was not. Name the note by `id`, or give `date` for a daily note.",
            json!({
                "id": id,
                "date": { "type": "string", "description": "In place of id: YYYY-MM-DD, or today, for that day's daily note, which is made when missing" },
                "section": { "type": "string", "description": "The section's heading, such as December 2026" },
                "entries": {
                    "type": "array",
                    "items": { "type": "string" },
                    "minItems": 1,
                    "maxItems": MAX_ENTRIES,
                    "description": "Markdown list items, one per entry. Lines indented under an item belong to it.",
                },
            }),
            &["section", "entries"],
        ),
        tool(
            "notes_replace_section",
            "write:notes",
            "Replace the text under one heading of a note, up to the next heading of the same or a higher level. The heading line stays. Read the section with notes_get first and send the `version` it gives.",
            json!({ "id": id, "heading": heading, "text": body, "version": version, "confirm": confirm }),
            &["id", "heading", "text", VERSION],
        ),
        tool(
            "notes_archive",
            "write:notes",
            "Archive a page or folder. A folder's pages move up to where the folder was.",
            json!({ "id": id }),
            &["id"],
        ),
        tool(
            "notes_publication_get",
            "read:notes",
            "A note's publication, or null, and the links that would not work for visitors if it were published now.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "notes_publish",
            "publish:notes",
            "Publish a note, or republish it with its current text. Keeps the URL and settings. When links would not work for visitors it fails with the list; call again with `confirm: true` to publish anyway.",
            publish_fields,
            &["id"],
        ),
        tool(
            "notes_unpublish",
            "publish:notes",
            "Take a published note offline. When other published notes link to it, it fails with their list; call again with `confirm_takedown: true`.",
            json!({ "id": id, "confirm_takedown": { "type": "boolean" } }),
            &["id"],
        ),
        tool(
            "tasks_list",
            "read:tasks",
            "List top-level tasks. `status` is inbox, planned, done or wont_do; `date` lists the tasks scheduled or due on a day, and with `to` on every day through `to` (a week: date is its first day, to its last). `assignee` picks whose: a member's name or user id, \"me\", \"unassigned\" or \"everyone\"; left out, your tasks and the unassigned ones. Snoozed tasks are left out unless `include_snoozed` is true. `limit` defaults to 50.",
            json!({
                "status": { "type": "string", "enum": STATUSES },
                "include_snoozed": { "type": "boolean" },
                "assignee": { "type": "string" },
                "date": { "type": "string", "description": "YYYY-MM-DD" },
                "to": { "type": "string", "description": "YYYY-MM-DD, at most 31 days after date" },
                "limit": { "type": "integer", "minimum": 1, "maximum": 200 },
            }),
            &[],
        ),
        tool(
            "tasks_get",
            "read:tasks",
            "A task with its subtasks.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "tasks_create",
            "write:tasks",
            "Create a task.",
            with_source(&task_fields),
            &["title"],
        ),
        tool(
            "tasks_update",
            "write:tasks",
            "Change a task's fields. `status: \"wont_do\"` closes it as won't do: it leaves the open lists like a done task but never counts as finished, and a repeating task moves on to its next occurrence. tasks_reopen opens it again.",
            {
                let mut fields = with_id(&task_fields);
                if let Some(fields) = fields.as_object_mut() {
                    fields.insert(
                        "status".into(),
                        json!({ "type": "string", "enum": ["wont_do"], "description": "Close the task as won't do" }),
                    );
                }
                fields
            },
            &["id"],
        ),
        tool(
            "tasks_complete",
            "write:tasks",
            "Mark a task done. A task blocked by an open task is refused; pass `anyway: true` to complete it first.",
            json!({ "id": id, "anyway": { "type": "boolean" } }),
            &["id"],
        ),
        tool(
            "tasks_reopen",
            "write:tasks",
            "Reopen a done or won't-do task.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "routines_list",
            "read:routines",
            "List active routines with their steps.",
            json!({}),
            &[],
        ),
        tool(
            "routines_get",
            "read:routines",
            "A routine with its steps and the id of its running run.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "routines_start",
            "write:routines",
            "Start a routine, or answer the run already going.",
            json!({ "id": id, "finish_by": { "type": "string", "description": "ISO 8601 time to finish by" } }),
            &["id"],
        ),
        tool(
            "events_list",
            "read:calendar",
            "List calendar events overlapping a range of days, 14 days from today by default. A repeating event is listed once for each occurrence, with `occurrence_date`, its day on the event's own clock (`timezone`), which recurrence and excluded_dates are on too. An all-day event has days (YYYY-MM-DD) for starts_at and ends_at: its first, and the one after its last. Events from a calendar feed carry read_only: true and their feed, and cannot be changed or deleted.",
            json!({
                "from": { "type": "string", "description": "YYYY-MM-DD" },
                "to": { "type": "string", "description": "YYYY-MM-DD, inclusive" },
            }),
            &[],
        ),
        tool(
            "events_create",
            "write:calendar",
            "Create a calendar event.",
            event_fields.clone(),
            &["title", "starts_at", "ends_at"],
        ),
        tool(
            "events_update",
            "write:calendar",
            "Change or reschedule a calendar event. A new starts_at without ends_at moves the event and keeps its length.",
            with_id(&event_fields),
            &["id"],
        ),
        tool(
            "events_delete",
            "write:calendar",
            "Delete a calendar event. Deleting a repeating event also deletes the events that replace single occurrences of it, unless keep_changed is true.",
            json!({ "id": id, "keep_changed": { "type": "boolean", "description": "For a repeating event: keep the events that replace single occurrences of it, as events of their own" }, "confirm": confirm }),
            &["id"],
        ),
        tool(
            "today",
            TODAY_SCOPES,
            "What is on your Today for a day, today by default: `tasks` scheduled or due that day, `overdue` tasks (the oldest 20, with `overdue_count`), calendar `events` and the `routines` set for that weekday. Each task and event has `when`, its day and time in words.",
            json!({ "date": { "type": "string", "description": "YYYY-MM-DD" } }),
            &[],
        ),
        tool(
            "context_now",
            "read:workspace",
            "Where the member is and what is in front of them now: `presence` (state active, idle, away, asleep, in_focus or in_meeting, `last_seen_at`), `screen` (the route their app shows and the record on it, with its title; null when the app reported none in the last 30 minutes), `now` (Today's Now task) and `next` (the next 2 tasks or events today), `focus` (a running focus session), `missed` (receipts of others' writes since the member was last seen) and `needs_you` (proposals and questions waiting for them; null for a token without full access). An end-to-end encrypted note or event you hold no key for gives its id and `sealed`, never its title. For an MCP client, the member turns this on per token.",
            json!({}),
            &[],
        ),
        tool(
            "reports_time",
            "read:tasks read:focus",
            "Where time went from `from` to `to` (both YYYY-MM-DD and included; the last 7 days by default, at most 366): total `minutes`, `by_day`, `by_project` (one row per `project_id` with `name`, `keyword`, `archived` and `tasks` counted; two projects may share a name) and `by_tag`. A task's time is its ended focus sessions in the range, or its length when it was done in the range with no session. A task with several tags counts under each, so `by_tag` may add up to more than `minutes`.",
            json!({
                "from": { "type": "string", "description": "YYYY-MM-DD" },
                "to": { "type": "string", "description": "YYYY-MM-DD" },
            }),
            &[],
        ),
        tool(
            "meetings_tasks",
            "write:tasks read:notes",
            "Make one task for each open action item in a meeting note: an unchecked checklist line such as `- [ ] Ana: send the slides, by Friday`. A name before the colon that is a member's assigns the task to them; any other name stays in the title. \"by …\" sets the due date. Each task is linked to the note. An item whose task the note already has, by title, is skipped, so running it again adds only new items. Answers `created` and `skipped`. Refused for an end-to-end encrypted note unless the run holds its key.",
            json!({ "page_id": id }),
            &["page_id"],
        ),
        tool(
            "search",
            ANY_READ,
            "Search notes, tasks, projects (by name and other names), routines, calendar events (by title and location) and extension records (by their title field and other names); only the families the token can read are searched. Any shared word matches, so use the few words that matter most, with spaces between them in any language. The whole query comes first, then what has the most and rarest of its words, and notes near in meaning stand between these; the last results may share only one. A note's `match` is `exact` when it has every word of the query but common ones such as `for`, or its plural, singular or possessive, and each code, number and quoted phrase as it is written. Otherwise it is `words`, or `meaning` for a note that is near in meaning and may share no word, and the note answers only if its passage does. `inexact`, when there, says that nothing searched is exact, and what was not searched. The best notes carry `passage`, the part that matched, and `heading`, the section it is in: when the passage isn't enough, read that section with `notes_get`, or make the call in `read` when there is one. `meaning`, when there, says which notes could not be compared by meaning. `absent`, when there, names the words of the query that no record searched has: then don't give a near match as the answer. It never names a day or a time, so compare those with the dates in the results. When the person asked about one of these words, say that it was not found, unless a passage says the same in other words or shows the same number written another way. For a code or a quoted phrase, other words are not enough. Leave out words you added yourself. `cut` says what a long answer left out.",
            json!({ "query": text }),
            &["query"],
        ),
        // Answered where the caller's scopes are known, never by `run`.
        tool(
            about::TOOL,
            ANY_READ,
            about::DESCRIPTION,
            about::properties(),
            &["record"],
        ),
        tool(
            "workflows_list",
            ANY_WRITE,
            "List the owner's workflows that start when a record is added, changed or deleted or gets a tag, or a task is completed, and those you may ask to run: each one's `id`, `name`, its `starts`, each a record kind (`on_record`: Task, CalendarEvent, Page, or ExtensionRecord with its `extension_id` and `collection`) and action (`on_action`: created, updated, deleted, completed, or `tagged:` and the name of the tag the record gets, left out unless you may read tags) that start it, `may_loop`, true when it was paused because its runs kept starting from an MCP client's changes, and `can_run`, true when you may ask it to run with `workflows_run`. A write of yours that matches a start starts it. Call this before writing in response to a change you observed.",
            json!({}),
            &[],
        ),
        tool(
            "workflows_run",
            "run:workflows",
            "Ask one of the owner's workflows to run, one whose `can_run` is true in `workflows_list`. Answers the run's id only; read what the run did through the records it changed. `input` is text the run is given as data from you, not as instructions; a workflow takes none when all its steps are tools, when a tool step uses what an AI step wrote, or when it holds a key copy. A run sent `input`, and any run you ask for until the owner allows you for that workflow, reaches only what your scopes reach in its AI steps and cannot fetch web pages, search the web or use remote servers. Its tool steps run with the arguments the owner saved, and one that publishes or uses another service is not started. A workflow runs at most once in 5 minutes and 24 times in 24 hours, counting runs that changes started.",
            json!({
                "workflow": { "type": "string", "description": "The workflow's id or exact name" },
                "input": { "type": "string", "maxLength": 2000, "description": "Text for the run, at most 2,000 characters" },
            }),
            &["workflow"],
        ),
        tool(
            "workflows_propose",
            "propose:workflows",
            "Propose a workflow to the owner. It is saved paused and never runs until the owner reviews every setting and saves it in the app; the owner is notified. Give `instructions` for the owner's AI, a `tool` and its `tool_arguments` to run one tool with no AI, or up to 8 `steps` run one after another in one run. A proposal cannot use remote servers, hold a key copy or run on a device. A `level` of auto and `fetches` are shown to the owner as asked for and take effect only if the owner turns them on. At most 10 proposals wait for review at once, and one not reviewed in 30 days is deleted. Answers the proposed workflow.",
            json!({
                "name": { "type": "string", "maxLength": 80 },
                "starts": { "type": "array", "maxItems": 5, "items": { "type": "object" }, "description": "What starts it, each `{kind, ...}`: `schedule {days, run_at}`, `interval {every_hours}`, `change {on_record, on_action}` (`on_action` is created, updated, deleted, completed for a task, or `tagged:ready` for a record that gets the tag ready, once; with `extension_id` and `collection` for ExtensionRecord), `relative {anchor, offset_minutes}` (anchor `event_start`, `event_end`, `task_due` or `task_overdue`; minutes after it, negative for before, at most a week either way), `presence {on_presence}` (`back`, `away`, `asleep`, `focus_start` or `focus_end`: when the owner's presence changes so) or `call`. None: it runs only when the owner runs it" },
                "conditions": { "type": "object", "description": "`{clock, match, items}`, as the workflows API takes them. Leave out for none" },
                "instructions": { "type": "string", "maxLength": 4000, "description": "What the owner's AI is told to do" },
                "tool": { "type": "string", "description": "A tool the owner's workflows may run with no AI" },
                "tool_arguments": { "type": "object" },
                "steps": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 8,
                    "items": {
                        "type": "object",
                        "properties": {
                            "kind": { "type": "string", "enum": ["tool", "ai"] },
                            "tool": { "type": "string" },
                            "arguments": { "type": "object" },
                            "instructions": { "type": "string", "maxLength": 4000 },
                        },
                        "required": ["kind"],
                    },
                    "description": "In place of `instructions` or `tool`: each `{kind: \"tool\", tool, arguments}` or `{kind: \"ai\", instructions}`. A later step uses an earlier one's output by writing `{{step N}}` in an argument or its instructions. Tool steps alone run with AI off",
                },
                "level": { "type": "string", "enum": ["ask", "auto"], "description": "\"auto\" asks that the run's changes are saved without asking the owner; \"ask\", the default, has them wait" },
                "fetches": { "type": "boolean", "description": "Asks for \"Fetch web pages\"" },
            }),
            &["name"],
        ),
        tool(
            "agents_list",
            ANY_WRITE,
            "List the owner's agents, in name order: each one's `id`, `name`, `kind` (notes, tasks, people, research or team for an agent added from the built-in packs, null for one the owner made), `level` (off, suggest, ask or auto: what its workflows may do without asking; null when they differ) and `can_ask`, true when you may ask it with `ask_agent`.",
            json!({}),
            &[],
        ),
        tool(
            "ask_agent",
            "run:workflows",
            "Ask one of the owner's agents, one whose `can_ask` is true in `agents_list`, to run its workflow that starts when an outside client asks. Answers the run's id only; read what the run did through the records it changed. `input`, reach and limits are as for `workflows_run`: the input is data, not instructions; until the owner allows you for that workflow, the run reaches only what your scopes reach and its changes wait for the owner; and the workflow runs at most once in 5 minutes and 24 times in 24 hours.",
            json!({
                "agent": { "type": "string", "description": "The agent's id or exact name" },
                "input": { "type": "string", "maxLength": 2000, "description": "Text for the run, at most 2,000 characters" },
            }),
            &["agent"],
        ),
        tool(
            "notes_move",
            "write:notes",
            "Move a page or folder into a folder or section, or to the top level when `parent_id` is null.",
            json!({
                "id": id,
                "parent_id": { "type": ["string", "null"], "description": "The new parent's id, or null for the top level" },
                "position": { "type": "integer", "minimum": 0 },
            }),
            &["id", "parent_id"],
        ),
        tool(
            "notes_restore",
            "write:notes",
            "Bring back an archived page or folder. Find archived notes with `notes_list` and `archived: true`.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "projects_list",
            "read:projects",
            "List projects in order. `archived: true` includes archived ones. A task's `project_id` is one of these ids, and `other_names` is what else the project is called.",
            json!({ "archived": { "type": "boolean" } }),
            &[],
        ),
        tool(
            "projects_create",
            "write:projects",
            "Create a project. Check `projects_list` first so you don't create one that already exists.",
            project_fields.clone(),
            &["name"],
        ),
        tool(
            "projects_update",
            "write:projects",
            "Rename or recolour a project, or change its keyword.",
            with_id(&project_fields),
            &["id"],
        ),
        tool(
            "projects_archive",
            "write:projects",
            "Archive a project. Its tasks keep it.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "tags_list",
            "read:tags",
            "List the workspace's tags with how many records use each. Reuse these names instead of near-duplicates.",
            json!({}),
            &[],
        ),
        tool(
            "members_list",
            "read:settings",
            "List the workspace's members, oldest first: each one's name, user id (a task's `assignee_id`), role and whether it is you; its agents, which a task can be assigned to as well; and the invitations not yet accepted.",
            json!({}),
            &[],
        ),
        tool(
            "activity_list",
            ANY_READ,
            "List receipts for the workspace's writes, newest first, at most 50 a page: each with `id` (the `receipt_id` a write answers), `at`, `writer` (`kind` you, member, ai, workflow, agent, mcp, client, extension, sync or server, and `name`), the records it touched in `items` (`record_type`, `record_id`, `action`, `fields`, `title` unless end-to-end encrypted) or the AI's changes in `actions`. Only the record kinds your token can read are listed. Pass `next` back as `after` for the page before.",
            json!({
                "after": text.clone(),
                "limit": { "type": "integer", "minimum": 1, "maximum": crate::routes::activity::MAX_LIMIT },
                "writer": { "type": "string", "enum": ["everyone", "you", "members", "ai", "workflows", "agents", "clients", "extensions", "sync"] },
                "record_type": { "type": "string", "enum": ["Task", "Page", "CalendarEvent", "Project", "Routine", "Attachment", "ExtensionRecord"], "description": "With record_id: one record's history" },
                "record_id": id.clone(),
                "q": { "type": "string", "description": "Words in a record's title or a change's summary" },
            }),
            &[],
        ),
        tool(
            "notifications_list",
            "read:notifications",
            "List your notifications, unread first, then newest, at most 50. `read_at` is null while one is unread; `path` is the app screen it opens. `unread: true` lists only unread ones.",
            json!({ "unread": { "type": "boolean" } }),
            &[],
        ),
        tool(
            "notifications_read",
            "write:notifications",
            "Mark one of your notifications read by `id`, or all of them with `all: true`. Answers your notifications as notifications_list does.",
            json!({ "id": id, "all": { "type": "boolean" } }),
            &[],
        ),
        tool(
            "notes_add_card",
            "write:notes",
            "Add a card to a canvas (a note that notes_get answers with `canvas`): a text card with `text`, a card showing a note with `note_id`, or a card showing a workspace file, such as an image, with `file`. The card goes beside the canvas's cards, covering none of them. Answers the canvas as notes_get does; the new card is the last.",
            json!({
                "id": id,
                "text": { "type": "string", "description": "Markdown for a text card" },
                "note_id": { "type": "string", "description": "The note a note card shows" },
                "file": { "type": "string", "description": "The name of the workspace file a file card shows, such as a Studio reference's `file`" },
            }),
            &["id"],
        ),
        tool(
            "notes_edit_canvas",
            "write:notes",
            "Change the cards of a canvas (a note that notes_get answers with `canvas`), naming cards and connections by the ids notes_get gives. `place` moves or resizes cards; a group takes the cards inside it. `remove` removes cards with their connections, `connect` connects two cards, and `disconnect` removes connections. A call that names a missing card or connection changes nothing. Before `remove` or `disconnect`, read the canvas with notes_get and send the `version` it gives; before you remove a card that is marked `text_cut` or left out, or delete a connection that was left out, also read the card, or a card the connection joins, with `card` and send the version of that read in `card_versions`. Answers the canvas as notes_get does.",
            json!({
                "id": id,
                "version": { "type": "string", "description": "Needed with `remove` or `disconnect`: the `version` from your last read or change of this canvas" },
                versions::CARD_VERSIONS: {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "card": { "type": "string" },
                            "version": { "type": "string" },
                        },
                        "required": ["card", "version"],
                    },
                    "description": "For each card in `remove` that the canvas's read cut or left out, and for a card of each connection it left out that you delete, `{card, version}` with the `version` from the read of that card",
                },
                "place": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "card": { "type": "string" },
                            "x": { "type": "integer" },
                            "y": { "type": "integer" },
                            "width": { "type": "integer" },
                            "height": { "type": "integer" },
                        },
                        "required": ["card"],
                    },
                    "description": "Cards to move or resize, each `{card, x, y, width, height}`; a field left out keeps its value",
                },
                "connect": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "from": { "type": "string" },
                            "to": { "type": "string" },
                            "label": { "type": "string" },
                        },
                        "required": ["from", "to"],
                    },
                    "description": "Connections to add, each `{from, to, label}` with card ids",
                },
                "remove": { "type": "array", "items": { "type": "string" }, "description": "Ids of the cards to remove" },
                "disconnect": { "type": "array", "items": { "type": "string" }, "description": "Ids of the connections to remove" },
                "confirm": confirm.clone(),
            }),
            &["id"],
        ),
        tool(
            "tasks_pause",
            "write:tasks",
            "Pause a task until it is resumed.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "tasks_resume",
            "write:tasks",
            "Resume a paused task.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "tasks_unschedule",
            "write:tasks",
            "Take a task off its scheduled time and back to the inbox. Its due day stays.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "routines_advance",
            "write:routines",
            "End the current step of a routine's running run, as done or skipped, and start the next. After the last step the run finishes.",
            json!({ "id": id, "outcome": { "type": "string", "enum": ["done", "skipped"], "description": "done by default" } }),
            &["id"],
        ),
        tool(
            "routines_defer",
            "write:routines",
            "Move the current step of a routine's running run to the end and start the next one.",
            only_id.clone(),
            &["id"],
        ),
        tool(
            "routines_abandon",
            "write:routines",
            "Stop a routine's running run: the current step is skipped and the run ends.",
            only_id,
            &["id"],
        ),
        tool(
            history::RECORDS_HISTORY,
            ANY_READ,
            "What changed in a task, event, note or project: its changes, newest first, each with its time, who made it (a member, the AI, or a client) and the names of the fields it changed, then the current values of those fields unless the record is end-to-end encrypted. For a repeating event, also the date of its previous occurrence and that day's linked note.",
            json!({
                "kind": { "type": "string", "enum": ["task", "event", "page", "project"], "description": "page is a note" },
                "id": id,
                "limit": { "type": "integer", "minimum": 1, "maximum": history::HISTORY_LIMIT, "description": "How many changes, 10 if left out" },
            }),
            &["kind", "id"],
        ),
        tool(
            NOTIFY_ME,
            "write:notifications",
            "Send the person this run works for a notification, shown in the app and as a system notification: a title and an optional line under it. Use it only to tell them what they asked to hear about. It changes nothing in the workspace.",
            json!({
                "title": { "type": "string", "maxLength": 120, "description": "What happened, in a few words" },
                "body": { "type": "string", "maxLength": 200, "description": "One line of detail" },
            }),
            &["title"],
        ),
        tool(
            "notes_questions",
            "read:notes",
            "The questions waiting in notes changed this week: lines that start with `?` or \"look up\", with no draft answer under them and none answered or discarded before. At most 10, each with `page_id`, the note's `title`, the `question` as written and its `hash`. Where notes are end-to-end encrypted it lists none and answers `waiting`.",
            json!({}),
            &[],
        ),
        tool(
            "notes_draft_answer",
            "write:notes",
            "Put a draft answer under a question line that notes_questions listed, as a callout the person keeps or discards. The first line of `answer` is what shows until it is opened. `sources`: the https addresses the answer came from. The question is then never listed again.",
            json!({
                "page_id": id,
                "hash": { "type": "string", "description": "The question's hash from notes_questions" },
                "answer": { "type": "string", "maxLength": 4000, "description": "Plain text; a short first line, then any detail" },
                "sources": { "type": "array", "maxItems": 5, "items": { "type": "string" } },
            }),
            &["page_id", "hash", "answer"],
        ),
        tool(
            handoff::TOOL,
            "write:tasks",
            handoff::DESCRIPTION,
            json!({
                "id": id,
                "agent": { "type": "string", "description": "The agent's name or user id" },
                "plan": { "type": "string", "maxLength": handoff::PLAN_CHARS, "description": "Markdown: what is done, what is left, what you need from them" },
            }),
            &["id", "agent", "plan"],
        ),
        tool(
            "notes_check_watches",
            "write:notes",
            "Read the pages the person watches that are due a read, at most 3, and add what changed on each to its note in the Watching folder. Nothing is written for a page that did not change.",
            json!({}),
            &[],
        ),
        tool(
            "notes_reading_digest",
            "write:notes",
            "Write this week's reading digest: the notes clipped in the last 7 days, grouped by the project each one names, as the note \"Week of <Monday>\" in the Reading digests folder. Run again in the same week, it adds the clips the note does not list and changes nothing else. A week with no clips writes nothing.",
            json!({}),
            &[],
        ),
        tool(
            super::rule_passes::REPLACE_LINE,
            "write:notes",
            "Replace one line of a note with another, leaving the rest as it is. `line` is the line exactly as the note has it, and must occur once.",
            json!({
                "id": id,
                "line": { "type": "string", "description": "The line as the note has it now" },
                "text": { "type": "string", "description": "What the line reads instead, one line of Markdown" },
                "reason": { "type": "string", "maxLength": 120, "description": "Why, in a few words, shown beside the suggestion" },
                "link": { "type": "string", "description": "The title of the note the new text links to, when that is the change" },
            }),
            &["id", "line", "text"],
        ),
        tool(
            in_place::INSERT_AFTER,
            "write:notes",
            in_place::INSERT_DESCRIPTION,
            json!({
                "id": id,
                "after": { "type": "string", "description": "A line as the note has it now" },
                "text": { "type": "string", "maxLength": 4000, "description": "Markdown to add below it" },
            }),
            &["id", "after", "text"],
        ),
        tool(
            super::own_collections::CREATE,
            "write:extensions",
            super::own_collections::CREATE_DESCRIPTION,
            super::own_collections::create_schema(),
            &["name", "singular", "fields"],
        ),
        tool(
            super::own_collections::CHANGE,
            "write:extensions",
            super::own_collections::CHANGE_DESCRIPTION,
            super::own_collections::change_schema(),
            &["collection"],
        ),
        tool(
            super::merges::NOTES_MERGE,
            "write:notes",
            "Merge the note `from` into the note `id`: the lines `id` lacks move to its end, with `from`'s tags, folder (when `id` has none) and tasks; links to `from` in other notes point at `id`; `from` is archived.",
            json!({
                "id": { "type": "string", "description": "The note that stays" },
                "from": { "type": "string", "description": "The note merged into it, then archived" },
            }),
            &["id", "from"],
        ),
        tool(
            super::merges::TASKS_MERGE,
            "write:tasks",
            "Merge the task `from` into the task `id`: its notes, tags and subtasks move to `id`, tasks it blocked wait on `id`, and `from` is deleted. `id` also gets the date, project and assignee that it lacks; `not_kept` in the result has the values of `from` that are lost, such as its repeat.",
            json!({
                "id": { "type": "string", "description": "The task that stays" },
                "from": { "type": "string", "description": "The task merged into it, then deleted" },
            }),
            &["id", "from"],
        ),
        tool(
            super::merges::TAGS_MERGE,
            "write:tags",
            "Merge the tag `from` into the tag `into`: every record tagged `from` is tagged `into`, `#from` in note text and task titles reads `#into`, and `from` is deleted.",
            json!({
                "from": { "type": "string", "description": "The tag's name, without #" },
                "into": { "type": "string", "description": "The tag that stays, without #" },
            }),
            &["from", "into"],
        ),
        tool(
            super::self_tuning::TOOL,
            "write:settings",
            super::self_tuning::DESCRIPTION,
            super::self_tuning::input_schema(),
            &["id", "instructions", "before"],
        ),
        tool(
            super::auto_offer::TOOL,
            "write:settings",
            super::auto_offer::DESCRIPTION,
            super::auto_offer::input_schema(),
            &["workflow", "level", "before"],
        ),
        tool(
            super::tool_offer::TOOL,
            "write:settings",
            super::tool_offer::DESCRIPTION,
            super::tool_offer::input_schema(),
            &["tool"],
        ),
        tool(
            super::old_instructions::TOOL,
            "write:settings",
            super::old_instructions::DESCRIPTION,
            super::old_instructions::input_schema(),
            &["line"],
        ),
        tool(
            super::fact_doubts::TOOL,
            "write:settings",
            super::fact_doubts::DESCRIPTION,
            super::fact_doubts::input_schema(),
            &["ref", "fact", "line"],
        ),
        tool(
            super::fact_tidy::MERGE,
            "write:settings",
            "Show the fact `fact` from a note as one with `other`, which says the same.",
            super::fact_tidy::input_schema(),
            &["ref", "fact", "other"],
        ),
        tool(
            super::fact_tidy::RETIRE,
            "write:settings",
            "Say that the fact `fact` from a note is no longer so, as `other` took its place.",
            super::fact_tidy::input_schema(),
            &["ref", "fact", "other"],
        ),
        tool(
            super::saved_views::CREATE,
            "write:settings",
            super::saved_views::CREATE_DESCRIPTION,
            super::saved_views::create_schema(),
            &["source", "name", "kind"],
        ),
        tool(
            super::saved_views::UPDATE,
            "write:settings",
            super::saved_views::UPDATE_DESCRIPTION,
            super::saved_views::update_schema(),
            &[],
        ),
        tool(
            results::TOOL,
            "write:notes",
            results::DESCRIPTION,
            results::input_schema(),
            &["title", "cards"],
        ),
    ]
    .into_iter()
    .chain(channel_tools::tools())
    .chain([access::tool()])
    .collect()
}

/// Runs one tool. A refusal the API would answer with a 4xx status is the
/// tool's failure; anything else is an error. `keys_from`: an MCP client's
/// aqm_ token, or a keyed workflow run's copies, which may hold the keys of
/// end-to-end encrypted notes and events; the tool then reads and writes
/// them as the REST controllers do. Only callers that keep no copy of the
/// text pass it, and a workflow's copies only for a read. `asked` is what
/// [`found::asked`] gives for a search, or `Asked::Off`.
pub(super) async fn run(
    conn: &mut PgConnection,
    ws: &Ws,
    keys_from: Option<KeySource<'_>>,
    writes: &mut Writes,
    name: &str,
    args: &Map<String, Value>,
    asked: &Asked,
) -> Result<Reply, ApiError> {
    if name == "context_now" {
        let user = writes.user.ok_or_else(ApiError::not_found)?;
        let asker = super::context::Asker {
            user,
            identity: super::context::identity_of(conn, user).await?,
            full: true,
            allows: &|_| true,
            keys_from,
        };
        return reply(super::context::context_now(conn, ws, &asker).await);
    }
    let collection = if name.starts_with("notes_") || name == "meetings_tasks" {
        Some("pages")
    } else if reads_events(name) {
        Some("calendar_events")
    } else {
        None
    };
    let keys = match (keys_from, collection) {
        (Some(source), Some(collection)) => {
            sealed::keys(conn, source, ws.account_id, collection).await?
        }
        _ => None,
    };
    let answer = boxed(|| result(conn, ws, keys.as_ref(), writes, name, args, asked)).await;
    let mut reply = reply(answer)?;
    reply.outdated = writes.outdated;
    reply.replaced = writes.replaced.take();
    Ok(reply)
}

/// A page as the API answers it, with its sealed title and body opened when
/// `keys` hold its key, as `GET /pages/:id` answers a key token.
pub(super) fn opened(mut page: Value, keys: Option<&Keys>) -> Value {
    let id = page
        .get("id")
        .and_then(Value::as_str)
        .and_then(|id| Uuid::parse_str(id).ok());
    let version = page
        .get("key_version")
        .and_then(Value::as_i64)
        .and_then(|v| i32::try_from(v).ok());
    let ciphertext = page.get("ciphertext").and_then(Value::as_str);
    let (Some(id), Some(ciphertext)) = (id, ciphertext) else {
        return page;
    };
    let Some(open) = sealed::open(keys, id, version, Some(ciphertext)) else {
        return page;
    };
    if let Some(fields) = page.as_object_mut() {
        for name in ["title", "body"] {
            if let Some(value) = sealed::field(&open, name) {
                fields.insert(name.into(), Value::String(value));
            }
        }
        fields.remove("ciphertext");
        fields.remove("key_version");
    }
    page
}

/// [`one`] page, opened with `keys`, with the version of its text when that
/// is open.
pub(super) async fn opened_page(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    id: Uuid,
) -> Result<Value, ApiError> {
    let mut page = opened(one(conn, ws, "Page", id).await?, keys);
    let version = versions::readable_body(&page).map(version_of);
    if let (Some(version), Value::Object(fields)) = (version, &mut page) {
        fields.insert(VERSION.into(), json!(version));
    }
    Ok(page)
}

/// Locks note `id` until the write is saved, so nothing changes it between
/// the read a write starts from and the save.
pub(super) async fn note_for_update(
    conn: &mut PgConnection,
    account: Uuid,
    id: &str,
) -> Result<Uuid, ApiError> {
    lock(conn, account, id).await?;
    find_id(conn, "pages", account, id).await
}

/// Refuses a tool that replaces text of `page` its caller has not read as
/// it is now.
fn check_overwrite(
    writes: &mut Writes,
    page: &Value,
    name: &str,
    args: &Map<String, Value>,
) -> Result<(), ApiError> {
    let Overwrite::Checked { shows, fitted } = writes.overwrite else {
        return Ok(());
    };
    if !versions::overwrites(name, args) {
        return Ok(());
    }
    writes.replaced = page.get(VERSION).map(params::to_s);
    match versions::refused_overwrite(page, name, args, shows, fitted) {
        None => Ok(()),
        Some(refusal) => {
            writes.outdated = true;
            Err(refusal)
        }
    }
}

/// Pages among `ids` without their bodies, opened with `keys`.
async fn listed(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    ids: &[Uuid],
) -> Result<Vec<Value>, ApiError> {
    let pages = serialized(conn, ws, "Page", ids).await?;
    Ok(pages
        .into_iter()
        .map(|p| without_body(opened(p, keys)))
        .collect())
}

/// The publication tools, which run at once with the API's own code: a
/// publication is not in the change list.
pub(super) async fn publication(
    pool: &sqlx::PgPool,
    by: &Publisher<'_>,
    name: &str,
    args: &Map<String, Value>,
) -> Result<Reply, ApiError> {
    if name == "notes_publication_get" {
        let id = args.get("id").map(params::to_s).unwrap_or_default();
        let mut conn = pool.acquire().await?;
        return reply(publications::publication_state(&mut conn, by, &id).await);
    }
    publication_in(pool, pool.begin().await?, by, name, args).await
}

/// The write of [`publication`] in `tx`, which this commits.
pub(super) async fn publication_in(
    pool: &sqlx::PgPool,
    mut tx: sqlx::Transaction<'static, sqlx::Postgres>,
    by: &Publisher<'_>,
    name: &str,
    args: &Map<String, Value>,
) -> Result<Reply, ApiError> {
    match change_publication(&mut tx, by, name, args).await {
        Ok((body, events)) => {
            tx.commit().await?;
            events.send(pool);
            reply(Ok(body))
        }
        Err(error) => reply(Err(error)),
    }
}

/// `notes_publish` or `notes_unpublish` on `conn`, with the API's own code.
pub(super) async fn change_publication(
    conn: &mut PgConnection,
    by: &Publisher<'_>,
    name: &str,
    args: &Map<String, Value>,
) -> Result<(Value, Events), ApiError> {
    let id = args.get("id").map(params::to_s).unwrap_or_default();
    let keys: &[&str] = if name == "notes_publish" {
        &[
            "confirm",
            "display",
            "password",
            "expires_at",
            "slug",
            "domain_id",
            "use_custom_css",
        ]
    } else {
        &["confirm_takedown"]
    };
    let sent = Params(
        args.iter()
            .filter(|(key, _)| keys.contains(&key.as_str()))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect(),
    );
    if name == "notes_publish" {
        publications::publish(conn, by, &id, &sent, false).await
    } else {
        publications::take_down(conn, by, &id, &sent).await
    }
}

/// An event's id, ciphertext and key version, sealed by the app when the
/// user accepted an events_create on an encrypted calendar. An extension
/// record and a note are sent the same way.
pub(super) struct SealedEvent {
    pub(super) id: Uuid,
    pub(super) ciphertext: String,
    pub(super) key_version: i32,
    pub(super) page: SealedPage,
}

/// What the app sends with a note it sealed, besides the ciphertext.
#[derive(Default)]
pub(super) struct SealedPage {
    /// What the app parsed from the body before sealing it.
    pub(super) category: Option<String>,
    pub(super) date: Option<String>,
    /// Comma-separated.
    pub(super) tag_names: Option<String>,
    /// The page's `updated_at` as the app read it.
    pub(super) base_updated_at: Option<String>,
    /// The page does not exist yet.
    pub(super) created: bool,
    /// The folder a new daily note goes in.
    pub(super) parent_id: Option<String>,
    /// A daily notes folder to make first, for a new daily note sent
    /// without `parent_id`: a runner cannot write pages on its own.
    pub(super) folder: Option<Box<SealedFolder>>,
}

/// A folder a device sealed.
pub(super) struct SealedFolder {
    pub(super) id: Uuid,
    pub(super) ciphertext: String,
    pub(super) key_version: i32,
}

/// `CalendarEvent.sealed_fields`.
pub(super) const SEALED_EVENT_FIELDS: &[&str] = &[
    "title",
    "location",
    "meeting_url",
    "description",
    "record_refs",
];

/// `run(name, args, sealed:)` of an events_create: the event keeps its
/// times and tags, and its text is the app's ciphertext.
pub(super) async fn create_sealed_event(
    conn: &mut PgConnection,
    ws: &Ws,
    writes: &mut Writes,
    args: &Map<String, Value>,
    sealed: &SealedEvent,
) -> Result<Reply, ApiError> {
    let mut args = args.clone();
    for field in SEALED_EVENT_FIELDS {
        args.remove(*field);
    }
    let created = async {
        let params = event_params(ws, &args)?;
        let reminder = Choice::sent(&params)?;
        let mut event = calendar::create_sealed_event(
            conn,
            &mut writes.changes,
            ws.account_id,
            ws.zone,
            &params,
            (sealed.id, sealed.ciphertext.clone(), sealed.key_version),
        )
        .await?;
        keep_reminder(conn, ws, writes.user, reminder, &mut event).await?;
        Ok(event)
    };
    reply(created.await)
}

/// Keeps the reminder that `user` chose for `event`, and answers it with it.
async fn keep_reminder(
    conn: &mut PgConnection,
    ws: &Ws,
    user: Option<Uuid>,
    reminder: Patch<Choice>,
    event: &mut Value,
) -> Result<(), ApiError> {
    let id = event["id"].as_str().and_then(|id| Uuid::parse_str(id).ok());
    if let (Some(user), Some(id)) = (user, id) {
        Choice::keep(reminder, conn, (ws.account_id, user), id).await?;
        reminders::show_choices(conn, user, [event]).await?;
    }
    Ok(())
}

/// `event_attrs`.
fn event_params(ws: &Ws, args: &Map<String, Value>) -> Result<Params, ApiError> {
    let mut attrs = Map::new();
    for key in [
        "title",
        "all_day",
        "location",
        "meeting_url",
        "description",
        "recurrence",
        "excluded_dates",
        "series_id",
        "original_date",
        "timezone",
        "reminder",
    ] {
        if let Some(value) = args.get(key) {
            attrs.insert(key.into(), value.clone());
        }
    }
    for (key, label) in [("starts_at", "Starts at"), ("ends_at", "Ends at")] {
        if present(args, key) {
            let value = text(args, key);
            if time::parse_time(&value, ws.zone).is_none() {
                return Err(refused(&format!("{label} is not a time")));
            }
            attrs.insert(key.into(), Value::String(value));
        }
    }
    tags_and_refs(args, &mut attrs);
    Ok(cast(attrs))
}

/// Tool arguments that passed their schema, cast to the type each field is
/// read as: the schema takes `2.0` for an integer, which a typed read refuses.
fn cast(mut attrs: Map<String, Value>) -> Params {
    for (key, value) in &mut attrs {
        *value = match key.as_str() {
            _ if value.is_array() || value.is_object() => continue,
            // Null removes a task's reminder, or a choice for an event.
            "reminder_minutes" | "reminder" if value.is_null() => continue,
            "priority" | "duration_minutes" | "position" | "reminder_minutes" => {
                json!(params::integer(value))
            }
            "all_day" | "favorite" | "draft" => json!(params::boolean(value)),
            _ => json!(params::string(value)),
        };
    }
    Params(attrs)
}

/// `tag_names` and `record_refs` of the tags and links sent.
fn tags_and_refs(args: &Map<String, Value>, attrs: &mut Map<String, Value>) {
    if args.contains_key("tags") {
        attrs.insert("tag_names".into(), tag_names(args));
    }
    if args.contains_key("record_refs") {
        let refs = array(args.get("record_refs"))
            .iter()
            .map(|r| Value::String(params::to_s(r)))
            .collect();
        attrs.insert("record_refs".into(), Value::Array(refs));
    }
}

/// A tool's result as its answer, or a 4xx refusal as its failure. The
/// API's `locked` flag is left out, as `ExtensionRecord::Locked` has none.
pub(super) fn reply(result: Result<Value, ApiError>) -> Result<Reply, ApiError> {
    match result {
        Ok(data) => Ok(answer(data)),
        Err(error) if error.status().is_client_error() => {
            let mut details = error.body().as_object().cloned().unwrap_or_default();
            let message = details
                .remove("error")
                .map(|e| params::to_s(&e))
                .unwrap_or_default();
            details.remove("locked");
            Ok(failure(&message, details))
        }
        Err(error) => Err(error),
    }
}

/// JSON for the model to read: compact, and without null fields, which
/// every later turn would read again. A record whose text is sealed
/// carries a note that it is encrypted instead of its ciphertext.
pub(super) fn compact(data: &Value) -> String {
    serde_json::to_string(&without_nulls(data)).unwrap_or_default()
}

const SEALED_NOTE: &str = "End-to-end encrypted: its text can't be read here.";

/// The fields of a listed record that say nothing when they are empty.
const EMPTY_FIELDS: &[&str] = &[
    "aliases",
    "blocked_by",
    "board_column",
    "draft",
    "favorite",
    "links",
    "position",
    "record_refs",
    "repeat_from_completion",
    "subtasks_done",
    "subtasks_total",
    "tags",
    "template",
];

/// Takes the empty ones of `EMPTY_FIELDS` off each record of a list, or of
/// the lists in `answer`: most of a long list is these.
fn without_empty_fields(answer: &mut Value) {
    let lists = match answer {
        Value::Array(records) => vec![records],
        Value::Object(fields) => fields
            .values_mut()
            .filter_map(Value::as_array_mut)
            .collect(),
        _ => return,
    };
    for record in lists.into_iter().flatten().filter_map(Value::as_object_mut) {
        let no_subtasks = record.get("subtasks_total") == Some(&json!(0));
        record.retain(|key, value| {
            let empty = *value == json!([]) || *value == json!(0) || *value == json!(false);
            // None done of several says something.
            let kept = key == "subtasks_done" && !no_subtasks;
            !empty || kept || !EMPTY_FIELDS.contains(&key.as_str())
        });
    }
}

/// What the agent's model reads of a reply: a JSON answer without its nulls
/// and the empty fields of its records.
pub(super) fn for_model(reply: Reply) -> (String, bool) {
    if reply.error {
        return (reply.text, true);
    }
    match serde_json::from_str::<Value>(&reply.text) {
        Ok(mut data) => {
            without_empty_fields(&mut data);
            fit_canvas_answer(&mut data);
            fit_events(&mut data);
            (compact(&data), false)
        }
        Err(_) => (reply.text, false),
    }
}

/// Leaves out the cards of a canvas too large for the model's read, so that
/// the cut of the answer does not take its `version`, which comes last.
fn fit_canvas_answer(answer: &mut Value) {
    /// Room for the names of the canvas's lists and its count of cards.
    const FRAME: usize = 100;
    let size = |value: &Value| compact(value).chars().count();
    let whole = size(answer);
    if whole <= RESULT_LIMIT {
        return;
    }
    if let Some(canvas) = answer.get_mut("canvas") {
        let rest = whole - size(canvas) + FRAME;
        fit_canvas(canvas, RESULT_LIMIT.saturating_sub(rest));
    }
}

/// Shortens the long descriptions in a list of events too large for the
/// model's read, so that the cut of the answer does not take the id and title
/// of an event, which come after its description.
fn fit_events(answer: &mut Value) {
    const DESCRIPTION: usize = 2_000;
    if compact(answer).chars().count() <= RESULT_LIMIT {
        return;
    }
    for event in answer.as_array_mut().into_iter().flatten() {
        if event.get("starts_at").is_some()
            && let Some(Value::String(text)) = event.get_mut("description")
            && let Some((end, _)) = text.char_indices().nth(DESCRIPTION)
        {
            text.truncate(end);
            text.push_str("… (cut)");
        }
    }
}

/// `value` for a reader that holds no keys: each sealed record carries a
/// note that it is encrypted instead of its ciphertext.
pub(super) fn without_ciphertext(value: &Value) -> Value {
    sealed_noted(value, false)
}

fn without_nulls(value: &Value) -> Value {
    sealed_noted(value, true)
}

/// `value` with each sealed record's `ciphertext` and `key_version`
/// replaced by [`SEALED_NOTE`], and its null fields left out with `drop_nulls`.
fn sealed_noted(value: &Value, drop_nulls: bool) -> Value {
    match value {
        Value::Object(map) => {
            let sealed = map.get("ciphertext").is_some_and(|c| !c.is_null());
            let hidden = |k: &str| sealed && matches!(k, "ciphertext" | "key_version");
            let mut out: Map<String, Value> = map
                .iter()
                .filter(|(k, v)| (!drop_nulls || !v.is_null()) && !hidden(k))
                .map(|(k, v)| (k.clone(), sealed_noted(v, drop_nulls)))
                .collect();
            if sealed {
                out.insert("encrypted".into(), json!(SEALED_NOTE));
            }
            Value::Object(out)
        }
        Value::Array(items) => {
            Value::Array(items.iter().map(|v| sealed_noted(v, drop_nulls)).collect())
        }
        other => other.clone(),
    }
}

/// `answer`: the result as JSON text, and as an object. MCP clients expect
/// the text to be the object as is, nulls included.
fn answer(data: Value) -> Reply {
    let text = serde_json::to_string(&data).unwrap_or_default();
    let structured = if data.is_object() {
        data
    } else {
        json!({ "items": data })
    };
    Reply {
        text,
        structured: Some(structured),
        error: false,
        outdated: false,
        replaced: None,
    }
}

/// `failure`: the message, and the details as pretty JSON.
pub(super) fn failure(message: &str, details: Map<String, Value>) -> Reply {
    let text = if details.is_empty() {
        message.to_string()
    } else {
        format!(
            "{message}\n{}",
            serde_json::to_string(&Value::Object(details)).unwrap_or_default()
        )
    };
    Reply {
        text,
        structured: None,
        error: true,
        outdated: false,
        replaced: None,
    }
}

fn refused(message: &str) -> ApiError {
    ApiError::new(axum::http::StatusCode::UNPROCESSABLE_ENTITY, message)
}

/// `value.to_i`.
pub(super) fn to_i(value: &Value) -> i64 {
    match value {
        Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f as i64))
            .unwrap_or(0),
        Value::String(s) => {
            let s = s.trim_start();
            let (sign, digits) = match s.strip_prefix('-') {
                Some(rest) => (-1, rest),
                None => (1, s.strip_prefix('+').unwrap_or(s)),
            };
            let digits: String = digits.chars().take_while(char::is_ascii_digit).collect();
            digits.parse::<i64>().map_or(0, |n| sign * n)
        }
        _ => 0,
    }
}

fn arg<'a>(args: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    args.get(key).filter(|v| !v.is_null())
}

fn present(args: &Map<String, Value>, key: &str) -> bool {
    args.get(key).is_some_and(params::present)
}

/// A boolean argument; anything but true is false.
fn flag(args: &Map<String, Value>, key: &str) -> bool {
    arg(args, key).and_then(params::boolean).unwrap_or(false)
}

fn text(args: &Map<String, Value>, key: &str) -> String {
    args.get(key).map(params::to_s).unwrap_or_default()
}

/// The most list items one `notes_upsert` adds.
pub(super) const MAX_ENTRIES: usize = 100;

/// A `notes_upsert`'s list items, at most `MAX_ENTRIES`.
pub(super) fn entries(args: &Map<String, Value>) -> Vec<String> {
    args.get("entries")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(params::to_s)
        .take(MAX_ENTRIES)
        .collect()
}

/// How `note_write::log` reads the note titled `title`: today and the
/// date order of the workspace.
pub(super) fn log_context<'a>(ws: &Ws, title: &'a str) -> log::Context<'a> {
    log::Context {
        today: time::today(ws.zone),
        month_first: ws.date_order.map(|order| order == DateOrder::MonthDay),
        title,
    }
}

/// The day whose daily note a `notes_append` names with `date`; `None` when
/// it names its note by `id`. `today` is today in `zone`. `Err` is what the
/// tool answers when it names no note.
pub(super) fn daily_date(
    args: &Map<String, Value>,
    zone: Tz,
) -> Result<Option<NaiveDate>, &'static str> {
    if present(args, "id") {
        return Ok(None);
    }
    if !present(args, "date") {
        return Err("give the note's id, or the date of a daily note");
    }
    let date = text(args, "date");
    let date = date.trim();
    if date.eq_ignore_ascii_case("today") {
        return Ok(Some(time::today(zone)));
    }
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map(Some)
        .map_err(|_| "date must be YYYY-MM-DD or today")
}

const OUTLINE_HEADINGS: usize = 200;

/// One line per heading of `body`, indented by level.
fn outline(body: &str) -> String {
    let lines: Vec<&str> = body.lines().collect();
    let all = headings(&lines);
    let mut out: Vec<String> = all
        .iter()
        .take(OUTLINE_HEADINGS)
        .map(|(_, level, full)| {
            let mut title: String = full.chars().take(OUTLINE_TITLE_CHARS).collect();
            if title.len() < full.len() {
                title.push('…');
            }
            format!("{}{} {title}", "  ".repeat(level - 1), "#".repeat(*level))
        })
        .collect();
    if all.len() > OUTLINE_HEADINGS {
        out.push(format!("+{} more", all.len() - OUTLINE_HEADINGS));
    }
    out.join("\n")
}

pub(super) const CANVAS_BODY: &str =
    "this note is a canvas; change its cards with notes_add_card and notes_edit_canvas";
pub(super) const NOT_CANVAS: &str = "this note is not a canvas";
pub(super) const BAD_CANVAS: &str = "this canvas cannot be read";
pub(super) const SEALED_READ: &str =
    "this note is end-to-end encrypted; read it whole on a device that holds the key";
pub(super) const SEALED_CHANGE: &str =
    "this note is end-to-end encrypted; change it on a device that holds the key";

/// A new card for `canvas_body` at the free spot nearest its cards, as
/// the app's `freeSpot` finds one: rings of card-sized steps around the
/// cards' top-left corner, groups not counted. Past six rings it goes to
/// the right of them all. Every other field of the canvas is kept.
fn with_card(canvas_body: &str, mut card: Map<String, Value>) -> Result<String, ApiError> {
    let mut canvas: Value = if canvas_body.trim().is_empty() {
        json!({ "nodes": [], "edges": [] })
    } else {
        serde_json::from_str(canvas_body).map_err(|_| refused(BAD_CANVAS))?
    };
    let Some(fields) = canvas.as_object_mut() else {
        return Err(refused(BAD_CANVAS));
    };
    let nodes = fields
        .entry("nodes")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| refused(BAD_CANVAS))?;
    let at = |n: &Value, key: &str| n.get(key).and_then(Value::as_f64).unwrap_or(0.0) as i64;
    let boxes: Vec<(i64, i64, i64, i64)> = nodes
        .iter()
        .filter(|n| n.get("type").and_then(Value::as_str) != Some("group"))
        .map(|n| (at(n, "x"), at(n, "y"), at(n, "width"), at(n, "height")))
        .collect();
    let (width, height) = (
        card.get("width").and_then(Value::as_i64).unwrap_or(0),
        card.get("height").and_then(Value::as_i64).unwrap_or(0),
    );
    let clear = |x: i64, y: i64| {
        !boxes.iter().any(|&(bx, by, bw, bh)| {
            x < bx + bw + CARD_GAP
                && bx < x + width + CARD_GAP
                && y < by + bh + CARD_GAP
                && by < y + height + CARD_GAP
        })
    };
    let start = (
        boxes.iter().map(|b| b.0).min().unwrap_or(0),
        boxes.iter().map(|b| b.1).min().unwrap_or(0),
    );
    let (sx, sy) = (width + CARD_GAP, height + CARD_GAP);
    let mut spot = clear(start.0, start.1).then_some(start);
    for ring in 1..=6_i64 {
        if spot.is_some() {
            break;
        }
        let mut steps: Vec<(i64, i64)> = (-ring..=ring)
            .flat_map(|i| (-ring..=ring).map(move |j| (i, j)))
            .filter(|(i, j)| i.abs().max(j.abs()) == ring)
            .collect();
        steps.sort_by_key(|(i, j)| (i * sx).pow(2) + (j * sy).pow(2));
        spot = steps
            .into_iter()
            .map(|(i, j)| (start.0 + i * sx, start.1 + j * sy))
            .find(|&(x, y)| clear(x, y));
    }
    let (x, y) = spot.unwrap_or_else(|| {
        let right = boxes.iter().map(|b| b.0 + b.2).max().unwrap_or(0);
        (right + CARD_GAP, start.1)
    });
    card.insert(
        "id".into(),
        json!(&Uuid::new_v4().simple().to_string()[..16]),
    );
    card.insert("x".into(), json!(x));
    card.insert("y".into(), json!(y));
    nodes.push(Value::Object(card));
    Ok(canvas.to_string())
}

/// `canvas_body` with a browser task's cards.
fn with_results(canvas_body: &str, args: &Map<String, Value>) -> Result<String, ApiError> {
    let cards = array(args.get("cards"));
    let cards: Vec<String> = cards.iter().map(params::to_s).collect();
    results::place(canvas_body, &text(args, "title"), &cards).ok_or_else(|| refused(BAD_CANVAS))
}

/// The card a `notes_add_card` call adds: a text card for `text`, a card
/// showing the note `note_id`, or a card showing the workspace file `file`.
async fn new_card(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    args: &Map<String, Value>,
) -> Result<Map<String, Value>, ApiError> {
    if present(args, "file") {
        if present(args, "text") || present(args, "note_id") {
            return Err(refused("give one of text, note_id or file"));
        }
        // A sealed file's name is sealed too, so only a plain one is found.
        let name: Option<String> = sqlx::query_scalar(
            "SELECT name FROM attachments WHERE account_id = $1 AND NOT sealed \
             AND lower(name) = lower($2)",
        )
        .bind(ws.account_id)
        .bind(text(args, "file"))
        .fetch_optional(&mut *conn)
        .await?;
        let Some(name) = name else {
            return Err(refused("file names no file in this workspace"));
        };
        let mut card = Map::new();
        card.insert("type".into(), json!("file"));
        card.insert("file".into(), json!(name));
        card.insert("width".into(), json!(FILE_CARD));
        card.insert("height".into(), json!(FILE_CARD));
        return Ok(card);
    }
    match (present(args, "text"), present(args, "note_id")) {
        (true, true) => Err(refused("give text or note_id, not both")),
        (false, false) => Err(refused("give text or note_id")),
        (true, false) => Ok(text_card(&text(args, "text"))),
        (false, true) => {
            let note = find_id(conn, "pages", ws.account_id, &text(args, "note_id")).await?;
            let shown = opened_page(conn, ws, keys, note).await?;
            let kind = shown.get("kind").and_then(Value::as_str).unwrap_or("page");
            if kind != "page" && kind != canvas::KIND {
                return Err(refused("note_id names a folder or section, not a note"));
            }
            if shown.get("ciphertext").is_some() {
                return Err(refused(SEALED_CHANGE));
            }
            let title = shown.get("title").and_then(Value::as_str).unwrap_or("");
            let ext = if kind == canvas::KIND {
                ".canvas"
            } else {
                ".md"
            };
            let mut card = Map::new();
            card.insert("type".into(), json!("file"));
            card.insert("file".into(), json!(format!("{}{ext}", file_name(title))));
            card.insert(canvas::PAGE_FIELD.into(), json!(note.to_string()));
            card.insert("width".into(), json!(400));
            card.insert("height".into(), json!(400));
            Ok(card)
        }
    }
}

/// A file card's width and height, as Studio's moodboards place images.
const FILE_CARD: i64 = 320;

/// The smallest card the app's `resizeNode` leaves.
const MIN_CARD: (i64, i64) = (60, 40);

/// `canvas_body` with the changes of a `notes_edit_canvas` call, made as
/// the app's `canvas/edit.ts` makes them: connections removed, then cards
/// with their connections, then cards placed, then connections added.
/// Every other field is kept, and a change that names a missing card or
/// connection refuses the whole call.
fn edited_canvas(canvas_body: &str, args: &Map<String, Value>) -> Result<String, ApiError> {
    let list = |key: &str| match arg(args, key) {
        None => Ok(Vec::new()),
        Some(Value::Array(items)) => Ok(items.clone()),
        Some(_) => Err(refused(&format!("{key} is a list"))),
    };
    let (place, connect, remove, disconnect) = (
        list("place")?,
        list("connect")?,
        list("remove")?,
        list("disconnect")?,
    );
    if place.is_empty() && connect.is_empty() && remove.is_empty() && disconnect.is_empty() {
        return Err(refused("give place, connect, remove or disconnect"));
    }
    let unreadable = || refused("this canvas cannot be read");
    let mut canvas: Value = if canvas_body.trim().is_empty() {
        json!({ "nodes": [], "edges": [] })
    } else {
        serde_json::from_str(canvas_body).map_err(|_| unreadable())?
    };
    let fields = canvas.as_object_mut().ok_or_else(unreadable)?;
    let mut nodes = match fields.remove("nodes") {
        None => Vec::new(),
        Some(Value::Array(nodes)) => nodes,
        Some(_) => return Err(unreadable()),
    };
    let mut edges = match fields.remove("edges") {
        None => Vec::new(),
        Some(Value::Array(edges)) => edges,
        Some(_) => return Err(unreadable()),
    };
    // Free arrows (an end on no card) are connections too.
    let mut arrows = match fields.remove(canvas::ARROWS) {
        None => Vec::new(),
        Some(Value::Array(arrows)) => arrows,
        Some(_) => return Err(unreadable()),
    };
    let id_of = |item: &Value| item.get("id").and_then(Value::as_str).map(str::to_string);
    let named = |value: &Value| value.as_str().unwrap_or_default().to_string();

    for gone in &disconnect {
        let gone = named(gone);
        let before = edges.len() + arrows.len();
        edges.retain(|e| id_of(e).as_deref() != Some(&gone));
        arrows.retain(|e| id_of(e).as_deref() != Some(&gone));
        if edges.len() + arrows.len() == before {
            return Err(refused(&format!(
                "this canvas has no connection \"{gone}\""
            )));
        }
    }
    for gone in &remove {
        let gone = named(gone);
        let before = nodes.len();
        nodes.retain(|n| id_of(n).as_deref() != Some(&gone));
        if nodes.len() == before {
            return Err(no_card(&gone));
        }
        let apart = |e: &Value| {
            e.get("fromNode").and_then(Value::as_str) != Some(&gone)
                && e.get("toNode").and_then(Value::as_str) != Some(&gone)
        };
        edges.retain(apart);
        arrows.retain(apart);
    }
    let at = |n: &Value, key: &str| n.get(key).and_then(Value::as_f64).unwrap_or(0.0) as i64;
    for change in &place {
        let card = named(&change["card"]);
        let index = nodes
            .iter()
            .position(|n| id_of(n).as_deref() == Some(&card))
            .ok_or_else(|| no_card(&card))?;
        let whole = |key: &str| match change.get(key).filter(|v| !v.is_null()) {
            None => Ok(None),
            Some(v) => v
                .as_f64()
                .filter(|f| f.fract() == 0.0)
                .map(|f| Some(f as i64))
                .ok_or_else(|| refused("x, y, width and height are whole numbers")),
        };
        let (x, y, width, height) = (whole("x")?, whole("y")?, whole("width")?, whole("height")?);
        let node = &nodes[index];
        let (bx, by, bw, bh) = (
            at(node, "x"),
            at(node, "y"),
            at(node, "width"),
            at(node, "height"),
        );
        let (dx, dy) = (
            x.map_or(0, |x| x.saturating_sub(bx)),
            y.map_or(0, |y| y.saturating_sub(by)),
        );
        if dx != 0 || dy != 0 {
            let group = node.get("type").and_then(Value::as_str) == Some("group");
            for (i, n) in nodes.iter_mut().enumerate() {
                let (nx, ny) = (at(n, "x"), at(n, "y"));
                let inside = group
                    && nx >= bx
                    && ny >= by
                    && nx.saturating_add(at(n, "width")) <= bx.saturating_add(bw)
                    && ny.saturating_add(at(n, "height")) <= by.saturating_add(bh);
                if (i == index || inside)
                    && let Some(n) = n.as_object_mut()
                {
                    n.insert("x".into(), json!(nx.saturating_add(dx)));
                    n.insert("y".into(), json!(ny.saturating_add(dy)));
                }
            }
        }
        if let Some(n) = nodes[index].as_object_mut() {
            if let Some(width) = width {
                n.insert("width".into(), json!(width.max(MIN_CARD.0)));
            }
            if let Some(height) = height {
                n.insert("height".into(), json!(height.max(MIN_CARD.1)));
            }
        }
    }
    let mut taken: HashSet<String> = nodes
        .iter()
        .chain(&edges)
        .chain(&arrows)
        .filter_map(id_of)
        .collect();
    for link in &connect {
        let (from, to) = (named(&link["from"]), named(&link["to"]));
        for end in [&from, &to] {
            if !nodes.iter().any(|n| id_of(n).as_deref() == Some(end)) {
                return Err(no_card(end));
            }
        }
        if from == to {
            return Err(refused("a card cannot connect to itself"));
        }
        let id = loop {
            let id = Uuid::new_v4().simple().to_string()[..16].to_string();
            if taken.insert(id.clone()) {
                break id;
            }
        };
        let mut edge = Map::new();
        edge.insert("id".into(), json!(id));
        edge.insert("fromNode".into(), json!(from));
        edge.insert("toNode".into(), json!(to));
        let label = link.get("label").map(params::to_s).unwrap_or_default();
        if !label.trim().is_empty() {
            edge.insert("label".into(), json!(label.trim()));
        }
        edges.push(Value::Object(edge));
    }
    fields.insert("nodes".into(), Value::Array(nodes));
    fields.insert("edges".into(), Value::Array(edges));
    if !arrows.is_empty() {
        fields.insert(canvas::ARROWS.into(), Value::Array(arrows));
    }
    let body = canvas.to_string();
    if let Some(problem) = canvas::problem(&body) {
        return Err(refused(&format!(
            "the canvas would not be a JSON Canvas: it {problem}"
        )));
    }
    Ok(body)
}

async fn is_canvas(conn: &mut PgConnection, page: Uuid) -> Result<bool, ApiError> {
    Ok(
        sqlx::query_scalar::<_, String>("SELECT kind FROM pages WHERE id = $1")
            .bind(page)
            .fetch_one(&mut *conn)
            .await?
            == canvas::KIND,
    )
}

/// Swaps a plain canvas's JSON `body` in `page` for `canvas`, its cards and
/// connections, and answers whether it did. The model reads cards, not the
/// JSON Canvas text.
pub(super) fn canvas_as_cards(page: &mut Value) -> bool {
    let Value::Object(fields) = page else {
        return false;
    };
    if fields.get("kind").and_then(Value::as_str) != Some(canvas::KIND)
        || fields.get("ciphertext").is_some_and(|c| !c.is_null())
    {
        return false;
    }
    let Some(Value::String(body)) = fields.remove("body") else {
        return false;
    };
    fields.insert("canvas".into(), canvas::cards(&body));
    true
}

/// Keeps the first of a canvas's cards, then the connections that join no
/// other card, that fit in `limit` characters, and counts the cards left out.
pub(super) fn fit_canvas(canvas: &mut Value, limit: usize) {
    if compact(canvas).chars().count() <= limit {
        return;
    }
    let Value::Object(fields) = canvas else {
        return;
    };
    let mut left = limit;
    let mut fits = |item: &Value| {
        let size = compact(item).chars().count() + 1;
        let fit = size <= left;
        if fit {
            left -= size;
        }
        fit
    };
    let all = array(fields.get("cards"));
    let cards: Vec<Value> = all.iter().take_while(|card| fits(card)).cloned().collect();
    let kept: HashSet<&str> = cards
        .iter()
        .filter_map(|card| card.get("id").and_then(Value::as_str))
        .collect();
    let connections: Vec<Value> = array(fields.get("connections"))
        .into_iter()
        .filter(|c| {
            ["from", "to"].iter().all(|end| {
                c.get(end)
                    .and_then(Value::as_str)
                    .is_none_or(|id| kept.contains(id))
            }) && fits(c)
        })
        .collect();
    let left_out = all.len() - cards.len();
    fields.insert("cards".into(), json!(cards));
    fields.insert("connections".into(), json!(connections));
    fields.insert("cards_left_out".into(), json!(left_out));
}

/// Whether what a workspace tool answered the model holds text from
/// outside the workspace: an `untrusted` field (a clip's, or a record's
/// that a public form filled in), or a clip's frontmatter line, which
/// stays in a read cut to its first part.
pub(super) fn reads_clip(answered: &str) -> bool {
    answered.contains(r#""untrusted":true"#) || answered.contains(r"\nuntrusted: true\n")
}

/// What `notes_get` says of a text with a live list, a callout whose rows
/// the server never has.
const LIVE_LISTS: &str = "The app fills this list in on the member's device; its rows are not \
                          here. For tasks use tasks_list.";

/// What `notes_get` answers for `page`. With `heading`, the section under
/// it replaces the body, named apart from it so a new body is not taken
/// for the whole note. A note too long for one read gets `all_headings`,
/// which sorts ahead of `body`, so the read's cut leaves it whole.
fn note_answer(page: Value, heading: &str) -> Result<Value, ApiError> {
    let heading = heading.trim();
    let mut page = page;
    if canvas_as_cards(&mut page) {
        return Ok(page);
    }
    let Value::Object(mut fields) = page else {
        return Ok(page);
    };
    let body = match fields.get("body") {
        Some(Value::String(body)) => body.clone(),
        _ if !heading.is_empty() && fields.get("ciphertext").is_some() => {
            return Err(refused(SEALED_READ));
        }
        _ => return Ok(Value::Object(fields)),
    };
    // A clip's text is from outside the workspace; the run that reads it is
    // labelled so (`agent.rs`).
    if crate::routes::web_read::marked_untrusted(&body) {
        fields.insert("untrusted".into(), json!(true));
    }
    if !heading.is_empty() {
        let text = section(&body, heading).map_err(|no| {
            let all = outline(&body);
            let missing = if all.is_empty() {
                "the note has no headings".to_string()
            } else {
                format!("the note has no heading with that text; its headings:\n{all}")
            };
            refused(&no.message(&missing))
        })?;
        fields.remove("body");
        if live_list::any(&text) {
            fields.insert("live_lists".into(), json!(LIVE_LISTS));
        }
        fields.insert(VERSION.into(), json!(version_of(&text)));
        fields.insert("section".into(), json!(text));
        return Ok(Value::Object(fields));
    }
    if live_list::any(&body) {
        fields.insert("live_lists".into(), json!(LIVE_LISTS));
    }
    let page = Value::Object(fields);
    if compact(&page).chars().count() <= RESULT_LIMIT {
        return Ok(page);
    }
    let all = outline(&body);
    if all.is_empty() {
        return Ok(page);
    }
    let mut shaped = Map::from_iter([("all_headings".to_string(), json!(all))]);
    if let Value::Object(fields) = page {
        shaped.extend(fields);
    }
    Ok(Value::Object(shaped))
}

/// What `notes_get` answers for one card of a canvas, with the version of
/// that card: the canvas's own would also cover cards changed since they
/// were read.
fn card_answer(page: Value, id: &str) -> Result<Value, ApiError> {
    let Value::Object(mut fields) = page else {
        return Ok(page);
    };
    if fields.get("kind").and_then(Value::as_str) != Some(canvas::KIND) {
        return Err(refused(NOT_CANVAS));
    }
    let Some(Value::String(body)) = fields.remove("body") else {
        return Err(refused(SEALED_READ));
    };
    let id = id.trim();
    let card = canvas::card(&body, id).ok_or_else(|| no_card(id))?;
    fields.insert(VERSION.into(), json!(versions::card_version(&card)));
    fields.insert("card".into(), card);
    Ok(Value::Object(fields))
}

fn no_card(id: &str) -> ApiError {
    refused(&format!("this canvas has no card \"{id}\""))
}

/// `Array(args[:tags]).join(",")`.
fn tag_names(args: &Map<String, Value>) -> Value {
    Value::String(
        array(args.get("tags"))
            .iter()
            .map(params::to_s)
            .collect::<Vec<_>>()
            .join(","),
    )
}

/// The id of a record of the workspace, or not found.
pub(super) async fn find_id(
    conn: &mut PgConnection,
    table: &'static str,
    account: Uuid,
    id: &str,
) -> Result<Uuid, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    sqlx::query_scalar(&format!(
        "SELECT id FROM {table} WHERE account_id = $1 AND id = $2"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// Records of one type as the API answers them, in the order of `ids`.
pub(super) async fn serialized(
    conn: &mut PgConnection,
    ws: &Ws,
    record_type: &str,
    ids: &[Uuid],
) -> Result<Vec<Value>, ApiError> {
    let mut found: HashMap<Uuid, Value> = records::by_ids(conn, ws, None, record_type, ids)
        .await?
        .unwrap_or_default();
    // What other people wrote in a service is not for a model or a client.
    if record_type == "Task" {
        let tasks = found.values_mut().filter_map(Value::as_object_mut);
        tasks.for_each(|task| drop(task.remove("source")));
    }
    let found = ids.iter().filter_map(|id| found.remove(id));
    Ok(if record_type == "CalendarEvent" {
        found.map(|event| on_own_clock(event, ws)).collect()
    } else {
        found.collect()
    })
}

/// An event with the clock its repeat days, last day and skipped days are
/// on, and a repeating one with the day of this occurrence there. They are
/// read and written on that clock as they are: in another zone an occurrence
/// can change weekday when the clocks do, and two can fall on one day.
fn on_own_clock(mut event: Value, ws: &Ws) -> Value {
    let own = recurrence::zone(event["timezone"].as_str(), ws.home);
    if !event["recurrence"].is_null()
        && let Some(start) = event["starts_at"]
            .as_str()
            .and_then(|at| time::parse_time(at, own))
    {
        event["occurrence_date"] = json!(time::date_in(start, own).to_string());
    }
    event["timezone"] = json!(own.name());
    recurrence::name_days(&mut event, ws.home);
    event
}

/// The workspace's records among `ids` as the API answers them, in the
/// order of `ids`; with `active`, archived ones are left out.
pub(super) async fn of_workspace(
    conn: &mut PgConnection,
    ws: &Ws,
    (table, record_type, active): (&'static str, &str, bool),
    ids: &[Uuid],
) -> Result<Vec<Value>, ApiError> {
    let filter = if active {
        " AND archived_at IS NULL"
    } else {
        ""
    };
    let found: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT id FROM {table} WHERE account_id = $1 AND id = ANY($2){filter}"
    ))
    .bind(ws.account_id)
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = ids
        .iter()
        .copied()
        .filter(|id| found.contains(id))
        .collect();
    serialized(conn, ws, record_type, &ids).await
}

/// One record as the API answers it, or not found.
pub(super) async fn one(
    conn: &mut PgConnection,
    ws: &Ws,
    record_type: &str,
    id: Uuid,
) -> Result<Value, ApiError> {
    serialized(conn, ws, record_type, &[id])
        .await?
        .pop()
        .ok_or_else(ApiError::not_found)
}

/// Record `id` as it is now, in the shape that `tool`, which made it, answers.
pub(super) async fn created(
    conn: &mut PgConnection,
    ws: &Ws,
    tool: &str,
    id: Uuid,
) -> Result<Value, ApiError> {
    Ok(match tool {
        "tasks_create" => with_when(one(conn, ws, "Task", id).await?, ws.zone),
        "events_create" => {
            let mut event = calendar::created_event(conn, ws.account_id, ws.zone, id).await?;
            recurrence::name_days(&mut event, ws.home);
            with_when(event, ws.zone)
        }
        _ => opened_page(conn, ws, None, id).await?,
    })
}

/// `serialize(page).except(:body, :ciphertext)`, and without the version,
/// which only a reader of the text gets.
fn without_body(mut page: Value) -> Value {
    if let Some(fields) = page.as_object_mut() {
        fields.remove("body");
        fields.remove(VERSION);
        fields.remove("ciphertext");
    }
    page
}

/// How much of a search query is searched for: a model can send any length.
const QUERY_CHARS: usize = 200;

/// The first `QUERY_CHARS` characters of `query`, trimmed.
fn searched(query: &str) -> String {
    params::strip(query).chars().take(QUERY_CHARS).collect()
}

/// [`pages::save_page`], boxed.
fn save_page<'a>(
    conn: &'a mut PgConnection,
    account: Uuid,
    changes: &'a mut Changes,
    keys: Option<&'a Keys>,
    id: Option<&'a str>,
    params: &'a Params,
) -> Boxed<'a, Result<Uuid, ApiError>> {
    boxed(|| pages::save_page(conn, account, changes, keys, id, params))
}

/// Every call of a large function in here is [`boxed`]: a debug build's stack
/// frame has room for all of them at once, whichever tool runs.
async fn result(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
    name: &str,
    args: &Map<String, Value>,
    asked: &Asked,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    let id = text(args, "id");
    Ok(match name {
        "notes_list" => {
            let limit = arg(args, "limit").map_or(50, to_i).clamp(1, 200);
            let archived = args.get("archived") == Some(&Value::Bool(true));
            let starred = args.get("starred") == Some(&Value::Bool(true));
            let clause =
                format!("(archived_at IS NOT NULL) = {archived} AND (NOT {starred} OR favorite)");
            if present(args, "query") {
                let query = Query::new(&searched(&text(args, "query")), ws.date_order);
                let limit = limit as usize;
                let notes =
                    found::notes_and_near(conn, account, query, &clause, limit, asked).await?;
                let families = ["notes"];
                let others = if archived || starred {
                    "other notes"
                } else {
                    "archived notes"
                };
                let mut listed = listed(conn, ws, keys, &notes.ids).await?;
                // A note can have a word in a field that the scan didn't read.
                let mut words = notes.absent.clone();
                for note in &listed {
                    let lacks = notes.absent_in(&found::texts(note));
                    words.retain(|word| lacks.contains(word));
                }
                let none = found::inexact(
                    &notes.query,
                    &notes.lacks,
                    !notes.meant.is_empty(),
                    listed.iter(),
                );
                let none = none.then_some("No note");
                let mut answer =
                    found::remarks(conn, account, &words, none, &families, others, |_| true)
                        .await?;
                notes.add_meaning(&mut answer);
                let taken = answer.values().map(found::size).sum();
                found::add_match(&mut listed, &notes.lacks, &notes.meant);
                notes
                    .read_passages(conn, account, &clause, asked, &mut listed, taken)
                    .await?;
                let mut fitted = [("notes", listed)];
                let room = found::ANSWER_CHARS - taken;
                if let Some(cut) = found::fit(&mut fitted, &notes.query, room) {
                    answer.insert("cut".into(), json!(cut));
                }
                let [(_, listed)] = fitted;
                if answer.is_empty() {
                    Value::Array(listed)
                } else {
                    // The name the list has in an MCP answer's `structuredContent`.
                    answer.insert("items".into(), json!(listed));
                    Value::Object(answer)
                }
            } else {
                let ids: Vec<Uuid> = sqlx::query_scalar(&format!(
                    "SELECT id FROM pages WHERE account_id = $1 AND {clause} \
                     ORDER BY updated_at DESC LIMIT $2"
                ))
                .bind(account)
                .bind(limit)
                .fetch_all(&mut *conn)
                .await?;
                Value::Array(listed(conn, ws, keys, &ids).await?)
            }
        }
        "notes_get" => {
            let page = find_id(conn, "pages", account, &id).await?;
            let page = opened_page(conn, ws, keys, page).await?;
            if present(args, "card") {
                card_answer(page, &text(args, "card"))?
            } else {
                note_answer(page, &text(args, "heading"))?
            }
        }
        "notes_create" | "notes_update" => {
            let mut attrs = Map::new();
            for key in ["title", "body", "kind"] {
                if let Some(value) = args.get(key) {
                    attrs.insert(key.into(), value.clone());
                }
            }
            if name == "notes_create" && args.get("template") == Some(&json!(true)) {
                attrs.insert("template".into(), json!(true));
            }
            if name == "notes_create" && args.get(super::agent::DRAFT) == Some(&json!(true)) {
                attrs.insert(super::agent::DRAFT.into(), json!(true));
            }
            if present(args, "parent_id") {
                let parent = find_id(conn, "pages", account, &text(args, "parent_id")).await?;
                attrs.insert("parent_id".into(), json!(parent.to_string()));
            } else if name == "notes_create"
                && matches!(writes.author, Some(tasks::Creator::Workflow(_)))
                && !matches!(text(args, "kind").as_str(), "folder" | "section")
            {
                let changes = &mut writes.changes;
                let folder = boxed(|| system_folder(conn, account, keys, changes)).await?;
                attrs.insert("parent_id".into(), json!(folder.to_string()));
            }
            if args.contains_key("tags") {
                attrs.insert("tag_names".into(), tag_names(args));
            }
            if name == "notes_update"
                && let Some(starred) = args.get("starred").and_then(Value::as_bool)
            {
                attrs.insert("favorite".into(), json!(starred));
            }
            let target = if name == "notes_update" {
                let page = note_for_update(conn, account, &id).await?;
                if attrs.contains_key("body") {
                    if is_canvas(conn, page).await? {
                        return Err(refused(CANVAS_BODY));
                    }
                    let current = opened_page(conn, ws, keys, page).await?;
                    check_overwrite(writes, &current, name, args)?;
                }
                Some(page.to_string())
            } else {
                None
            };
            let page = save_page(
                conn,
                account,
                &mut writes.changes,
                keys,
                target.as_deref(),
                &cast(attrs),
            )
            .await?;
            opened_page(conn, ws, keys, page).await?
        }
        results::TOOL if id.is_empty() => {
            let mut attrs = Map::new();
            attrs.insert("title".into(), json!(text(args, "title")));
            attrs.insert("kind".into(), json!(canvas::KIND));
            attrs.insert("body".into(), json!(with_results("", args)?));
            let changes = &mut writes.changes;
            let page = save_page(conn, account, changes, keys, None, &cast(attrs)).await?;
            note_answer(opened_page(conn, ws, keys, page).await?, "")?
        }
        "notes_add_card" | "notes_edit_canvas" | results::TOOL => {
            let page = note_for_update(conn, account, &id).await?;
            if !is_canvas(conn, page).await? {
                return Err(refused(NOT_CANVAS));
            }
            let current = opened_page(conn, ws, keys, page).await?;
            check_overwrite(writes, &current, name, args)?;
            let body = match current.get("body") {
                Some(Value::String(body)) => body.clone(),
                _ if current.get("ciphertext").is_some() => return Err(refused(SEALED_CHANGE)),
                _ => String::new(),
            };
            let edited = match name {
                "notes_edit_canvas" => edited_canvas(&body, args)?,
                results::TOOL => with_results(&body, args)?,
                _ => with_card(&body, new_card(conn, ws, keys, args).await?)?,
            };
            let mut attrs = Map::new();
            attrs.insert("body".into(), json!(edited));
            let page = save_page(
                conn,
                account,
                &mut writes.changes,
                keys,
                Some(&page.to_string()),
                &cast(attrs),
            )
            .await?;
            note_answer(opened_page(conn, ws, keys, page).await?, "")?
        }
        "notes_append" | "notes_replace_section" | "notes_upsert" => {
            let page = note_for_update(conn, account, &id).await?;
            if is_canvas(conn, page).await? {
                return Err(refused(CANVAS_BODY));
            }
            let current = opened_page(conn, ws, keys, page).await?;
            check_overwrite(writes, &current, name, args)?;
            let old = match current.get("body") {
                Some(Value::String(body)) => body.as_str(),
                _ if current.get("ciphertext").is_some() => return Err(refused(SEALED_CHANGE)),
                _ => "",
            };
            let title = current
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let cx = log_context(ws, title);
            let added = text(args, "text");
            let (body, adds) = match name {
                "notes_append" => {
                    let done = log::append(old, &added, &cx);
                    (done.body.clone(), Some(done))
                }
                "notes_upsert" => {
                    let (section, entries) = (text(args, "section"), entries(args));
                    if section.trim().is_empty() || entries.iter().all(|e| e.trim().is_empty()) {
                        return Err(refused("Name a section and give at least one entry."));
                    }
                    // `meeting_notes::taken` refused a line the note has.
                    let done = if super::meeting_notes::is_for(conn, writes.run).await? {
                        log::insert(old, &section, &entries, &cx)
                    } else {
                        log::upsert(old, &section, &entries, &cx)
                    };
                    (done.body.clone(), Some(done))
                }
                _ => (
                    with_section(old, &text(args, "heading"), &added).map_err(|no| {
                        refused(&no.message("the note has no heading with that text"))
                    })?,
                    None,
                ),
            };
            let page = if body == old {
                page
            } else {
                let mut attrs = Map::new();
                attrs.insert("body".into(), json!(body));
                save_page(
                    conn,
                    account,
                    &mut writes.changes,
                    keys,
                    Some(&page.to_string()),
                    &cast(attrs),
                )
                .await?
            };
            let mut answer = opened_page(conn, ws, keys, page).await?;
            if let (Some(done), Value::Object(fields)) = (adds, &mut answer)
                && !done.results.is_empty()
            {
                fields.insert("results".into(), json!(done.results));
                if done.repeated_section {
                    fields.insert("repeated_section".into(), json!(true));
                }
            }
            answer
        }
        super::rule_passes::REPLACE_LINE | in_place::INSERT_AFTER => {
            let page = note_for_update(conn, account, &id).await?;
            if is_canvas(conn, page).await? {
                return Err(refused(CANVAS_BODY));
            }
            let current = opened_page(conn, ws, keys, page).await?;
            let old = match current.get("body") {
                Some(Value::String(body)) => body.clone(),
                _ if current.get("ciphertext").is_some() => return Err(refused(SEALED_CHANGE)),
                _ => String::new(),
            };
            let body = if name == in_place::INSERT_AFTER {
                in_place::insert_after(&old, &text(args, "after"), &text(args, "text"))
            } else if args.contains_key(super::line_changes::REMOVE) {
                aquamarine_core::memory::without_last(&old, &text(args, "line"))
                    .ok_or("The line is no longer in the note.")
            } else {
                super::rule_passes::replace_line(&old, &text(args, "line"), &text(args, "text"))
            }
            .map_err(refused)?;
            let mut attrs = Map::new();
            attrs.insert("body".into(), json!(body));
            let page = save_page(
                conn,
                account,
                &mut writes.changes,
                keys,
                Some(&page.to_string()),
                &cast(attrs),
            )
            .await?;
            opened_page(conn, ws, keys, page).await?
        }
        super::merges::NOTES_MERGE | super::merges::TASKS_MERGE | super::merges::TAGS_MERGE => {
            boxed(|| super::merges::apply(conn, ws, keys, writes, name, args)).await?
        }
        super::own_collections::CREATE | super::own_collections::CHANGE => {
            boxed(|| super::own_collections::apply(conn, ws, writes, name, args)).await?
        }
        super::self_tuning::TOOL => {
            let (reply, undo) = boxed(|| super::self_tuning::apply(conn, ws, args)).await?;
            writes.undo = Some(undo);
            reply
        }
        super::auto_offer::TOOL => {
            let (reply, undo) = super::auto_offer::apply(conn, ws, writes.user, args).await?;
            writes.undo = Some(undo);
            reply
        }
        super::tool_offer::TOOL => {
            let (reply, undo) = super::tool_offer::apply(conn, writes.user, args).await?;
            writes.undo = Some(undo);
            reply
        }
        super::old_instructions::TOOL => {
            let (reply, undo) = super::old_instructions::apply(conn, writes.user, args).await?;
            writes.undo = Some(undo);
            reply
        }
        super::fact_doubts::TOOL => {
            let (reply, undo) = super::fact_doubts::apply(conn, account, writes.user, args).await?;
            writes.undo = Some(undo);
            reply
        }
        super::fact_tidy::MERGE | super::fact_tidy::RETIRE => {
            let merge = name == super::fact_tidy::MERGE;
            let (reply, undo) =
                boxed(|| super::fact_tidy::apply(conn, account, writes.user, merge, args)).await?;
            writes.undo = Some(undo);
            reply
        }
        super::saved_views::CREATE | super::saved_views::UPDATE => {
            let (reply, undo) =
                super::saved_views::apply(conn, &mut writes.changes, account, writes.user, args)
                    .await?;
            writes.undo = Some(undo);
            reply
        }
        "notes_move" => {
            let page = note_for_update(conn, account, &id).await?;
            let parent = if present(args, "parent_id") {
                json!(
                    find_id(conn, "pages", account, &text(args, "parent_id"))
                        .await?
                        .to_string()
                )
            } else {
                Value::Null
            };
            let mut attrs = Map::new();
            attrs.insert("parent_id".into(), parent);
            if let Some(position) = args
                .get("position")
                .filter(|p| !matches!(p, Value::Null | Value::Bool(false)))
            {
                attrs.insert("position".into(), position.clone());
            }
            let page = save_page(
                conn,
                account,
                &mut writes.changes,
                keys,
                Some(&page.to_string()),
                &cast(attrs),
            )
            .await?;
            without_body(opened_page(conn, ws, keys, page).await?)
        }
        "notes_archive" => {
            let changes = &mut writes.changes;
            let (page, taken_down) =
                boxed(|| archive_page(conn, account, changes, keys, &id, false)).await?;
            if taken_down {
                writes.announce.push(page);
            }
            without_body(opened_page(conn, ws, keys, page).await?)
        }
        "notes_restore" => {
            let changes = &mut writes.changes;
            let (page, back_online) =
                boxed(|| restore_page(conn, account, changes, keys, &id, None)).await?;
            if back_online {
                writes.announce.push(page);
            }
            without_body(opened_page(conn, ws, keys, page).await?)
        }
        "projects_list" => {
            let archived = args.get("archived") == Some(&Value::Bool(true));
            let rows = sqlx::query(&format!(
                "SELECT {} FROM projects WHERE account_id = $1 AND ($2 OR archived_at IS NULL) \
                 AND {} ORDER BY position, created_at",
                projects::COLUMNS,
                identity::PROJECT_SHOWN
            ))
            .bind(account)
            .bind(archived)
            .fetch_all(&mut *conn)
            .await?;
            rows.iter()
                .map(|row| Ok(json!(projects::Stored::from(row)?.json(ws.zone))))
                .collect::<Result<Vec<_>, sqlx::Error>>()?
                .into()
        }
        history::RECORDS_HISTORY => history::history(conn, ws, args).await?,
        "projects_create" => {
            let params = project_params(args);
            let project =
                projects::create_from(conn, &mut writes.changes, account, &params).await?;
            json!(project.json(ws.zone))
        }
        "projects_update" | "projects_archive" => {
            let before = projects::find_for_update(conn, account, &id).await?;
            let mut project = before.clone();
            if name == "projects_archive" {
                project.archived_at = Some(time::now());
            } else {
                project.assign(&project_params(args), conn, account).await?;
            }
            let project = projects::save(conn, &mut writes.changes, &before, project).await?;
            json!(project.json(ws.zone))
        }
        "tags_list" => {
            let rows: Vec<(String, Option<String>, i64)> = sqlx::query_as(&format!(
                "SELECT t.name, t.color, COUNT(g.id) FROM tags t \
                 LEFT JOIN taggings g ON g.tag_id = t.id AND {} WHERE t.account_id = $1 \
                 GROUP BY t.id ORDER BY t.name",
                identity::TAGGING_SHOWN
            ))
            .bind(account)
            .fetch_all(&mut *conn)
            .await?;
            rows.into_iter()
                .map(|(name, color, uses)| json!({ "name": name, "color": color, "uses": uses }))
                .collect::<Vec<_>>()
                .into()
        }
        "members_list" => {
            let members: Vec<(Uuid, String, i32)> = sqlx::query_as(
                "SELECT u.id, u.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id \
                 WHERE m.account_id = $1 ORDER BY m.created_at, u.id",
            )
            .bind(account)
            .fetch_all(&mut *conn)
            .await?;
            let invitations: Vec<(String, chrono::NaiveDateTime)> = sqlx::query_as(
                "SELECT email_address, created_at FROM invitations \
                 WHERE account_id = $1 AND accepted_at IS NULL ORDER BY created_at",
            )
            .bind(account)
            .fetch_all(&mut *conn)
            .await?;
            let agents: Vec<(Uuid, String)> = sqlx::query_as(
                "SELECT id, name FROM users WHERE account_id = $1 AND is_agent \
                 ORDER BY created_at, id",
            )
            .bind(account)
            .fetch_all(&mut *conn)
            .await?;
            json!({
                "members": members.into_iter().map(|(id, name, role)| json!({
                    "user_id": id.to_string(),
                    "name": name,
                    "role": usize::try_from(role).ok().and_then(|r| ROLES.get(r)),
                    "you": Some(id) == writes.user,
                })).collect::<Vec<_>>(),
                "agents": agents.into_iter().map(|(id, name)| json!({
                    "user_id": id.to_string(),
                    "name": name,
                })).collect::<Vec<_>>(),
                "invitations": invitations.into_iter().map(|(email, at)| json!({
                    "email_address": email,
                    "created_at": time::json(at, ws.zone),
                })).collect::<Vec<_>>(),
            })
        }
        "routines_advance" | "routines_defer" | "routines_abandon" => {
            let routine = find_id(conn, "routines", account, &id).await?;
            let action = match name {
                "routines_advance" => {
                    routines::Action::Advance(routines::outcome(&text(args, "outcome")))
                }
                "routines_defer" => routines::Action::Defer,
                _ => routines::Action::Abandon,
            };
            match routines::change_running(conn, &mut writes.changes, ws.zone, routine, action)
                .await?
            {
                Some(run) => json!(run),
                None => return Err(refused("This routine is not running.")),
            }
        }
        "events_list" => {
            let day = |key: &str| -> Result<Option<chrono::NaiveDate>, ApiError> {
                if !present(args, key) {
                    return Ok(None);
                }
                time::parse_date(&text(args, key))
                    .map(Some)
                    .ok_or_else(|| refused("invalid date"))
            };
            let from = day("from")?.unwrap_or_else(|| time::today(ws.zone));
            let to = match day("to")? {
                Some(to) => to,
                None => from + Days::new(13),
            };
            let start = time::local(ws.zone, from.and_time(NaiveTime::MIN));
            let end = time::local(ws.zone, (to + Days::new(1)).and_time(NaiveTime::MIN));
            let mut found = calendar::occurring_json(
                conn,
                account,
                (start, end),
                (ws.zone, ws.home),
                500,
                keys,
            )
            .await?;
            if let Some(user) = writes.user {
                reminders::show_choices(conn, user, &mut found).await?;
            }
            Value::Array(found.into_iter().map(|e| on_own_clock(e, ws)).collect())
        }
        "events_create" | "events_update" => {
            let mut args = args.clone();
            if name == "events_update" {
                super::agent::keep_days(conn, account, &mut args).await?;
            }
            let args = &args;
            let mut params = event_params(ws, args)?;
            if name == "events_update" && present(args, "starts_at") && !present(args, "ends_at") {
                calendar::keep_length(conn, account, ws.zone, &id, &mut params).await?;
            }
            let reminder = Choice::sent(&params)?;
            let changes = &mut writes.changes;
            let mut event = if name == "events_create" {
                boxed(|| {
                    calendar::create_event(conn, changes, account, ws.zone, &params, None, keys)
                })
                .await?
            } else {
                boxed(|| {
                    calendar::update_event(conn, changes, account, ws.zone, &id, &params, keys)
                })
                .await?
            };
            keep_reminder(conn, ws, writes.user, reminder, &mut event).await?;
            recurrence::name_days(&mut event, ws.home);
            with_when(event, ws.zone)
        }
        "events_delete" => {
            if args.get("keep_changed").and_then(Value::as_bool) == Some(true) {
                calendar::keep_changed(conn, &mut writes.changes, account, &id).await?;
            }
            if let Ok(event) = Uuid::parse_str(&id) {
                deleted_items::keep(conn, &mut writes.changes, deleted_items::EVENT, event).await?;
            }
            let mut event =
                calendar::destroy_event(conn, &mut writes.changes, account, ws.zone, &id, keys)
                    .await?;
            recurrence::name_days(&mut event, ws.home);
            event
        }
        "tasks_list" => {
            let status = present(args, "status").then(|| text(args, "status"));
            // Days, first and last: a task is on them when it is scheduled
            // or due on one, so a task due with no time is not left out.
            let days = if present(args, "date") {
                let from =
                    time::parse_date(&text(args, "date")).ok_or_else(|| refused("invalid date"))?;
                let to = if present(args, "to") {
                    time::parse_date(&text(args, "to")).ok_or_else(|| refused("invalid to"))?
                } else {
                    from
                };
                if to < from || (to - from).num_days() > 31 {
                    return Err(refused(
                        "to must be on or after date, at most 31 days later",
                    ));
                }
                Some((from, to))
            } else {
                None
            };
            let range = days.map(|(from, to)| {
                (
                    tasks::day_range(from, ws.zone).0,
                    tasks::day_range(to, ws.zone).1,
                )
            });
            let (whose, member) = match text(args, "assignee").trim() {
                "" => ("mine", writes.user),
                "everyone" | "anyone" | "all" => ("everyone", None),
                "unassigned" | "none" | "nobody" => ("unassigned", None),
                named => (
                    "of",
                    Some(assignee_named(conn, ws, writes.user, named).await?),
                ),
            };
            let rows = sqlx::query(&format!(
                "SELECT {} FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
                 AND ($2::text IS NULL OR status = $2) \
                 AND ($3::timestamp IS NULL OR scheduled_at BETWEEN $3 AND $4 \
                      OR due_on BETWEEN $6 AND $7) \
                 AND CASE $9::text \
                      WHEN 'mine' THEN $8::uuid IS NULL OR assignee_id IS NULL OR assignee_id = $8 \
                      WHEN 'of' THEN assignee_id = $8 \
                      WHEN 'unassigned' THEN assignee_id IS NULL \
                      ELSE true END \
                 AND ($10::timestamp IS NULL OR snoozed_until IS NULL OR snoozed_until <= $10) \
                 AND ($11::uuid[] IS NULL OR project_id = ANY($11)) \
                 ORDER BY position, created_at LIMIT $5",
                tasks::COLUMNS
            ))
            .bind(account)
            .bind(status)
            .bind(range.map(|r| r.0))
            .bind(range.map(|r| r.1))
            .bind(arg(args, "limit").map_or(50, to_i).clamp(1, 200))
            .bind(days.map(|d| d.0))
            .bind(days.map(|d| d.1))
            .bind(member)
            .bind(whose)
            .bind((!flag(args, "include_snoozed")).then(time::now))
            .bind(&writes.within)
            .fetch_all(&mut *conn)
            .await?;
            task_values(conn, ws, &tasks::rows(&rows)?).await?
        }
        "tasks_get" => {
            let task = tasks::find(conn, ws, &id).await?;
            let rows = sqlx::query(&format!(
                "SELECT {} FROM tasks WHERE parent_id = $1 ORDER BY position, created_at",
                tasks::COLUMNS
            ))
            .bind(task.id)
            .fetch_all(&mut *conn)
            .await?;
            let subtasks = task_values(conn, ws, &tasks::rows(&rows)?).await?;
            let mut body = task_values(conn, ws, std::slice::from_ref(&task)).await?;
            let mut body = body
                .as_array_mut()
                .and_then(|a| a.pop())
                .unwrap_or_default();
            if let Some(fields) = body.as_object_mut() {
                fields.insert("subtasks".into(), subtasks);
            }
            body
        }
        "tasks_create" | "tasks_update" => {
            let mut params = task_params(args);
            if let Some(sent) = args.get("assignee") {
                let id = match sent.as_str().map(str::trim) {
                    None | Some("") => Value::Null,
                    Some(named) => {
                        let user = assignee_named(conn, ws, writes.user, named).await?;
                        if handoff::assigns_other_agent(conn, writes.run, user).await? {
                            return Err(refused(handoff::USE_HAND_OFF));
                        }
                        json!(user.to_string())
                    }
                };
                params.0.insert("assignee_id".into(), id);
            }
            let task = if name == "tasks_create" {
                let mut task = tasks::Stored::new();
                let tag_names = task.assign(&params, conn, ws).await?;
                if let (None, Some(user)) = (args.get("assignee"), writes.user) {
                    task.f.assignee_id = tasks::default_assignee(conn, ws.account_id, user).await?;
                }
                task.f.created_by = writes.author.clone();
                task.f.source = writes.source.take();
                tasks::insert(conn, &mut writes.changes, ws, task, tag_names).await?
            } else {
                let before = tasks::find_for_update(conn, ws, &id).await?;
                let mut task = before.clone();
                let tag_names = task.assign(&params, conn, ws).await?;
                let changes = &mut writes.changes;
                let task =
                    boxed(|| tasks::save(conn, changes, ws, &before, task, tag_names)).await?;
                boxed(|| tasks::close_if_sent(conn, changes, ws, &params, task)).await?
            };
            with_when(one(conn, ws, "Task", task.id).await?, ws.zone)
        }
        "tasks_complete" | "tasks_reopen" => {
            let before = tasks::find_for_update(conn, ws, &id).await?;
            let task = if name == "tasks_complete" {
                if !before.done() && !flag(args, "anyway") {
                    tasks::refuse_blocked(conn, account, &before).await?;
                }
                boxed(|| tasks::complete_task(conn, &mut writes.changes, ws, &before)).await?
            } else {
                boxed(|| tasks::reopen_task(conn, &mut writes.changes, ws, &before)).await?
            };
            one(conn, ws, "Task", task.id).await?
        }
        NOTIFY_ME => {
            let Some(user) = writes.user else {
                return Err(refused("Only a run for a member can notify them."));
            };
            let title = params::strip(&text(args, "title")).to_string();
            if title.is_empty() {
                return Err(refused("A notification needs a title."));
            }
            let body =
                Some(params::strip(&text(args, "body")).to_string()).filter(|b| !b.is_empty());
            let added = match writes.run {
                Some(run) => {
                    notifications::add_to_notice(conn, (account, user), run, &title).await?
                }
                None => None,
            };
            let id = match added {
                Some(id) => id,
                None => {
                    notifications::notify_member(
                        conn,
                        notifications::ForMember {
                            account,
                            user,
                            kind: notifications::WORKFLOW_NOTICE,
                            title: &title,
                            body: body.as_deref(),
                            path: &format!("/{account}/activity"),
                        },
                    )
                    .await?
                }
            };
            json!({ "id": id.to_string(), "title": title, "body": body })
        }
        "tasks_pause" | "tasks_resume" | "tasks_unschedule" => {
            let before = tasks::find_for_update(conn, ws, &id).await?;
            let mut task = before.clone();
            match name {
                "tasks_pause" => task.f.paused_at = Some(time::now()),
                "tasks_resume" => task.f.paused_at = None,
                _ => {
                    task.f.scheduled_at = None;
                    task.f.status = Status::Inbox;
                }
            }
            let changes = &mut writes.changes;
            let task = boxed(|| tasks::save(conn, changes, ws, &before, task, None)).await?;
            one(conn, ws, "Task", task.id).await?
        }
        "routines_list" => {
            let ids: Vec<Uuid> = sqlx::query_scalar(
                "SELECT id FROM routines WHERE account_id = $1 AND archived_at IS NULL \
                 ORDER BY position, created_at",
            )
            .bind(account)
            .fetch_all(&mut *conn)
            .await?;
            Value::Array(serialized(conn, ws, "Routine", &ids).await?)
        }
        "routines_get" => {
            let routine = find_id(conn, "routines", account, &id).await?;
            let running = routines::running_run(conn, routine).await?;
            let mut body = one(conn, ws, "Routine", routine).await?;
            if let Some(fields) = body.as_object_mut() {
                fields.insert(
                    "running_run_id".into(),
                    running.map_or(Value::Null, |r| json!(r.to_string())),
                );
            }
            body
        }
        "routines_start" => {
            let routine = find_id(conn, "routines", account, &id).await?;
            let run = match routines::running_run(conn, routine).await? {
                Some(run) => run,
                None => {
                    let finish_by = present(args, "finish_by")
                        .then(|| routines::moment(&text(args, "finish_by"), ws.zone))
                        .flatten();
                    routines::start(conn, &mut writes.changes, account, routine, finish_by).await?
                }
            };
            one(conn, ws, "RoutineRun", run).await?
        }
        "reports_time" => {
            let day = |key: &str| -> Result<Option<NaiveDate>, ApiError> {
                if !present(args, key) {
                    return Ok(None);
                }
                time::parse_date(&text(args, key))
                    .map(Some)
                    .ok_or_else(|| refused(&format!("{key} must be YYYY-MM-DD")))
            };
            let (from, to) =
                crate::routes::reports::range(day("from")?, day("to")?, time::today(ws.zone))?;
            let report = crate::reports::time(conn, ws, from, to).await?;
            crate::routes::reports::json(&report)
        }
        "meetings_tasks" => {
            let page = text(args, "page_id");
            boxed(|| meetings_tasks(conn, ws, keys, writes, &page)).await?
        }
        "notes_questions" => research::notes_questions(conn, ws).await?,
        "notes_draft_answer" => {
            boxed(|| research::notes_draft_answer(conn, ws, keys, writes, args)).await?
        }
        "notes_check_watches" => research::notes_check_watches(conn, ws, keys, writes).await?,
        handoff::TOOL => handoff::hand_off(conn, ws, writes, args).await?,
        "notes_reading_digest" => research::notes_reading_digest(conn, ws, keys, writes).await?,
        "today" => {
            let date = if present(args, "date") {
                time::parse_date(&text(args, "date")).ok_or_else(|| refused("invalid date"))?
            } else {
                time::today(ws.zone)
            };
            let day = views::day(conn, ws, writes.user, date).await?;
            let listed: Vec<tasks::Stored> = day.scheduled.into_iter().chain(day.due).collect();
            let overdue_count = day.overdue.len();
            let overdue = &day.overdue[..overdue_count.min(TODAY_OVERDUE)];
            let start = time::local(ws.zone, date.and_time(NaiveTime::MIN));
            let end = time::local(ws.zone, (date + Days::new(1)).and_time(NaiveTime::MIN));
            let events = calendar::occurring_json(
                conn,
                account,
                (start, end),
                (ws.zone, ws.home),
                500,
                keys,
            )
            .await?;
            let routines = records::routines(conn, ws.zone, &day.routines).await?;
            let brief_tasks = |found: Vec<aquamarine_core::api::tasks::Task>| -> Vec<Value> {
                found
                    .iter()
                    .map(|t| brief(&json!(t), TODAY_TASK_FIELDS, ws.zone))
                    .collect()
            };
            let routines: Vec<Value> = routines
                .iter()
                .map(|r| {
                    let mut routine = brief(r, &["id", "name", "finish_by"], ws.zone);
                    routine["steps"] = json!(r["steps"].as_array().map_or(0, Vec::len));
                    routine
                })
                .collect();
            json!({
                "date": date.to_string(),
                "tasks": brief_tasks(tasks::serialize(conn, ws, &listed).await?),
                "overdue": brief_tasks(tasks::serialize(conn, ws, overdue).await?),
                "overdue_count": overdue_count,
                "events": events
                    .into_iter()
                    .map(|e| brief(&on_own_clock(e, ws), TODAY_EVENT_FIELDS, ws.zone))
                    .collect::<Vec<_>>(),
                "routines": routines,
            })
        }
        "search" => search(conn, ws, &text(args, "query"), |_| true, asked).await?,
        _ => return Err(ApiError::not_found()),
    })
}

async fn task_values(
    conn: &mut PgConnection,
    ws: &Ws,
    stored: &[tasks::Stored],
) -> Result<Value, ApiError> {
    let mut found = tasks::serialize(conn, ws, stored).await?;
    // As in `serialized`.
    found.iter_mut().for_each(|task| task.source = None);
    Ok(json!(found))
}

const MEETING_SEALED: &str = "This note is end-to-end encrypted, so its action items can only be \
    read with its key: give the workflow a key copy, or call this with a token that holds the key.";

/// A task that `meetings_tasks` would make.
struct ActionTask {
    title: String,
    member: Option<Uuid>,
    due_on: Option<NaiveDate>,
}

/// A task for each open action item of the note `page` that it has no task of
/// the same title for, open or done; and the titles of those it has.
async fn action_tasks(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    page: Uuid,
) -> Result<(Vec<ActionTask>, Vec<String>), ApiError> {
    let note = opened_page(conn, ws, keys, page).await?;
    if note.get("ciphertext").is_some_and(|c| !c.is_null()) {
        return Err(refused(MEETING_SEALED));
    }
    let body = note.get("body").and_then(Value::as_str).unwrap_or_default();
    let members = tasks::members(conn, ws.account_id).await?;
    let known: HashSet<String> =
        sqlx::query_scalar("SELECT lower(title) FROM tasks WHERE account_id = $1 AND page_id = $2")
            .bind(ws.account_id)
            .bind(page)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    let member = |owner: &str| tasks::member_named(&members, owner).map(|m| m.user_id);
    let mut made = Vec::new();
    let mut skipped = Vec::new();
    for listed in meetings::open_items(body, time::today(ws.zone), ws.date_order, member, known) {
        match listed.made {
            Made::No => made.push(ActionTask {
                title: listed.title,
                member: listed.member,
                due_on: listed.item.due_on,
            }),
            Made::Titled | Made::Repeated => skipped.push(listed.title),
            Made::Linked(_) => {}
        }
    }
    Ok((made, skipped))
}

/// The tasks a waiting `meetings_tasks` would make now, each as the arguments
/// of a `tasks_create`, for its card.
pub(super) async fn listed_action_tasks(
    conn: &mut PgConnection,
    ws: &Ws,
    page_id: &str,
) -> Result<Value, ApiError> {
    let page = find_id(conn, "pages", ws.account_id, page_id).await?;
    let (made, _) = action_tasks(conn, ws, None, page).await?;
    let listed = made.into_iter().map(|task| {
        let mut args = Map::from_iter([("title".to_string(), json!(task.title))]);
        if let Some(member) = task.member {
            args.insert("assignee".into(), json!(member.to_string()));
        }
        if let Some(due) = task.due_on {
            args.insert("due_on".into(), json!(due.to_string()));
        }
        Value::Object(args)
    });
    Ok(listed.collect())
}

/// `meetings_tasks`: makes the [`action_tasks`] of the note.
pub(super) async fn meetings_tasks(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
    page_id: &str,
) -> Result<Value, ApiError> {
    let page = find_id(conn, "pages", ws.account_id, page_id).await?;
    // Another run or the event's button may make the same tasks at once.
    lock(conn, ws.account_id, &page.to_string()).await?;
    let (items, skipped) = action_tasks(conn, ws, keys, page).await?;
    let mut created = Vec::new();
    for item in items {
        let mut attrs = Map::new();
        attrs.insert("title".into(), json!(item.title));
        attrs.insert("page_id".into(), json!(page.to_string()));
        if let Some(due) = item.due_on {
            attrs.insert("due_on".into(), json!(due.to_string()));
        }
        let mut task = tasks::Stored::new();
        let tag_names = task.assign(&Params(attrs), conn, ws).await?;
        task.f.assignee_id = match (item.member, writes.user) {
            (Some(member), _) => Some(member),
            (None, Some(user)) => tasks::default_assignee(conn, ws.account_id, user).await?,
            (None, None) => None,
        };
        task.f.created_by = writes.author.clone();
        created.push(tasks::insert(conn, &mut writes.changes, ws, task, tag_names).await?);
    }
    Ok(json!({
        "page_id": page.to_string(),
        "created": task_values(conn, ws, &created).await?,
        "skipped": skipped,
    }))
}

/// The user id of the member `named` names: "me" (the caller), a member's
/// user id, or their name as `tasks::member_named` reads it.
async fn assignee_named(
    conn: &mut PgConnection,
    ws: &Ws,
    me: Option<Uuid>,
    named: &str,
) -> Result<Uuid, ApiError> {
    let members = tasks::members(conn, ws.account_id).await?;
    let id = if named.eq_ignore_ascii_case("me") {
        me
    } else {
        Uuid::parse_str(named).ok()
    };
    if let Some(member) = id.and_then(|id| members.iter().find(|m| m.user_id == id)) {
        return Ok(member.user_id);
    }
    if let Some(member) = tasks::member_named(&members, named) {
        return Ok(member.user_id);
    }
    let names: Vec<&str> = members.iter().map(|m| m.name.as_str()).collect();
    Err(refused(&format!(
        "No member, or more than one, is called {named}. The members are: {}",
        names.join(", ")
    )))
}

/// `task_attrs`: the ids it names are looked up in the workspace.
fn task_params(args: &Map<String, Value>) -> Params {
    let mut attrs = Map::new();
    for key in [
        "title",
        "notes",
        "priority",
        "due_on",
        "scheduled_at",
        "duration_minutes",
        "reminder_minutes",
        "source_anchor",
        "snoozed_until",
        "status",
    ] {
        if let Some(value) = args.get(key) {
            attrs.insert(key.into(), value.clone());
        }
    }
    if args.contains_key("blocked_by") {
        let ids = array(args.get("blocked_by"))
            .iter()
            .map(|id| Value::String(params::to_s(id)))
            .collect();
        attrs.insert("blocked_by".into(), Value::Array(ids));
    }
    for key in ["project_id", "page_id", "parent_id"] {
        if present(args, key) {
            attrs.insert(key.into(), Value::String(text(args, key)));
        }
    }
    tags_and_refs(args, &mut attrs);
    cast(attrs)
}

fn project_params(args: &Map<String, Value>) -> Params {
    cast(
        args.iter()
            .filter(|(key, _)| ["name", "color", "keyword"].contains(&key.as_str()))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect(),
    )
}

/// The fields of a task that `today` lists.
pub(super) const TODAY_TASK_FIELDS: &[&str] = &[
    "id",
    "title",
    "status",
    "priority",
    "due_on",
    "scheduled_at",
    "duration_minutes",
    "project_id",
    "assignee_id",
    "blocked_by",
];
/// The fields of an event that `today` lists. A sealed event the reader
/// cannot open keeps its ciphertext, which the MCP endpoint and the model's
/// copy replace with a note that it is encrypted.
pub(super) const TODAY_EVENT_FIELDS: &[&str] = &[
    "id",
    "title",
    "starts_at",
    "ends_at",
    "all_day",
    "location",
    "read_only",
    "ciphertext",
    "key_version",
];

/// `record`'s `fields` that are set, with `when` as [`with_when`] adds it.
pub(super) fn brief(record: &Value, fields: &[&str], zone: Tz) -> Value {
    let mut out: Map<String, Value> = fields
        .iter()
        .filter_map(|f| {
            record
                .get(*f)
                .filter(|v| !v.is_null())
                .map(|v| ((*f).to_string(), v.clone()))
        })
        .collect();
    if let Some(words) = when(record, zone, time::today(zone)) {
        out.insert("when".into(), json!(words));
    }
    Value::Object(out)
}

/// A saved task or event with `when`: its day and time as a reply names
/// them, so a capture reply can't drop "tomorrow". Words relative to today
/// are only right today, so `when` goes to the model and is never stored.
fn with_when(mut record: Value, zone: Tz) -> Value {
    let words = when(&record, zone, time::today(zone));
    if let (Some(words), Some(fields)) = (words, record.as_object_mut()) {
        fields.insert("when".into(), json!(words));
    }
    record
}

/// "today at 09:30", "tomorrow at 09:30", "Friday at 14:00",
/// "Wed 24 Dec at 09:30", "due tomorrow", "Friday" for an all-day event.
fn when(record: &Value, zone: Tz, today: NaiveDate) -> Option<String> {
    let text = |key: &str| {
        record
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
    };
    let all_day = record.get("all_day").and_then(Value::as_bool) == Some(true);
    if let Some(at) = text("scheduled_at").or(text("starts_at")) {
        let clock = match text("timezone") {
            Some(own) if all_day => recurrence::zone(Some(own), zone),
            _ => zone,
        };
        let local = chrono::TimeZone::from_utc_datetime(&clock, &time::parse_time(at, clock)?);
        let day = day_words(local.date_naive(), today);
        return Some(if all_day {
            day
        } else {
            format!("{day} at {}", local.format("%H:%M"))
        });
    }
    let due = time::parse_date(text("due_on")?)?;
    Some(format!("due {}", day_words(due, today)))
}

/// "today", "tomorrow", the weekday within the next six days, else
/// "Wed 24 Dec", with the year when it isn't this year's.
fn day_words(day: NaiveDate, today: NaiveDate) -> String {
    match (day - today).num_days() {
        0 => "today".into(),
        1 => "tomorrow".into(),
        2..=6 => day.format("%A").to_string(),
        _ if chrono::Datelike::year(&day) == chrono::Datelike::year(&today) => {
            day.format("%a %-d %b").to_string()
        }
        _ => day.format("%a %-d %b %Y").to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_task_or_event_names_its_day_unless_it_is_today() {
        let zone: Tz = "Australia/Sydney".parse().unwrap();
        // A Tuesday.
        let today = NaiveDate::from_ymd_opt(2026, 12, 15).unwrap();
        let cases = [
            (
                json!({ "scheduled_at": "2026-12-15T09:30:00.000+11:00" }),
                Some("today at 09:30"),
            ),
            (
                json!({ "scheduled_at": "2026-12-16T09:30:00.000+11:00" }),
                Some("tomorrow at 09:30"),
            ),
            (
                json!({ "scheduled_at": "2026-12-15T13:30:00Z" }),
                Some("tomorrow at 00:30"),
            ),
            (json!({ "due_on": "2026-12-16" }), Some("due tomorrow")),
            (json!({ "due_on": "2026-12-15" }), Some("due today")),
            (
                json!({ "starts_at": "2026-12-18T14:00:00.000+11:00", "all_day": false }),
                Some("Friday at 14:00"),
            ),
            (
                json!({ "starts_at": "2026-12-21T00:00:00.000+11:00", "all_day": true }),
                Some("Monday"),
            ),
            (
                json!({ "starts_at": "2026-12-20T21:00:00.000+11:00", "all_day": true, "timezone": "Pacific/Kiritimati" }),
                Some("Monday"),
            ),
            (
                json!({ "scheduled_at": "2026-12-22T09:30:00.000+11:00" }),
                Some("Tue 22 Dec at 09:30"),
            ),
            (
                json!({ "starts_at": "2026-12-24T09:30:00.000+11:00", "all_day": false }),
                Some("Thu 24 Dec at 09:30"),
            ),
            (json!({ "due_on": "2026-12-14" }), Some("due Mon 14 Dec")),
            (
                json!({ "due_on": "2027-01-05" }),
                Some("due Tue 5 Jan 2027"),
            ),
            (
                json!({ "scheduled_at": null, "due_on": null, "title": "someday" }),
                None,
            ),
        ];
        for (record, expected) in cases {
            assert_eq!(when(&record, zone, today).as_deref(), expected, "{record}");
        }
    }

    #[test]
    fn headings_follow_commonmark_fences_frontmatter_and_indent() {
        let cases: &[(&str, &[&str])] = &[
            ("```\n# in\n```\n# out", &["out"]),
            ("~~~~\n# in\n~~~\n# in too\n~~~~\n# out", &["out"]),
            ("```\n# in\n~~~\n# in too\n```\n# out", &["out"]),
            ("````\n# in\n```\n# in too\n`````\n# out", &["out"]),
            ("```\n# in\n``` x\n# in too\n```\n# out", &["out"]),
            ("``` rust\n# in\n   ```  \n# out", &["out"]),
            ("```a`b\n# shown\n```\n# out", &["shown", "out"]),
            (
                "```\n# after an unclosed fence\n## also",
                &["after an unclosed fence", "also"],
            ),
            ("    ```\n# shown\n    ```", &["shown"]),
            ("---\ntitle: x\n# yaml comment\n---\n# out", &["out"]),
            ("---\n# yaml\n...\n# out", &["out"]),
            ("---\n# no closing line", &["no closing line"]),
            ("text\n---\n# shown\n---", &["shown"]),
            (
                "   # three spaces\n    # four spaces\n\t# tab",
                &["three spaces"],
            ),
        ];
        for (body, want) in cases {
            let lines: Vec<&str> = body.lines().collect();
            let got: Vec<&str> = headings(&lines).iter().map(|(_, _, t)| *t).collect();
            assert_eq!(&got, want, "{body:?}");
        }
        assert_eq!(
            section("# A\n```\nnever closed\n# B\nb\n", "A").as_deref(),
            Ok("# A\n```\nnever closed\n")
        );
    }

    #[test]
    fn a_heading_cut_by_the_outline_matches_only_one_longer_heading() {
        let start = "x".repeat(OUTLINE_TITLE_CHARS);
        let cut = format!("{start}…");
        let one = format!("# {start}yz\none\n");
        assert_eq!(section(&one, &cut), Ok(one.clone()));
        assert_eq!(section(&one, "xx…"), Err(NoSection::Missing));

        let exact = format!("# {start}yz\none\n# {cut}\ntwo\n");
        assert_eq!(section(&exact, &cut), Ok(format!("# {cut}\ntwo\n")));

        let two = format!("# {start}yz\none\n# {start}w\ntwo\n");
        assert_eq!(
            section(&two, &cut),
            Err(NoSection::Ambiguous(vec![
                format!("{start}yz"),
                format!("{start}w")
            ]))
        );
    }

    #[test]
    fn a_section_is_read_up_to_the_next_heading_of_its_level() {
        let body = "# Trip\nintro\n## Packing\nsocks\n### Bags\none\n```\n## Fake\n```\n## Route\nnorth\n\n";
        assert_eq!(
            section(body, "PACKING").as_deref(),
            Ok("## Packing\nsocks\n### Bags\none\n```\n## Fake\n```\n")
        );
        assert_eq!(
            section(body, "Bags").as_deref(),
            Ok("### Bags\none\n```\n## Fake\n```\n")
        );
        assert_eq!(
            section(body, "## route").as_deref(),
            Ok("## Route\nnorth\n")
        );
        assert_eq!(section(body, "Fake"), Err(NoSection::Missing));
        assert_eq!(
            section("## A\none\n## A\ntwo\n", "a").as_deref(),
            Ok("## A\none\n")
        );
    }

    #[test]
    fn the_outline_lists_headings_outside_fences_indented_by_level() {
        let body = "# Trip\n## Packing\n```\n# not a heading\n```\n### Bags\n#hashtag\n## Route";
        assert_eq!(
            outline(body),
            "# Trip\n  ## Packing\n    ### Bags\n  ## Route"
        );
        assert_eq!(outline("no headings"), "");

        let long = format!("# {}\ntext", "x".repeat(OUTLINE_TITLE_CHARS + 5));
        let shown = outline(&long);
        assert_eq!(shown, format!("# {}…", "x".repeat(OUTLINE_TITLE_CHARS)));
        assert_eq!(section(&long, &shown), Ok(format!("{long}\n")));

        let many: String = (0..OUTLINE_HEADINGS + 3)
            .map(|i| format!("## H{i}\n"))
            .collect();
        let lines: Vec<String> = outline(&many).lines().map(str::to_string).collect();
        assert_eq!(lines.len(), OUTLINE_HEADINGS + 1);
        assert_eq!(
            lines[OUTLINE_HEADINGS - 1],
            format!("  ## H{}", OUTLINE_HEADINGS - 1)
        );
        assert_eq!(lines[OUTLINE_HEADINGS], "+3 more");
    }

    #[test]
    fn a_note_too_long_for_one_read_lists_its_headings_ahead_of_the_body() {
        let short = json!({ "id": "p", "title": "Trip", "body": "# Trip\n## Packing\nsocks\n" });
        assert_eq!(note_answer(short.clone(), "").unwrap(), short);

        let body = format!(
            "# Trip\n{}\n```\n# fenced\n```\n## Route\nnorth\n",
            "socks ".repeat(RESULT_LIMIT / 5)
        );
        let long = json!({ "id": "p", "title": "Trip", "body": body });
        let read = compact(&note_answer(long, "").unwrap());
        let headings = read
            .find("\"all_headings\":\"# Trip\\n  ## Route\"")
            .unwrap();
        assert!(headings < read.find("\"body\"").unwrap());
        assert!(read.chars().count() > RESULT_LIMIT);
    }

    #[test]
    fn a_long_description_leaves_the_events_their_ids() {
        let event = |id: &str, chars: usize| {
            json!({ "all_day": false, "description": "é".repeat(chars), "id": id,
                "starts_at": "2027-01-04T09:00:00.000Z", "title": "Regatta" })
        };
        let given = |events: &Value| for_model(answer(events.clone())).0;
        let short = json!([event("a", 9_000), event("b", 9_000)]);
        assert_eq!(given(&short), compact(&short));
        let read = given(&json!([event("a", RESULT_LIMIT), event("b", 30)]));
        assert!(read.chars().count() < RESULT_LIMIT, "{read}");
        for whole in ["\"id\":\"a\"", "\"id\":\"b\"", "… (cut)\"", &"é".repeat(30)] {
            assert!(read.contains(whole), "{whole}: {read}");
        }
    }

    #[test]
    fn a_read_of_a_clip_is_known_whole_cut_or_by_heading() {
        let body = format!(
            "---\nsource: \"https://example.com/\"\nuntrusted: true\n---\n\n## Part\n{}\n",
            "word ".repeat(RESULT_LIMIT)
        );
        let clip = json!({ "id": "p", "title": "Page", "body": body });
        let whole = compact(&note_answer(clip.clone(), "").unwrap());
        let cut: String = whole.chars().take(RESULT_LIMIT).collect();
        let part = compact(&note_answer(clip, "Part").unwrap());
        for read in [&whole, &cut, &part] {
            assert!(reads_clip(read), "{}", &read[..200]);
        }
        let plain =
            json!({ "id": "p", "body": "Notes on \"untrusted\":true and untrusted: true." });
        assert!(!reads_clip(&compact(&note_answer(plain, "").unwrap())));
        let records = json!([{ "id": "r", "data": { "name": "Sam" } }, { "id": "s", "data": {}, "untrusted": true }]);
        assert!(reads_clip(&compact(&records)));
    }

    #[test]
    fn a_failure_lists_its_details_under_the_message() {
        let mut details = Map::new();
        details.insert("publications".into(), json!(["a"]));
        let reply = failure("published", details);
        assert_eq!(reply.text, "published\n{\"publications\":[\"a\"]}");
        assert!(reply.error);
    }

    #[test]
    fn an_end_to_end_encrypted_canvas_is_not_read_as_an_empty_board() {
        let mut page =
            json!({ "kind": "canvas", "body": "", "ciphertext": "sealed", "key_version": 1 });
        assert!(!canvas_as_cards(&mut page));
        assert_eq!(page["body"], json!(""));
        assert!(page.get("canvas").is_none());
    }

    #[test]
    fn a_canvas_too_big_for_the_context_keeps_its_first_cards_and_their_connections() {
        let card = |id: &str| json!({ "id": id, "kind": "text", "text": "x".repeat(40) });
        let mut canvas = json!({
            "cards": [card("a"), card("b"), card("c")],
            "connections": [
                { "from": "a", "to": "b" },
                { "from": "b", "to": "c" },
                { "from": "b", "to": null },
            ],
        });
        let limit = 2 * (compact(&card("a")).chars().count() + 1) + 50;
        fit_canvas(&mut canvas, limit);
        assert_eq!(
            canvas,
            json!({
                "cards": [card("a"), card("b")],
                "connections": [{ "from": "a", "to": "b" }, { "from": "b", "to": null }],
                "cards_left_out": 1,
            })
        );

        let whole = json!({ "cards": [card("a")], "connections": [] });
        let mut same = whole.clone();
        fit_canvas(&mut same, 1_000);
        assert_eq!(same, whole);
    }

    #[test]
    fn the_agents_read_of_a_large_canvas_keeps_its_version() {
        let nodes: Vec<Value> = (0..200)
            .map(|n| json!({ "id": n.to_string(), "type": "text", "text": "x".repeat(300) }))
            .collect();
        let body = json!({ "nodes": nodes }).to_string();
        let version = version_of(&body);
        let page = json!({ "id": "p", "kind": "canvas", "title": "Board",
                           "body": body, "version": version });
        let (read, _) = for_model(answer(note_answer(page, "").unwrap()));
        assert!(read.chars().count() <= RESULT_LIMIT);
        let read: Value = serde_json::from_str(&read).unwrap();
        assert_eq!(read["version"], version);
        let shown = read["canvas"]["cards"].as_array().unwrap().len();
        assert!(shown > 0);
        assert_eq!(read["canvas"]["cards_left_out"], 200 - shown);
    }
}
