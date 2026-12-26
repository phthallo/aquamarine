//! `/pages` for plain pages, as `Api::V1::PagesController` and the `Page`
//! model serve them: notes, folders and sections, the daily note, archive
//! and restore with the page's publication, favourites and duplicates.
//!
//! A sealed page (`Sealed`, see `super::sealed`) is shown with its title and
//! body to an aqm_ token that carries the pages key, which also seals what
//! it writes; any other request sees blanks and the ciphertext, and may
//! send a ciphertext a device sealed in place of the title and body.
use std::collections::HashMap;

use aquamarine_core::markdown::publish;
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use chrono::{NaiveDate, NaiveDateTime};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::ai::agent;
use super::{agent_note, client_ids, sealed};
use crate::auth::{Controller, Ctx, Rule, Storage};
use crate::changes::{Changes, Maker};
use crate::key_ring::{KeySource, Keys};
use crate::params::{self, Params, Patch};
use crate::public_form::form;
use crate::webhooks::Events;
use crate::{ApiError, AppState, site, tags, time};

mod batch;
pub(crate) mod canvas;
pub(crate) mod publications;
pub(crate) mod text;
pub mod vault;
mod versions;
mod yaml;

pub(crate) use versions::NAME_MAX_CIPHERTEXT_BYTES;

pub struct PagesController;

impl Controller for PagesController {
    const PATH: &'static str = "pages";
    const READ: Rule = Rule::All(&["read:notes"]);
    const WRITE: Rule = Rule::All(&["write:notes"]);
    const KEY_TOKENS: bool = true;
    const STORAGE: Storage = Storage::Sealed;
}

/// `GET /pages` and `GET /pages/:id`, which a self-hosted runner reaches
/// too. `GET /pages/daily` may make a note, so it stays with
/// [`PagesController`].
pub struct PageReadsController;

impl Controller for PageReadsController {
    const PATH: &'static str = PagesController::PATH;
    const READ: Rule = PagesController::READ;
    const WRITE: Rule = PagesController::WRITE;
    const KEY_TOKENS: bool = PagesController::KEY_TOKENS;
    const STORAGE: Storage = Storage::Sealed;
    const RUNNER_READ: Rule = Rule::Own;
}

type PageCtx = Ctx<PagesController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/pages/daily", get(daily))
        .route("/pages", get(index).post(create))
        .route(
            "/pages/{id}",
            get(show).patch(update).put(update).delete(destroy),
        )
        .route("/pages/{id}/archive", post(archive))
        .route("/pages/{id}/restore", post(restore))
        .route("/pages/{id}/favorite", post(favorite))
        .route("/pages/{id}/duplicate", post(duplicate))
        .merge(publications::router())
        .merge(batch::router())
        .merge(versions::router())
}

const KINDS: &[&str] = &["page", "folder", "section", canvas::KIND];
/// Each list request costs the client a round trip, and the app loads every
/// note before its first screen.
const NOTE_LIMIT: i64 = 1000;
const MAX_OFFSET: i64 = 1_000_000;
const DAILY_FOLDER: &str = "Daily notes";
const DAILY_TEMPLATE: &str = "Daily note";
/// The top-level folder for the notes the app, the assistant and extensions
/// keep for themselves, such as the memory note. `SYSTEM_FOLDER` in the
/// app's store finds the same one.
const SYSTEM_FOLDER: &str = "System";

macro_rules! page_columns {
    ($body:literal) => {
        concat!(
            "id, account_id, parent_id, title, ",
            $body,
            ", icon, template, favorite, position, archived_at, updated_at, edited_at, aliases, \
             kind, link_titles, category, note_date, ciphertext, key_version, record_refs, draft"
        )
    };
}
const COLUMNS: &str = page_columns!("body");
/// The list leaves bodies out; a published note's body tells whether its
/// publication is stale.
const LISTED_COLUMNS: &str = page_columns!(
    "CASE WHEN EXISTS (SELECT 1 FROM publications pu WHERE pu.page_id = pages.id) \
     THEN body ELSE '' END AS body"
);

#[derive(Clone, PartialEq)]
struct PageRow {
    id: Uuid,
    parent_id: Option<Uuid>,
    title: String,
    body: String,
    icon: Option<String>,
    template: bool,
    favorite: bool,
    position: i32,
    archived_at: Option<NaiveDateTime>,
    updated_at: NaiveDateTime,
    /// When the content last changed; a move or reorder leaves it.
    edited_at: NaiveDateTime,
    aliases: Vec<String>,
    kind: String,
    link_titles: Vec<String>,
    category: Option<String>,
    note_date: Option<String>,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    record_refs: Vec<String>,
    /// Made by the AI and not yet kept: plain, also on a sealed page.
    draft: bool,
    /// The title and body columns of a sealed page the request opened,
    /// whose `title` and `body` then hold the opened text.
    stored: Option<(String, String)>,
}

impl PageRow {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            parent_id: row.try_get("parent_id")?,
            title: row.try_get("title")?,
            body: row.try_get("body")?,
            icon: row.try_get("icon")?,
            template: row.try_get("template")?,
            favorite: row.try_get("favorite")?,
            position: row.try_get("position")?,
            archived_at: row.try_get("archived_at")?,
            updated_at: row.try_get("updated_at")?,
            edited_at: row.try_get("edited_at")?,
            aliases: row.try_get("aliases")?,
            kind: row.try_get("kind")?,
            link_titles: row.try_get("link_titles")?,
            category: row.try_get("category")?,
            note_date: row.try_get("note_date")?,
            ciphertext: row.try_get("ciphertext")?,
            key_version: row.try_get("key_version")?,
            record_refs: row.try_get("record_refs")?,
            draft: row.try_get("draft")?,
            stored: None,
        })
    }

    /// A page as `Page.new` makes it, before attributes are assigned.
    fn new() -> Self {
        Self {
            id: Uuid::new_v4(),
            parent_id: None,
            title: String::new(),
            body: String::new(),
            icon: None,
            template: false,
            favorite: false,
            position: 0,
            archived_at: None,
            updated_at: time::now(),
            edited_at: time::now(),
            aliases: Vec::new(),
            kind: "page".into(),
            link_titles: Vec::new(),
            category: None,
            note_date: None,
            ciphertext: None,
            key_version: None,
            record_refs: Vec::new(),
            draft: false,
            stored: None,
        }
    }

    fn sealed(&self) -> bool {
        self.ciphertext
            .as_deref()
            .is_some_and(|c| !params::blank(c))
    }

    fn readable(&self) -> bool {
        !self.sealed() || self.stored.is_some()
    }

    /// `open_sealed`: a field the ciphertext does not hold keeps its column.
    fn open(&mut self, keys: Option<&Keys>) {
        let Some(fields) =
            sealed::open(keys, self.id, self.key_version, self.ciphertext.as_deref())
        else {
            return;
        };
        self.stored = Some((self.title.clone(), self.body.clone()));
        if let Some(title) = sealed::field(&fields, "title") {
            self.title = title;
        }
        if let Some(body) = sealed::field(&fields, "body") {
            self.body = body;
        }
    }

    /// The row as its columns hold it.
    fn columns(&self) -> PageRow {
        let mut row = self.clone();
        if let Some((title, body)) = row.stored.take() {
            row.title = title;
            row.body = body;
        }
        row
    }

    /// Whether what the note says differs, as against where it sits.
    fn content_differs(&self, other: &PageRow) -> bool {
        self.title != other.title
            || self.body != other.body
            || self.icon != other.icon
            || self.aliases != other.aliases
            || self.category != other.category
            || self.note_date != other.note_date
            || self.ciphertext != other.ciphertext
            || self.record_refs != other.record_refs
    }

    /// The names of the columns `after` changes from these, leaving out the
    /// page's place in a list. A sealed page's title and body are in its
    /// ciphertext, named `encrypted_text`.
    fn changed_fields(&self, after: &PageRow) -> Vec<&'static str> {
        [
            ("title", self.title != after.title),
            ("body", self.body != after.body),
            ("encrypted_text", self.ciphertext != after.ciphertext),
            ("parent_id", self.parent_id != after.parent_id),
            ("kind", self.kind != after.kind),
            ("icon", self.icon != after.icon),
            ("template", self.template != after.template),
            ("favorite", self.favorite != after.favorite),
            ("draft", self.draft != after.draft),
            ("archived_at", self.archived_at != after.archived_at),
            ("aliases", self.aliases != after.aliases),
            ("category", self.category != after.category),
            ("note_date", self.note_date != after.note_date),
        ]
        .into_iter()
        .filter(|(_, changed)| *changed)
        .map(|(name, _)| name)
        .collect()
    }

    fn container(&self) -> bool {
        matches!(self.kind.as_str(), "folder" | "section")
    }

    fn display_title(&self) -> &str {
        if params::blank(&self.title) {
            "Untitled"
        } else {
            &self.title
        }
    }

    /// `Page#rendered_body`.
    fn rendered_body(&self, title: &str, today: NaiveDate) -> String {
        self.body
            .replace("{{date}}", &today.to_string())
            .replace("{{title}}", title)
    }
}

async fn find(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<PageRow, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM pages WHERE account_id = $1 AND id = $2"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(PageRow::from_row(&row)?)
}

async fn reload(conn: &mut PgConnection, id: Uuid) -> Result<PageRow, ApiError> {
    let row = sqlx::query(&format!("SELECT {COLUMNS} FROM pages WHERE id = $1"))
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    Ok(PageRow::from_row(&row)?)
}

// ---------------------------------------------------------------------------
// Serializing

struct PublicationRow {
    slug: String,
    host: Option<String>,
    title: String,
    body: String,
    edited_at: NaiveDateTime,
    published_at: NaiveDateTime,
    expires_at: Option<NaiveDateTime>,
    taken_down_at: Option<NaiveDateTime>,
}

/// `Publication#stale?`: the page differs from the snapshot taken of it.
fn stale(page: &PageRow, title: &str, body: &str, edited_at: NaiveDateTime) -> bool {
    if !page.readable() {
        return page.edited_at > edited_at;
    }
    let snapshot = if page.kind == canvas::KIND {
        canvas::published(&page.body).body
    } else {
        publish::snapshot(&page.body)
    };
    page.display_title() != title || snapshot != body
}

pub(crate) fn live(
    taken_down_at: Option<NaiveDateTime>,
    expires_at: Option<NaiveDateTime>,
) -> bool {
    taken_down_at.is_none() && expires_at.is_none_or(|at| at > time::now())
}

/// `Publication#path`: under the domain's root, or `/p/` on this server.
fn path(slug: &str, host: Option<&str>) -> String {
    match host {
        Some(_) => format!("/{slug}"),
        None => format!("/p/{slug}"),
    }
}

/// `Api::V1::Serializer.serialize` for pages; `listed` drops the body and
/// ciphertext as `GET /pages` does.
async fn serialize_all(
    conn: &mut PgConnection,
    pages: &[PageRow],
    zone: Tz,
    listed: bool,
) -> Result<Vec<Value>, ApiError> {
    let ids: Vec<Uuid> = pages.iter().map(|p| p.id).collect();
    let tags = tags::names(conn, "Page", &ids).await?;
    let mut publications: HashMap<Uuid, PublicationRow> = HashMap::new();
    let rows = sqlx::query(
        "SELECT p.page_id, p.slug, d.host, p.title, p.body, p.edited_at, p.published_at, \
         p.expires_at, p.taken_down_at FROM publications p \
         LEFT JOIN publishing_domains d ON d.id = p.domain_id WHERE p.page_id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    for row in rows {
        publications.insert(
            row.try_get("page_id")?,
            PublicationRow {
                slug: row.try_get("slug")?,
                host: row.try_get("host")?,
                title: row.try_get("title")?,
                body: row.try_get("body")?,
                edited_at: row.try_get("edited_at")?,
                published_at: row.try_get("published_at")?,
                expires_at: row.try_get("expires_at")?,
                taken_down_at: row.try_get("taken_down_at")?,
            },
        );
    }
    let closed = form::closed(conn, &ids).await?;
    // Set only in workspaces with more than one member (`mark_editor`).
    let editors: HashMap<Uuid, (Uuid, String)> = sqlx::query_as(
        "SELECT p.id, u.id, u.name FROM pages p JOIN users u ON u.id = p.edited_by \
         WHERE p.id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|(page, user, name): (Uuid, Uuid, String)| (page, (user, name)))
    .collect();
    let instructing = agent_note::instructing(conn, &ids).await?;
    let uuid = |id: Option<Uuid>| id.map(|id| id.to_string());
    let at = |at: Option<NaiveDateTime>| at.map(|at| time::json(at, zone));
    Ok(pages
        .iter()
        .map(|page| {
            let publication = publications.get(&page.id).map(|p| {
                let mut out = json!({
                    "path": path(&p.slug, p.host.as_deref()),
                    "domain": p.host,
                    "live": live(p.taken_down_at, p.expires_at),
                    "stale": stale(page, &p.title, &p.body, p.edited_at),
                    "published_at": time::json(p.published_at, zone),
                });
                if closed.contains(&page.id) {
                    out["closed"] = json!(true);
                }
                out
            });
            let mut out = json!({
                "id": page.id.to_string(),
                "kind": page.kind,
                "title": page.title,
                "icon": page.icon,
                "body": page.body,
                "parent_id": uuid(page.parent_id),
                "position": page.position,
                "template": page.template,
                "favorite": page.favorite,
                "draft": page.draft,
                "archived_at": at(page.archived_at),
                "updated_at": time::json(page.updated_at, zone),
                "edited_at": time::json(page.edited_at, zone),
                "tags": tags.get(&page.id).cloned().unwrap_or_default(),
                "links": page.link_titles,
                "aliases": page.aliases,
                "category": page.category,
                "date": page.note_date,
                "publication": publication,
            });
            let map = out.as_object_mut().expect("an object");
            if !page.readable() {
                // A sealed field the request cannot open is null, never blank.
                let presence = |s: &str| (!params::blank(s)).then(|| s.to_string());
                map.insert("title".into(), json!(presence(&page.title)));
                map.insert("body".into(), json!(presence(&page.body)));
                map.insert("ciphertext".into(), json!(page.ciphertext));
                map.insert("key_version".into(), json!(page.key_version));
            }
            if let Some((user, name)) = editors.get(&page.id) {
                map.insert(
                    "edited_by".into(),
                    json!({ "id": user.to_string(), "name": name }),
                );
            }
            if let Some((_, approved)) = instructing.filter(|(id, _)| *id == page.id) {
                map.insert("agent_instructions".into(), json!(true));
                if !approved {
                    map.insert("agent_instructions_changed".into(), json!(true));
                }
            }
            if listed {
                map.remove("body");
                map.remove("ciphertext");
            }
            out
        })
        .collect())
}

async fn serialize(conn: &mut PgConnection, page: &PageRow, zone: Tz) -> Result<Value, ApiError> {
    Ok(serialize_all(conn, std::slice::from_ref(page), zone, false)
        .await?
        .remove(0))
}

// ---------------------------------------------------------------------------
// Saving

/// A page being saved, as `Page#save!` runs its callbacks.
/// What a page write may set.
#[derive(Deserialize, Default)]
#[serde(default)]
struct PagePatch {
    parent_id: Patch<String>,
    title: Patch<String>,
    body: Patch<String>,
    kind: Patch<String>,
    icon: Patch<String>,
    position: Patch<i32>,
    template: Patch<bool>,
    favorite: Patch<bool>,
    // Set when the AI makes the note (by the device where notes are
    // sealed); Keep clears it.
    draft: Patch<bool>,
    tag_names: Patch<String>,
}

/// Sets a field that cannot be null; whether the request sent null for it.
fn required<T>(patch: Patch<T>, field: &mut T) -> bool {
    match patch.sent() {
        Some(Some(value)) => *field = value,
        Some(None) => return true,
        None => {}
    }
    false
}

struct Save {
    page: PageRow,
    /// The row as it was; `None` for a new page.
    before: Option<PageRow>,
    /// `tag_names=`: the names to replace the tags with.
    tag_names: Option<String>,
    /// A null or out-of-range value sent for a column that cannot hold it,
    /// which the database refuses once the model's validations pass.
    unstorable: bool,
    /// A device sent the title and body sealed (`assign_ciphertext`).
    client_sealed: bool,
    /// `keep_version=`: the replaced text becomes a version even when one
    /// was kept a moment ago.
    keep_version: bool,
    /// `typed=`: the member had the whole text before them and saved it, which
    /// approves all of it as their agent instructions. The app's own changes to
    /// a note, such as a renamed link, don't send it.
    typed: bool,
}

impl Save {
    fn create(page: PageRow) -> Self {
        Self {
            page,
            before: None,
            tag_names: None,
            unstorable: false,
            client_sealed: false,
            keep_version: false,
            typed: false,
        }
    }

    fn update(page: PageRow) -> Self {
        Self {
            before: Some(page.clone()),
            page,
            tag_names: None,
            unstorable: false,
            client_sealed: false,
            keep_version: false,
            typed: false,
        }
    }

    /// `assign_sealed` and `Page#assign_sealed_body`: the device parsed the
    /// body before sealing it and sends what the derived columns hold.
    fn assign_sealed(&mut self, params: &Params) -> Result<(), ApiError> {
        let Some((ciphertext, version)) = sealed::client_ciphertext(params, &["title", "body"])?
        else {
            return Ok(());
        };
        self.client_sealed = true;
        let page = &mut self.page;
        page.title.clear();
        page.body.clear();
        page.stored = None;
        page.ciphertext = Some(ciphertext);
        page.key_version = Some(version);
        page.link_titles.clear();
        page.aliases.clear();
        let presence = |key: &str| {
            params
                .get(key)
                .map(params::to_s)
                .filter(|s| !params::blank(s))
        };
        page.category = presence("category");
        page.note_date = presence("date");
        if let Some(names) = params.get("tag_names").filter(|v| !v.is_null()) {
            self.tag_names = Some(params::to_s(names));
        }
        Ok(())
    }

    /// `page_params` (and `kind` on create) assigned to the page.
    async fn assign(
        &mut self,
        conn: &mut PgConnection,
        account: Uuid,
        params: &Params,
        with_kind: bool,
    ) -> Result<(), ApiError> {
        // `page_params` looks the parent up before anything is assigned.
        let p: PagePatch = params.parse()?;
        if let Some(parent) = p.parent_id.sent() {
            self.page.parent_id = match params::filled(parent) {
                Some(id) => Some(find(conn, account, &id).await?.id),
                None => None,
            };
        }
        let page = &mut self.page;
        // A null for a column that cannot hold one.
        let mut unstorable = required(p.title, &mut page.title);
        unstorable |= required(p.body, &mut page.body);
        if with_kind {
            unstorable |= required(p.kind, &mut page.kind);
        }
        p.icon.set(&mut page.icon);
        unstorable |= required(p.position, &mut page.position);
        unstorable |= required(p.template, &mut page.template);
        unstorable |= required(p.favorite, &mut page.favorite);
        unstorable |= required(p.draft, &mut page.draft);
        if let Some(names) = p.tag_names.sent() {
            self.tag_names = Some(names.unwrap_or_default());
        }
        self.unstorable |= unstorable;
        Ok(())
    }

    /// Runs the save, noting what it changed in `changes`; answers the saved
    /// page.
    async fn run(
        mut self,
        conn: &mut PgConnection,
        account: Uuid,
        changes: &mut Changes,
        keys: Option<&Keys>,
    ) -> Result<PageRow, ApiError> {
        let stamp = time::now();
        let current = sealed::current_version(conn, account, SEALED).await?;
        let sealing = current.is_some();
        let sealed_field_changed = match &self.before {
            Some(before) => before.title != self.page.title || before.body != self.page.body,
            None => !self.page.title.is_empty() || !self.page.body.is_empty(),
        };
        // `require_key_for_sealed_change`; `seal_fields` then seals the text
        // under the current key.
        let mut seal_under = None;
        if !self.client_sealed && sealed_field_changed && (self.page.sealed() || sealing) {
            let version = current.and_then(|v| i32::try_from(v).ok());
            if !keys.is_some_and(|keys| keys.holds(version)) {
                return Err(locked(&sealed::locked_message(SEALED)));
            }
            seal_under = version;
        }
        let mut tag_ids: Option<Vec<Uuid>> = None;
        if let Some(names) = &self.tag_names {
            let ids = tags::find_or_create(conn, changes, account, &tags::split(names)).await?;
            tag_ids = Some(unique(ids));
        }
        let body_changed = match &self.before {
            Some(before) => before.body != self.page.body,
            None => !self.page.body.is_empty(),
        };
        if body_changed && !self.client_sealed {
            // Links and aliases name other notes, so a sealed page keeps none.
            // A canvas has no frontmatter or tags of its own; its links are
            // its note cards and the links in its text cards.
            let canvas = self.page.kind == canvas::KIND;
            // A note card names its note by path; the note's id is kept
            // with it when exactly one note is at that path.
            if canvas && canvas::problem(&self.page.body).is_none() {
                let paths = canvas::unlinked_note_paths(&self.page.body);
                if !paths.is_empty() {
                    let found = vault::only_note_at(conn, account, &paths).await?;
                    if let Some(body) = canvas::with_pages(&self.page.body, &found) {
                        self.page.body = body;
                    }
                }
            }
            let parsed = if canvas {
                text::Parsed {
                    link_titles: canvas::link_titles(&self.page.body),
                    category: None,
                    aliases: Vec::new(),
                    tag_names: Vec::new(),
                }
            } else {
                text::parse(&self.page.body)
            };
            self.page.link_titles = if sealing {
                Vec::new()
            } else {
                parsed.link_titles
            };
            self.page.category = parsed.category;
            self.page.aliases = if sealing { Vec::new() } else { parsed.aliases };
            if !parsed.tag_names.is_empty() {
                let mut ids = match tag_ids.take() {
                    Some(ids) => ids,
                    None => current_tags(conn, self.page.id).await?,
                };
                ids.extend(tags::find_or_create(conn, changes, account, &parsed.tag_names).await?);
                tag_ids = Some(unique(ids));
            }
        }
        if sealed_field_changed && !self.client_sealed {
            let page = &mut self.page;
            page.note_date = (page.kind != canvas::KIND)
                .then(|| text::note_date(&page.body))
                .flatten();
            // The date is stored in plain text, so an encrypted title is
            // never copied to it.
            if page.note_date.is_none()
                && page.kind == "page"
                && !page.template
                && !page.sealed()
                && !sealing
                && text::is_day(&page.title)
            {
                page.note_date = Some(page.title.clone());
            }
        }
        let ciphertext_changed = match &self.before {
            Some(before) => before.ciphertext != self.page.ciphertext,
            None => self.page.ciphertext.is_some(),
        };
        if body_changed || ciphertext_changed {
            self.page.record_refs = if self.page.sealed() || sealing {
                Vec::new()
            } else if self.page.kind == canvas::KIND {
                text::record_refs(&canvas::markdown(&self.page.body))
            } else {
                text::record_refs(&self.page.body)
            };
        }
        let mut errors = Vec::new();
        if self.client_sealed {
            let ciphertext = self.page.ciphertext.as_deref().unwrap_or_default();
            let version = self.page.key_version.unwrap_or_default();
            errors.extend(sealed::ciphertext_problem(
                SEALED, current, ciphertext, version,
            )?);
        }
        errors.extend(validate(conn, &self.page).await?);
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        if self.unstorable {
            return Err(params::invalid(&[
                "Title, body, kind, position, template, favorite or draft has a value of the wrong type"
                    .to_string(),
            ]));
        }
        let page = &self.page;
        // What the columns get: the text sealed, or a page this request
        // opened keeps its stored columns.
        let mut row = page.columns();
        if let Some(version) = seal_under {
            let text = [("title", page.title.as_str()), ("body", page.body.as_str())];
            row.ciphertext = Some(sealed::seal(keys, SEALED, page.id, version, &text)?);
            row.key_version = Some(version);
            row.title.clear();
            row.body.clear();
        }
        let before_columns = self.before.as_ref().map(PageRow::columns);
        let rewritten = before_columns.as_ref().is_some_and(|before| {
            (&before.title, &before.body, &before.ciphertext)
                != (&row.title, &row.body, &row.ciphertext)
                || (before.parent_id, before.archived_at) != (row.parent_id, row.archived_at)
        });
        if rewritten {
            agent_note::guard(conn, account, &[row.id]).await?;
        }
        // The choice outlasts its note, whose id agents have read.
        if before_columns.is_none()
            && !agent_note::chosen(conn, account, &[row.id])
                .await?
                .is_empty()
        {
            return Err(client_ids::deleted());
        }
        let key_changed = match &before_columns {
            Some(before) => {
                before.ciphertext != row.ciphertext || before.key_version != row.key_version
            }
            None => row.ciphertext.is_some() || row.key_version.is_some(),
        };
        if key_changed || sealed_field_changed {
            let plain = row.title.is_empty() && row.body.is_empty();
            sealed::match_current_key(
                conn,
                account,
                SEALED,
                row.ciphertext.as_deref(),
                row.key_version,
                plain,
            )
            .await?;
        }
        match &before_columns {
            None => {
                row.updated_at = stamp;
                row.edited_at = stamp;
                insert(conn, account, &row, stamp).await?;
                mark_editor(conn, account, row.id).await?;
                changes.created("Page", row.id);
            }
            Some(before) => {
                let mut compare = before.clone();
                compare.updated_at = row.updated_at;
                compare.edited_at = row.edited_at;
                if compare != row {
                    row.updated_at = stamp;
                    if before.content_differs(&row) {
                        row.edited_at = stamp;
                        mark_editor(conn, account, row.id).await?;
                    }
                    versions::keep(conn, account, before, &row, stamp, self.keep_version).await?;
                    update_row(conn, &row).await?;
                    if before.body != row.body {
                        let before = (!self.typed).then_some(before.body.as_str());
                        agent_note::approve(conn, account, row.id, before, &row.body).await?;
                    }
                }
                // Rails records an update even when nothing changed.
                changes.updated("Page", row.id);
                changes.changed_fields("Page", row.id, &before.changed_fields(&row));
            }
        }
        if let Some(ids) = tag_ids {
            // A workflow's `tag {added}` condition reads this field.
            if before_columns.is_some() {
                let had = current_tags(conn, row.id).await?;
                if ids.iter().any(|id| !had.contains(id)) {
                    changes.changed_fields("Page", row.id, &["tags"]);
                }
            }
            tags::replace(conn, account, "Page", row.id, &ids).await?;
        }
        let links_changed = match &self.before {
            Some(before) => before.body != page.body || before.link_titles != page.link_titles,
            None => body_changed || !page.link_titles.is_empty(),
        };
        if links_changed {
            refresh_links(conn, account, &row, stamp).await?;
        }
        let mut saved = reload(conn, row.id).await?;
        saved.open(keys);
        Ok(saved)
    }
}

/// Records the member whose request changed the page's title or body, in a
/// workspace with more than one member. A change with no member behind it,
/// such as a workflow's, or one in a workspace of one, clears it.
async fn mark_editor(conn: &mut PgConnection, account: Uuid, page: Uuid) -> Result<(), ApiError> {
    let identity = crate::changes::current_writer().map(|w| w.identity);
    sqlx::query(
        "UPDATE pages SET edited_by = (SELECT u.id FROM users u \
         JOIN memberships m ON m.user_id = u.id AND m.account_id = $2 \
         WHERE u.identity_id = $3 \
         AND (SELECT count(*) FROM memberships WHERE account_id = $2) > 1 LIMIT 1) \
         WHERE id = $1",
    )
    .bind(page)
    .bind(account)
    .bind(identity)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The collection pages are sealed under.
const SEALED: &str = "pages";

fn unique(ids: Vec<Uuid>) -> Vec<Uuid> {
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

/// `ExtensionRecord::Locked` as the API renders it.
pub(crate) fn locked(message: &str) -> ApiError {
    ApiError::with(
        StatusCode::FORBIDDEN,
        json!({ "error": message, "locked": true }),
    )
}

/// `Page`'s validations, in the order Rails runs them.
async fn validate(conn: &mut PgConnection, page: &PageRow) -> Result<Vec<String>, ApiError> {
    let mut errors = Vec::new();
    if page.title.chars().count() > 200 {
        errors.push("Title is too long (maximum is 200 characters)".to_string());
    }
    if page.icon.as_deref().is_some_and(|i| i.chars().count() > 8) {
        errors.push("Icon is too long (maximum is 8 characters)".to_string());
    }
    if !KINDS.contains(&page.kind.as_str()) {
        errors.push("Kind is not included in the list".to_string());
    }
    if page.kind == canvas::KIND
        && let Some(problem) = canvas::problem(&page.body)
    {
        errors.push(format!("Body is not a JSON Canvas: it {problem}"));
    }
    let Some(parent_id) = page.parent_id else {
        return Ok(errors);
    };
    let parent = sqlx::query("SELECT kind, parent_id FROM pages WHERE id = $1")
        .bind(parent_id)
        .fetch_optional(&mut *conn)
        .await?;
    let Some(parent) = parent else {
        return Ok(errors);
    };
    let parent_kind: String = parent.try_get("kind")?;
    let grandparent: Option<Uuid> = parent.try_get("parent_id")?;
    if parent_id == page.id {
        errors.push("Parent cannot be the page itself".to_string());
    }
    // Every page above the parent's parent. CYCLE ends the walk on a loop
    // already in the table.
    let descendant: bool = sqlx::query_scalar(
        "WITH RECURSIVE up(id, parent_id) AS ( \
           SELECT id, parent_id FROM pages WHERE id = $1 \
           UNION ALL SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id) \
           CYCLE id SET is_cycle USING path \
         SELECT EXISTS (SELECT 1 FROM up WHERE id = $2)",
    )
    .bind(grandparent)
    .bind(page.id)
    .fetch_one(&mut *conn)
    .await?;
    if descendant {
        errors.push("Parent cannot be one of its own subpages".to_string());
    }
    if parent_kind == canvas::KIND {
        errors.push("Parent cannot be a canvas".to_string());
    }
    if page.kind == "section" {
        errors.push("Parent must be empty for a section".to_string());
    } else if page.kind == "folder" && parent_kind == "page" {
        errors.push("Parent of a folder must be a folder or section".to_string());
    }
    Ok(errors)
}

async fn insert(
    conn: &mut PgConnection,
    account: Uuid,
    page: &PageRow,
    stamp: NaiveDateTime,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO pages (id, account_id, parent_id, title, body, icon, template, favorite, \
         position, archived_at, aliases, kind, link_titles, category, note_date, record_refs, \
         ciphertext, key_version, created_at, updated_at, edited_at, draft) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $18, \
         $19, $17, $17, $17, $20)",
    )
    .bind(page.id)
    .bind(account)
    .bind(page.parent_id)
    .bind(&page.title)
    .bind(&page.body)
    .bind(&page.icon)
    .bind(page.template)
    .bind(page.favorite)
    .bind(page.position)
    .bind(page.archived_at)
    .bind(&page.aliases)
    .bind(&page.kind)
    .bind(&page.link_titles)
    .bind(&page.category)
    .bind(&page.note_date)
    .bind(&page.record_refs)
    .bind(stamp)
    .bind(&page.ciphertext)
    .bind(page.key_version)
    .bind(page.draft)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn update_row(conn: &mut PgConnection, page: &PageRow) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE pages SET parent_id = $2, title = $3, body = $4, icon = $5, template = $6, \
         favorite = $7, position = $8, archived_at = $9, aliases = $10, link_titles = $11, \
         category = $12, note_date = $13, record_refs = $14, updated_at = $15, ciphertext = $16, \
         key_version = $17, edited_at = $18, draft = $19 WHERE id = $1",
    )
    .bind(page.id)
    .bind(page.parent_id)
    .bind(&page.title)
    .bind(&page.body)
    .bind(&page.icon)
    .bind(page.template)
    .bind(page.favorite)
    .bind(page.position)
    .bind(page.archived_at)
    .bind(&page.aliases)
    .bind(&page.link_titles)
    .bind(&page.category)
    .bind(&page.note_date)
    .bind(&page.record_refs)
    .bind(page.updated_at)
    .bind(&page.ciphertext)
    .bind(page.key_version)
    .bind(page.edited_at)
    .bind(page.draft)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn current_tags(conn: &mut PgConnection, page: Uuid) -> Result<Vec<Uuid>, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT tag_id FROM taggings WHERE taggable_type = 'Page' AND taggable_id = $1 \
         ORDER BY created_at, id",
    )
    .bind(page)
    .fetch_all(&mut *conn)
    .await?)
}

/// A note's title as its file in the workspace folder is named, lowercased
/// (`file_name` in aquamarine-core), for links that name the file.
const FILE_NAME: &str = "LOWER(BTRIM(TRANSLATE(title, '\\/:*?\"<>|', '---------')))";

/// SQL that holds when the note in `pages` is the one the lowercased link
/// name `key` goes to: by title or alias, then by file name, then either
/// without a trailing " (N)", which the workspace folder adds to a second
/// file of the same name.
pub(crate) fn link_match(key: &str) -> String {
    let plain = format!("regexp_replace({key}, ' \\(\\d+\\)$', '')");
    format!(
        "(LOWER(title) = {key} OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE LOWER(a) = {key}) \
         OR {FILE_NAME} = {key} OR LOWER(title) = {plain} OR {FILE_NAME} = {plain})"
    )
}

/// The order of [`link_match`]'s ways of matching, best first.
pub(crate) fn link_rank(key: &str) -> String {
    format!(
        "CASE WHEN LOWER(title) = {key} OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE LOWER(a) = {key}) \
         THEN 0 WHEN {FILE_NAME} = {key} THEN 1 ELSE 2 END"
    )
}

/// `Page#refresh_links`: a link row to the first active note titled or
/// aliased as each `[[link]]`, by id as `.first` orders them, or whose file
/// a Markdown link names. A canvas links the notes its cards show.
async fn refresh_links(
    conn: &mut PgConnection,
    account: Uuid,
    page: &PageRow,
    stamp: NaiveDateTime,
) -> Result<(), ApiError> {
    let titles: Vec<String> = if page.sealed() {
        Vec::new()
    } else if page.kind == canvas::KIND {
        canvas::link_titles(&page.body)
            .iter()
            .map(|title| title.to_lowercase())
            .collect()
    } else {
        text::wikilink_titles(&page.body)
            .iter()
            .map(|title| title.to_lowercase())
            .collect()
    };
    // A name ending ".canvas" goes only to a canvas; any other name goes to
    // a note before a canvas of the same name, as Obsidian resolves it.
    let wants_canvas: Vec<bool> = titles
        .iter()
        .map(|title| canvas::link_name(title).len() < title.len())
        .collect();
    let titles: Vec<String> = titles
        .iter()
        .map(|title| canvas::link_name(title).to_string())
        .collect();
    let mut targets: Vec<Uuid> = Vec::new();
    if !titles.is_empty() {
        // The same matches and order as [`link_match`] and [`link_rank`],
        // reading the workspace's notes once for all the links.
        let found: Vec<Uuid> = sqlx::query_scalar(&format!(
            "WITH link AS (SELECT name, regexp_replace(name, ' \\(\\d+\\)$', '') AS plain, canvas, n \
             FROM unnest($2::text[], $3::bool[]) WITH ORDINALITY l(name, canvas, n)), \
             note AS MATERIALIZED (SELECT id, kind, LOWER(title) AS title, {FILE_NAME} AS file, aliases \
             FROM pages WHERE account_id = $1 AND archived_at IS NULL AND kind IN ('page', 'canvas')), \
             named AS MATERIALIZED (SELECT id, kind, title AS name, 0 AS rank, true AS plain FROM note \
             UNION ALL SELECT id, kind, file, 1, true FROM note WHERE file <> title \
             UNION ALL SELECT id, kind, LOWER(a), 0, false FROM note, unnest(aliases) a), \
             found AS (SELECT l.n, l.canvas, m.id, m.kind, m.rank FROM link l \
             JOIN named m ON m.name = l.name \
             UNION ALL SELECT l.n, l.canvas, m.id, m.kind, 2 FROM link l \
             JOIN named m ON m.name = l.plain AND m.plain), \
             best AS (SELECT DISTINCT ON (n) n, id FROM found WHERE kind = 'canvas' OR NOT canvas \
             ORDER BY n, rank, kind <> 'page', id) \
             SELECT id FROM best ORDER BY n"
        ))
        .bind(account)
        .bind(&titles)
        .bind(&wants_canvas)
        .fetch_all(&mut *conn)
        .await?;
        for target in found {
            if !targets.contains(&target) {
                targets.push(target);
            }
        }
    }
    sqlx::query("DELETE FROM page_links WHERE source_page_id = $1 AND target_page_id <> ALL($2)")
        .bind(page.id)
        .bind(&targets)
        .execute(&mut *conn)
        .await?;
    if !targets.is_empty() {
        sqlx::query(
            "INSERT INTO page_links (account_id, source_page_id, target_page_id, created_at, updated_at) \
             SELECT $1, $2, t.id, $4, $4 FROM unnest($3::uuid[]) WITH ORDINALITY t(id, n) ORDER BY n \
             ON CONFLICT (source_page_id, target_page_id) DO NOTHING",
        )
        .bind(account)
        .bind(page.id)
        .bind(&targets)
        .bind(stamp)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Links again every plain page whose links name one of `titles`, so a link
/// written before the note it names, such as in an earlier batch of an
/// import, now goes to it.
async fn refresh_links_to(
    conn: &mut PgConnection,
    account: Uuid,
    titles: &[String],
    stamp: NaiveDateTime,
) -> Result<(), ApiError> {
    let names: Vec<String> = titles.iter().map(|t| t.to_lowercase()).collect();
    if names.is_empty() {
        return Ok(());
    }
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM pages WHERE account_id = $1 AND archived_at IS NULL \
         AND ciphertext IS NULL AND EXISTS (SELECT 1 FROM unnest(link_titles) l WHERE LOWER(l) = ANY($2))"
    ))
    .bind(account)
    .bind(&names)
    .fetch_all(&mut *conn)
    .await?;
    for row in &rows {
        refresh_links(conn, account, &PageRow::from_row(row)?, stamp).await?;
    }
    Ok(())
}

/// `Tracked#announce_change`, which a publication's commit sends for its
/// page after the page's own change row. `maker` is who made the change
/// that is announced: a row logged as a person's would start the workflows
/// that the app's own AI must not start.
pub(crate) async fn announce(
    conn: &mut PgConnection,
    account: Uuid,
    page: Uuid,
    maker: &Maker,
) -> Result<Events, ApiError> {
    let mut changes = Changes::by(account, maker);
    changes.updated("Page", page);
    Ok(changes.save(conn).await?)
}

/// The page as a webhook payload carries it, in UTC; `None` once deleted.
pub(crate) async fn webhook_record(
    conn: &mut PgConnection,
    id: Uuid,
) -> Result<Option<String>, ApiError> {
    let Some(row) = sqlx::query(&format!("SELECT {COLUMNS} FROM pages WHERE id = $1"))
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Ok(None);
    };
    let page = serialize(conn, &PageRow::from_row(&row)?, Tz::UTC).await?;
    Ok(Some(page.to_string()))
}

// ---------------------------------------------------------------------------
// Routes

pub(crate) fn json_response(status: StatusCode, value: Value) -> Response {
    (status, axum::Json(value)).into_response()
}

/// `GET /pages`: active pages, or all with `archived`. Without `reference`
/// or `q`, every folder and section comes first on the first page (offset
/// 0), unordered as Rails loads them; notes come `NOTE_LIMIT` at a time, newest
/// first, from `offset`.
async fn index(
    ctx: Ctx<PageReadsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    let offset = params.text("offset");
    let offset = if !offset.is_empty() && offset.bytes().all(|b| b.is_ascii_digit()) {
        offset.parse::<i64>().unwrap_or(MAX_OFFSET).min(MAX_OFFSET)
    } else {
        0
    };
    let scope = if params.present("archived") {
        ""
    } else {
        "AND archived_at IS NULL"
    };
    let mut conn = state.pool.acquire().await?;
    let notes = |filter: &str| {
        format!(
            "SELECT {LISTED_COLUMNS} FROM pages WHERE account_id = $1 {scope} AND kind IN ('page', 'canvas') \
             {filter} ORDER BY updated_at DESC, id LIMIT {NOTE_LIMIT} OFFSET {offset}"
        )
    };
    let rows = if params.present("reference") {
        sqlx::query(&notes("AND record_refs @> ARRAY[$2]::varchar[]"))
            .bind(ctx.account.id)
            .bind(params.text("reference"))
            .fetch_all(&mut *conn)
            .await?
    } else if params.present("q") {
        let like = format!("%{}%", like_escape(params::strip(&params.text("q"))));
        sqlx::query(&notes(&format!(
            "AND (title ILIKE $2 OR {} ILIKE $2)",
            canvas::SEARCHED_BODY
        )))
        .bind(ctx.account.id)
        .bind(like)
        .fetch_all(&mut *conn)
        .await?
    } else {
        let mut rows = if offset == 0 {
            sqlx::query(&format!(
                "SELECT {LISTED_COLUMNS} FROM pages WHERE account_id = $1 {scope} \
                 AND kind IN ('folder', 'section')"
            ))
            .bind(ctx.account.id)
            .fetch_all(&mut *conn)
            .await?
        } else {
            Vec::new()
        };
        rows.extend(
            sqlx::query(&notes(""))
                .bind(ctx.account.id)
                .fetch_all(&mut *conn)
                .await?,
        );
        rows
    };
    let mut pages = rows
        .iter()
        .map(PageRow::from_row)
        .collect::<Result<Vec<_>, _>>()?;
    let keys = ring(&mut conn, &ctx).await?;
    pages.iter_mut().for_each(|p| p.open(keys.as_ref()));
    let out = serialize_all(&mut conn, &pages, ctx.zone, true).await?;
    Ok(json_response(StatusCode::OK, Value::Array(out)))
}

/// The pages keys the request's aqm_ token carries.
pub(crate) async fn ring<C>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
) -> Result<Option<Keys>, ApiError> {
    sealed::keys(conn, KeySource::Token(&ctx.session), ctx.account.id, SEALED).await
}

/// `set_page`, opening a sealed page with the request's keys.
async fn find_opened<C>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    keys: Option<&Keys>,
    id: &str,
) -> Result<PageRow, ApiError> {
    let mut page = find(conn, ctx.account.id, id).await?;
    page.open(keys);
    Ok(page)
}

/// `sanitize_sql_like`.
pub(crate) fn like_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

async fn show(
    ctx: Ctx<PageReadsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let keys = ring(&mut conn, &ctx).await?;
    let page = find_opened(&mut conn, &ctx, keys.as_ref(), &id).await?;
    let out = serialize(&mut conn, &page, ctx.zone).await?;
    Ok(json_response(StatusCode::OK, out))
}

/// `POST /pages`; `kind` is fixed when the page is made. A device may pick
/// the page's `id`, and must when it sends a ciphertext; a repeat of a
/// create answers the page it made with 200.
async fn create(
    ctx: PageCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    match create_once(&ctx, &state, &params).await {
        Err(error) if error.deadlock() => once_more(create_once(&ctx, &state, &params).await),
        done => done,
    }
}

/// The second try after a deadlock: a deadlock again answers 409.
pub(crate) fn once_more<T>(done: Result<T, ApiError>) -> Result<T, ApiError> {
    match done {
        Err(error) if error.deadlock() => Err(ApiError::new(
            StatusCode::CONFLICT,
            "The note or one of its tags changed meanwhile. Try again.",
        )),
        done => done,
    }
}

async fn create_once(
    ctx: &PageCtx,
    state: &AppState,
    params: &Params,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let id = client_ids::requested(params)?;
    if id.is_none() && params.present("ciphertext") {
        return Err(params::bad_request());
    }
    let mut tx = state.pool.begin().await?;
    let keys = ring(&mut tx, ctx).await?;
    if let Some(id) = id
        && client_ids::made(&mut tx, "pages", account, id).await?
    {
        let page = find_opened(&mut tx, ctx, keys.as_ref(), &id.to_string()).await?;
        let out = serialize(&mut tx, &page, ctx.zone).await?;
        return Ok(json_response(StatusCode::OK, out));
    }
    let mut changes = Changes::new(account);
    let mut save = Save::create(PageRow::new());
    save.assign(&mut tx, account, params, true).await?;
    if let Some(id) = id {
        save.page.id = id;
    }
    save.assign_sealed(params)?;
    let page = save
        .run(&mut tx, account, &mut changes, keys.as_ref())
        .await?;
    let events = changes.save(&mut tx).await?;
    let out = serialize(&mut tx, &page, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::CREATED, out))
}

/// `account.pages.create!` for pages the server makes itself.
pub(crate) async fn create_page(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    title: &str,
    icon: &str,
    body: &str,
    template: bool,
) -> Result<Uuid, ApiError> {
    let mut page = PageRow::new();
    page.title = title.into();
    page.icon = Some(icon.into());
    page.body = body.into();
    page.template = template;
    Ok(Save::create(page)
        .run(conn, account, changes, None)
        .await?
        .id)
}

async fn find_for_update(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<PageRow, ApiError> {
    lock(conn, account, &id.to_string()).await?;
    find(conn, account, &id.to_string()).await
}

/// Locks page `id` before a change reads it: `set` and `Save` write every
/// column back, so a save from another member waits rather than being
/// undone by what was read here.
pub(crate) async fn lock(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<(), ApiError> {
    if let Ok(id) = Uuid::parse_str(id) {
        sqlx::query("SELECT 1 FROM pages WHERE account_id = $1 AND id = $2 FOR UPDATE")
            .bind(account)
            .bind(id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// A page whose title and body a device sealed, made as `POST /pages` makes
/// one. `attrs` holds its `parent_id` and `kind`; `sealed` holds what
/// `assign_sealed` reads. An id that is taken answers 409.
pub(crate) async fn create_sealed(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    id: Uuid,
    attrs: &Params,
    sealed: &Params,
) -> Result<(), ApiError> {
    if client_ids::made(conn, "pages", account, id).await? {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "a record with that id already exists",
        ));
    }
    let mut save = Save::create(PageRow::new());
    save.assign(conn, account, attrs, true).await?;
    save.page.id = id;
    save.assign_sealed(sealed)?;
    if !save.client_sealed {
        return Err(params::bad_request());
    }
    save.run(conn, account, changes, None).await?;
    Ok(())
}

/// What a sealed page held before a device's write replaced it, and when
/// that write was saved.
pub(crate) struct Replaced {
    pub(crate) ciphertext: Option<String>,
    pub(crate) key_version: Option<i32>,
    pub(crate) category: Option<String>,
    pub(crate) date: Option<String>,
    pub(crate) tag_names: Vec<String>,
    pub(crate) updated_at: NaiveDateTime,
}

/// What [`restore_sealed`] puts back.
pub(crate) struct Earlier<'a> {
    pub(crate) ciphertext: &'a str,
    pub(crate) key_version: i32,
    pub(crate) category: Option<String>,
    pub(crate) date: Option<String>,
    /// `None` leaves the page's tags as they are.
    pub(crate) tag_names: Option<Vec<String>>,
}

/// The title and body of page `id` replaced by what a device sealed, as
/// `PATCH /pages/:id` does with `base_updated_at`: a page saved since `base`
/// answers 409. `note`: the page must be an active note, not a folder,
/// section or template.
pub(crate) async fn replace_sealed(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    id: Uuid,
    base: NaiveDateTime,
    note: bool,
    sealed: &Params,
) -> Result<Replaced, ApiError> {
    let page = find_for_update(conn, account, id).await?;
    if note && (page.container() || page.template || page.archived_at.is_some()) {
        return Err(params::invalid(&["Page is not a daily note".to_string()]));
    }
    if changed_since(page.updated_at, base) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "This page changed since base_updated_at.",
        ));
    }
    let ciphertext = page.ciphertext.clone();
    let key_version = page.key_version;
    let category = page.category.clone();
    let date = page.note_date.clone();
    let tag_names = tags::names(conn, "Page", &[page.id])
        .await?
        .remove(&page.id)
        .unwrap_or_default();
    let mut save = Save::update(page);
    save.assign_sealed(sealed)?;
    if !save.client_sealed {
        return Err(params::bad_request());
    }
    let saved = save.run(conn, account, changes, None).await?;
    Ok(Replaced {
        ciphertext,
        key_version,
        category,
        date,
        tag_names,
        updated_at: saved.updated_at,
    })
}

pub(crate) enum Restored {
    Done,
    /// The page was saved after `saved_at`.
    Edited,
    /// The pages moved to another key.
    Rekeyed,
}

/// Puts back the ciphertext a page held before the write saved at
/// `saved_at`, with the category, date and tags it had then: they come from
/// the text, which only a device can read.
pub(crate) async fn restore_sealed(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    id: Uuid,
    saved_at: NaiveDateTime,
    earlier: Earlier<'_>,
) -> Result<Restored, ApiError> {
    let page = find_for_update(conn, account, id).await?;
    if page.updated_at != saved_at {
        return Ok(Restored::Edited);
    }
    // Checked here because `Save::run` answers an older key as locked.
    let current = sealed::current_version(conn, account, SEALED).await?;
    if current != Some(i64::from(earlier.key_version)) {
        return Ok(Restored::Rekeyed);
    }
    let mut save = Save::update(page);
    save.client_sealed = true;
    save.page.ciphertext = Some(earlier.ciphertext.into());
    save.page.key_version = Some(earlier.key_version);
    save.page.category = earlier.category;
    save.page.note_date = earlier.date;
    save.tag_names = earlier.tag_names.map(|names| names.join(", "));
    save.run(conn, account, changes, None).await?;
    Ok(Restored::Done)
}

/// The `updated_at` that the sent change was made on, when it names one.
pub(crate) fn base_updated_at(
    params: &Params,
    zone: Tz,
) -> Result<Option<NaiveDateTime>, ApiError> {
    let Some(value) = params.get("base_updated_at").filter(|v| params::present(v)) else {
        return Ok(None);
    };
    let base = value.as_str().and_then(|text| time::parse_time(text, zone));
    Ok(Some(base.ok_or_else(params::bad_request)?))
}

/// Whether a record saved at `stored` is newer than the `updated_at` a device
/// last read, which the API sends to the millisecond.
pub(crate) fn changed_since(stored: NaiveDateTime, base: NaiveDateTime) -> bool {
    stored.and_utc().timestamp_millis() != base.and_utc().timestamp_millis()
}

/// 409 with the page as it is now when it was saved after `base`.
async fn refuse_changed(
    conn: &mut PgConnection,
    page: &PageRow,
    base: Option<NaiveDateTime>,
    zone: Tz,
) -> Result<(), ApiError> {
    if !base.is_some_and(|base| changed_since(page.updated_at, base)) {
        return Ok(());
    }
    let current = serialize(conn, page, zone).await?;
    Err(ApiError::with(
        StatusCode::CONFLICT,
        json!({
            "error": "This page changed since base_updated_at.",
            "page": current,
        }),
    ))
}

/// `PATCH` and `PUT /pages/:id`. With `base_updated_at`, a page saved since
/// then is refused with 409 and the page as it is now.
async fn update(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    match update_once(&ctx, &state, &id, &params).await {
        Err(error) if error.deadlock() => once_more(update_once(&ctx, &state, &id, &params).await),
        done => done,
    }
}

/// A save takes the note and its tags in one order, and a tag rename or
/// delete (`settings_tags`) can take them in the other, so `create` and
/// `update` try once more when Postgres ends a deadlock between the two.
async fn update_once(
    ctx: &PageCtx,
    state: &AppState,
    id: &str,
    params: &Params,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let base = base_updated_at(params, ctx.zone)?;
    let mut tx = state.pool.begin().await?;
    let keys = ring(&mut tx, ctx).await?;
    lock(&mut tx, account, id).await?;
    let page = find_opened(&mut tx, ctx, keys.as_ref(), id).await?;
    refuse_changed(&mut tx, &page, base, ctx.zone).await?;
    let mut changes = Changes::new(account);
    let saved_at = page.updated_at;
    let mut save = Save::update(page);
    save.assign(&mut tx, account, params, false).await?;
    save.assign_sealed(params)?;
    save.keep_version = params
        .get("keep_version")
        .and_then(params::boolean)
        .unwrap_or(false);
    save.typed = params
        .get("typed")
        .and_then(params::boolean)
        .unwrap_or(false);
    let page = save
        .run(&mut tx, account, &mut changes, keys.as_ref())
        .await?;
    let events = changes.save(&mut tx).await?;
    let out = serialize(&mut tx, &page, ctx.zone).await?;
    tx.commit().await?;
    if page.sealed() && page.updated_at != saved_at {
        // Undo of an earlier AI change is refused from here on, so the
        // ciphertext kept for it goes now and not with the daily clean-up.
        // The save stands if this fails; the clean-up deletes it then.
        let forgot =
            crate::routes::ai::actions::forget_page_undo_text(&state.pool, account, page.id).await;
        if let Err(error) = forgot {
            let page = page.id;
            tracing::error!(%page, %error, "a saved note's Undo ciphertext could not be deleted");
        }
    }
    events.send(&state.pool);
    Ok(json_response(StatusCode::OK, out))
}

/// `Page.titled`: the first active page matching `filter` titled `title`.
/// Sealed titles are compared once opened, which needs the request's keys.
async fn titled(
    conn: &mut PgConnection,
    account: Uuid,
    keys: Option<&Keys>,
    filter: &str,
    title: &str,
) -> Result<Option<PageRow>, ApiError> {
    let scope = format!("FROM pages WHERE account_id = $1 AND archived_at IS NULL {filter}");
    let row = sqlx::query(&format!("SELECT {COLUMNS} {scope} AND title = $2 LIMIT 1"))
        .bind(account)
        .bind(title)
        .fetch_optional(&mut *conn)
        .await?;
    if let Some(row) = row {
        let mut page = PageRow::from_row(&row)?;
        page.open(keys);
        return Ok(Some(page));
    }
    if keys.is_none() {
        return Ok(None);
    }
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} {scope} AND ciphertext IS NOT NULL AND ciphertext <> '' \
         ORDER BY created_at"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    for row in &rows {
        let mut page = PageRow::from_row(row)?;
        page.open(keys);
        if page.title == title {
            return Ok(Some(page));
        }
    }
    Ok(None)
}

/// Refuses as locked when the workspace's notes are end-to-end encrypted.
pub(crate) async fn refuse_sealed(conn: &mut PgConnection, account: Uuid) -> Result<(), ApiError> {
    if sealed::current_version(conn, account, SEALED)
        .await?
        .is_some()
    {
        return Err(locked(
            "this note is end-to-end encrypted; change it on a device that holds the key",
        ));
    }
    Ok(())
}

/// Whether the workspace has an archived note titled `title`.
pub(crate) async fn archived_note(
    conn: &mut PgConnection,
    account: Uuid,
    title: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM pages WHERE account_id = $1 AND title = $2 \
         AND kind = 'page' AND NOT template AND archived_at IS NOT NULL)",
    )
    .bind(account)
    .bind(title)
    .fetch_one(conn)
    .await
}

/// The id of the daily note for `day`, and whether it was made now because
/// it was missing. Without `keys`, a workspace whose notes are end-to-end
/// encrypted is refused as locked: its daily note cannot be found by title,
/// nor a new one sealed.
pub(crate) async fn find_or_create_daily(
    conn: &mut PgConnection,
    account: Uuid,
    day: NaiveDate,
    keys: Option<&Keys>,
    changes: &mut Changes,
) -> Result<(Uuid, bool), ApiError> {
    if keys.is_none() {
        refuse_sealed(conn, account).await?;
    }
    let (page, created) = daily_note(conn, account, day, keys, changes).await?;
    Ok((page.id, created))
}

/// The id of the top-level "System" folder, made when missing.
pub(crate) async fn system_folder(
    conn: &mut PgConnection,
    account: Uuid,
    keys: Option<&Keys>,
    changes: &mut Changes,
) -> Result<Uuid, ApiError> {
    top_folder(conn, account, keys, changes, SYSTEM_FOLDER).await
}

/// The id of the top-level folder titled `title`, made when missing.
pub(crate) async fn top_folder(
    conn: &mut PgConnection,
    account: Uuid,
    keys: Option<&Keys>,
    changes: &mut Changes,
    title: &str,
) -> Result<Uuid, ApiError> {
    client_ids::xact_lock(conn, &format!("top-folder:{account}:{title}")).await?;
    let filter = "AND parent_id IS NULL AND template = false AND kind = 'folder'";
    if let Some(folder) = titled(conn, account, keys, filter, title).await? {
        return Ok(folder.id);
    }
    let mut page = PageRow::new();
    page.title = title.into();
    page.kind = "folder".into();
    Ok(Save::create(page)
        .run(conn, account, changes, keys)
        .await?
        .id)
}

/// A note the server writes for a request, under `parent` and with the
/// id the device picked, sealed with `keys` when notes are encrypted.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn create_note(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    keys: Option<&Keys>,
    id: Option<Uuid>,
    parent: Uuid,
    title: &str,
    body: &str,
) -> Result<Uuid, ApiError> {
    let mut page = PageRow::new();
    if let Some(id) = id {
        page.id = id;
    }
    page.parent_id = Some(parent);
    page.title = title.into();
    page.body = body.into();
    Ok(Save::create(page)
        .run(conn, account, changes, keys)
        .await?
        .id)
}

/// The note titled with `day` as `YYYY-MM-DD`, and whether it was made now:
/// under "Daily notes" and from the "Daily note" template. Holds a lock on
/// the workspace's daily notes until the transaction ends.
async fn daily_note(
    conn: &mut PgConnection,
    account: Uuid,
    day: NaiveDate,
    keys: Option<&Keys>,
    changes: &mut Changes,
) -> Result<(PageRow, bool), ApiError> {
    let title = day.format("%Y-%m-%d").to_string();
    // Two requests at once would each find no note and each make one.
    client_ids::xact_lock(conn, &format!("daily:{account}")).await?;
    let existing = titled(
        conn,
        account,
        keys,
        "AND kind = 'page' AND template = false",
        &title,
    )
    .await?;
    if let Some(page) = existing {
        return Ok((page, false));
    }
    let folder = titled(
        conn,
        account,
        keys,
        "AND parent_id IS NULL AND template = false AND kind = 'folder'",
        DAILY_FOLDER,
    )
    .await?;
    let folder = match folder {
        Some(folder) => folder,
        None => {
            let mut page = PageRow::new();
            page.title = DAILY_FOLDER.into();
            page.kind = "folder".into();
            Save::create(page).run(conn, account, changes, keys).await?
        }
    };
    let template = titled(conn, account, keys, "AND template = true", DAILY_TEMPLATE).await?;
    let mut page = PageRow::new();
    page.body = template
        .map(|t| t.rendered_body(&title, day))
        .unwrap_or_default();
    page.title = title;
    page.parent_id = Some(folder.id);
    let page = Save::create(page).run(conn, account, changes, keys).await?;
    Ok((page, true))
}

/// `GET /pages/daily`: today's note in the workspace's zone, made when
/// missing (201).
async fn daily(ctx: PageCtx, State(state): State<AppState>) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let day = time::today(ctx.zone);
    let mut tx = state.pool.begin().await?;
    let keys = ring(&mut tx, &ctx).await?;
    let mut changes = Changes::new(account);
    let (page, created) = daily_note(&mut tx, account, day, keys.as_ref(), &mut changes).await?;
    let events = changes.save(&mut tx).await?;
    let mut out = serialize(&mut tx, &page, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    out["created"] = json!(created);
    let status = if created {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok(json_response(status, out))
}

/// A publication as `Publication.guard!` lists it.
pub(crate) fn link(title: &str, slug: &str, host: Option<&str>) -> Value {
    json!({ "title": title, "path": path(slug, host), "url": url(slug, host) })
}

/// `Publication#url`.
fn url(slug: &str, host: Option<&str>) -> String {
    let path = path(slug, host);
    match host {
        Some(host) => format!("https://{host}{path}"),
        None => format!("{}{path}", site::origin()),
    }
}

/// `Publication.guard!` for one publication: 409 with what would go
/// offline and the live pages linking to it.
fn offline_conflict(publication: Value, linked_from: Vec<Value>) -> ApiError {
    ApiError::with(
        StatusCode::CONFLICT,
        json!({
            "error": "This takes a published page offline.",
            "publications": [publication],
            "linked_from": linked_from,
        }),
    )
}

async fn set(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    page: PageRow,
    keys: Option<&Keys>,
    change: impl FnOnce(&mut PageRow),
) -> Result<PageRow, ApiError> {
    let mut save = Save::update(page);
    change(&mut save.page);
    save.run(conn, account, changes, keys).await
}

/// Changes the body of note `id`, read once its row is locked, so another
/// device's save comes wholly before or after. An encrypted note is refused
/// as locked, and one archived meanwhile with 409.
pub(crate) async fn change_body(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    id: Uuid,
    change: impl FnOnce(&str) -> String,
) -> Result<(), ApiError> {
    let page = find_for_update(conn, account, id).await?;
    if page.archived_at.is_some() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "This note is archived.",
        ));
    }
    set(conn, account, changes, page, None, |page| {
        page.body = change(&page.body)
    })
    .await?;
    Ok(())
}

/// `POST /pages/:id/archive`. What a folder or section held moves up to
/// where it was; a live publication goes offline with the page, which needs
/// `confirm_takedown`.
async fn archive(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let keys = ring(&mut tx, &ctx).await?;
    let keys = keys.as_ref();
    let confirmed = params
        .get("confirm_takedown")
        .and_then(params::boolean)
        .unwrap_or(false);
    let mut changes = Changes::new(account);
    let (page, taken_down) =
        archive_page(&mut tx, account, &mut changes, keys, &id, confirmed).await?;
    let mut events = changes.save(&mut tx).await?;
    if taken_down {
        events.extend(announce(&mut tx, account, page, &Maker::default()).await?);
    }
    let mut page = reload(&mut tx, page).await?;
    page.open(keys);
    let out = serialize(&mut tx, &page, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::OK, out))
}

/// `DELETE /pages/:id`: erases an archived page for good, with its
/// publication's snapshot. Tasks that pointed at it keep their text and
/// lose the link.
async fn destroy(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let page = find(&mut tx, account, &id).await?;
    if page.archived_at.is_none() {
        return Err(params::invalid(&["Archive the page first".to_string()]));
    }
    agent_note::guard(&mut tx, account, &[page.id]).await?;
    let mut changes = Changes::new(account);
    let children: Vec<Uuid> =
        sqlx::query_scalar("UPDATE pages SET parent_id = NULL WHERE parent_id = $1 RETURNING id")
            .bind(page.id)
            .fetch_all(&mut *tx)
            .await?;
    agent_note::guard(&mut tx, account, &children).await?;
    for child in children {
        changes.updated("Page", child);
    }
    let tasks: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE tasks SET page_id = NULL WHERE id IN \
         (SELECT id FROM tasks WHERE page_id = $1 ORDER BY id FOR UPDATE) RETURNING id",
    )
    .bind(page.id)
    .fetch_all(&mut *tx)
    .await?;
    for task in tasks {
        changes.updated("Task", task);
    }
    sqlx::query("DELETE FROM page_links WHERE source_page_id = $1 OR target_page_id = $1")
        .bind(page.id)
        .execute(&mut *tx)
        .await?;
    tags::remove_all(&mut tx, "Page", page.id).await?;
    crate::routes::ai::actions::forget_page_undo(&mut tx, account, page.id).await?;
    publications::forget_page(&mut tx, page.id).await?;
    sqlx::query("DELETE FROM pages WHERE id = $1")
        .bind(page.id)
        .execute(&mut *tx)
        .await?;
    changes.deleted("Page", page.id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// `Page#archive!`: what a folder or section held moves up to where it
/// was; a live publication goes offline with the page, which needs
/// `confirmed`. Answers the page and whether a publication went offline,
/// which the caller announces after saving `changes`.
pub(crate) async fn archive_page(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    keys: Option<&Keys>,
    id: &str,
    confirmed: bool,
) -> Result<(Uuid, bool), ApiError> {
    lock(conn, account, id).await?;
    let mut page = find(conn, account, id).await?;
    page.open(keys);
    let publication = publications::of_page(conn, page.id).await?;
    if let Some(publication) = &publication
        && publication.live()
        && !confirmed
    {
        let linked_from = publications::linking_to(conn, &[publication]).await?;
        return Err(offline_conflict(publication.link(), linked_from));
    }
    if page.container() {
        // Locked, as `lock` locks the page: each child is written back whole.
        let children = sqlx::query(&format!(
            "SELECT {COLUMNS} FROM pages WHERE parent_id = $1 AND archived_at IS NULL \
             ORDER BY position, created_at FOR UPDATE"
        ))
        .bind(page.id)
        .fetch_all(&mut *conn)
        .await?;
        for child in &children {
            let child = PageRow::from_row(child)?;
            let parent = page.parent_id;
            set(conn, account, changes, child, keys, |c| {
                c.parent_id = parent
            })
            .await?;
        }
    }
    let stamp = time::now();
    let page = set(conn, account, changes, page, keys, |p| {
        p.archived_at = Some(stamp)
    })
    .await?;
    let Some(publication) = publication
        .as_ref()
        .map(publications::Publication::row)
        .filter(|p| p.taken_down_at.is_none())
    else {
        return Ok((page.id, false));
    };
    sqlx::query(
        "UPDATE publications SET taken_down_at = $2, takedown_reason = 'archived', updated_at = $2 \
         WHERE id = $1",
    )
    .bind(publication.id)
    .bind(stamp)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "UPDATE published_slugs SET released_at = $2 WHERE publication_id = $1 AND released_at IS NULL",
    )
    .bind(publication.id)
    .bind(stamp)
    .execute(&mut *conn)
    .await?;
    Ok((page.id, true))
}

/// The `takedown_reason` of a publication that an archive took down and a
/// restore with `publish: false` left offline: no later restore brings it back
/// but one with `publish: true`.
const KEPT_OFFLINE: &str = "kept_offline";

/// `POST /pages/:id/restore`. `publish`: whether a publication that the
/// archive took down comes back online; it does when nothing is sent.
async fn restore(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let publish = params.get("publish").and_then(params::boolean);
    let mut tx = state.pool.begin().await?;
    let keys = ring(&mut tx, &ctx).await?;
    let keys = keys.as_ref();
    let mut changes = Changes::new(account);
    let (page, revived) = restore_page(&mut tx, account, &mut changes, keys, &id, publish).await?;
    let mut events = changes.save(&mut tx).await?;
    if revived {
        events.extend(announce(&mut tx, account, page, &Maker::default()).await?);
    }
    let mut page = reload(&mut tx, page).await?;
    page.open(keys);
    let out = serialize(&mut tx, &page, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::OK, out))
}

/// `Page#restore!`, bringing back the publication the archive took down
/// if no one has claimed its slug since; `publish` as for [`restore`]. Answers
/// the page and whether the publication came back, which the caller announces
/// after saving `changes`.
pub(crate) async fn restore_page(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    keys: Option<&Keys>,
    id: &str,
    publish: Option<bool>,
) -> Result<(Uuid, bool), ApiError> {
    lock(conn, account, id).await?;
    let mut page = find(conn, account, id).await?;
    page.open(keys);
    let page = set(conn, account, changes, page, keys, |p| p.archived_at = None).await?;
    if publish == Some(false) {
        sqlx::query(
            "UPDATE publications SET takedown_reason = $2 \
             WHERE page_id = $1 AND takedown_reason = 'archived'",
        )
        .bind(page.id)
        .bind(KEPT_OFFLINE)
        .execute(&mut *conn)
        .await?;
        return Ok((page.id, false));
    }
    let Some(publication) = publications::of_page(conn, page.id).await?.filter(|p| {
        match p.row().takedown_reason.as_deref() {
            Some("archived") => true,
            Some(KEPT_OFFLINE) => publish == Some(true),
            _ => false,
        }
    }) else {
        return Ok((page.id, false));
    };
    let held: Option<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "SELECT id, publication_id FROM published_slugs WHERE host = $1 AND slug = $2",
    )
    .bind(publication.host())
    .bind(&publication.row().slug)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((held, Some(owner))) = held else {
        return Ok((page.id, false));
    };
    let publication = publication.row();
    if owner != publication.id {
        return Ok((page.id, false));
    }
    let stamp = time::now();
    sqlx::query(
        "UPDATE publications SET taken_down_at = NULL, takedown_reason = NULL, updated_at = $2 \
         WHERE id = $1",
    )
    .bind(publication.id)
    .bind(stamp)
    .execute(&mut *conn)
    .await?;
    sqlx::query("UPDATE published_slugs SET released_at = NULL, updated_at = $2 WHERE id = $1")
        .bind(held)
        .bind(stamp)
        .execute(&mut *conn)
        .await?;
    Ok((page.id, true))
}

/// A page made (`id` is `None`) or changed with `page_params`, as
/// `create!` and `update!` save it. Without `keys`, a change to sealed
/// text is refused as locked. Every body that an AI run writes passes here,
/// whichever tool made it.
pub(crate) async fn save_page(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    keys: Option<&Keys>,
    id: Option<&str>,
    params: &Params,
) -> Result<Uuid, ApiError> {
    let mut save = match id {
        Some(id) => {
            lock(conn, account, id).await?;
            let mut page = find(conn, account, id).await?;
            page.open(keys);
            Save::update(page)
        }
        None => Save::create(PageRow::new()),
    };
    // Like the REST routes, only a new page takes a kind.
    save.assign(conn, account, params, id.is_none()).await?;
    let before = save.before.as_ref().map_or("", |page| page.body.as_str());
    if let Some(run) = changes.run()
        && save.page.body != before
    {
        let held = [&[before.to_string()], changes.moved()].concat();
        let body = std::mem::take(&mut save.page.body);
        let canvas = save.page.kind == canvas::KIND;
        save.page.body = agent::link_completed_images(conn, run, &held, body, canvas).await?;
    }
    Ok(save.run(conn, account, changes, keys).await?.id)
}

/// `POST /pages/:id/favorite` toggles it.
async fn favorite(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let keys = ring(&mut tx, &ctx).await?;
    lock(&mut tx, account, &id).await?;
    let page = find_opened(&mut tx, &ctx, keys.as_ref(), &id).await?;
    let mut changes = Changes::new(account);
    let page = set(&mut tx, account, &mut changes, page, keys.as_ref(), |p| {
        p.favorite = !p.favorite
    })
    .await?;
    let events = changes.save(&mut tx).await?;
    let out = serialize(&mut tx, &page, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::OK, out))
}

/// `POST /pages/:id/duplicate`: a new note with the title, icon and tags,
/// and the body with its `{{date}}` and `{{title}}` filled in.
async fn duplicate(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let keys = ring(&mut tx, &ctx).await?;
    let keys = keys.as_ref();
    let original = find_opened(&mut tx, &ctx, keys, &id).await?;
    if !original.readable() {
        return Err(locked(
            "this page is end-to-end encrypted; copy it on a device that holds the key",
        ));
    }
    let tag_names = tags::names(&mut tx, "Page", &[original.id])
        .await?
        .remove(&original.id)
        .unwrap_or_default();
    let mut copy = PageRow::new();
    copy.title = original.title.clone();
    copy.body = original.body.clone();
    copy.icon = original.icon.clone();
    let mut save = Save::create(copy);
    save.tag_names = Some(tag_names.join(", "));
    // Rails creates the copy and fills its body in two commits, so each
    // logs its own change.
    let mut changes = Changes::new(account);
    let copy = save.run(&mut tx, account, &mut changes, keys).await?;
    let mut events = changes.save(&mut tx).await?;
    let rendered = if original.template {
        original.rendered_body(original.display_title(), time::today(ctx.zone))
    } else {
        original.body.clone()
    };
    let mut changes = Changes::new(account);
    let copy = set(&mut tx, account, &mut changes, copy, keys, |c| {
        c.body = rendered
    })
    .await?;
    events.extend(changes.save(&mut tx).await?);
    let out = serialize(&mut tx, &copy, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::CREATED, out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_base_updated_at_echoed_from_a_response_is_current() {
        let stored = NaiveDate::from_ymd_opt(2026, 12, 4)
            .unwrap()
            .and_hms_micro_opt(9, 30, 15, 123_456)
            .unwrap();
        for zone in [Tz::UTC, chrono_tz::Australia::Sydney] {
            let echoed = time::parse_time(&time::json(stored, zone), zone).unwrap();
            assert!(!changed_since(stored, echoed), "{zone}");
        }
        let later = stored + chrono::TimeDelta::milliseconds(1);
        assert!(changed_since(later, stored));
    }

    #[test]
    fn moving_or_archiving_a_note_is_not_an_edit() {
        let before = PageRow::new();
        let placed = PageRow {
            parent_id: Some(Uuid::new_v4()),
            position: 3,
            favorite: true,
            archived_at: Some(time::now()),
            ..before.clone()
        };
        assert!(!before.content_differs(&placed));
        let edits: [fn(&mut PageRow); 4] = [
            |p| p.title = "Plan".into(),
            |p| p.body = "Draft".into(),
            |p| p.icon = Some("star".into()),
            |p| p.ciphertext = Some("sealed".into()),
        ];
        for edit in edits {
            let mut edited = before.clone();
            edit(&mut edited);
            assert!(before.content_differs(&edited));
        }
    }
}
