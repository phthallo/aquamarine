//! What a run of Meeting prep may suggest after a meeting, from the notes
//! that the meeting's event links: decisions for a note's "Decisions"
//! section, and tasks. The workflow's instructions say what to look for. Here
//! is what they can't promise: which notes a run is for, that it only adds,
//! and that nothing is suggested twice.
use std::collections::{BTreeMap, HashMap};

use aquamarine_core::meetings;
use aquamarine_core::note_write::log;
use serde_json::{Map, Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::actions::Action;
use super::toolbox::Tool;
use super::{agent, executor, existing_records, sources, workspace};
use crate::routes::tasks::Ws;
use crate::routes::{related, sealed};
use crate::{ApiError, params, time};

/// The run's context key for the ids of the notes it is for.
pub(crate) const CONTEXT: &str = "meeting_notes";
/// The standing agent whose workflow starts when an event ends.
const SLUG: &str = "meeting-prep";
const SECTION: &str = "Decisions";
/// The changes such a run may propose, each with the argument that names
/// its note.
const WRITES: [(&str, &str); 2] = [(DECISION, "id"), (TASK, "page_id")];
const DECISION: &str = "notes_upsert";
const TASK: &str = "tasks_create";
/// The argument with the note's words that a change is made from.
pub(super) const SOURCE: &str = "source_text";
/// What was around that quote, of the change `a`. An edit through the API
/// that changes the quote takes it away.
const AROUND: &str = "COALESCE(a.source_around, a.arguments ->> 'source_text')";
/// The changes suggested for the note `$3` in the workspace `$1`, with those
/// that [`keep`] left on it.
const SUGGESTED: &str = "(SELECT ai_run_id, user_id, tool, status, arguments, source_around, result \
       FROM ai_actions WHERE account_id = $1 \
     UNION ALL SELECT NULL, d.user_id, d.tool, d.status, d.arguments, d.source_around, d.result \
       FROM pages p, jsonb_to_recordset(p.meeting_record -> 'decided') AS d(user_id uuid, \
         tool text, status text, arguments jsonb, source_around text, result jsonb) \
       WHERE p.account_id = $1 AND p.id = $3::text::uuid) a";

pub(super) fn may_propose(tool: &str) -> bool {
    WRITES.iter().any(|(name, _)| *name == tool)
}

/// Whether `workflow` is Meeting prep's, and starts when an event ends.
pub(crate) async fn suggests(conn: &mut PgConnection, workflow: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM workflows w JOIN users u ON u.id = w.agent_id \
         JOIN workflow_starts s ON s.workflow_id = w.id \
         WHERE w.id = $1 AND w.instructions IS NOT NULL AND u.agent_slug = $2 \
         AND s.anchor = 'event_end')",
    )
    .bind(workflow)
    .bind(SLUG)
    .fetch_one(conn)
    .await
}

/// Each of `events` that links a note with something written in it, with
/// those notes. A note the server can't read, archived or a template has
/// nothing to suggest from.
pub(crate) async fn of_events(
    conn: &mut PgConnection,
    account: Uuid,
    events: &[Uuid],
) -> Result<Vec<(Uuid, Vec<Uuid>)>, ApiError> {
    let links: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, record_refs::text FROM calendar_events WHERE account_id = $1 AND id = ANY($2)",
    )
    .bind(account)
    .bind(events)
    .fetch_all(&mut *conn)
    .await?;
    let linked: Vec<(Uuid, Vec<Uuid>)> = links
        .iter()
        .map(|(event, refs)| (*event, related::note_refs(refs.split(','))))
        .collect();
    let ids: Vec<Uuid> = linked.iter().flat_map(|(_, notes)| notes.clone()).collect();
    if ids.is_empty()
        || sealed::current_version(conn, account, "pages")
            .await?
            .is_some()
    {
        return Ok(Vec::new());
    }
    let bodies: HashMap<Uuid, (Option<String>, Option<String>)> =
        sqlx::query_as::<_, (Uuid, Option<String>, Option<String>)>(
            "SELECT id, title::text, body FROM pages WHERE account_id = $1 AND id = ANY($2) \
             AND kind = 'page' AND NOT template AND archived_at IS NULL AND ciphertext IS NULL",
        )
        .bind(account)
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|(id, title, body)| (id, (title, body)))
        .collect();
    let prepared = prepared(conn, account, &ids).await?;
    let written = |note: &Uuid| {
        bodies.get(note).is_some_and(|(title, body)| {
            let cx = log::Context {
                today: time::now().date(),
                month_first: None,
                title: title.as_deref().unwrap_or_default(),
            };
            let prepared = prepared.get(note).map_or(&[][..], Vec::as_slice);
            meetings::written(body.as_deref().unwrap_or_default(), prepared, &cx)
        })
    };
    Ok(linked
        .into_iter()
        .filter_map(|(event, mut notes)| {
            notes.retain(written);
            (!notes.is_empty()).then_some((event, notes))
        })
        .collect())
}

/// What workflows wrote in each of `notes`, such as Meeting prep before the
/// event. The accepted changes tell it from what the person typed below it.
async fn prepared(
    conn: &mut PgConnection,
    account: Uuid,
    notes: &[Uuid],
) -> Result<HashMap<Uuid, Vec<String>>, sqlx::Error> {
    let ids: Vec<String> = notes.iter().map(Uuid::to_string).collect();
    let rows: Vec<(String, Value)> = sqlx::query_as(
        "SELECT a.result ->> 'id', a.arguments FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE a.account_id = $1 AND a.status = 'applied' AND a.result ->> 'id' = ANY($2) \
         AND a.tool IN ('notes_create', 'notes_append', 'notes_upsert', 'notes_replace_section') \
         AND r.workflow_id IS NOT NULL AND NOT r.context ? $3",
    )
    .bind(account)
    .bind(&ids)
    .bind(CONTEXT)
    .fetch_all(&mut *conn)
    .await?;
    let mut found: HashMap<Uuid, Vec<String>> = HashMap::new();
    for (note, args) in &rows {
        if let (Ok(note), Some(args)) = (Uuid::parse_str(note), args.as_object()) {
            let texts = found.entry(note).or_default();
            texts.extend([text(args, "body"), text(args, "text")]);
            texts.extend(workspace::entries(args));
        }
    }
    let kept: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT p.id, l.line FROM pages p, \
         jsonb_array_elements_text(p.meeting_record -> 'prepared') AS l(line) \
         WHERE p.account_id = $1 AND p.id = ANY($2)",
    )
    .bind(account)
    .bind(notes)
    .fetch_all(conn)
    .await?;
    for (note, line) in kept {
        found.entry(note).or_default().push(line);
    }
    Ok(found)
}

/// A change that [`keep`] reads.
#[derive(FromRow)]
struct Change {
    account_id: Uuid,
    user_id: Uuid,
    /// Suggested after a meeting, not written before one.
    suggested: bool,
    tool: String,
    status: String,
    arguments: Value,
    source_around: Option<String>,
    /// The id of the record it made or changed.
    made: Option<String>,
}

/// What Meeting prep knew of one note.
pub(crate) struct Known {
    account: Uuid,
    note: Uuid,
    /// The suggestions decided on.
    decided: Vec<Value>,
    /// The texts that workflows wrote in it.
    prepared: Vec<String>,
}

/// What Meeting prep's among `workflows` know of each note, read before they
/// go with their runs and changes, for [`keep`].
pub(crate) async fn known(
    conn: &mut PgConnection,
    workflows: &[Uuid],
) -> Result<Vec<Known>, sqlx::Error> {
    let rows: Vec<Change> = sqlx::query_as(
        "SELECT a.account_id, a.user_id, r.context ? $3 AS suggested, a.tool, a.status, a.arguments, \
             a.source_around, a.result ->> 'id' AS made FROM ai_actions a \
             JOIN ai_runs r ON r.id = a.ai_run_id JOIN workflows w ON w.id = r.workflow_id \
             JOIN users u ON u.id = w.agent_id WHERE w.id = ANY($1) AND u.agent_slug = $2 \
             AND a.status IN ('applied', 'rejected', 'undone') AND NOT r.context ? 'replay' \
             ORDER BY a.created_at, a.id",
    )
    .bind(workflows)
    .bind(SLUG)
    .bind(CONTEXT)
    .fetch_all(&mut *conn)
    .await?;
    let mut notes: BTreeMap<(Uuid, Uuid), Vec<Value>> = BTreeMap::new();
    for change in rows {
        let Some(args) = change.arguments.as_object() else {
            continue;
        };
        let key = names_note(&change.tool).filter(|_| change.suggested);
        let note = key.map_or_else(
            || change.made.clone().unwrap_or_default(),
            |key| text(args, key),
        );
        let Ok(note) = Uuid::parse_str(note.trim()) else {
            continue;
        };
        let decided = notes.entry((change.account_id, note)).or_default();
        if let Some(key) = key.filter(|_| args.contains_key(SOURCE)) {
            let kept: Map<String, Value> = args
                .iter()
                .filter(|(name, _)| [key, SOURCE, "title"].contains(&name.as_str()))
                .map(|(name, value)| (name.clone(), value.clone()))
                .collect();
            decided.push(json!({
                "user_id": change.user_id, "tool": change.tool, "status": change.status,
                "arguments": kept, "source_around": change.source_around,
                "result": { "id": change.made },
            }));
        }
    }
    let mut known = Vec::new();
    for ((account, note), decided) in notes {
        let prepared = prepared(conn, account, &[note]).await?.remove(&note);
        known.push(Known {
            account,
            note,
            decided,
            prepared: prepared.unwrap_or_default(),
        });
    }
    Ok(known)
}

/// Keeps on each note what was [`known`] of it, for when the member adds
/// Meeting prep again: the quotes of the suggestions decided on, and the
/// prepared lines that are still there. Only once the changes are deleted, as
/// a run that still goes on can hold one and wait for its note.
pub(crate) async fn keep(conn: &mut PgConnection, known: Vec<Known>) -> Result<(), sqlx::Error> {
    for Known {
        account,
        note,
        decided,
        prepared,
    } in known
    {
        // An encrypted note keeps nothing in plain text.
        let body: Option<Option<String>> = sqlx::query_scalar(&format!(
            "SELECT body FROM pages WHERE account_id = $1 AND id = $2 AND NOT {} FOR UPDATE",
            agent::sealed_notes_sql("pages.account_id")
        ))
        .bind(account)
        .bind(note)
        .fetch_optional(&mut *conn)
        .await?;
        let Some(body) = body.map(Option::unwrap_or_default) else {
            continue;
        };
        let lines = meetings::prepared_lines(&body, &prepared);
        sqlx::query(
            "UPDATE pages SET meeting_record = jsonb_build_object('prepared', $2::jsonb, \
             'decided', COALESCE(meeting_record -> 'decided', '[]') || $3::jsonb) WHERE id = $1",
        )
        .bind(note)
        .bind(json!(lines))
        .bind(json!(decided))
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Forgets what [`keep`] left of the suggestions of a member who leaves.
pub(crate) async fn forget_member(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE pages SET meeting_record = jsonb_set(meeting_record, '{decided}', \
         (SELECT COALESCE(jsonb_agg(d), '[]') FROM jsonb_array_elements(meeting_record -> 'decided') d \
          WHERE d ->> 'user_id' <> $2::text)) WHERE account_id = $1 AND meeting_record IS NOT NULL",
    )
    .bind(account)
    .bind(user)
    .execute(conn)
    .await?;
    Ok(())
}

fn text(args: &Map<String, Value>, key: &str) -> String {
    args.get(key).map(params::to_s).unwrap_or_default()
}

/// The argument of `tool` that names its note.
fn names_note(tool: &str) -> Option<&'static str> {
    WRITES
        .iter()
        .find(|(name, _)| *name == tool)
        .map(|(_, key)| *key)
}

/// A plain note as the checks read it.
struct Note {
    title: String,
    body: String,
    tagged: bool,
}

impl Note {
    async fn load(
        conn: &mut PgConnection,
        account: Uuid,
        id: Uuid,
    ) -> Result<Option<Self>, sqlx::Error> {
        let row: Option<(Option<String>, Option<String>, bool)> = sqlx::query_as(
            "SELECT p.title::text, p.body, EXISTS (SELECT 1 FROM taggings g JOIN tags t \
               ON t.id = g.tag_id WHERE g.taggable_type = 'Page' AND g.taggable_id = p.id \
               AND t.name = 'meeting') \
             FROM pages p WHERE p.account_id = $1 AND p.id = $2 AND p.ciphertext IS NULL",
        )
        .bind(account)
        .bind(id)
        .fetch_optional(conn)
        .await?;
        Ok(row.map(|(title, body, tagged)| Self {
            title: title.unwrap_or_default(),
            body: body.unwrap_or_default(),
            tagged,
        }))
    }
}

/// Checks a change that a run for a meeting's notes proposes. `Err`: why it
/// may not, for the model. `Ok`: what is around its quote in the note, for
/// [`keep_around`]; `None` for any other run.
pub(super) async fn check(
    conn: &mut PgConnection,
    ws: &Ws,
    by: sources::By,
    context: &Map<String, Value>,
    tool: &Tool,
    args: &mut Map<String, Value>,
) -> Result<Result<Option<String>, String>, ApiError> {
    let Some(notes) = context.get(CONTEXT).and_then(Value::as_array) else {
        return Ok(Ok(None));
    };
    let Some(key) = names_note(&tool.name) else {
        return Ok(Ok(None));
    };
    let said = |why: &str| Ok(Err(why.to_string()));
    let named = Uuid::parse_str(text(args, key).trim()).ok();
    let Some(id) = named.filter(|id| notes.contains(&json!(id.to_string()))) else {
        return Ok(Err(format!(
            "Not done: {key} must be the id of a note this run is for."
        )));
    };
    // Later runs look for the id as text.
    args.insert(key.into(), json!(id.to_string()));
    let quote = text(args, SOURCE);
    if quote.trim().is_empty() {
        return said(
            "Not done: copy the sentence of the note this comes from into source_text, word for word.",
        );
    }
    let quoted = Map::from_iter([
        ("page_id".to_string(), json!(id.to_string())),
        (SOURCE.to_string(), json!(quote)),
    ]);
    if let Some(problem) = executor::source_problem(conn, ws.account_id, &quoted).await? {
        return said(problem);
    }
    let Some(note) = Note::load(conn, ws.account_id, id).await? else {
        return said("Not done: this note can't be read.");
    };
    let cx = workspace::log_context(ws, &note.title);
    let prepared = prepared(conn, ws.account_id, &[id])
        .await?
        .remove(&id)
        .unwrap_or_default();
    let Some(place) = meetings::place(&note.body, &quote, SECTION, &prepared, &cx) else {
        return said("Not done: source_text isn't in the note word for word.");
    };
    if place.in_prep {
        return said("Leave this: Prep was written before the meeting.");
    }
    if tool.name == DECISION {
        if log::section_key(&text(args, "section"), &cx) != log::section_key(SECTION, &cx) {
            return said("Not done: add decisions to the section Decisions.");
        }
        let entries = workspace::entries(args);
        let [entry] = &entries[..] else {
            return said("Not done: send one decision at a time, with its own source_text.");
        };
        if !entry.contains(char::is_alphanumeric) || entry.trim().contains('\n') {
            return said("Not done: a decision is one line.");
        }
        if place.in_section {
            return said("Leave this: it is in the section Decisions already.");
        }
        if let Some(existing) = meetings::listed(&note.body, SECTION, entry, &cx) {
            return Ok(Err(format!(
                "Leave this: the section Decisions has it already, as {existing:?}."
            )));
        }
    } else {
        if place.linked {
            return said("Leave this: that line links a task already.");
        }
        if place.action_item
            && (note.tagged || meetings::headed_meeting(&note.body, &cx))
            && takes_action_items(conn, ws.account_id).await?
        {
            return said(
                "Leave this: the workflow Tasks from meeting notes makes the tasks of the note's checklist lines.",
            );
        }
        if has_task(conn, ws.account_id, id, &text(args, "title")).await? {
            return said("Leave this: the note has a task with this title already.");
        }
    }
    let around = meetings::around(&note.body, &quote).map(str::to_string);
    // A try acts as if there were no earlier runs.
    if context.contains_key("replay") {
        return Ok(Ok(around));
    }
    // One this member dismissed or undid isn't suggested again; what another
    // member did with theirs only counts once it is in the note.
    let earlier: Vec<(String, String)> = sqlx::query_as(&format!(
        "SELECT a.arguments ->> '{SOURCE}', {AROUND} FROM {SUGGESTED} \
         WHERE a.tool = $2 AND lower(a.arguments ->> '{key}') = $3 AND a.arguments ? '{SOURCE}' \
         AND a.ai_run_id IS DISTINCT FROM $4 AND (a.status = 'applied' \
           OR (a.user_id = $5 AND a.status IN ('proposed', 'rejected', 'undone')))"
    ))
    .bind(ws.account_id)
    .bind(&tool.name)
    .bind(id.to_string())
    .bind(by.run)
    .bind(by.user)
    .fetch_all(&mut *conn)
    .await?;
    let body = meetings::Text::new(&note.body);
    let new = meetings::Quote {
        words: &quote,
        around: around.as_deref().unwrap_or(&quote),
    };
    if earlier
        .iter()
        .any(|(words, around)| body.same_quote(meetings::Quote { words, around }, new))
    {
        return said("Leave this: it was suggested from the same words before.");
    }
    Ok(Ok(around))
}

/// Keeps what [`check`] found around the quote of the change `action`.
pub(super) async fn keep_around(
    conn: &mut PgConnection,
    action: Uuid,
    around: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE ai_actions SET source_around = $2 WHERE id = $1")
        .bind(action)
        .bind(around)
        .execute(conn)
        .await?;
    Ok(())
}

/// Whether someone's "Tasks from meeting notes" (`community/meetings`) is on.
async fn takes_action_items(conn: &mut PgConnection, account: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM workflows WHERE account_id = $1 \
         AND extension_id = 'meetings' AND extension_key = 'action_items' AND enabled)",
    )
    .bind(account)
    .fetch_one(conn)
    .await
}

/// Whether a task, open or done, with `title` links the note.
async fn has_task(
    conn: &mut PgConnection,
    account: Uuid,
    note: Uuid,
    title: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tasks WHERE account_id = $1 AND page_id = $2 \
         AND lower(btrim(title)) = lower(btrim($3)))",
    )
    .bind(account)
    .bind(note)
    .bind(title)
    .fetch_one(conn)
    .await
}

/// Whether run `run` is for a meeting's notes.
pub(super) async fn is_for(
    conn: &mut PgConnection,
    run: Option<Uuid>,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM ai_runs WHERE id = $1 AND context ? $2)")
        .bind(run)
        .bind(CONTEXT)
        .fetch_one(conn)
        .await
}

/// Locks the notes that meeting suggestions among `actions` name, in id
/// order: two members can each accept a set for the same two notes.
pub(super) async fn lock_notes(
    conn: &mut PgConnection,
    account: Uuid,
    actions: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "SELECT 1 FROM pages WHERE account_id = $1 AND id::text IN \
         (SELECT lower(COALESCE(a.arguments ->> 'page_id', a.arguments ->> 'id')) \
          FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
          WHERE a.id = ANY($2) AND r.context ? $3) ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .bind(actions)
    .bind(CONTEXT)
    .execute(conn)
    .await?;
    Ok(())
}

/// Why a waiting suggestion can't be accepted any more: the note got that
/// decision or that task since, also from another member who was at the
/// meeting and was suggested the task under a similar title.
pub(super) async fn taken(
    conn: &mut PgConnection,
    ws: &Ws,
    action: &Action,
) -> Result<Option<&'static str>, ApiError> {
    let account = ws.account_id;
    let (Some(key), Some(args)) = (names_note(&action.tool), action.arguments.as_object()) else {
        return Ok(None);
    };
    let Ok(id) = Uuid::parse_str(text(args, key).trim()) else {
        return Ok(None);
    };
    if !is_for(conn, action.ai_run_id).await? {
        return Ok(None);
    }
    // Two members can accept at one moment.
    crate::routes::pages::lock(conn, account, &id.to_string()).await?;
    if action.tool == DECISION {
        let Some(note) = Note::load(conn, account, id).await? else {
            return Ok(None);
        };
        let cx = workspace::log_context(ws, &note.title);
        let section = text(args, "section");
        return Ok(workspace::entries(args)
            .iter()
            .any(|entry| meetings::listed(&note.body, &section, entry, &cx).is_some())
            .then_some("The note already has this decision."));
    }
    let (quote, title) = (text(args, SOURCE), text(args, "title"));
    let around: Option<String> = sqlx::query_scalar(&format!(
        "SELECT {AROUND} FROM ai_actions a WHERE a.id = $1"
    ))
    .bind(action.id)
    .fetch_one(&mut *conn)
    .await?;
    let around = around.unwrap_or_default();
    let accepted: Vec<(Value, String, Option<String>)> = sqlx::query_as(&format!(
        "SELECT a.arguments, {AROUND}, a.result ->> 'id' FROM {SUGGESTED} \
         WHERE a.tool = $2 AND lower(a.arguments ->> '{key}') = $3 AND a.arguments ? '{SOURCE}' \
         AND a.ai_run_id IS DISTINCT FROM $4 AND a.status = 'applied'"
    ))
    .bind(account)
    .bind(&action.tool)
    .bind(id.to_string())
    .bind(action.ai_run_id)
    .fetch_all(&mut *conn)
    .await?;
    let made: Vec<String> = accepted
        .into_iter()
        .filter(|(old, old_around, _)| {
            old.as_object().is_some_and(|old| {
                let words = &text(old, SOURCE);
                // The note may have neither sentence any more.
                meetings::Text::new(old_around).same_quote(
                    meetings::Quote {
                        words,
                        around: old_around,
                    },
                    meetings::Quote {
                        words: &quote,
                        around: &around,
                    },
                ) && existing_records::similar_titles(&text(old, "title"), &title)
            })
        })
        .filter_map(|(_, _, task)| task)
        .collect();
    let still: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tasks WHERE account_id = $1 AND id::text = ANY($2))",
    )
    .bind(account)
    .bind(&made)
    .fetch_one(&mut *conn)
    .await?;
    Ok((still || has_task(conn, account, id, &title).await?)
        .then_some("The note already has this task."))
}
