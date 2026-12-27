//! G17, the merge finder, and G20, homes and tags: rule passes that read
//! the whole workspace, so their reads are capped and each pair or note is
//! proposed once.
use std::collections::{HashMap, HashSet};

use aquamarine_core::note_agents::{self, Homes, Neighbour, TagUse};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::json;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::super::merges::{NOTES_MERGE, TAGS_MERGE, TASKS_MERGE, depth_problem, task_differences};
use super::{MINE, Proposal, Run};
use aquamarine_core::markdown::note_link;

use crate::ApiError;
use crate::routes::identity::TAGGING_SHOWN;

/// The most notes or tasks a pass compares.
const READ: i64 = 2000;
/// The most merges one run proposes.
pub(super) const MERGES_A_RUN: usize = 20;
/// The most homes one run proposes.
const HOMES_A_RUN: usize = 20;
/// Share of one note's five-word runs another must have to hold it.
const INSIDE: f64 = 0.8;
/// A note needs this many words before it can be inside another.
const INSIDE_WORDS: usize = 20;
/// Days a note waits for a home before one is suggested.
const HOMELESS_DAYS: i64 = 7;
/// Hours another member's edit keeps a record out of a pass.
const OTHERS_HOURS: i64 = 24;

/// Records of `record_type` that another member's session changed in the
/// last day: a pass leaves them to that member.
async fn others_wrote(
    conn: &mut PgConnection,
    account: Uuid,
    member: Uuid,
    record_type: &str,
    now: NaiveDateTime,
) -> Result<HashSet<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT DISTINCT c.record_id FROM changes c WHERE c.account_id = $1 AND c.record_type = $2 \
         AND c.created_at > $3 AND c.writer_identity_id IS NOT NULL \
         AND c.origin IS DISTINCT FROM 'agent' \
         AND c.writer_identity_id IS DISTINCT FROM (SELECT identity_id FROM users WHERE id = $4)",
    )
    .bind(account)
    .bind(record_type)
    .bind(now - TimeDelta::hours(OTHERS_HOURS))
    .bind(member)
    .fetch_all(conn)
    .await
    .map(|ids| ids.into_iter().collect())
}

/// Pairs (either order) this agent proposed to merge before, whatever
/// became of them.
async fn proposed_pairs(
    conn: &mut PgConnection,
    account: Uuid,
    run: &Run,
    tool: &str,
    keys: (&str, &str),
) -> Result<HashSet<(String, String)>, sqlx::Error> {
    let rows: Vec<(Option<String>, Option<String>)> = sqlx::query_as(&format!(
        "SELECT a.arguments->>'{}', a.arguments->>'{}' FROM ai_actions a WHERE {MINE}",
        keys.0, keys.1
    ))
    .bind(account)
    .bind(run.workflow)
    .bind(run.agent)
    .bind(tool)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|(a, b)| Some(pair(a?, b?)))
        .collect())
}

fn pair(a: String, b: String) -> (String, String) {
    if a <= b { (a, b) } else { (b, a) }
}

struct Candidate {
    id: Uuid,
    title: String,
    body: String,
    link_titles: Vec<String>,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
    published: bool,
}

/// G17: notes, then tasks, that are one written twice.
pub(super) async fn find_merges(
    conn: &mut PgConnection,
    by: (Uuid, Uuid),
    run: &Run,
    now: NaiveDateTime,
    zone: Tz,
) -> Result<Vec<Proposal>, ApiError> {
    let (member, account) = by;
    let since = run.previous;
    let rows = sqlx::query(&format!(
        "SELECT id, title, COALESCE(body, '') AS body, COALESCE(link_titles, '{{}}') AS link_titles, \
         created_at, updated_at, EXISTS (SELECT 1 FROM publications p WHERE p.page_id = pages.id \
           AND p.taken_down_at IS NULL AND (p.expires_at IS NULL OR p.expires_at > $2)) AS published \
         FROM pages WHERE {} AND note_date IS NULL AND btrim(title) <> '' \
         ORDER BY updated_at DESC LIMIT {READ}",
        super::PLAIN_NOTES
    ))
    .bind(account)
    .bind(now)
    .fetch_all(&mut *conn)
    .await?;
    let mut notes = Vec::with_capacity(rows.len());
    for row in &rows {
        notes.push(Candidate {
            id: row.try_get("id")?,
            title: row.try_get("title")?,
            body: row.try_get("body")?,
            link_titles: row.try_get("link_titles")?,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
            published: row.try_get("published")?,
        });
    }
    let busy = others_wrote(conn, account, member, "Page", now).await?;
    let asked = proposed_pairs(conn, account, run, NOTES_MERGE, ("id", "from")).await?;
    let mut out = Vec::new();
    for (into, from) in note_pairs(&notes, since) {
        if out.len() >= MERGES_A_RUN {
            return Ok(out);
        }
        let (into, from) = (&notes[into], &notes[from]);
        if busy.contains(&into.id)
            || busy.contains(&from.id)
            || from.published
            || asked.contains(&pair(into.id.to_string(), from.id.to_string()))
        {
            continue;
        }
        let moved =
            note_agents::merge_body(&into.body, &from.body, &[&into.title, &from.title]).moved;
        let from_key = from.title.trim().to_lowercase();
        let links: usize = notes
            .iter()
            .filter(|n| {
                n.id != from.id
                    && n.link_titles
                        .iter()
                        .any(|t| t.trim().to_lowercase() == from_key)
            })
            .filter_map(|n| note_agents::relink(&n.body, &from.title, &into.title, &[]))
            .map(|(_, n)| n)
            .sum();
        out.push(Proposal {
            tool: NOTES_MERGE,
            summary: format!(
                "Merge “{}” into “{}”: {}",
                from.title.trim(),
                into.title.trim(),
                what_moves(moved, links)
            ),
            args: json!({ "id": into.id.to_string(), "from": from.id.to_string() }),
            may_save: true,
            margin_only: false,
        });
    }
    let left = MERGES_A_RUN - out.len();
    for (into, from) in task_merges(conn, by, run, now, left).await? {
        let ids = (into.0.to_string(), from.0.to_string());
        let (gone, kept) = task_differences(conn, account, zone, &ids.1, &ids.0).await?;
        out.push(Proposal {
            tool: TASKS_MERGE,
            summary: format!(
                "Merge task “{}”{gone} into “{}”{kept}",
                from.1.trim(),
                into.1.trim()
            ),
            args: json!({ "id": ids.0, "from": ids.1 }),
            may_save: true,
            margin_only: false,
        });
    }
    Ok(out)
}

fn what_moves(lines: usize, links: usize) -> String {
    let lines = match lines {
        0 => "nothing new to move".to_string(),
        1 => "1 line moves".to_string(),
        n => format!("{n} lines move"),
    };
    match links {
        0 => lines,
        1 => format!("{lines}, 1 link changes"),
        n => format!("{lines}, {n} links change"),
    }
}

/// Pairs of notes to merge, as (survivor, merged) indexes into `notes`:
/// each pair has a note changed since `since` (all notes when `None`),
/// and the two have the same title or one is mostly inside the other.
/// The note that holds the other survives; otherwise the older one.
fn note_pairs(notes: &[Candidate], since: Option<NaiveDateTime>) -> Vec<(usize, usize)> {
    let runs: Vec<Vec<String>> = notes
        .iter()
        .map(|n| note_agents::shingles(&n.body))
        .collect();
    let mut holders: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, set) in runs.iter().enumerate() {
        let mut seen = HashSet::new();
        for run in set {
            if seen.insert(run.as_str()) {
                holders.entry(run.as_str()).or_default().push(i);
            }
        }
    }
    // For each note, the notes that hold most of it: (holder, share).
    let held_by: Vec<Vec<usize>> = runs
        .iter()
        .enumerate()
        .map(|(i, set)| {
            // A text of n words has n - 4 runs.
            if set.len() + 4 < INSIDE_WORDS {
                return Vec::new();
            }
            let mut shared: HashMap<usize, usize> = HashMap::new();
            for run in set {
                for &j in holders.get(run.as_str()).into_iter().flatten() {
                    if j != i {
                        *shared.entry(j).or_default() += 1;
                    }
                }
            }
            shared
                .into_iter()
                .filter(|(_, n)| *n as f64 / set.len() as f64 >= INSIDE)
                .map(|(j, _)| j)
                .collect()
        })
        .collect();
    let words: Vec<usize> = notes
        .iter()
        .map(|n| note_agents::title_key(&n.title).split(' ').count())
        .collect();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (i, note) in notes.iter().enumerate() {
        if since.is_some_and(|since| note.updated_at <= since) {
            continue;
        }
        for (j, other) in notes.iter().enumerate() {
            if i == j {
                continue;
            }
            let i_in_j = held_by[i].contains(&j);
            let j_in_i = held_by[j].contains(&i);
            let same = words[i] == words[j] && note_agents::same_title(&note.title, &other.title);
            if !(i_in_j || j_in_i || same) {
                continue;
            }
            if !seen.insert((i.min(j), i.max(j))) {
                continue;
            }
            // The holder stays; when neither or both hold the other, the
            // older note does.
            let i_stays = if i_in_j == j_in_i {
                (note.created_at, note.id) <= (other.created_at, other.id)
            } else {
                j_in_i
            };
            let (keep, merged) = if i_stays { (i, j) } else { (j, i) };
            out.push((keep, merged));
        }
    }
    out
}

/// An open task's id, title, parent, and when it was made and changed.
type OpenTask = (Uuid, String, Option<Uuid>, NaiveDateTime, NaiveDateTime);

/// G17 for tasks: open, non-repeating tasks with the same title, as the one
/// that stays and the one merged into it.
async fn task_merges(
    conn: &mut PgConnection,
    by: (Uuid, Uuid),
    run: &Run,
    now: NaiveDateTime,
    left: usize,
) -> Result<Vec<(OpenTask, OpenTask)>, ApiError> {
    let (member, account) = by;
    if left == 0 {
        return Ok(Vec::new());
    }
    let rows: Vec<OpenTask> = sqlx::query_as(&format!(
        "SELECT id, title, parent_id, created_at, updated_at FROM tasks WHERE account_id = $1 \
         AND status NOT IN ('done', 'wont_do') AND COALESCE(recurrence, '') = '' \
         AND btrim(title) <> '' \
         ORDER BY updated_at DESC LIMIT {READ}"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let busy = others_wrote(conn, account, member, "Task", now).await?;
    let asked = proposed_pairs(conn, account, run, TASKS_MERGE, ("id", "from")).await?;
    let words: Vec<usize> = rows
        .iter()
        .map(|t| note_agents::title_key(&t.1).split(' ').count())
        .collect();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (i, a) in rows.iter().enumerate() {
        if run.previous.is_some_and(|since| a.4 <= since) {
            continue;
        }
        for (j, b) in rows.iter().enumerate() {
            if i == j || words[i] != words[j] || a.2 == Some(b.0) || b.2 == Some(a.0) {
                continue;
            }
            if !note_agents::same_title(&a.1, &b.1) || !seen.insert((i.min(j), i.max(j))) {
                continue;
            }
            let (into, from) = if (a.3, a.0) <= (b.3, b.0) {
                (a, b)
            } else {
                (b, a)
            };
            if busy.contains(&into.0)
                || busy.contains(&from.0)
                || depth_problem(conn, account, into.0, from.0)
                    .await?
                    .is_some()
                || asked.contains(&pair(into.0.to_string(), from.0.to_string()))
            {
                continue;
            }
            out.push((into.clone(), from.clone()));
            if out.len() >= left {
                return Ok(out);
            }
        }
    }
    Ok(out)
}

/// G20: a folder and links for notes with no home after a week, and a
/// merge for each near-duplicate tag.
pub(super) async fn find_homes(
    conn: &mut PgConnection,
    by: (Uuid, Uuid),
    run: &Run,
    now: NaiveDateTime,
    markdown: bool,
) -> Result<Vec<Proposal>, ApiError> {
    let (member, account) = by;
    // Homeless: at the top level, a week old, with no links either way and
    // no tags.
    let rows = sqlx::query(&format!(
        "WITH plain AS (SELECT * FROM pages WHERE {} AND note_date IS NULL AND btrim(title) <> '' \
           ORDER BY updated_at DESC LIMIT {READ}) \
         SELECT p.id, p.title, COALESCE(p.body, '') AS body, p.parent_id, \
         p.parent_id IS NULL AND p.created_at < $2 AND COALESCE(p.link_titles, '{{}}') = '{{}}' \
           AND NOT EXISTS (SELECT 1 FROM taggings g WHERE g.taggable_type = 'Page' AND g.taggable_id = p.id) \
           AND NOT EXISTS (SELECT 1 FROM pages o WHERE o.account_id = p.account_id AND o.id <> p.id \
             AND o.archived_at IS NULL \
             AND EXISTS (SELECT 1 FROM unnest(o.link_titles) t WHERE lower(btrim(t)) = lower(btrim(p.title)))) \
           AS homeless \
         FROM plain p ORDER BY p.updated_at DESC",
        super::PLAIN_NOTES
    ))
    .bind(account)
    .bind(now - TimeDelta::days(HOMELESS_DAYS))
    .fetch_all(&mut *conn)
    .await?;
    let paths = super::folder_paths(conn, account).await?;
    let mut parents: HashMap<String, Option<Uuid>> = HashMap::new();
    let mut neighbours = Vec::with_capacity(rows.len());
    let mut homeless = Vec::new();
    for row in &rows {
        let id: Uuid = row.try_get("id")?;
        let parent: Option<Uuid> = row.try_get("parent_id")?;
        parents.insert(id.to_string(), parent);
        neighbours.push(Neighbour {
            id: id.to_string(),
            title: row.try_get("title")?,
            body: row.try_get("body")?,
            folder: parent
                .filter(|p| paths.contains_key(p))
                .map(|p| p.to_string()),
        });
        if row.try_get::<bool, _>("homeless")? {
            homeless.push(neighbours.len() - 1);
        }
    }
    let busy = others_wrote(conn, account, member, "Page", now).await?;
    let asked: HashSet<String> = sqlx::query_scalar::<_, String>(&format!(
        "SELECT a.arguments->>'id' FROM ai_actions a WHERE {MINE} AND a.arguments ? 'id'"
    ))
    .bind(account)
    .bind(run.workflow)
    .bind(run.agent)
    .bind("notes_move")
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .chain(
        sqlx::query_scalar::<_, String>(&format!(
            "SELECT a.arguments->>'id' FROM ai_actions a WHERE {MINE} AND a.arguments ? 'id'"
        ))
        .bind(account)
        .bind(run.workflow)
        .bind(run.agent)
        .bind("notes_append")
        .fetch_all(&mut *conn)
        .await?,
    )
    .collect();
    let titles: HashMap<&str, &str> = neighbours
        .iter()
        .map(|n| (n.id.as_str(), n.title.as_str()))
        .collect();
    let mut out = Vec::new();
    let mut homes = 0;
    let index = Homes::new(&neighbours);
    for &i in &homeless {
        if homes >= HOMES_A_RUN {
            break;
        }
        let note = &neighbours[i];
        let id = Uuid::parse_str(&note.id).unwrap_or_default();
        if busy.contains(&id) || asked.contains(&note.id) {
            continue;
        }
        let home = index.suggest(&note.id, &note.title, &note.body);
        if home.folder.is_none() && home.related.is_empty() {
            continue;
        }
        homes += 1;
        if let Some(folder) = &home.folder {
            let name = Uuid::parse_str(folder)
                .ok()
                .and_then(|f| paths.get(&f))
                .and_then(|path| path.last())
                .map_or("", String::as_str);
            out.push(Proposal {
                tool: "notes_move",
                summary: format!("Move “{}” into {}", note.title.trim(), name.trim()),
                args: json!({ "id": note.id, "parent_id": folder }),
                may_save: true,
                margin_only: false,
            });
        }
        if !home.related.is_empty() {
            let links: Vec<String> = home
                .related
                .iter()
                .filter_map(|r| {
                    let title = titles.get(r.as_str())?.trim();
                    if !markdown {
                        return Some(format!("[[{title}]]"));
                    }
                    let path = parents
                        .get(r)
                        .copied()
                        .flatten()
                        .and_then(|p| paths.get(&p))
                        .cloned()
                        .unwrap_or_default();
                    let path: Vec<&str> = path.iter().map(String::as_str).collect();
                    Some(note_link(title, &path, title))
                })
                .collect();
            out.push(Proposal {
                tool: "notes_append",
                summary: format!(
                    "Link “{}” to {}",
                    note.title.trim(),
                    home.related
                        .iter()
                        .filter_map(|r| titles.get(r.as_str()))
                        .map(|t| format!("“{}”", t.trim()))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
                args: json!({ "id": note.id, "text": format!("Related: {}", links.join(", ")) }),
                may_save: true,
                margin_only: false,
            });
        }
    }
    out.extend(tag_merges(conn, by, run, now).await?);
    Ok(out)
}

/// G20's near-duplicate tags.
async fn tag_merges(
    conn: &mut PgConnection,
    by: (Uuid, Uuid),
    run: &Run,
    now: NaiveDateTime,
) -> Result<Vec<Proposal>, ApiError> {
    let (member, account) = by;
    let rows: Vec<(Uuid, String, i64)> = sqlx::query_as(&format!(
        "SELECT t.id, t.name, count(g.id) FROM tags t LEFT JOIN taggings g ON g.tag_id = t.id \
         AND {TAGGING_SHOWN} WHERE t.account_id = $1 GROUP BY t.id ORDER BY t.created_at, t.id"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let uses: Vec<TagUse> = rows
        .iter()
        .map(|(_, name, uses)| TagUse {
            name: name.clone(),
            uses: *uses,
        })
        .collect();
    let ids: HashMap<&str, Uuid> = rows.iter().map(|(id, n, _)| (n.as_str(), *id)).collect();
    let counts: HashMap<&str, i64> = rows.iter().map(|(_, n, u)| (n.as_str(), *u)).collect();
    let asked = proposed_pairs(conn, account, run, TAGS_MERGE, ("from", "into")).await?;
    let pages = others_wrote(conn, account, member, "Page", now).await?;
    let tasks = others_wrote(conn, account, member, "Task", now).await?;
    let mut out = Vec::new();
    for merge in note_agents::tag_merges(&uses) {
        if out.len() >= MERGES_A_RUN {
            break;
        }
        if asked.contains(&pair(merge.from.clone(), merge.into.clone())) {
            continue;
        }
        let Some(from) = ids.get(merge.from.as_str()) else {
            continue;
        };
        let tagged: Vec<(String, Uuid)> =
            sqlx::query_as("SELECT taggable_type, taggable_id FROM taggings WHERE tag_id = $1")
                .bind(from)
                .fetch_all(&mut *conn)
                .await?;
        let held = tagged.iter().any(|(kind, id)| {
            (kind == "Page" && pages.contains(id)) || (kind == "Task" && tasks.contains(id))
        });
        if held {
            continue;
        }
        let n = counts.get(merge.from.as_str()).copied().unwrap_or(0);
        out.push(Proposal {
            tool: TAGS_MERGE,
            summary: format!(
                "Merge tag “#{}” into “#{}”: {} {}",
                merge.from,
                merge.into,
                n,
                if n == 1 { "record" } else { "records" }
            ),
            args: json!({ "from": merge.from, "into": merge.into }),
            may_save: true,
            margin_only: false,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(id: u128, title: &str, body: &str, age_days: i64) -> Candidate {
        let at = chrono::NaiveDate::from_ymd_opt(2026, 12, 1)
            .unwrap()
            .and_hms_opt(9, 0, 0)
            .unwrap()
            - TimeDelta::days(age_days);
        Candidate {
            id: Uuid::from_u128(id),
            title: title.into(),
            body: body.into(),
            link_titles: Vec::new(),
            created_at: at,
            updated_at: at,
            published: false,
        }
    }

    #[test]
    fn the_holder_survives_and_otherwise_the_older_note() {
        let long = "Book the town hall for the spring hackathon in March and ask the council about \
                    parking for the visitors who drive in from out of town on the day";
        let notes = [
            note(1, "Venue options", "Town hall or library", 3),
            note(2, "venue Options.", "Scout hall", 10),
            note(
                3,
                "Hackathon plan",
                &format!(
                    "{long}\n\nAlso order pizza for forty people, and drinks and snacks from \
                     the corner shop before six on the night."
                ),
                1,
            ),
            note(4, "Hall booking", long, 20),
            note(5, "Groceries", "Milk and eggs", 1),
        ];
        let mut pairs = note_pairs(&notes, None);
        pairs.sort();
        // Same title: the older note (2) stays. Text inside: the note that
        // holds it (3) stays, though it is newer.
        assert_eq!(pairs, [(1, 0), (2, 3)]);
        // Only notes changed since the last run start a pair.
        let since = notes[0].updated_at + TimeDelta::hours(1);
        assert_eq!(note_pairs(&notes, Some(since)), [(2, 3)]);
    }

    #[test]
    fn the_summary_says_what_moves() {
        assert_eq!(what_moves(0, 0), "nothing new to move");
        assert_eq!(what_moves(1, 1), "1 line moves, 1 link changes");
        assert_eq!(what_moves(4, 2), "4 lines move, 2 links change");
    }
}
