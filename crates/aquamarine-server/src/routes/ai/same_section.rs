//! Which waiting changes a workflow's new change to a section of a note
//! takes the place of, so that accepting both doesn't write the section
//! twice.
use std::collections::BTreeSet;

use aquamarine_core::note_write::log::{self, Context, EntryKey, SectionKey};
use chrono::NaiveDate;
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::workspace;
use crate::params;
use crate::routes::tasks::Ws;

/// Whether the member accepted a change of run `r`, even one undone since.
/// A run on Auto saves its changes itself, so none of its count.
pub(super) const PARTLY_ACCEPTED: &str = "(r.context -> 'saves' IS DISTINCT FROM 'true'::jsonb \
     AND EXISTS (SELECT 1 FROM ai_actions b WHERE b.ai_run_id = r.id \
       AND b.status IN ('applied', 'undone') AND b.tool <> 'notify_me'))";

/// Whether the schedule or "Run now" started run `r`.
const PLAIN_START: &str = "(r.started_by IS NULL AND NOT r.context ?| array['reached', 'presence', 'in_place', 'meeting_notes'])";

/// The changes that wait from earlier runs of the run's workflow and that
/// `args` says again: the same note, every section of theirs, and every day
/// they have an entry for. Only runs that the schedule or "Run now" started
/// replace and are replaced: any other is about what started it. A change of
/// a run from which the member accepted something isn't replaced either.
pub(super) async fn waiting(
    conn: &mut PgConnection,
    ws: &Ws,
    (run, user, workflow): (Uuid, Uuid, Option<Uuid>),
    tool: &str,
    args: &Map<String, Value>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let Some(workflow) = workflow.filter(|_| {
        matches!(
            tool,
            "notes_append" | "notes_upsert" | "notes_replace_section"
        )
    }) else {
        return Ok(Vec::new());
    };
    let older: Vec<(Uuid, Value)> = sqlx::query_as(&format!(
        "SELECT a.id, a.arguments FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE a.status = 'proposed' AND a.user_id = $1 AND a.tool = $2 \
         AND r.workflow_id = $3 AND r.id <> $4 AND {PLAIN_START} \
         AND EXISTS (SELECT 1 FROM ai_runs r WHERE r.id = $4 AND {PLAIN_START}) \
         AND NOT {PARTLY_ACCEPTED}"
    ))
    .bind(user)
    .bind(tool)
    .bind(workflow)
    .bind(run)
    .fetch_all(&mut *conn)
    .await?;
    if older.is_empty() {
        return Ok(Vec::new());
    }
    let Some(note) = Note::named(conn, ws, args).await? else {
        return Ok(Vec::new());
    };
    let cx = workspace::log_context(ws, &note.title);
    let new = Sections::of(tool, args, &cx);
    let mut same = Vec::new();
    for (id, old) in older {
        let Value::Object(old) = old else { continue };
        if new.cover(&Sections::of(tool, &old, &cx))
            && Note::named(conn, ws, &old)
                .await?
                .is_some_and(|old| note.is(&old))
        {
            same.push(id);
        }
    }
    Ok(same)
}

/// The note a change names, by its id or as the daily note of a day.
struct Note {
    id: Option<Uuid>,
    day: Option<NaiveDate>,
    title: String,
}

impl Note {
    async fn named(
        conn: &mut PgConnection,
        ws: &Ws,
        args: &Map<String, Value>,
    ) -> Result<Option<Self>, sqlx::Error> {
        if let Ok(Some(day)) = workspace::daily_date(args, ws.zone) {
            return Ok(Some(Self {
                id: None,
                day: Some(day),
                title: day.format("%Y-%m-%d").to_string(),
            }));
        }
        let id = args.get("id").map(params::to_s).unwrap_or_default();
        let Ok(id) = Uuid::parse_str(id.trim()) else {
            return Ok(None);
        };
        // Another note may have a day for its title too: `daily` is whether
        // this is the one that `pages::daily_note` finds.
        let found: Option<(Option<String>, bool)> = sqlx::query_as(
            "SELECT p.title::text, COALESCE(p.id = (SELECT d.id FROM pages d \
               WHERE d.account_id = $1 AND d.archived_at IS NULL AND d.kind = 'page' \
               AND d.template = false AND d.title = p.title LIMIT 1), false) \
             FROM pages p WHERE p.account_id = $1 AND p.id = $2",
        )
        .bind(ws.account_id)
        .bind(id)
        .fetch_optional(conn)
        .await?;
        let (title, daily) = found.unwrap_or_default();
        let title = title.unwrap_or_default();
        Ok(Some(Self {
            id: Some(id),
            day: NaiveDate::parse_from_str(&title, "%Y-%m-%d")
                .ok()
                .filter(|_| daily),
            title,
        }))
    }

    fn is(&self, other: &Self) -> bool {
        match (self.id, other.id) {
            (Some(id), Some(other)) => id == other,
            _ => self.day.is_some() && self.day == other.day,
        }
    }
}

/// What a change writes under one heading, sub-headings left out.
struct Part {
    key: SectionKey,
    days: BTreeSet<NaiveDate>,
    /// It has text, not only the heading.
    text: bool,
}

/// The sections a change writes. `log::append` places each heading's own
/// text by that heading alone, whatever headings are above it, so a
/// sub-heading is a section like any other.
struct Sections {
    parts: Vec<Part>,
    /// It has text that belongs to no section.
    loose: bool,
}

impl Sections {
    fn of(tool: &str, args: &Map<String, Value>, cx: &Context) -> Self {
        let text = |key: &str| args.get(key).map(params::to_s).unwrap_or_default();
        let body = match tool {
            // The section's whole text, so its entries don't matter. Its
            // heading is found by its text and not by its meaning.
            "notes_replace_section" => {
                let heading = text("heading");
                let heading = heading.trim().trim_start_matches('#').trim();
                return Self {
                    parts: vec![Part {
                        key: SectionKey::Text(heading.to_ascii_lowercase()),
                        days: BTreeSet::new(),
                        text: true,
                    }],
                    loose: false,
                };
            }
            "notes_upsert" => log::upsert("", &text("section"), &workspace::entries(args), cx).body,
            _ => text("text"),
        };
        let lines: Vec<&str> = body.trim_matches('\n').lines().collect();
        let sections = log::sections(&lines, cx);
        let first = sections.first().map_or(lines.len(), |s| s.line);
        let written = |lines: &[&str]| lines.iter().any(|line| !line.trim().is_empty());
        let mut parts: Vec<Part> = Vec::new();
        for section in &sections {
            let own = &lines[section.line + 1..section.own_end];
            let mut days = BTreeSet::new();
            for entry in &section.entries {
                if let EntryKey::Days(named) = &entry.key {
                    days.extend(named);
                }
            }
            // A day that starts a table row, a paragraph or a bold entry.
            for line in own {
                let line = line.trim_start();
                let start = log::bullet(line)
                    .unwrap_or(line)
                    .trim_start_matches(['|', '-', '+', '*', '_', ' ']);
                days.extend(log::days(start, log::year_of(&section.key), cx).unwrap_or_default());
            }
            let text = written(own);
            match parts.iter_mut().find(|part| part.key == section.key) {
                Some(part) => {
                    part.days.extend(days);
                    part.text |= text;
                }
                None => parts.push(Part {
                    key: section.key.clone(),
                    days,
                    text,
                }),
            }
        }
        Self {
            parts,
            loose: written(&lines[..first]),
        }
    }

    /// Whether these say again what `older` says.
    fn cover(&self, older: &Self) -> bool {
        !older.loose
            && !older.parts.is_empty()
            && older.parts.iter().all(|old| {
                self.parts.iter().any(|new| {
                    new.key == old.key && (new.text || !old.text) && old.days.is_subset(&new.days)
                })
            })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_new_change_replaces_one_of_the_same_sections_and_days() {
        let cx = Context {
            today: NaiveDate::from_ymd_opt(2026, 12, 25).unwrap(),
            month_first: None,
            title: "Log",
        };
        let append = |text: &str| ("notes_append", json!({ "text": text }));
        let upsert = |section: &str, entry: &str| {
            let args = json!({ "section": section, "entries": [entry] });
            ("notes_upsert", args)
        };
        let replace = |heading: &str| {
            let args = json!({ "heading": heading, "text": "- a" });
            ("notes_replace_section", args)
        };
        let cases = [
            (append("## Plan\n- a"), append("## plan:\n- b"), true),
            (append("## Plan\n- a"), append("## Notes\n- a"), false),
            (
                append("## Plan\n- a\n\n## Notes\n- b"),
                append("## Plan\n- a"),
                false,
            ),
            (
                append("## Plan\n- a"),
                append("## Plan\n- a\n\n## Notes\n- b"),
                true,
            ),
            (
                append("# Plan\n## Morning\n- a"),
                append("# Plan\n## Evening\n- b"),
                false,
            ),
            (
                append("# Plan\n## Morning\n- a"),
                append("# Plan\n## Morning\n- b\n## Evening\n- c"),
                true,
            ),
            (
                append("## Morning\n- a"),
                append("# Plan\n## Morning\n- b"),
                true,
            ),
            (
                append("# Plan\n- a\n## Morning\n- b"),
                append("# Plan\n## Morning\n- c"),
                false,
            ),
            (append("- a"), append("- a"), false),
            (
                append("Hello\n\n## Plan\n- a"),
                append("Hello\n\n## Plan\n- a"),
                false,
            ),
            (
                append("## Log\n- 2026-12-24: ran"),
                append("## Log\n- 2026-12-25: swam"),
                false,
            ),
            (
                append("## Log\n- 2026-12-24: ran"),
                append("## Log\n- 2026-12-24: ran 5 km\n- 2026-12-25: swam"),
                true,
            ),
            (
                append("## Log\n| Day | Did |\n| --- | --- |\n| 2026-12-24 | ran |"),
                append("## Log\n| Day | Did |\n| --- | --- |\n| 2026-12-25 | swam |"),
                false,
            ),
            (
                append("## Log\n- **24 Dec**: ran"),
                append("## Log\n- **25 Dec**: swam"),
                false,
            ),
            (
                append("## Log\n- [ ] **24 Dec**: ran"),
                append("## Log\n- [ ] **25 Dec**: swam"),
                false,
            ),
            (
                append("## Log\n  - [x] **24 Dec**: ran"),
                append("## Log\n  - [x] **25 Dec**: swam"),
                false,
            ),
            (
                append("## Log\n1. **24 Dec**: ran"),
                append("## Log\n1. **25 Dec**: swam"),
                false,
            ),
            (
                append("## Log\n- [ ] **24 Dec**: ran"),
                append("## Log\n1. **24 Dec**: ran 5 km"),
                true,
            ),
            (upsert("Plan", "a"), upsert("## Plan", "b"), true),
            (
                upsert("December", "2026-12-24: ran"),
                upsert("December 2026", "2026-12-25: swam"),
                false,
            ),
            (replace("Plan"), replace("Plan"), true),
            (replace("Plan"), replace("## plan"), true),
            (replace("Plan"), replace("Notes"), false),
            (replace("December"), replace("December 2026"), false),
        ];
        for ((tool, old), (_, new), replaces) in cases {
            let read = |args: &Value| Sections::of(tool, args.as_object().unwrap(), &cx);
            assert_eq!(read(&new).cover(&read(&old)), replaces, "{old} then {new}");
        }
    }
}
