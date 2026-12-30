//! A page kept in the Saved extension for `POST /web/clip`, as the app keeps a
//! link sent from its capture box (`clients/app/src/saved.ts`): an item, its
//! text as a note in the folder "Saved", and a line in today's note.
use std::sync::{Arc, LazyLock};

use aquamarine_core::markdown::percent_decode;
use aquamarine_core::untrusted;
use axum::http::StatusCode;
use chrono::SecondsFormat;
use regex::Regex;
use serde_json::{Map, Value, json};
use sqlx::{Connection, PgConnection};
use url::Url;
use uuid::Uuid;

use super::{META_CHARS, SAVED_FOLDER, TITLE_CHARS, WebClipController, clip_body, cut, plain};
use crate::auth::Ctx;
use crate::changes::Changes;
use crate::routes::extension_records::{self, Narrow, Records};
use crate::routes::{client_ids, extensions, identity, journal, pages};
use crate::webhooks::Events;
use crate::{ApiError, AppState, time};

pub(super) const EXTENSION: &str = "saved";
const ITEMS: &str = "items";
/// The scope that lets a token keep an item.
pub(super) const SCOPE: &str = "write:extensions:saved";
/// Characters of an item's address, and of a title in an entry's line.
pub(super) const URL_CHARS: usize = 2_000;
const LINE_CHARS: usize = 120;

/// What reading a page gave: its facts as `save` answers them, or why there
/// is no text (`problem` in `community/saved/manifest.json`).
pub(super) struct Read {
    pub(super) facts: Map<String, Value>,
    pub(super) problem: Option<&'static str>,
}

impl Read {
    pub(super) fn failed(problem: &'static str) -> Self {
        Self {
            facts: Map::new(),
            problem: Some(problem),
        }
    }

    /// A page the member saw, or one fetched from `url` and answered by
    /// `answered`.
    pub(super) fn of(facts: Map<String, Value>, url: &Url, answered: &str) -> Self {
        let sign_in = |url: &Url| {
            static SIGN_IN: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new(r"(?i)(^|[/.])(log-?in|sign-?in|sso)([/.?]|$)").unwrap()
            });
            let host = url.host_str().unwrap_or_default();
            SIGN_IN.is_match(&format!("{host}{}", url.path()))
        };
        if Url::parse(answered).is_ok_and(|answered| sign_in(&answered)) && !sign_in(url) {
            return Self::failed("sign-in");
        }
        let empty = facts["markdown"]
            .as_str()
            .is_none_or(|text| text.trim().is_empty());
        Self {
            facts,
            problem: empty.then_some("no text"),
        }
    }

    fn text(&self, key: &str, limit: usize) -> Option<String> {
        let text = self.facts.get(key)?.as_str()?;
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        (!text.is_empty()).then(|| cut(text, limit))
    }

    fn markdown(&self) -> Option<&str> {
        match self.problem {
            None => self.facts.get("markdown")?.as_str(),
            Some(_) => None,
        }
    }
}

/// Why a fetch gave no page, from `web_fetch`'s sentence.
pub(super) fn problem_of(refused: &str) -> &'static str {
    static STATUS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"answered an error \((\d{3})").unwrap());
    match STATUS.captures(refused).map(|found| found[1].to_string()) {
        Some(status) if status == "404" || status == "410" => "not found",
        Some(status) if status == "401" || status == "402" => "sign-in",
        _ => "error",
    }
}

/// Some sites have each page after `#/` or `#!`.
fn hash_page(url: &Url) -> Option<&str> {
    url.fragment().filter(|part| part.starts_with(['/', '!']))
}

/// The form in which two addresses of one page are equal: `keyOf` in
/// `clients/app/src/saved_address.ts`.
fn key_of(url: &Url) -> String {
    let tracks = |name: &str| {
        let name = name.to_ascii_lowercase();
        name.starts_with("utm_") || name == "fbclid" || name == "gclid"
    };
    let mut url = url.clone();
    if url.query_pairs().any(|(name, _)| tracks(&name)) {
        let kept: Vec<(String, String)> = url
            .query_pairs()
            .filter(|(name, _)| !tracks(name))
            .map(|(name, value)| (name.into_owned(), value.into_owned()))
            .collect();
        url.query_pairs_mut().clear().extend_pairs(kept);
    }
    let mut key = url.host_str().unwrap_or_default().to_string();
    if let Some(port) = url.port() {
        key.push_str(&format!(":{port}"));
    }
    let path = url.path();
    key.push_str(path.strip_suffix('/').unwrap_or(path));
    if let Some(query) = url.query().filter(|query| !query.is_empty()) {
        key.push_str(&format!("?{query}"));
    }
    if let Some(part) = hash_page(&url) {
        key.push_str(&format!("#{part}"));
    }
    key
}

fn random(text: &str) -> bool {
    static UUID: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(^|[^\da-f])[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}([^\da-f]|$)").unwrap()
    });
    static RUN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9]{20,}").unwrap());
    static WORDS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_-]{20,}").unwrap());
    let digit = |run: &str| run.contains(|c: char| c.is_ascii_digit());
    UUID.is_match(text)
        || RUN
            .find_iter(text)
            .any(|run| digit(run.as_str()) && run.as_str().contains(|c: char| c.is_alphabetic()))
        || WORDS.find_iter(text).any(|run| {
            let run = run.as_str();
            digit(run)
                && run.contains(|c: char| c.is_ascii_lowercase())
                && run.contains(|c: char| c.is_ascii_uppercase())
                && run.matches(['-', '_']).count() < 3
        })
}

/// Whether the server may open the page: `mayRead` in
/// `clients/app/src/saved_address.ts`. An address that may open something
/// private by itself, such as a link to sign in once, is never fetched.
pub(super) fn may_read(url: &Url) -> bool {
    static SECRET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^(.*[-_])?(token|key|apikey|sig|signature|code|secret|password|passwd|pwd|auth|session|sid|otp|jwt|ticket)$|^x-(amz|goog)-",
        )
        .unwrap()
    });
    static LOCAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\.(local|localhost|internal|intranet|lan|home|corp|test|arpa|onion|ts\.net)$")
            .unwrap()
    });
    // The contract suite serves its pages from 127.0.0.1.
    let loopback = crate::site::test() && url.host_str() == Some("127.0.0.1");
    if hash_page(url).is_some() || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if !loopback {
        let Some(url::Host::Domain(host)) = url.host() else {
            return false;
        };
        let host = host.strip_suffix('.').unwrap_or(host);
        if url.scheme() != "https" || !host.contains('.') || LOCAL.is_match(host) {
            return false;
        }
    }
    !url.query_pairs()
        .any(|(name, value)| SECRET.is_match(&name) || random(&value))
        && !url.path().split('/').any(random)
}

fn site_of(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default();
    host.strip_prefix("www.").unwrap_or(host).to_string()
}

/// The title of an item whose page gave none.
fn address_title(url: &Url) -> String {
    let path = url.path();
    let path = path.strip_suffix('/').unwrap_or(path);
    let path = percent_decode(path).unwrap_or_else(|| path.to_string());
    cut(untrusted::clean(&format!("{}{path}", site_of(url))), 300)
}

/// `words` as a link to `target` in an entry: `recordLine` in
/// `clients/app/src/saved_address.ts`.
fn line(words: &str, target: &str) -> String {
    let flat = words.split_whitespace().collect::<Vec<_>>().join(" ");
    let short = if flat.chars().count() > LINE_CHARS {
        format!("{}…", cut(flat, LINE_CHARS - 1))
    } else {
        flat
    };
    // A number alone, as in "#12", is no tag.
    let tags = |after: std::iter::Peekable<std::str::Chars>| {
        after
            .take_while(|c| c.is_alphanumeric() || matches!(c, '_' | '/' | '-'))
            .any(|c| c.is_alphabetic() || c == '_')
    };
    let mut out = String::from("[");
    let mut chars = short.chars().peekable();
    while let Some(c) = chars.next() {
        let next = chars.peek().copied();
        match c {
            // The workspace reads tags, highlights and comments before
            // Markdown's escapes, as in `markdown::escaped`.
            '#' if tags(chars.clone()) => out.push_str("&#35;"),
            '=' if next == Some('=') => out.push_str("&#61;"),
            '%' if next == Some('%') => out.push_str("&#37;"),
            _ => {
                if "\\`*_[]<>#|~!".contains(c) {
                    out.push('\\');
                }
                out.push(c);
            }
        }
    }
    out.push_str("](");
    for c in target.chars() {
        match c {
            '(' => out.push_str("%28"),
            ')' => out.push_str("%29"),
            _ => out.push(c),
        }
    }
    out.push(')');
    out
}

/// The item's fields that a page gives: `factsOf` in
/// `clients/app/src/saved.ts`.
fn facts_of(read: &Read, url: &Url) -> Map<String, Value> {
    let kind = {
        let of = |key: &str| read.text(key, META_CHARS).unwrap_or_default();
        let kind = format!("{} {}", of("type"), of("schema_type"));
        let any = |names: &[&str]| names.iter().any(|name| kind.contains(name));
        if any(&["video", "VideoObject", "Movie", "Clip"]) {
            "video"
        } else if any(&["music", "Audio", "Podcast", "MusicRecording"]) {
            "sound"
        } else if any(&["photo", "ImageObject", "Photograph"]) {
            "photo"
        } else {
            "page"
        }
    };
    // Another site's address is no proof of the same page.
    let canonical = read.facts.get("canonical").and_then(Value::as_str);
    let canonical = canonical.filter(|address| {
        address.chars().count() <= URL_CHARS
            && Url::parse(address).is_ok_and(|address| site_of(&address) == site_of(url))
    });
    let published = read.text("published", 40).filter(|at| {
        at.get(..10)
            .is_some_and(|day| chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_ok())
    });
    Map::from_iter([
        (
            "site".to_string(),
            json!(
                read.text("site_name", 200)
                    .unwrap_or_else(|| cut(site_of(url), 200))
            ),
        ),
        ("author".to_string(), json!(read.text("author", 200))),
        ("published".to_string(), json!(published)),
        ("doi".to_string(), json!(read.text("doi", 200))),
        ("kind".to_string(), json!(kind)),
        ("canonical".to_string(), json!(canonical)),
    ])
}

/// The Saved items of the workspace; `None` when Saved isn't there.
async fn items(
    conn: &mut PgConnection,
    ctx: &Ctx<WebClipController>,
    state: &AppState,
) -> Result<Option<Records>, ApiError> {
    let account = ctx.account.id;
    let install = extensions::find(conn, account, EXTENSION).await?;
    let Some(install) = install.filter(|install| install.collection(ITEMS)) else {
        return Ok(None);
    };
    Ok(Some(Records {
        account_id: account,
        zone: ctx.zone,
        install,
        collection: ITEMS.into(),
        keys: None,
        at_rest: state.at_rest.clone(),
        merges: Arc::new(identity::standing(conn, account).await?),
    }))
}

/// Whether only a device can keep the page, as notes or the items are
/// end-to-end encrypted.
pub(super) async fn encrypted(conn: &mut PgConnection, account: Uuid) -> Result<bool, ApiError> {
    if crate::routes::sealed::current_version(conn, account, "pages")
        .await?
        .is_some()
    {
        return Ok(true);
    }
    let install = extensions::find(conn, account, EXTENSION).await?;
    Ok(install.is_some_and(|install| install.encrypted(ITEMS)))
}

/// Whether a request with this id was kept before. Its note has the id, and
/// so does the row of its line, when the page had a note already.
pub(super) async fn kept(
    conn: &mut PgConnection,
    ctx: &Ctx<WebClipController>,
    id: Uuid,
) -> Result<bool, ApiError> {
    if client_ids::made(conn, "pages", ctx.account.id, id).await? {
        return Ok(true);
    }
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM journal_entries \
         WHERE account_id = $1 AND user_id = $2 AND id = $3)",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(id)
    .fetch_one(conn)
    .await?)
}

/// Keeps the page at `url` and answers its item, its note and its title.
/// `title` is the tab's, for a page that gives none.
pub(super) async fn keep(
    conn: &mut PgConnection,
    ctx: &Ctx<WebClipController>,
    state: &AppState,
    id: Uuid,
    url: &Url,
    title: Option<&str>,
    read: &Read,
) -> Result<(Value, Vec<Events>), ApiError> {
    let account = ctx.account.id;
    // Two requests for one page would else each find no item.
    client_ids::xact_lock(conn, &format!("saved:{account}")).await?;
    let mut changes = Changes::new(account);
    let given = read
        .text("title", TITLE_CHARS)
        .or_else(|| plain(title.unwrap_or_default(), TITLE_CHARS));
    let words = address_title(url);
    let records = items(conn, ctx, state).await?;
    let known = match &records {
        Some(records) => known(conn, records, &key_of(url)).await?,
        None => None,
    };
    let was = |key: &str| {
        known
            .as_ref()
            .and_then(|(_, data)| data.get(key)?.as_str().map(str::to_string))
    };
    let title = was("title")
        .filter(|title| *title != words)
        .or_else(|| given.clone())
        .unwrap_or_else(|| words.clone());
    let had = match was("note").and_then(|id| Uuid::parse_str(&id).ok()) {
        Some(note) => note_state(conn, account, note).await?,
        None => None,
    };
    let note = match (had, read.markdown()) {
        (Some((note, archived)), _) => {
            if archived {
                // A publication that the archive took down stays down.
                pages::restore_page(
                    conn,
                    account,
                    &mut changes,
                    None,
                    &note.to_string(),
                    Some(false),
                )
                .await?;
            }
            Some(note)
        }
        (None, Some(markdown)) => {
            let folder = pages::top_folder(conn, account, None, &mut changes, SAVED_FOLDER).await?;
            let body = clip_body(url.as_str(), time::today(ctx.zone), markdown);
            let title = cut(title.clone(), TITLE_CHARS);
            Some(
                pages::create_note(
                    conn,
                    account,
                    &mut changes,
                    None,
                    Some(id),
                    folder,
                    &title,
                    &body,
                )
                .await?,
            )
        }
        (None, None) => None,
    };

    let mut data = Map::from_iter([
        ("status".to_string(), json!("unread")),
        ("archived".to_string(), Value::Null),
        (
            "saved_at".to_string(),
            json!(
                time::now()
                    .and_utc()
                    .to_rfc3339_opts(SecondsFormat::Millis, true)
            ),
        ),
    ]);
    if had.is_none() {
        // A device that still has to read a known item goes on doing so
        // where this read found no text.
        if note.is_some() || known.is_none() {
            data.extend(facts_of(read, url));
            data.insert("title".into(), json!(title));
            data.insert("note".into(), json!(note));
            data.insert("problem".into(), json!(read.problem));
            data.insert("wanted".into(), Value::Null);
        }
    }
    let item = match (&records, known) {
        (Some(records), Some((record, before))) => {
            let data = record.changed(records, &before, data);
            let saved = extension_records::save(conn, records, &mut changes, record, &before, data);
            Some(saved.await?.id)
        }
        (Some(records), None) => {
            data.insert("url".into(), json!(url.as_str()));
            data.insert("keys".into(), json!([key_of(url)]));
            data.retain(|_, value| !value.is_null());
            let made = extension_records::create(conn, records, &mut changes, data, None);
            Some(made.await?.id)
        }
        (None, _) => None,
    };
    let mut events = vec![changes.save(conn).await?];
    let target = item.map_or_else(
        || url.to_string(),
        |item| format!("aquamarine:{EXTENSION}/{item}"),
    );
    events.extend(write_line(conn, ctx, id, &line(&title, &target)).await?);
    Ok((
        json!({ "id": note, "item": item, "title": title, "source_url": url.as_str(), "untrusted": true }),
        events,
    ))
}

type Known = (extension_records::Record, Value);

/// The item known by `key`, first the one saved under it, locked until the
/// transaction ends.
async fn known(
    conn: &mut PgConnection,
    records: &Records,
    key: &str,
) -> Result<Option<Known>, ApiError> {
    let narrow = Narrow {
        filter: Some(json!({ "keys": [key] })),
        ..Narrow::default()
    };
    let rows =
        extension_records::search(conn, records, narrow, extension_records::LIST_LIMIT, 0).await?;
    let own = |row: &&Value| {
        row["data"]["url"]
            .as_str()
            .and_then(|url| Url::parse(url).ok())
            .is_some_and(|url| key_of(&url) == key)
    };
    let Some(id) = rows
        .iter()
        .find(own)
        .or(rows.first())
        .and_then(|row| row["id"].as_str())
        .and_then(|id| Uuid::parse_str(id).ok())
    else {
        return Ok(None);
    };
    // An app's change of the item comes wholly before or after.
    sqlx::query("SELECT 1 FROM extension_records WHERE id = $1 FOR UPDATE")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    match extension_records::find(conn, records, Some(&id.to_string())).await {
        Ok(record) => {
            let data = record.payload(records)?;
            Ok(Some((record, data)))
        }
        // Deleted meanwhile.
        Err(error) if error.status() == StatusCode::NOT_FOUND => Ok(None),
        Err(error) => Err(error),
    }
}

/// The note `id` and whether it is archived; `None` when it is gone.
async fn note_state(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<(Uuid, bool)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, archived_at IS NOT NULL FROM pages WHERE account_id = $1 AND id = $2",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(conn)
    .await
}

/// Puts `text` in today's note, or that of the meeting that is on, and keeps
/// the request's id. A note for today that is archived takes no line, and the
/// page is saved all the same.
async fn write_line(
    conn: &mut PgConnection,
    ctx: &Ctx<WebClipController>,
    id: Uuid,
    text: &str,
) -> Result<Option<Events>, ApiError> {
    let (account, user) = (ctx.account.id, ctx.user.id);
    let mut inner = conn.begin().await?;
    let mut changes = Changes::new(account);
    let written = journal::write(
        &mut inner,
        (account, user),
        ctx.zone,
        &mut changes,
        time::now(),
        text,
    );
    let (place, events) = match written.await {
        Ok(place) => {
            let events = changes.save(&mut inner).await?;
            inner.commit().await?;
            (Some(place), Some(events))
        }
        Err(error) if error.status() == StatusCode::CONFLICT => {
            inner.rollback().await?;
            (None, None)
        }
        Err(error) => return Err(error),
    };
    let (page, anchor) = place.unzip();
    // No `written_at`, so that it doesn't count against the phone's entries.
    sqlx::query(
        "INSERT INTO journal_entries (account_id, user_id, id, page_id, anchor, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(account)
    .bind(user)
    .bind(id)
    .bind(page)
    .bind(anchor)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(address: &str) -> Url {
        Url::parse(address).unwrap()
    }

    /// The cases of `clients/app/test/saved.test.ts`: an address with a secret
    /// in it that the server opened could be used up or give away a page.
    #[test]
    fn the_server_opens_no_address_that_may_be_private() {
        for open in [
            "https://en.wikipedia.org/wiki/Tide",
            "https://news.example/2026/12/03/why-the-sea-rises-and-falls-twice-a-day",
            "https://shop.example/item?id=48213&colour=blue",
            "https://video.example/watch?v=dQw4w9WgXcQ",
            "https://journal.example/doi/10.1234/tides.2026.00041",
        ] {
            assert!(may_read(&at(open)), "{open}");
        }
        for kept in [
            "http://tides.example/moon",
            "https://tides.example/#/moon",
            "https://ada:pass@tides.example/moon",
            "https://localhost/notes",
            "https://nas/films",
            "https://printer.local/",
            "https://wiki.corp/pay",
            "https://laptop.tail1234.ts.net/",
            "https://192.168.1.20/",
            "https://[fe80::1]/",
            "https://files.example/report?token=abc",
            "https://files.example/report?X-Amz-Signature=abc",
            "https://files.example/report?access_token=abc",
            "https://files.example/reset?code=123456",
            "https://files.example/report?x=9f8e7d6c5b4a39281706f5e4",
            "https://files.example/report?x=6f1c2a3b-4d5e-6f70-8192-a3b4c5d6e7f8",
            "https://files.example/report?x=1AbCdEf-GhIjKl_MnOpQrStUv",
            "https://docs.example/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit",
            "https://docs.example/share/6f1c2a3b-4d5e-6f70-8192-a3b4c5d6e7f8",
            "https://docs.example/Budget-6f1c2a3b-4d5e-6f70-8192-a3b4c5d6e7f8",
            "https://notes.example/Trip-plan-9f8e7d6c5b4a39281706f5e4d3c2b1a0",
        ] {
            assert!(!may_read(&at(kept)), "{kept}");
        }
    }

    /// The same page saved twice is one item, also when the app saved it.
    #[test]
    fn one_page_has_one_key() {
        let same = |one: &str, other: &str| key_of(&at(one)) == key_of(&at(other));
        let page = "https://tides.example/moon";
        assert_eq!(key_of(&at(page)), "tides.example/moon");
        for other in [
            "https://tides.example/moon#spring",
            "http://TIDES.example/moon/",
            "https://tides.example/moon?utm_source=mail&fbclid=1",
        ] {
            assert!(same(page, other), "{other}");
        }
        for other in [
            "https://tides.example/Moon",
            "https://www.tides.example/moon",
            "https://tides.example:8443/moon",
            "https://tides.example/moon?day=4",
        ] {
            assert!(!same(page, other), "{other}");
        }
        assert!(!same(
            "https://tides.example/#/moon",
            "https://tides.example/#/sun"
        ));
    }
}
