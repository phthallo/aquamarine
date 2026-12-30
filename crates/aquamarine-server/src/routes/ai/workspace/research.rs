//! The research agents' tools: the Question queue's questions and draft
//! answers (G28), the Page watchers' checks (G30) and the weekly reading
//! digest (G32). Each one reads or writes plain notes only: where notes are
//! end-to-end encrypted the server cannot, so they wait for a device.
use std::collections::{BTreeSet, HashSet};

use aquamarine_core::note_search::telling;
use aquamarine_core::untrusted;
use chrono::{Datelike, Days, NaiveDateTime};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::changes_since::{self, From};
use super::super::toolbox::Toolbox;
use super::{
    SEALED_CHANGE, Writes, cast, note_for_update, opened_page, refused, save_page, section, text,
};
use crate::key_ring::Keys;
use crate::params;
use crate::routes::identity::PROJECT_SHOWN;
use crate::routes::tasks::Ws;
use crate::routes::{sealed, web_read};
use crate::{ApiError, time};

/// The most questions one night answers.
pub(super) const MAX_QUESTIONS: usize = 10;
/// How far back the Question queue looks for new question lines.
const QUESTION_DAYS: u64 = 7;
const QUESTION_NOTES: i64 = 200;
/// The place of a workflow's `notes_questions` among those of `changes_since`.
const QUESTIONS: &str = "question";
/// Watched pages one check reads, so that a run stays short.
const WATCHES_PER_CHECK: i64 = 3;
/// Lines of a page's change written to its note, each way.
const DIFF_LINES: usize = 20;
const DIFF_LINE_CHARS: usize = 300;
const SOURCES: usize = 5;
/// The top-level folders the agents write to.
pub(crate) const WATCHING: &str = "Watching";
const DIGESTS: &str = "Reading digests";
/// The days a digest covers.
const DIGEST_DAYS: u64 = 7;

pub(crate) const SEALED_WAIT: &str = "Waiting: notes are end-to-end encrypted, so the server \
    can't read or write them. This waits for one of your devices.";
const QUESTION_GONE: &str = "The question is no longer in the note.";

/// The tool names here whose writes only the server can make: in a fixed
/// step they wait, and propose nothing, while notes are encrypted.
pub(crate) const SERVER_NOTE_WRITES: &[&str] = &["notes_check_watches", "notes_reading_digest"];

/// A question line's key: the first 16 hex digits of the SHA-256 of its
/// text, trimmed.
pub(crate) fn question_hash(question: &str) -> String {
    let digest = Sha256::digest(question.trim().as_bytes());
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// The text of a line that asks: `? text` or `look up text`, after any list
/// or checkbox marker. `None` for any other line.
fn asked(line: &str) -> Option<&str> {
    let mut rest = line.trim();
    for marker in ["- [ ] ", "* [ ] ", "- ", "* ", "+ "] {
        if let Some(after) = rest.strip_prefix(marker) {
            rest = after.trim_start();
            break;
        }
    }
    if let Some(after) = rest.strip_prefix('?') {
        let after = after.trim();
        return (!after.is_empty()).then_some(rest);
    }
    let lower = rest.to_lowercase();
    (lower.starts_with("look up ") && rest.len() > "look up ".len()).then_some(rest)
}

/// The questions of a note's body in order, outside code blocks, leaving out
/// those a draft answer already follows.
pub(crate) fn questions_in(body: &str) -> Vec<String> {
    let lines: Vec<&str> = body.lines().collect();
    let mut fenced = false;
    let mut found = Vec::new();
    for (at, line) in lines.iter().enumerate() {
        if line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        let Some(question) = asked(line) else {
            continue;
        };
        let answered = lines[at + 1..]
            .iter()
            .find(|l| !l.trim().is_empty())
            .is_some_and(|next| next.trim_start().starts_with("> [!draft"));
        if !answered {
            found.push(question.to_string());
        }
    }
    found
}

/// `notes_questions`: up to [`MAX_QUESTIONS`] unanswered question lines of
/// the notes changed in the last week, leaving out any answered, discarded
/// or with an answer waiting for review.
pub(super) async fn notes_questions(conn: &mut PgConnection, ws: &Ws) -> Result<Value, ApiError> {
    Ok(questions(conn, ws, None).await?.0)
}

/// `notes_questions` for the run `run` of a workflow. Those that its last good
/// run was given come again only when their note changed since, or something
/// else did that has a telling word of theirs and so could answer them.
pub(in crate::routes::ai) async fn new_questions(
    conn: &mut PgConnection,
    ws: &Ws,
    run: Uuid,
    tools: &Toolbox,
) -> Result<Value, ApiError> {
    let since = match changes_since::from(conn, run, QUESTIONS).await? {
        From::Change(id) => changes_since::words(conn, ws, tools, id)
            .await?
            .map(|words| (id, words)),
        From::First | From::TooOld => None,
    };
    let (answer, all) = questions(conn, ws, since).await?;
    if all {
        changes_since::reached(conn, run, QUESTIONS, None).await?;
    }
    Ok(answer)
}

/// Whether a text with the `words` could answer `question`.
fn could_answer(words: &BTreeSet<String>, question: &str) -> bool {
    let asked = match question.strip_prefix('?') {
        Some(asked) => asked,
        // Past "look up".
        None => question.get("look up ".len()..).unwrap_or(question),
    };
    let asked = telling(asked);
    asked.is_empty() || !asked.is_disjoint(words)
}

/// The questions, and whether they are all there are, in the notes changed in
/// the last week. `since`: a change and the words of what changed after it,
/// which leave out those that nothing new could answer.
async fn questions(
    conn: &mut PgConnection,
    ws: &Ws,
    since: Option<(i64, BTreeSet<String>)>,
) -> Result<(Value, bool), ApiError> {
    let account = ws.account_id;
    if sealed::current_version(conn, account, "pages")
        .await?
        .is_some()
    {
        return Ok((json!({ "questions": [], "waiting": SEALED_WAIT }), true));
    }
    let notes: Vec<(Uuid, String, String, bool)> = sqlx::query_as(
        "SELECT id, title, body, $3::bigint IS NULL OR id IN (SELECT record_id FROM changes \
           WHERE account_id = $1 AND record_type = 'Page' AND id > $3) AS changed \
         FROM pages WHERE account_id = $1 AND kind = 'page' \
         AND NOT template AND archived_at IS NULL AND ciphertext IS NULL AND updated_at >= $2 \
         AND (body LIKE '%?%' OR body ILIKE '%look up%') \
         ORDER BY changed DESC, updated_at DESC LIMIT $4",
    )
    .bind(account)
    .bind(time::now() - Days::new(QUESTION_DAYS))
    .bind(since.as_ref().map(|(id, _)| id))
    .bind(QUESTION_NOTES)
    .fetch_all(&mut *conn)
    .await?;
    let done: HashSet<(Uuid, String)> = sqlx::query_as::<_, (Uuid, String)>(
        "SELECT page_id, hash FROM agent_questions WHERE account_id = $1 \
         UNION SELECT (arguments->>'page_id')::uuid, arguments->>'hash' FROM ai_actions \
         WHERE account_id = $1 AND tool = 'notes_draft_answer' AND status = 'proposed' \
         AND arguments->>'page_id' ~ '^[0-9a-f-]{36}$'",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let mut questions = Vec::new();
    let mut all = (notes.len() as i64) < QUESTION_NOTES;
    'notes: for (id, title, body, changed) in notes {
        for question in questions_in(&body) {
            let news = since.as_ref().filter(|_| !changed);
            if news.is_some_and(|(_, words)| !could_answer(words, &question)) {
                continue;
            }
            let hash = question_hash(&question);
            if done.contains(&(id, hash.clone())) {
                continue;
            }
            questions.push(json!({
                "page_id": id.to_string(),
                "title": title,
                "question": question,
                "hash": hash,
            }));
            if questions.len() == MAX_QUESTIONS {
                all = false;
                break 'notes;
            }
        }
    }
    Ok((json!({ "questions": questions }), all))
}

/// Markdown that shows `text` as written: nothing in it links, tags,
/// embeds or formats.
fn inert(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(
            c,
            '\\' | '[' | ']' | '#' | '<' | '>' | '*' | '_' | '`' | '|' | '!' | '~' | '='
        ) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// The draft callout of an answer under the question with `hash`: the
/// answer's first line as its title, the rest inside, then its sources.
pub(crate) fn draft_callout(hash: &str, answer: &str, sources: &[String]) -> String {
    let mut lines = answer
        .lines()
        .map(|l| inert(&untrusted::clean(l)))
        .filter(|l| !l.trim().is_empty());
    let title = lines.next().unwrap_or_default();
    let mut out = format!("> [!draft|q-{hash}] {title}");
    for line in lines {
        out.push_str("\n> ");
        out.push_str(&line);
    }
    let sources: Vec<String> = sources
        .iter()
        .map(|s| s.trim())
        .filter(|s| s.starts_with("https://") && !s.contains(char::is_whitespace))
        .take(SOURCES)
        .map(|s| format!("<{}>", s.replace('>', "%3E")))
        .collect();
    if !sources.is_empty() {
        out.push_str("\n>\n> Sources: ");
        out.push_str(&sources.join(", "));
    }
    out
}

/// `body` with `callout` after the first line asking the question with
/// `hash`, or `None` when no line asks it.
pub(crate) fn with_draft(body: &str, hash: &str, callout: &str) -> Option<String> {
    let lines: Vec<&str> = body.split('\n').collect();
    let at = lines
        .iter()
        .position(|line| asked(line).is_some_and(|q| question_hash(q) == hash))?;
    let mut out: Vec<String> = lines[..=at].iter().map(|l| l.to_string()).collect();
    out.push(String::new());
    out.push(callout.to_string());
    if lines
        .get(at + 1)
        .is_some_and(|next| !next.trim().is_empty())
    {
        out.push(String::new());
    }
    out.extend(lines[at + 1..].iter().map(|l| l.to_string()));
    Some(out.join("\n"))
}

/// `notes_draft_answer`: the answer as a draft callout under its question,
/// which is then never asked again.
pub(super) async fn notes_draft_answer(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
    args: &Map<String, Value>,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    let page = note_for_update(conn, account, &text(args, "page_id")).await?;
    let current = opened_page(conn, ws, keys, page).await?;
    let Some(body) = current.get("body").and_then(Value::as_str) else {
        return Err(refused(SEALED_CHANGE));
    };
    let hash = text(args, "hash");
    let sources: Vec<String> = args
        .get("sources")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(params::to_s)
        .collect();
    let answer = text(args, "answer");
    if answer.trim().is_empty() {
        return Err(refused("Give the answer."));
    }
    let edited = with_draft(body, &hash, &draft_callout(&hash, &answer, &sources))
        .ok_or_else(|| refused(QUESTION_GONE))?;
    let mut attrs = Map::new();
    attrs.insert("body".into(), json!(edited));
    save_page(
        conn,
        account,
        &mut writes.changes,
        keys,
        Some(&page.to_string()),
        &cast(attrs),
    )
    .await?;
    mark_question(conn, account, page, &hash, "drafted").await?;
    Ok(json!({ "page_id": page.to_string(), "hash": hash }))
}

/// Keeps what became of the question `hash` of note `page`.
pub(crate) async fn mark_question(
    conn: &mut PgConnection,
    account: Uuid,
    page: Uuid,
    hash: &str,
    status: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO agent_questions (account_id, page_id, hash, status, updated_at) \
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (account_id, page_id, hash) \
         DO UPDATE SET status = EXCLUDED.status, updated_at = EXCLUDED.updated_at",
    )
    .bind(account)
    .bind(page)
    .bind(hash)
    .bind(status)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// The lines `new` has that `old` has not, and those `old` had that `new`
/// has not, in order, at most [`DIFF_LINES`] each.
pub(crate) fn changed_lines(old: &str, new: &str) -> (Vec<String>, Vec<String>) {
    let set = |text: &str| -> HashSet<String> {
        text.lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect()
    };
    let (before, after) = (set(old), set(new));
    let only = |text: &str, other: &HashSet<String>| -> Vec<String> {
        let mut seen = HashSet::new();
        text.lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !other.contains(*l) && seen.insert(*l))
            .take(DIFF_LINES)
            .map(|l| l.chars().take(DIFF_LINE_CHARS).collect())
            .collect()
    };
    (only(new, &before), only(old, &after))
}

/// The section a watched page's change adds to its note.
pub(crate) fn change_section(
    at: &str,
    title: &str,
    url: &str,
    added: &[String],
    removed: &[String],
) -> String {
    let label = if title.trim().is_empty() {
        url
    } else {
        title.trim()
    };
    let mut out = format!(
        "## {at}\n\n[{}](<{}>)\n",
        inert(label),
        url.replace('>', "%3E")
    );
    for (heading, lines) in [("Added", added), ("Removed", removed)] {
        if lines.is_empty() {
            continue;
        }
        out.push_str(&format!("\n{heading}:\n"));
        for line in lines {
            out.push_str(&format!("- {}\n", inert(line)));
        }
    }
    out
}

/// The watched pages of the member due a read, at most
/// [`WATCHES_PER_CHECK`], the longest unread first.
#[derive(sqlx::FromRow)]
struct Due {
    id: Uuid,
    url: String,
    site: String,
    page_id: Option<Uuid>,
    last_hash: Option<String>,
    last_text: Option<String>,
}

/// `notes_check_watches`: reads the member's watched pages that are due and
/// adds what changed to each one's note in "Watching". A page's first read
/// only notes its text; a failed read adds to its `failures`.
pub(super) async fn notes_check_watches(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    let user = writes.user.ok_or_else(ApiError::not_found)?;
    if sealed::current_version(conn, account, "pages")
        .await?
        .is_some()
    {
        return Err(refused(SEALED_WAIT));
    }
    let now = time::now();
    let due: Vec<Due> = sqlx::query_as(
        "SELECT id, url, site, page_id, last_hash, last_text FROM web_watches \
         WHERE account_id = $1 AND user_id = $2 AND (checked_at IS NULL \
         OR checked_at <= $3 - make_interval(hours => every_hours)) \
         ORDER BY checked_at NULLS FIRST, created_at LIMIT $4 FOR UPDATE SKIP LOCKED",
    )
    .bind(account)
    .bind(user)
    .bind(now)
    .bind(WATCHES_PER_CHECK)
    .fetch_all(&mut *conn)
    .await?;
    // Every page is read before the first note is locked, so nobody's save
    // waits for a website.
    let mut reads = Vec::new();
    for watch in due {
        let url = watch.url.clone();
        let read = tokio::task::spawn_blocking(move || web_read::watched_text(&url))
            .await
            .map_err(|_| ApiError::internal())?;
        reads.push((watch, read));
    }
    if writes.by_run
        && let Some(run) = writes.run
        && !crate::routes::ai::agent::hold_running(conn, run).await?
    {
        return Err(ApiError::internal());
    }
    let notes: Vec<Uuid> = reads
        .iter()
        .filter_map(|(watch, _)| watch.page_id)
        .collect();
    sqlx::query(
        "SELECT 1 FROM pages WHERE account_id = $1 AND id = ANY($2) ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .bind(&notes)
    .execute(&mut *conn)
    .await?;
    let mut changed = Vec::new();
    let mut failed = Vec::new();
    for (watch, read) in reads {
        let Ok((title, text)) = read else {
            sqlx::query(
                "UPDATE web_watches SET failures = failures + 1, checked_at = $2 WHERE id = $1",
            )
            .bind(watch.id)
            .bind(now)
            .execute(&mut *conn)
            .await?;
            failed.push(watch.site);
            continue;
        };
        let hash = question_hash(&text);
        let mut page_id = watch.page_id;
        if let (Some(old), Some(old_hash)) = (&watch.last_text, &watch.last_hash)
            && *old_hash != hash
        {
            let (added, removed) = changed_lines(old, &text);
            if !added.is_empty() || !removed.is_empty() {
                let at = chrono::TimeZone::from_utc_datetime(&ws.zone, &now)
                    .format("%Y-%m-%d %H:%M")
                    .to_string();
                let section = change_section(&at, &title, &watch.url, &added, &removed);
                let page = watch_note(conn, ws, keys, writes, watch.page_id, &watch.site).await?;
                append_section(conn, ws, keys, writes, page, &section).await?;
                page_id = Some(page);
                changed.push(watch.site.clone());
            }
        }
        sqlx::query(
            "UPDATE web_watches SET last_text = $2, last_hash = $3, checked_at = $4, failures = 0, \
             page_id = $5, changed_at = CASE WHEN last_hash IS DISTINCT FROM $3 \
             AND last_hash IS NOT NULL THEN $4 ELSE changed_at END WHERE id = $1",
        )
        .bind(watch.id)
        .bind(&text)
        .bind(&hash)
        .bind(now)
        .bind(page_id)
        .execute(&mut *conn)
        .await?;
    }
    Ok(json!({ "changed": changed, "failed": failed }))
}

/// The note in "Watching" a site's changes go to: `page` while it is there,
/// else the one titled after the site, made when missing.
async fn watch_note(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
    page: Option<Uuid>,
    site: &str,
) -> Result<Uuid, ApiError> {
    let account = ws.account_id;
    if let Some(page) = page {
        let there: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM pages WHERE id = $1 AND account_id = $2 \
             AND archived_at IS NULL)",
        )
        .bind(page)
        .bind(account)
        .fetch_one(&mut *conn)
        .await?;
        if there {
            return Ok(page);
        }
    }
    child_note(
        conn,
        ws,
        keys,
        writes,
        WATCHING,
        site,
        "---\nuntrusted: true\n---\n",
    )
    .await
}

/// The note titled `title` in the top-level folder `folder`, made with
/// `body` when missing.
async fn child_note(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
    folder: &str,
    title: &str,
    body: &str,
) -> Result<Uuid, ApiError> {
    let account = ws.account_id;
    let folder =
        crate::routes::pages::top_folder(conn, account, keys, &mut writes.changes, folder).await?;
    let found: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages WHERE account_id = $1 AND parent_id = $2 AND title = $3 \
         AND kind = 'page' AND archived_at IS NULL ORDER BY created_at LIMIT 1",
    )
    .bind(account)
    .bind(folder)
    .bind(title)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(found) = found {
        return Ok(found);
    }
    crate::routes::pages::create_note(
        conn,
        account,
        &mut writes.changes,
        keys,
        None,
        folder,
        title,
        body,
    )
    .await
}

async fn append_section(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
    page: Uuid,
    section: &str,
) -> Result<(), ApiError> {
    note_for_update(conn, ws.account_id, &page.to_string()).await?;
    let current = opened_page(conn, ws, keys, page).await?;
    let Some(body) = current.get("body").and_then(Value::as_str) else {
        return Err(refused(SEALED_CHANGE));
    };
    let body = format!("{}\n\n{section}", body.trim_end());
    let mut attrs = Map::new();
    attrs.insert("body".into(), json!(body));
    save_page(
        conn,
        ws.account_id,
        &mut writes.changes,
        keys,
        Some(&page.to_string()),
        &cast(attrs),
    )
    .await?;
    Ok(())
}

/// One clip of the week: its title and the project it belongs to.
pub(crate) struct Clip {
    pub(crate) title: String,
    pub(crate) project: Option<String>,
}

/// The project a clip belongs to: the first, by name, whose name or keyword
/// its title or text names as a whole word.
pub(crate) fn project_of(
    title: &str,
    body: &str,
    projects: &[(String, Option<String>)],
) -> Option<String> {
    let words = |text: &str| -> HashSet<String> {
        text.split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .map(str::to_lowercase)
            .collect()
    };
    let (title_words, body_words) = (words(title), words(body));
    let names = |phrase: &str| {
        let parts: Vec<String> = words(phrase).into_iter().collect();
        !parts.is_empty()
            && (parts.iter().all(|p| title_words.contains(p))
                || parts.iter().all(|p| body_words.contains(p)))
    };
    projects
        .iter()
        .find(|(name, keyword)| names(name) || keyword.as_deref().is_some_and(names))
        .map(|(name, _)| name.clone())
}

/// The week's digest `old` with the clips it does not link to added under
/// their project's name, those of no project last. What `old` holds stays:
/// a person may have written in it.
pub(crate) fn digest_body(old: &str, clips: &[Clip]) -> String {
    let mut groups: Vec<(Option<&str>, Vec<String>)> = Vec::new();
    for clip in clips {
        let title = clip.title.replace(['[', ']', '|', '#'], " ");
        let link = format!("[[{}]]", title.trim());
        if old.contains(&link) {
            continue;
        }
        let key = clip.project.as_deref();
        let line = format!("- {link}");
        match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, lines)) => lines.push(line),
            None => groups.push((key, vec![line])),
        }
    }
    groups.sort_by_key(|(k, _)| (k.is_none(), k.map(str::to_lowercase)));
    let mut body = old.to_string();
    for (project, lines) in groups {
        let (heading, lines) = (project.unwrap_or("Other reading"), lines.join("\n"));
        // Where the text already under that heading ends.
        let end = section(&body, heading).ok().and_then(|held| {
            let held = held.trim_end();
            let (at, _) = body
                .match_indices(held)
                .find(|(at, _)| *at == 0 || body[..*at].ends_with('\n'))?;
            Some((at + held.len(), held.contains('\n')))
        });
        match end {
            Some((end, holds_text)) => {
                let gap = if holds_text { "\n" } else { "\n\n" };
                body.insert_str(end, &format!("{gap}{lines}"));
            }
            None => {
                let before = body.trim_end();
                let gap = if before.is_empty() { "" } else { "\n\n" };
                body = format!("{before}{gap}## {heading}\n\n{lines}\n");
            }
        }
    }
    body
}

/// `notes_reading_digest`: the notes clipped in the last week, grouped by
/// the project each names, as one note in "Reading digests" titled after
/// the week's Monday. A week with no clips writes nothing, and a second
/// digest of a week only adds to its note.
pub(super) async fn notes_reading_digest(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    if sealed::current_version(conn, account, "pages")
        .await?
        .is_some()
    {
        return Err(refused(SEALED_WAIT));
    }
    let now = time::now();
    let since: NaiveDateTime = now - Days::new(DIGEST_DAYS);
    let clips: Vec<(String, String)> = sqlx::query_as(
        "SELECT c.title, c.body FROM pages c JOIN pages f ON f.id = c.parent_id \
         WHERE c.account_id = $1 AND f.parent_id IS NULL AND f.kind = 'folder' AND f.title = $2 \
         AND c.kind = 'page' AND c.archived_at IS NULL AND c.ciphertext IS NULL \
         AND c.created_at >= $3 ORDER BY c.created_at",
    )
    .bind(account)
    .bind(web_read::SAVED_FOLDER)
    .bind(since)
    .fetch_all(&mut *conn)
    .await?;
    if clips.is_empty() {
        return Ok(json!({ "clips": 0 }));
    }
    let projects: Vec<(String, Option<String>)> = sqlx::query_as(&format!(
        "SELECT name, keyword FROM projects WHERE account_id = $1 AND archived_at IS NULL \
         AND {PROJECT_SHOWN} ORDER BY lower(name)"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let grouped: Vec<Clip> = clips
        .iter()
        .map(|(title, body)| Clip {
            title: title.clone(),
            project: project_of(title, body, &projects),
        })
        .collect();
    let today = time::today(ws.zone);
    let monday = today - Days::new(u64::from(today.weekday().num_days_from_monday()));
    let title = format!("Week of {monday}");
    let page = child_note(conn, ws, keys, writes, DIGESTS, &title, "").await?;
    note_for_update(conn, account, &page.to_string()).await?;
    let current = opened_page(conn, ws, keys, page).await?;
    let old = current.get("body").and_then(Value::as_str).unwrap_or("");
    let body = digest_body(old, &grouped);
    if body != old {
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
        .await?;
    }
    Ok(json!({ "clips": grouped.len(), "page_id": page.to_string(), "title": title }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn question_lines_are_found_outside_code_and_without_a_draft_under_them() {
        let body = "Intro\n? why is the sky blue\n- look up Rust 2027 edition\n? \n\
            ```\n? not this\n```\n? already\n\n> [!draft|q-1] Because\nLook up nothing";
        assert_eq!(
            questions_in(body),
            vec![
                "? why is the sky blue",
                "look up Rust 2027 edition",
                "Look up nothing"
            ]
        );
    }

    #[test]
    fn a_draft_keeps_only_https_sources() {
        let callout = draft_callout(
            "0",
            "Yes",
            &["javascript:alert(1)".into(), "http://a.example/".into()],
        );
        assert_eq!(callout, "> [!draft|q-0] Yes");
    }

    #[test]
    fn a_page_change_lists_added_and_removed_lines() {
        let (added, removed) = changed_lines("a\nb\nc", "a\nc\nd\nd");
        assert_eq!(
            (added, removed),
            (vec!["d".to_string()], vec!["b".to_string()])
        );
        let section = change_section(
            "2026-12-20 08:00",
            "Docs [beta]",
            "https://x.example/",
            &["new #tag".into()],
            &[],
        );
        assert_eq!(
            section,
            "## 2026-12-20 08:00\n\n[Docs \\[beta\\]](<https://x.example/>)\n\nAdded:\n- new \\#tag\n"
        );
    }

    #[test]
    fn a_second_digest_of_a_week_adds_only_new_clips_and_keeps_what_a_person_wrote() {
        let clip = |title: &str, project: Option<&str>| Clip {
            title: title.into(),
            project: project.map(str::to_owned),
        };
        let first = digest_body(
            "",
            &[clip("Tomato care", Some("Garden")), clip("Jazz", None)],
        );
        assert_eq!(
            first,
            "## Garden\n\n- [[Tomato care]]\n\n## Other reading\n\n- [[Jazz]]\n"
        );
        let edited = first.replace("- [[Tomato care]]", "- [[Tomato care]] try this in May");
        let again = [
            clip("Tomato care", Some("Garden")),
            clip("Compost", Some("Garden")),
            clip("Jazz", None),
            clip("Flat hunting", Some("Big move")),
        ];
        assert_eq!(
            digest_body(&edited, &again),
            "## Garden\n\n- [[Tomato care]] try this in May\n- [[Compost]]\n\n\
             ## Other reading\n\n- [[Jazz]]\n\n## Big move\n\n- [[Flat hunting]]\n"
        );
    }
}
