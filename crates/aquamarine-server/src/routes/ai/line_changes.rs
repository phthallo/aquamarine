//! Changes to one line of a note that a nightly look proposes in Needs you:
//! tidy-ups of the "Memory" note (`memory_tidy.rs`), and lines of any other
//! note that a newer note contradicts (`note_conflicts.rs`). A [`Pass`] says
//! which look a change is from. Here is what the looks share: when one may
//! run, which notes may be sent, how old a line is, the message and its
//! limits, saving what was found, and whether a change still fits when it is
//! decided on.
//!
//! Whoever changes more than one of these tables does it in this order:
//! `accounts`, `ai_actions`, `ai_runs`, `users`, `memberships`. Accepting a
//! change locks its `ai_actions` row, then the note or, for an instruction
//! (`old_instructions.rs`), the member's row of `users`.
use std::collections::{HashMap, HashSet};

use aquamarine_core::memory;
use aquamarine_core::note_write::headings;
use chrono::{NaiveDate, NaiveDateTime, TimeDelta, Timelike};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgConnection, PgPool};
use uuid::Uuid;

use super::actions::{Action, ActionStatus};
use super::member_questions::{
    Member, cut, members, one_line, secret_lines, sensitive, sources_sql, tell, without_secrets,
};
use super::providers::{self, Stored};
use super::rule_passes::{REPLACE_LINE, replace_line};
use super::suggestions::structured_counted;
use super::workspace::versions::version_of;
use super::{
    agent, corrections, fact_doubts, fact_look, fact_tidy, left_off, note_conflicts,
    old_instructions, toolbox, usage,
};
use crate::auth::hex;
use crate::queue::{self, Failure, Job};
use crate::routes::pages::text::without_frontmatter;
use crate::routes::web_read::marked_untrusted;
use crate::routes::{asks, facts, workflows};
use crate::{ApiError, preferences, time};

/// The argument of a `notes_replace_line` that takes its line out. It is in no
/// tool's schema: only a pass sets it.
pub(super) const REMOVE: &str = "remove";

/// The local hours in which a pass may start: at night, as a proposal goes
/// when its note is changed.
const HOURS: std::ops::Range<u32> = 2..8;
/// Days a line was left as it is before it may be proposed.
pub(super) const SETTLED_DAYS: i64 = 7;
/// Days from a call that failed to the next one.
const RETRY_DAYS: i64 = 3;

/// The most tokens one pass sends, counted high (`tokens`), and gets back.
/// `NIGHTLY` in clients/app/src/screens/settings/ai.tsx shows their cost.
pub(super) const SENT_TOKENS: usize = 6_000;
const ANSWER_TOKENS: u32 = 2_000;
/// Room in the first for the schema.
pub(super) const SCHEMA_TOKENS: usize = 400;
/// The newest changed notes that one pass reads, and those that go with a line.
pub(super) const NOTES: i64 = 200;
pub(super) const NOTES_A_LINE: usize = 2;
pub(super) const PASSAGE_CHARS: usize = 300;
/// The words of a line that is worth a look, and its most characters.
const LINE_WORDS: usize = 3;
pub(super) const LINE_CHARS: usize = 300;
const QUOTE_CHARS: std::ops::RangeInclusive<usize> = 8..=300;
const REASON_CHARS: usize = 120;
const TITLE_CHARS: usize = 120;

/// One kind of nightly look.
pub(super) struct Pass {
    pub(super) preference: &'static str,
    /// The key in the context of its runs.
    pub(super) context: &'static str,
    /// What its runs are called in AI history.
    pub(super) title: &'static str,
    pub(super) found: &'static str,
    pub(super) nothing: &'static str,
    /// The proposals that wait at once, and that a pass makes.
    pub(super) most: usize,
    /// The requests to the model that its night makes at most.
    pub(super) requests: i64,
    pub(super) full: &'static str,
    /// SQL for its rows of `ai_actions`.
    pub(super) rows: &'static str,
    /// The key of `ai_actions.memory` that stays once a change was dismissed.
    pub(super) key: &'static str,
    /// Its columns of `memberships`.
    pub(super) checked_on: &'static str,
    pub(super) read_to: &'static str,
    pub(super) dismissed: &'static str,
}

/// Those that propose changes.
const PASSES: [&Pass; 2] = [&super::memory_tidy::PASS, &super::note_conflicts::PASS];

/// Those that take a day of their own.
const LOOKS: [&Pass; 3] = [
    &super::memory_tidy::PASS,
    &super::note_conflicts::PASS,
    &fact_look::PASS,
];

impl Pass {
    /// The pass that a change with this `memory` is from.
    fn of(memory: &Value) -> &'static Self {
        if fact_tidy::is_one(memory) {
            return &fact_tidy::PASS;
        }
        match memory["older"].is_string() || asks(memory) {
            true => &super::note_conflicts::PASS,
            false => &super::memory_tidy::PASS,
        }
    }
}

/// Whether a change with this `memory` is a question, "Still true?".
fn asks(memory: &Value) -> bool {
    old_instructions::is_one(memory) || fact_doubts::is_one(memory)
}

fn due(member: &Member, pass: &Pass, now: NaiveDateTime) -> bool {
    let is = |key: &str| preferences::get(&member.preferences, key) == json!(true);
    on(member, pass)
        && !is("background_paused")
        && HOURS.contains(&time::wall(now, member.zone).hour())
}

fn on(member: &Member, pass: &Pass) -> bool {
    member.alone && preferences::get(&member.preferences, pass.preference) == json!(true)
}

/// Each hour: queues a `job` for each member it may be time for.
pub(super) async fn queue_due(
    pool: &PgPool,
    pass: &Pass,
    job: &'static str,
) -> Result<(), Failure> {
    let mut conn = pool.acquire().await?;
    let now = time::now();
    for member in members(&mut conn, None).await? {
        if due(&member, pass, now) {
            let args = json!({ "account": member.account, "user": member.user });
            queue::enqueue(&mut conn, Job::new(job, args)).await?;
        }
    }
    Ok(())
}

/// The member of a job's `args` and their model, while a pass may run at `now`.
pub(super) async fn begin(
    conn: &mut PgConnection,
    pass: &Pass,
    args: &Value,
    now: NaiveDateTime,
) -> Result<Option<(Member, Stored)>, Failure> {
    let id = |key: &str| args[key].as_str().and_then(|id| Uuid::parse_str(id).ok());
    let (Some(account), Some(user)) = (id("account"), id("user")) else {
        return Ok(None);
    };
    let member = members(conn, Some((account, user))).await?.pop();
    let Some(member) = member.filter(|member| due(member, pass, now)) else {
        return Ok(None);
    };
    let provider = match providers::chosen(conn, user).await? {
        Some(id) => providers::load(conn, id).await?,
        None => None,
    };
    // Only the member's own devices reach a local model.
    let provider = provider.filter(|provider| !provider.local);
    Ok(provider.map(|provider| (member, provider)))
}

/// When the last good pass started.
pub(super) async fn read_to(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
) -> Result<Option<NaiveDateTime>, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "SELECT {} FROM memberships WHERE account_id = $1 AND user_id = $2",
        pass.read_to
    ))
    .bind(member.account)
    .bind(member.user)
    .fetch_one(conn)
    .await
}

/// How many more proposals may wait.
pub(super) async fn room(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
) -> Result<usize, ApiError> {
    drop_stale(conn, member.account, member.user).await?;
    if !asks::room_for_other(conn, member.account, member.user).await? {
        return Ok(0);
    }
    let waiting = waiting(conn, pass, member.account, member.user).await?;
    Ok(pass.most.saturating_sub(waiting))
}

/// Takes today's pass, unless an AI limit is used up. Only one a day gets it,
/// also when the job is queued twice.
pub(super) async fn take_day(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
    now: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    if workflows::over_limits(conn, member.account, member.user, now, member.zone).await?
        || gives_way(conn, pass, member, now).await?
    {
        return Ok(false);
    }
    let mine = sqlx::query(&format!(
        "UPDATE memberships SET {0} = $3 WHERE account_id = $1 AND user_id = $2 \
         AND ({0} IS NULL OR {0} < $3)",
        pass.checked_on
    ))
    .bind(member.account)
    .bind(member.user)
    .bind(time::date_in(now, member.zone))
    .execute(conn)
    .await?;
    Ok(mine.rows_affected() > 0)
}

/// Whether `pass` leaves what is left of a limit to the looks whose last day is
/// longer ago, so that a small limit doesn't go to the same one each time. Each
/// of those has two hours of the night before this one goes ahead.
async fn gives_way(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
    now: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    let days = LOOKS.map(|look| look.checked_on).join(", ");
    let days: Vec<Option<NaiveDate>> = sqlx::query_scalar(&format!(
        "SELECT unnest(ARRAY[{days}]) FROM memberships WHERE account_id = $1 AND user_id = $2"
    ))
    .bind(member.account)
    .bind(member.user)
    .fetch_all(&mut *conn)
    .await?;
    let looks = || LOOKS.iter().zip(&days);
    let own = looks().find(|(look, _)| look.checked_on == pass.checked_on);
    let own = own.and_then(|(_, day)| *day);
    let theirs = looks().filter(|(look, day)| on(member, look) && **day < own);
    let before = u32::try_from(theirs.clone().count()).unwrap_or_default();
    if time::wall(now, member.zone).hour() >= HOURS.start + 2 * before {
        return Ok(false);
    }
    let tokens = SENT_TOKENS as i64 + i64::from(ANSWER_TOKENS);
    let requests = theirs.map(|(look, _)| look.requests).sum::<i64>();
    let theirs = (requests, requests * tokens);
    workflows::over_after(conn, member.account, member.user, now, member.zone, theirs).await
}

/// Whether any note that may be read changed after `read_to`.
pub(super) async fn changed_since(
    conn: &mut PgConnection,
    member: &Member,
    read_to: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM pages x WHERE {})",
        sources_sql()
    ))
    .bind(member.account)
    .bind(member.user)
    .bind(read_to)
    .fetch_one(conn)
    .await
}

/// The one call of `run`: the model's answer to `items`, with what it used
/// saved.
pub(super) async fn ask(
    pool: &PgPool,
    run: Uuid,
    provider: &Stored,
    system: &'static str,
    items: &[Item],
) -> Result<Result<Value, String>, Failure> {
    call(
        pool,
        run,
        provider,
        system,
        prompt(items),
        ("tidy", schema()),
    )
    .await
}

/// The same with any `prompt`, for an answer with a name and schema.
pub(super) async fn call(
    pool: &PgPool,
    run: Uuid,
    provider: &Stored,
    system: &'static str,
    prompt: String,
    (name, schema): (&'static str, Value),
) -> Result<Result<Value, String>, Failure> {
    let model = provider.clone();
    let (answer, tokens) = tokio::task::spawn_blocking(move || {
        structured_counted(&model, system, prompt, name, schema, ANSWER_TOKENS, true)
    })
    .await
    .map_err(|_| Failure::Fail("a nightly look at notes panicked".into()))?;
    usage::add(pool, run, provider, tokens).await?;
    Ok(answer)
}

/// A change to propose.
pub(super) struct Proposal {
    pub(super) args: Value,
    pub(super) memory: Value,
}

/// Whether the last call failed, or never ended, less than [`RETRY_DAYS`] ago
/// with `provider` as it is now.
pub(super) async fn failed_lately(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
    provider: Uuid,
    now: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    let failed: Option<NaiveDateTime> = sqlx::query_scalar(
        "SELECT r.created_at FROM (SELECT * FROM ai_runs WHERE account_id = $1 AND user_id = $2 \
           AND context ? $4 AND ai_provider_id IS NOT NULL \
           ORDER BY created_at DESC, id LIMIT 1) r JOIN ai_providers p ON p.id = r.ai_provider_id \
         WHERE p.id = $3 AND r.status <> 'done' AND p.updated_at <= r.created_at",
    )
    .bind(member.account)
    .bind(member.user)
    .bind(provider)
    .bind(pass.context)
    .fetch_optional(conn)
    .await?;
    let day = |at| time::date_in(at, member.zone);
    Ok(failed.is_some_and(|at| day(now) - day(at) < TimeDelta::days(RETRY_DAYS)))
}

async fn waiting(
    conn: &mut PgConnection,
    pass: &Pass,
    account: Uuid,
    user: Uuid,
) -> Result<usize, sqlx::Error> {
    let count: i64 = sqlx::query_scalar(&format!(
        "SELECT count(*) FROM ai_actions WHERE account_id = $1 AND user_id = $2 \
         AND {} AND status = 'proposed'",
        pass.rows
    ))
    .bind(account)
    .bind(user)
    .fetch_one(conn)
    .await?;
    Ok(usize::try_from(count).unwrap_or(pass.most))
}

pub(super) fn key_of(line: &str) -> String {
    hex(&Sha256::digest(line.trim().as_bytes()))
}

/// The keys of the lines whose change waits, or was dismissed or undone.
pub(super) async fn taken(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
) -> Result<HashSet<String>, sqlx::Error> {
    let keys: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT memory ->> '{key}' FROM ai_actions WHERE account_id = $1 AND user_id = $2 \
           AND {} AND memory ? '{key}' AND status IN ('proposed', 'rejected', 'undone') \
         UNION ALL SELECT unnest({}) FROM memberships \
           WHERE account_id = $1 AND user_id = $2",
        pass.rows,
        pass.dismissed,
        key = pass.key
    ))
    .bind(member.account)
    .bind(member.user)
    .fetch_all(conn)
    .await?;
    Ok(keys.into_iter().collect())
}

/// What a member was asked about old lines, so that no look asks the same in
/// other words.
pub(super) struct Asked {
    /// `note_conflicts::line_key` of each line whose change waits or was decided
    /// on.
    pub(super) changes: HashSet<String>,
    /// The notes and lines of the facts that were asked about, and the keys of
    /// those facts.
    lines: HashSet<(Uuid, String)>,
    pub(super) facts: HashSet<String>,
    /// The keys of the facts that instructions state that were asked about.
    pub(super) instructions: HashSet<String>,
}

impl Asked {
    /// Whether the line that says `said` was asked about as a fact.
    pub(super) fn as_fact(&self, note: Uuid, said: &str) -> bool {
        let line = (note, said.trim().to_string());
        self.lines.contains(&line)
    }
}

pub(super) async fn asked(conn: &mut PgConnection, member: &Member) -> Result<Asked, ApiError> {
    let changes: Vec<String> = sqlx::query_scalar(
        "SELECT memory ->> 'key' FROM ai_actions WHERE account_id = $1 AND user_id = $2 \
           AND memory ? 'older' AND memory ? 'key' \
           AND status IN ('proposed', 'rejected', 'undone', 'applied') \
         UNION ALL SELECT split_part(unnest(conflicts_dismissed), ' ', 1) FROM memberships \
           WHERE account_id = $1 AND user_id = $2",
    )
    .bind(member.account)
    .bind(member.user)
    .fetch_all(&mut *conn)
    .await?;
    let (stated, keys) = facts::all(conn, member.account).await?;
    let instructions = old_instructions::asked(conn, member.user).await?;
    let instructions = facts::keys_in(conn, member.account, member.user, &instructions).await?;
    Ok(Asked {
        changes: changes.into_iter().collect(),
        lines: stated
            .into_iter()
            .filter(|line| line.asked)
            .map(|line| (line.page_id, line.quote))
            .collect(),
        facts: keys,
        instructions: instructions.into_iter().flatten().collect(),
    })
}

/// An earlier text of a note.
#[derive(FromRow)]
pub(crate) struct Version {
    pub(crate) body: String,
    pub(super) saved_at: NaiveDateTime,
    /// When it was replaced.
    pub(crate) created_at: NaiveDateTime,
}

/// Newest first.
pub(crate) async fn versions(
    conn: &mut PgConnection,
    page: Uuid,
) -> Result<Vec<Version>, sqlx::Error> {
    sqlx::query_as(
        "SELECT body, saved_at, created_at FROM page_versions \
         WHERE page_id = $1 AND ciphertext IS NULL ORDER BY created_at DESC, id",
    )
    .bind(page)
    .fetch_all(conn)
    .await
}

/// A note, as a pass reads it.
pub(crate) struct Note {
    pub(crate) id: Uuid,
    pub(crate) body: String,
    pub(crate) edited_at: NaiveDateTime,
}

/// The lines that were left as they are for a week, as [`since`] has them.
pub(super) async fn settled(
    conn: &mut PgConnection,
    note: &Note,
    now: NaiveDateTime,
) -> Result<HashMap<String, NaiveDateTime>, sqlx::Error> {
    let old = now - TimeDelta::days(SETTLED_DAYS);
    let mut since = since(note, &versions(conn, note.id).await?);
    since.retain(|_, at| *at <= old);
    Ok(since)
}

/// The lines of `note`, each with a time at which it had the line already, by
/// its [`versions`]. History keeps no line's own date, so a line that the kept
/// versions don't show to be older counts as new.
pub(crate) fn since(note: &Note, versions: &[Version]) -> HashMap<String, NaiveDateTime> {
    fn counts(body: &str) -> HashMap<&str, usize> {
        let mut counts = HashMap::new();
        for line in body.lines() {
            *counts.entry(line).or_default() += 1;
        }
        counts
    }
    let has = counts(&note.body);
    let mut since: HashMap<&str, NaiveDateTime> =
        has.keys().map(|line| (*line, note.edited_at)).collect();
    let mut there: HashSet<&str> = has.keys().copied().collect();
    for version in versions {
        let had = counts(&version.body);
        there.retain(|line| had.get(line).is_some_and(|n| *n >= has[line]));
        for line in &there {
            let at = since.entry(line).or_insert(version.saved_at);
            *at = version.saved_at.min(*at);
        }
    }
    since
        .into_iter()
        .map(|(line, at)| (line.to_string(), at))
        .collect()
}

/// What a change keeps of its `line`, for [`fits`] to find it again.
pub(super) fn kept(line: &memory::Line) -> Value {
    json!({ "key": key_of(line.text), "path": line.path, "under": line.under })
}

#[derive(FromRow)]
pub(super) struct Source {
    pub(super) id: Uuid,
    pub(super) title: String,
    pub(super) body: String,
    pub(super) note_date: Option<String>,
    pub(super) edited_at: NaiveDateTime,
}

impl Source {
    /// Its text that may be sent. The app has no mark that keeps a note from
    /// AI: this is what the questions about the member hold every note
    /// against, all of it and not only the lines that match.
    pub(super) fn sendable(&self) -> Option<String> {
        self.open()
            .then(|| Open::of(without_frontmatter(&self.body)).text())
    }

    /// Whether any of it may be sent.
    pub(super) fn open(&self) -> bool {
        may_open(&self.title, &self.body)
    }
}

/// [`Source::open`] of a note with this title and text.
pub(super) fn may_open(title: &str, body: &str) -> bool {
    without_secrets(title) == title
        && !marked_untrusted(body)
        && !sensitive(&format!("{title}\n{body}"))
}

/// The lines of a note, and whether each may be sent.
pub(super) struct Open<'a> {
    lines: Vec<(&'a str, bool)>,
    left_out: HashSet<&'a str>,
}

/// How far the lines below one that may hold a secret stand under it: up to
/// the next list item, or the next text after a blank line, that starts at
/// this column or before. No item ends what stands under a text that is in
/// none, as a list right below it is its own.
struct Under {
    item: Option<usize>,
    text: usize,
}

/// The column at which the text of `line` starts, with tab stops as in
/// Markdown.
fn column(line: &str) -> usize {
    let blank = line.chars().take_while(|c| c.is_whitespace());
    blank.fold(0, |at, c| if c == '\t' { at / 4 * 4 + 4 } else { at + 1 })
}

impl<'a> Open<'a> {
    /// Leaves out the lines that may hold a secret, those that stand under
    /// one, the rest of its paragraph, table or code, and the paragraph right
    /// after it.
    pub(super) fn of(body: &'a str) -> Self {
        let own = secret_lines(body);
        let lines: Vec<&str> = body.lines().collect();
        let levels = headings(&lines).into_iter();
        let levels: HashMap<usize, usize> = levels.map(|(at, level, _)| (at, level)).collect();
        // Whether each line is a list item. Code is not in here.
        let texts = memory::texts(body).into_iter();
        let texts: HashMap<usize, bool> = texts.map(|line| (line.at, line.is_item())).collect();
        let mut open = vec![true; lines.len()];
        // The level of the heading that hides all below it.
        let mut shut: Option<usize> = None;
        let mut under: Option<Under> = None;
        // The columns of the items around a line.
        let mut items: Vec<usize> = Vec::new();
        // Whether a blank line came before this one, and whether the last text
        // is or goes on from a line that may hold a secret.
        let (mut gap, mut near) = (false, false);
        for (at, text) in lines.iter().enumerate() {
            if text.trim().is_empty() {
                gap = true;
                continue;
            }
            if let Some(level) = levels.get(&at) {
                shut = shut.filter(|above| above < level);
                if shut.is_none() && own[at] {
                    shut = Some(*level);
                }
                open[at] = shut.is_none();
                (under, gap, near) = (None, false, false);
                items.clear();
                continue;
            }
            let start = column(text);
            let is_text = texts.contains_key(&at);
            let is_item = texts.get(&at) == Some(&true);
            if is_item || gap {
                items.retain(|other| *other < start);
            }
            under = under.filter(|under| match is_item {
                true => under.item.is_none_or(|end| start > end),
                false => !(is_text && gap) || start > under.text,
            });
            let after = near && gap && is_text && !is_item;
            if own[at] || after {
                let around = items.last().copied().filter(|item| *item < start);
                let (item, text) = match (is_item, around) {
                    (true, _) => (Some(start), start),
                    (false, Some(item)) => (Some(item), start),
                    // Text four columns in is code.
                    (false, None) => (None, start.min(3)),
                };
                // Below a line that itself stands under one, the longer of both.
                under = Some(match under {
                    Some(over) => Under {
                        item: over.item.zip(item).map(|(a, b)| a.min(b)),
                        text: over.text.min(text),
                    },
                    None => Under { item, text },
                });
            }
            open[at] = shut.is_none() && under.is_none();
            if own[at] && !is_item && !gap {
                for before in (0..at).rev() {
                    if lines[before].trim().is_empty() || levels.contains_key(&before) {
                        break;
                    }
                    open[before] = false;
                    if texts.get(&before) == Some(&true) {
                        break;
                    }
                }
            }
            if is_item {
                items.push(start);
            }
            near = own[at] || near && !gap && !is_item;
            gap = false;
        }
        let lines: Vec<(&str, bool)> = lines.into_iter().zip(open).collect();
        let left_out = lines.iter().filter(|(_, open)| !open);
        let left_out = left_out.map(|(text, _)| *text).collect();
        Self { lines, left_out }
    }

    /// Whether `line` may be sent.
    pub(super) fn has(&self, line: &memory::Line) -> bool {
        self.lines.get(line.at).is_some_and(|(_, open)| *open)
    }

    /// The headings, text and items that `line` stands under and that may be
    /// sent.
    pub(super) fn place<'l>(&self, line: &memory::Line<'l>) -> Vec<&'l str> {
        let under = line.under.iter().filter(|l| !self.left_out.contains(**l));
        line.path.iter().chain(under).copied().collect()
    }

    fn text(&self) -> String {
        let open = self.lines.iter().filter(|(_, open)| *open);
        open.map(|(text, _)| *text).collect::<Vec<_>>().join("\n")
    }
}

/// Those of the `lines` of `body` that a pass may send and change, each with
/// its [`Open::place`], but for those that [`ruled`] finds.
pub(super) fn open_lines<'a>(
    body: &'a str,
    mut lines: Vec<memory::Line<'a>>,
) -> Vec<(memory::Line<'a>, String)> {
    let open = Open::of(body);
    let mut times: HashMap<&str, usize> = HashMap::new();
    for line in body.lines() {
        *times.entry(line).or_default() += 1;
    }
    lines.retain(|line| {
        times.get(line.text) == Some(&1)
            && line.said.chars().count() <= LINE_CHARS
            && memory::words(&line.said).len() >= LINE_WORDS
            && open.has(line)
            && line.text.contains(&line.said)
    });
    let placed = lines.into_iter().map(|line| {
        let place = open.place(&line).join(" > ");
        (line, place)
    });
    placed.collect()
}

/// Whether `line` of `body` states a rule or a safety fact. The model never
/// touches one.
pub(super) fn ruled(body: &str, line: &memory::Line) -> bool {
    memory::states_rule(&line.said).is_some()
        || memory::without_last(body, line.text).is_none_or(|rest| !memory::same_rules(body, &rest))
}

/// A line of a note with the newer notes that share words with it.
pub(super) struct Item {
    /// The title of its note and the day it was there, where the note is not
    /// the one that the whole message is about.
    pub(super) title: Option<String>,
    pub(super) date: Option<String>,
    pub(super) line: String,
    pub(super) said: String,
    pub(super) place: String,
    pub(super) memory: Value,
    pub(super) since: NaiveDateTime,
    pub(super) notes: Vec<Passage>,
}

pub(super) struct Passage {
    /// What it stands under, where the message says so.
    pub(super) under: Option<String>,
    /// Its number in the message.
    pub(super) note: usize,
    pub(super) id: Uuid,
    pub(super) title: String,
    pub(super) date: String,
    pub(super) text: String,
    pub(super) seen: String,
}

/// Gives each of `items` its passages of `matches`, by their place in `items`,
/// while the message with `system` has room. Those without any go.
pub(super) fn fill(
    mut items: Vec<Item>,
    matches: impl IntoIterator<Item = (usize, Passage)>,
    system: &str,
) -> Vec<Item> {
    let mut left = SENT_TOKENS - SCHEMA_TOKENS - tokens(system);
    for (at, passage) in matches {
        let item = &mut items[at];
        let mut size = tokens(&passage.json().to_string()) + 1;
        if item.notes.is_empty() {
            size += tokens(&item.json(at).to_string()) + 1;
        }
        if let Some(rest) = left.checked_sub(size) {
            left = rest;
            item.notes.push(passage);
        }
    }
    items.retain(|item| !item.notes.is_empty());
    items
}

/// About the tokens of `text`, rather too many: a third of its bytes, which
/// is one for each character of a script such as Japanese.
pub(super) fn tokens(text: &str) -> usize {
    text.len().div_ceil(3)
}

impl Item {
    fn json(&self, at: usize) -> Value {
        let notes: Vec<Value> = self.notes.iter().map(Passage::json).collect();
        let mut out = json!({ "item": at + 1, "line": self.said, "under": cut(&self.place, LINE_CHARS), "notes": notes });
        if let Some(title) = &self.title {
            out["title"] = json!(cut(title, TITLE_CHARS));
        }
        if let Some(date) = &self.date {
            out["date"] = json!(date);
        }
        if old_instructions::is_one(&self.memory) {
            out["instruction"] = json!(true);
        }
        if fact_doubts::is_one(&self.memory) {
            out["fact"] = json!(true);
        }
        out
    }
}

impl Passage {
    fn json(&self) -> Value {
        let mut out = json!({ "note": self.note, "title": cut(&self.title, TITLE_CHARS), "date": self.date, "text": self.text });
        if let Some(under) = &self.under {
            out["under"] = json!(cut(under, LINE_CHARS));
        }
        out
    }
}

fn prompt(items: &[Item]) -> String {
    let items: Vec<Value> = (0..).zip(items).map(|(at, item)| item.json(at)).collect();
    json!({ "items": items }).to_string()
}

fn schema() -> Value {
    let text = json!({ "type": "string" });
    let number = json!({ "type": "integer" });
    json!({
        "type": "object",
        "properties": { "changes": { "type": "array", "items": {
            "type": "object",
            "properties": {
                "item": number, "note": number, "quote": text, "text": text, "change": text,
            },
            "required": ["item", "note", "quote", "text", "change"],
            "additionalProperties": false,
        } } },
        "required": ["changes"],
        "additionalProperties": false,
    })
}

/// One change of the model's answer whose note was sent for its line and has
/// the quoted words.
pub(super) struct Reply<'a> {
    pub(super) at: usize,
    pub(super) item: &'a Item,
    pub(super) note: &'a Passage,
    pub(super) quote: &'a str,
    pub(super) text: String,
    reason: String,
}

pub(super) fn replies<'a>(items: &'a [Item], answer: &'a Value) -> Vec<Reply<'a>> {
    let changes = answer["changes"].as_array().into_iter().flatten();
    changes
        .filter_map(|change| {
            let number = |key: &str| usize::try_from(change[key].as_i64()?).ok()?.checked_sub(1);
            let text = |key: &str| one_line(change[key].as_str().unwrap_or_default());
            let at = number("item")?;
            let item = items.get(at)?;
            let sent = number("note")?;
            let note = item.notes.iter().find(|n| n.note - 1 == sent)?;
            let quote = change["quote"].as_str().unwrap_or_default().trim();
            let reason = text("change");
            let holds = QUOTE_CHARS.contains(&quote.chars().count())
                && note.text.contains(quote)
                && !reason.is_empty()
                && !links(&reason);
            holds.then(|| Reply {
                at,
                item,
                note,
                quote,
                text: text("text"),
                reason,
            })
        })
        .collect()
}

impl Reply<'_> {
    /// The change of the note `id`, or of the instructions, that makes these
    /// `args` of it.
    pub(super) fn proposal(&self, id: Option<Uuid>, mut args: Map<String, Value>) -> Proposal {
        if let Some(id) = id {
            args.insert("id".into(), json!(id));
        }
        args.insert("line".into(), json!(self.item.line));
        args.insert("reason".into(), json!(cut(&self.reason, REASON_CHARS)));
        let mut memory = self.item.memory.clone();
        memory["note"] = json!(self.note.id);
        memory["title"] = json!(self.note.title);
        memory["seen"] = json!(self.note.seen);
        Proposal {
            args: Value::Object(args),
            memory,
        }
    }
}

/// The arguments that make `item`'s line say `text`. None when the note says
/// it already, or when that would change what the note states as a rule.
pub(super) fn reworded(body: &str, item: &Item, text: &str) -> Option<Map<String, Value>> {
    let same = |line: &memory::Line| line.said.to_lowercase() == text.to_lowercase();
    if text.chars().count() > LINE_CHARS || memory::lines(body).iter().any(same) {
        return None;
    }
    let line = item.line.replacen(&item.said, text, 1);
    let after = replace_line(body, &item.line, &line).ok()?;
    let mut args = Map::new();
    args.insert("text".into(), json!(line));
    memory::same_rules(body, &after).then_some(args)
}

/// Whether `text` has a link or HTML, which a line could bring in from a note.
pub(super) fn links(text: &str) -> bool {
    text.contains("](") || text.contains("[[") || text.contains("://") || text.contains('<')
}

/// Whether the note got the words `quote` after `since`: it was made later, or
/// a version replaced later didn't have them. A note about an earlier day is
/// not newer.
pub(super) async fn newer(
    conn: &mut PgConnection,
    note: Uuid,
    quote: &str,
    since: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    let row: Option<(NaiveDateTime, Option<String>)> =
        sqlx::query_as("SELECT created_at, note_date FROM pages WHERE id = $1")
            .bind(note)
            .fetch_optional(&mut *conn)
            .await?;
    let Some((created_at, day)) = row else {
        return Ok(false);
    };
    // `note_date` is text, YYYY-MM-DD, so it sorts as the days do.
    if day.is_some_and(|day| day < since.date().to_string()) {
        return Ok(false);
    }
    Ok(created_at > since
        || versions(conn, note)
            .await?
            .iter()
            .any(|v| v.created_at > since && !v.body.contains(quote)))
}

/// Starts what a pass at `now` saves: its `repeats`, and with `provider` the
/// run of the call to it, so that a call counts also when the server stops
/// during it. `read`: no line is left to hold against newer notes. None when
/// there is nothing to save, when it was switched off, notes were encrypted or
/// another member joined since the pass began, or when the repeats have no place
/// (`asks.rs`), so that a later pass finds them again.
pub(super) async fn start(
    pool: &PgPool,
    pass: &Pass,
    member: &Member,
    now: NaiveDateTime,
    provider: Option<Uuid>,
    repeats: Vec<Proposal>,
    read: bool,
) -> Result<Option<Uuid>, ApiError> {
    let mut tx = pool.begin().await?;
    left_off::lock_accounts(&mut tx, &[member.account]).await?;
    if !still_on(&mut tx, pass, member).await? {
        return Ok(None);
    }
    let (kept, left_out) = fitting(&mut tx, pass, member, repeats).await?;
    let mut run = None;
    if provider.is_some() || !kept.is_empty() {
        let id = Uuid::new_v4();
        if !take(&mut tx, member, id, &kept).await? {
            return Ok(None);
        }
        sqlx::query(
            "INSERT INTO ai_runs (id, user_id, account_id, ai_provider_id, prompt, context, \
               conversation_id, status, reply, transcript, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $1, $7, $8, '[]', $9, $9)",
        )
        .bind(id)
        .bind(member.user)
        .bind(member.account)
        .bind(provider)
        .bind(pass.title)
        .bind(json!({ pass.context: true }))
        .bind(if provider.is_some() {
            "running"
        } else {
            "done"
        })
        .bind((!kept.is_empty()).then(|| {
            format!("{} {}", pass.found, corrections::left_out(left_out))
                .trim_end()
                .to_string()
        }))
        .bind(now)
        .execute(&mut *tx)
        .await?;
        propose(&mut tx, member, id, &kept).await?;
        run = Some(id);
    }
    if read {
        mark_read(&mut tx, pass, member, now).await?;
    }
    tx.commit().await?;
    Ok(run)
}

/// Saves what the call of a pass that started at `started` found, and that
/// notes up to then are read. A failed one, or one with a find that has no
/// place, saves neither, so a later pass reads them again.
pub(super) async fn finish(
    pool: &PgPool,
    pass: &Pass,
    member: &Member,
    started: NaiveDateTime,
    run: Uuid,
    found: Result<Vec<Proposal>, String>,
) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    left_off::lock_accounts(&mut tx, &[member.account]).await?;
    let (found, error) = match found {
        Ok(found) => (found, None),
        Err(error) => (Vec::new(), Some(error)),
    };
    let still = still_on(&mut tx, pass, member).await?;
    let found = if still { found } else { Vec::new() };
    let (questions, found) = found
        .into_iter()
        .partition(|proposal| old_instructions::is_one(&proposal.memory));
    let (kept, left_out) = fitting(&mut tx, pass, member, found).await?;
    let placed = take(&mut tx, member, run, &kept).await?;
    if placed {
        propose(&mut tx, member, run, &kept).await?;
    }
    let reply = match (&error, kept.is_empty()) {
        (None, true) => Some(pass.nothing),
        (None, false) if placed => Some(pass.found),
        _ => None,
    };
    let left_out = corrections::left_out(left_out);
    // The reply is there already when the run has repeats.
    sqlx::query(
        "UPDATE ai_runs SET status = $2, error = $3, \
           reply = NULLIF(btrim(concat(COALESCE(reply, $4), ' ', $6::text)), ''), updated_at = $5 \
         WHERE id = $1",
    )
    .bind(run)
    .bind(if error.is_some() { "failed" } else { "done" })
    .bind(&error)
    .bind(reply)
    .bind(time::now())
    .bind(left_out)
    .execute(&mut *tx)
    .await?;
    let asked = ask_about(&mut tx, pass, member, questions).await?;
    if error.is_none() && still && placed && asked {
        mark_read(&mut tx, pass, member, started).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Asks about the first instruction of `questions`, unless one waits already.
/// Needs you has one card for each run, so it gets its own. `false` when there
/// is no place for it now, so that a later look finds it again.
async fn ask_about(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
    questions: Vec<Proposal>,
) -> Result<bool, ApiError> {
    let Some(question) = questions.into_iter().next() else {
        return Ok(true);
    };
    old_instructions::lock(conn, member.user).await?;
    if old_instructions::waits(conn, member.user).await?
        || stale(
            conn,
            member.account,
            member.user,
            &question.args,
            &question.memory,
        )
        .await?
    {
        return Ok(true);
    }
    ask_alone(conn, pass, member, question, old_instructions::FOUND).await
}

/// Puts `question` in a run of its own, whose reply is `found`. `false` when
/// there is no place for it, and nothing was saved.
pub(super) async fn ask_alone(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
    question: Proposal,
    found: &str,
) -> Result<bool, ApiError> {
    let id = Uuid::new_v4();
    let question = [question];
    if !take(conn, member, id, &question).await? {
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO ai_runs (id, user_id, account_id, prompt, context, conversation_id, status, \
           reply, transcript, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $1, 'done', $6, '[]', $7, $7)",
    )
    .bind(id)
    .bind(member.user)
    .bind(member.account)
    .bind(pass.title)
    .bind(json!({ pass.context: true }))
    .bind(found)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    propose(conn, member, id, &question).await?;
    Ok(true)
}

/// Takes the place of the card of `run`, which has all that it `found`.
async fn take(
    conn: &mut PgConnection,
    member: &Member,
    run: Uuid,
    found: &[Proposal],
) -> Result<bool, sqlx::Error> {
    let whose = (member.account, member.user);
    Ok(found.is_empty() || asks::take_other(conn, whose, &format!("look:{run}")).await?)
}

pub(super) async fn still_on(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
) -> Result<bool, sqlx::Error> {
    let now = members(conn, Some((member.account, member.user))).await?;
    Ok(now.first().is_some_and(|member| on(member, pass)))
}

/// Those of `found` that still fit, as many as may wait, and how many of the
/// others the member refused before.
async fn fitting(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
    found: Vec<Proposal>,
) -> Result<(Vec<Proposal>, usize), ApiError> {
    let room = pass
        .most
        .saturating_sub(waiting(conn, pass, member.account, member.user).await?);
    let (mut kept, mut left_out) = (Vec::new(), 0);
    for proposal in found {
        let (account, user) = (member.account, member.user);
        if kept.len() == room
            || stale(conn, account, user, &proposal.args, &proposal.memory).await?
        {
            continue;
        }
        if refused_before(conn, member, &proposal).await? {
            left_out += 1;
        } else {
            kept.push(proposal);
        }
    }
    Ok((kept, left_out))
}

/// Whether the member refused the same change of a line that something else
/// proposed. An answer to a question is no refusal.
async fn refused_before(
    conn: &mut PgConnection,
    member: &Member,
    proposal: &Proposal,
) -> Result<bool, ApiError> {
    if asks(&proposal.memory) {
        return Ok(false);
    }
    let tool = match fact_tidy::is_one(&proposal.memory) {
        true => fact_tidy::tool_of(&proposal.memory),
        false => REPLACE_LINE,
    };
    let tool = toolbox::workspace_tool(conn, member.account, tool, false, true).await?;
    let tool = tool.ok_or_else(ApiError::internal)?;
    let by = (member.account, member.user);
    corrections::was_refused(conn, by, (&tool, &proposal.args, "")).await
}

/// Where a line stands, for the words of its change: the nearest heading and
/// the nearest text above it.
fn place(memory: &Value) -> String {
    let nearest = |key: &str| {
        memory[key]
            .as_array()?
            .last()?
            .as_str()
            .map(toolbox::quoted)
    };
    let names: Vec<String> = ["path", "under"].into_iter().filter_map(nearest).collect();
    match names.is_empty() {
        true => String::new(),
        false => format!(" (under {})", names.join(", ")),
    }
}

async fn propose(
    conn: &mut PgConnection,
    member: &Member,
    run: Uuid,
    kept: &[Proposal],
) -> Result<(), ApiError> {
    if kept.is_empty() {
        return Ok(());
    }
    let (account, user) = (member.account, member.user);
    let now = time::now();
    for (n, proposal) in (0..).zip(kept) {
        let tool = match old_instructions::is_one(&proposal.memory) {
            true => old_instructions::TOOL,
            false if fact_doubts::is_one(&proposal.memory) => fact_doubts::TOOL,
            false if fact_tidy::is_one(&proposal.memory) => fact_tidy::tool_of(&proposal.memory),
            false => REPLACE_LINE,
        };
        let tool = toolbox::workspace_tool(conn, account, tool, false, true).await?;
        let tool = tool.ok_or_else(ApiError::internal)?;
        let mut args = proposal.args.as_object().cloned().unwrap_or_default();
        let summary = toolbox::summary(conn, &tool, &args, account, member.zone, None).await?;
        // Both, as app 0.1.11 shows only the summary, and a card with several
        // changes only the reason.
        // The line above an instruction can be another one, which it isn't under.
        let place = match asks(&proposal.memory) {
            true => String::new(),
            false => place(&proposal.memory),
        };
        let summary = summary + &place;
        // A card with several changes doesn't name their notes otherwise.
        let place = match proposal.memory["older"].as_str().map(toolbox::quoted) {
            Some(note) => {
                let place = match place.strip_prefix(" (") {
                    Some(place) => format!(" (in {note}, {place}"),
                    None => format!(" (in {note})"),
                };
                match proposal.memory["public"] == json!(true) {
                    true => format!("{place} {note} is published."),
                    false => place,
                }
            }
            None => place,
        };
        let reason = args["reason"].as_str().unwrap_or_default().to_string() + &place;
        args.insert("reason".into(), json!(reason));
        let by = (run, user, account);
        // They are listed by when they were made.
        let at = now + TimeDelta::microseconds(n);
        let action =
            agent::propose(conn, by, &tool, Value::Object(args), &summary, at, None).await?;
        sqlx::query("UPDATE ai_actions SET memory = $2 WHERE id = $1")
            .bind(action)
            .bind(&proposal.memory)
            .execute(&mut *conn)
            .await?;
    }
    Ok(tell(conn, account, user).await?)
}

/// Moves the place that a pass has read up to.
pub(super) async fn mark_read(
    conn: &mut PgConnection,
    pass: &Pass,
    member: &Member,
    at: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "UPDATE memberships SET {} = $3 WHERE account_id = $1 AND user_id = $2",
        pass.read_to
    ))
    .bind(member.account)
    .bind(member.user)
    .bind(at)
    .execute(conn)
    .await?;
    Ok(())
}

/// Whether the line of a change is still in the note's `body`, in the same
/// place, and the change leaves every rule as it is.
fn fits(body: &str, args: &Value, memory: &Value) -> bool {
    let line = args["line"].as_str().unwrap_or_default();
    let found = if memory["note"].is_string() {
        let once = body.lines().filter(|l| *l == line).count() == 1;
        if once {
            memory::lines(body)
        } else {
            Vec::new()
        }
    } else {
        memory::repeats(body)
    };
    let same = |l: &memory::Line| {
        l.text == line && json!(l.path) == memory["path"] && json!(l.under) == memory["under"]
    };
    let after = if args[REMOVE] == json!(true) {
        memory::without_last(body, line)
    } else {
        replace_line(body, line, args["text"].as_str().unwrap_or_default()).ok()
    };
    found.iter().any(same) && after.is_some_and(|after| memory::same_rules(body, &after))
}

/// Whether a proposal no longer fits: its line or the note it came from
/// changed, or its note is no longer one that the pass may change.
async fn stale(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    args: &Value,
    memory: &Value,
) -> Result<bool, ApiError> {
    if fact_doubts::is_one(memory) {
        return fact_doubts::stale(conn, (account, user), args, memory, false).await;
    }
    if fact_tidy::is_one(memory) {
        return fact_tidy::stale(conn, (account, user), args, memory).await;
    }
    if !agent::alone(conn, account).await? {
        return Ok(true);
    }
    let pair = memory["older"].is_string();
    if old_instructions::is_one(memory) {
        return Ok(!old_instructions::unchanged(conn, user, memory).await?
            || source_changed(conn, account, memory, true).await?);
    }
    let note = match pair {
        true => note_conflicts::older(conn, account, args, memory).await?,
        false => agent::memory_note(conn, account)
            .await?
            .map(|(id, body, _)| (id, body)),
    };
    let note = note.filter(|(id, body)| args["id"] == json!(id) && fits(body, args, memory));
    if note.is_none() {
        return Ok(true);
    }
    Ok(source_changed(conn, account, memory, pair).await?)
}

/// Whether the newer note that a change came from is gone or says something
/// else. `titled`: or has another title, under which a line can be about
/// something else.
async fn source_changed(
    conn: &mut PgConnection,
    account: Uuid,
    memory: &Value,
    titled: bool,
) -> Result<bool, sqlx::Error> {
    let Some(source) = memory["note"].as_str() else {
        return Ok(false);
    };
    let now: Option<(String, String)> = sqlx::query_as(
        "SELECT title, body FROM pages WHERE account_id = $1 AND id::text = $2 \
         AND archived_at IS NULL AND ciphertext IS NULL",
    )
    .bind(account)
    .bind(source)
    .fetch_optional(conn)
    .await?;
    Ok(now.is_none_or(|(title, body)| {
        memory["seen"] != json!(version_of(&body)) || titled && memory["title"] != json!(title)
    }))
}

/// Why the change `action`, which the caller has locked, can't be accepted or,
/// when it was dismissed, wait again. Locks the note, so that nothing changes
/// it before that is saved.
pub(super) async fn refused(
    conn: &mut PgConnection,
    account: Uuid,
    action: &Action,
) -> Result<Option<&'static str>, ApiError> {
    let Some(memory) = &action.memory else {
        return Ok(None);
    };
    if fact_doubts::is_one(memory) {
        let kept = action.status == ActionStatus::Rejected;
        let by = (account, action.user_id);
        old_instructions::lock(conn, action.user_id).await?;
        if fact_doubts::stale(conn, by, &action.arguments, memory, kept).await? {
            return Ok(Some(super::actions::NOTE_READ_STALE));
        }
        let full = kept && old_instructions::waits(conn, action.user_id).await?;
        return Ok(full.then_some(old_instructions::FULL));
    }
    if old_instructions::is_one(memory) {
        old_instructions::lock(conn, action.user_id).await?;
        if stale(conn, account, action.user_id, &action.arguments, memory).await? {
            return Ok(Some(old_instructions::STALE));
        }
        let full = action.status == ActionStatus::Rejected
            && old_instructions::waits(conn, action.user_id).await?;
        return Ok(full.then_some(old_instructions::FULL));
    }
    sqlx::query("SELECT 1 FROM pages WHERE account_id = $1 AND id::text = $2 FOR UPDATE")
        .bind(account)
        .bind(action.arguments["id"].as_str())
        .execute(&mut *conn)
        .await?;
    if stale(conn, account, action.user_id, &action.arguments, memory).await? {
        return Ok(Some(super::actions::NOTE_READ_STALE));
    }
    let pass = Pass::of(memory);
    let full = action.status == ActionStatus::Rejected
        && waiting(conn, pass, account, action.user_id).await? >= pass.most;
    Ok(full.then_some(pass.full))
}

/// For `GET /needs`: drops the waiting changes that no longer fit, and all of
/// them once the switch is off. None was decided on, so each can come again.
pub(crate) async fn drop_stale(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), ApiError> {
    let rows: Vec<(Uuid, Value, Value)> = sqlx::query_as(
        "SELECT id, arguments, memory FROM ai_actions WHERE account_id = $1 AND user_id = $2 \
         AND memory IS NOT NULL AND status = 'proposed' ORDER BY id",
    )
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    if rows.is_empty() {
        return Ok(());
    }
    let member = members(conn, Some((account, user))).await?.pop();
    let mut dropped = false;
    for (id, args, memory) in rows {
        let off = !member
            .as_ref()
            .is_some_and(|member| on(member, Pass::of(&memory)));
        if off || stale(conn, account, user, &args, &memory).await? {
            sqlx::query(
                "UPDATE ai_actions SET status = 'replaced', updated_at = $2 \
                 WHERE id = $1 AND status = 'proposed'",
            )
            .bind(id)
            .bind(time::now())
            .execute(&mut *conn)
            .await?;
            dropped = true;
        }
    }
    if dropped {
        tell(conn, account, user).await?;
    }
    Ok(())
}

/// Before the run `run` goes with its changes: keeps which lines the member
/// decided to leave, so that they don't come again.
pub(super) async fn keep_dismissed(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    for pass in PASSES {
        sqlx::query(&format!(
            "UPDATE memberships m SET {0} = m.{0} || d.keys FROM ( \
               SELECT account_id, user_id, array_agg(memory ->> '{1}') AS keys FROM ai_actions \
               WHERE ai_run_id = $1 AND {2} AND memory ? '{1}' \
                 AND status IN ('rejected', 'undone') GROUP BY 1, 2) d \
             WHERE m.account_id = d.account_id AND m.user_id = d.user_id",
            pass.dismissed, pass.key, pass.rows
        ))
        .bind(run)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Once the workspace's notes are end-to-end encrypted, the server keeps
/// nothing of what a change to the note was suggested from. The reason for an
/// old instruction's question is made from a note, but isn't stored as one's.
pub(crate) async fn forget(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1 FROM ai_actions WHERE account_id = $1 AND memory IS NOT NULL ORDER BY id FOR UPDATE")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "UPDATE ai_actions SET memory = '{}', \
           arguments = CASE WHEN tool = $2 THEN arguments - 'reason' ELSE arguments END, \
           status = CASE WHEN status = 'proposed' THEN 'replaced' ELSE status END \
         WHERE account_id = $1 AND memory IS NOT NULL",
    )
    .bind(account)
    .bind(old_instructions::TOOL)
    .execute(&mut *conn)
    .await?;
    for pass in PASSES {
        sqlx::query(&format!(
            "UPDATE memberships SET {} = NULL, {} = '{{}}' WHERE account_id = $1",
            pass.read_to, pass.dismissed
        ))
        .bind(account)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_stands_under_a_secret_is_not_sent() {
        let after = "Moved the car insurance to June";
        for note in [
            "Door codes we use:\n- front 4417\n- shed 4417\n\nAFTER",
            "Door codes we use:\n- front\n  - left 4417\n\nAFTER",
            "Door codes we use:\n- front 4417,\n  ask Sam 4417\n- shed 4417\n- gate 4417\n\nAFTER",
            "Door codes we use:\n- front 4417\n\n  ask Sam 4417\n- shed 4417\n\nAFTER",
            "  Door codes we use:\n- front 4417\n- shed 4417\n\nAFTER",
            "- House\n  - Door codes\n\t- front 4417\n\t- shed 4417\n- AFTER",
            "- House\n  door codes we use:\n  - front 4417\n  - shed 4417\n- AFTER",
            "- Trip\ndoor codes we use:\n- front 4417\n- shed 4417\n\nAFTER",
            "Door codes we use\n\n    front 4417\n    shed 4417\n\n    gate 4417\n\nAFTER",
            "Door codes we use\n\n```\nfront 4417\n\nshed 4417\n```\n\nAFTER",
            "Door codes we use\n\nfront 4417\nshed 4417\n\nAFTER",
            "Door codes we use\nat home\n\nfront 4417\n\nAFTER",
            "Front opens with 4417\nand that is the code of the door\n\nshed 4417\n\nAFTER",
            "| Door | Code |\n| --- | --- |\n| shed | 4417 |\n\ngate 4417\n\nAFTER",
            "> Door codes we use:\n>\n> - shed 4417\n\ngate 4417\n\nAFTER",
            "## Door codes\n\nfront 4417\n\n### Shed\n\nshed 4417\n\n## Car\n\nAFTER",
            "- 玄関のcodeは4417\n- 玄関のcode：4417\n- AFTER",
        ] {
            let note = note.replace("AFTER", after);
            let open = Open::of(&note);
            assert!(!open.text().contains("4417"), "{note}\n=> {}", open.text());
            let texts = memory::texts(&note);
            let last = texts.last().unwrap();
            assert!(last.said == after && open.has(last), "{note}");
            assert!(!open.place(last).concat().contains("4417"), "{note}");
        }
    }
}
