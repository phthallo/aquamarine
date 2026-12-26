//! `/pages/:page_id/publication` (`Api::V1::PublicationsController` and
//! `Publication`): PUT publishes the page as it is now, PATCH changes the
//! settings and keeps the snapshot, DELETE takes the public copy down.
//!
//! A sealed page is published from the title, body and `link_targets` the
//! person's own app decrypted and sent; they are used for the check and the
//! snapshot and never saved to the page.
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use aquamarine_core::markdown::publish;
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use sqlx::postgres::PgRow;
use uuid::Uuid;

use super::yaml::Yaml;
use super::{PageRow, agent_note, canvas, json_response, locked, text};
use crate::auth::{Controller, Ctx, Rule, Storage};
use crate::changes::Maker;
use crate::params::{self, Params, boolean};
use crate::public_form::{self, VISITOR_KINDS};
use crate::routes::{attachments, web_read};
use crate::webhooks::Events;
use crate::{ApiError, AppState, preferences, time, token};

pub struct PublicationsController;

impl Controller for PublicationsController {
    const PATH: &'static str = "publications";
    const READ: Rule = Rule::All(&["read:notes"]);
    const WRITE: Rule = Rule::All(&["publish:notes"]);
    // Publishing sends a page on by an explicit grant.
    const STORAGE: Storage = Storage::Sealed;
}

type PublicationCtx = Ctx<PublicationsController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/pages/{id}/publication",
            get(show).put(publish_route).patch(update).delete(unpublish),
        )
        .route("/pages/{id}/publication/check", get(check).post(check))
}

/// How long a released slug stays with its publication.
const HOLD: TimeDelta = TimeDelta::days(30);
const MAX_BODY_BYTES: usize = 1024 * 1024;
pub(crate) const DISPLAY: &[&str] = &[
    "author",
    "edited",
    "published",
    "outline",
    "counts",
    "badge",
    "properties",
];
const LOOK_KEYS: &[&str] = &["theme", "accent", "font", "density"];
/// Paths the app answers itself.
const RESERVED: &[&str] = &[
    "p",
    "docs",
    "api",
    "mcp",
    "session",
    "profile",
    "accounts",
    "integrations",
    "up",
    "client",
    "assets",
    "demo",
];
static SLUG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z0-9]+(?:-[a-z0-9]+)*$").unwrap());

const COLUMNS: &str = "p.id, p.account_id, p.page_id, p.slug, p.author_user_id, p.author_name, \
                       p.title, p.body, p.link_targets, p.linked_page_ids, p.look, p.display, \
                       p.edited_at, p.published_at, p.password_digest, p.password_version, \
                       p.expires_at, p.taken_down_at, p.takedown_reason, p.created_at, \
                       p.updated_at, p.domain_id, p.use_custom_css, p.files, p.kind, p.options, \
                       d.host";
const FROM: &str = "FROM publications p LEFT JOIN publishing_domains d ON d.id = p.domain_id";

fn display_defaults() -> Map<String, Value> {
    DISPLAY
        .iter()
        .map(|key| (key.to_string(), Value::Bool(*key != "properties")))
        .collect()
}

/// A publication row with its domain's host.
#[derive(Clone, PartialEq, sqlx::FromRow)]
pub(crate) struct Stored {
    pub(crate) id: Uuid,
    account_id: Uuid,
    page_id: Option<Uuid>,
    pub(crate) slug: String,
    author_user_id: Option<Uuid>,
    author_name: String,
    pub(crate) title: String,
    body: String,
    /// The kind of page the snapshot was taken from (`canvas::KIND` or
    /// "page"), or for a note one of [`VISITOR_KINDS`], which shows it as
    /// a booking page, a form or a gallery.
    pub(crate) kind: String,
    link_targets: Value,
    linked_page_ids: Vec<Uuid>,
    pub(crate) look: Value,
    display: Value,
    edited_at: NaiveDateTime,
    pub(crate) published_at: NaiveDateTime,
    pub(crate) password_digest: Option<String>,
    pub(crate) password_version: i32,
    pub(crate) expires_at: Option<NaiveDateTime>,
    pub(crate) taken_down_at: Option<NaiveDateTime>,
    pub(crate) takedown_reason: Option<String>,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
    domain_id: Option<Uuid>,
    /// Whether `look` carries the publisher's custom CSS.
    use_custom_css: bool,
    /// Each image the snapshot shows, by file name in lower case, and the
    /// id of the attachment that name found when it was taken.
    files: Value,
    /// The settings of a booking page or a form (`public_form`).
    pub(crate) options: Value,
    host: Option<String>,
}

/// A publication being changed, as `Publication` tracks it between saves.
pub(crate) struct Publication {
    row: Stored,
    /// The row as last loaded or saved; `None` for a new record.
    saved: Option<Stored>,
    /// A password assigned in this request, which is validated.
    password: Option<String>,
}

impl Publication {
    fn new(account: Uuid, page: Uuid, user: Uuid, name: &str) -> Self {
        let now = time::now();
        Self {
            row: Stored {
                id: Uuid::new_v4(),
                account_id: account,
                page_id: Some(page),
                slug: String::new(),
                author_user_id: Some(user),
                author_name: name.to_string(),
                title: String::new(),
                body: String::new(),
                kind: "page".into(),
                link_targets: json!({}),
                linked_page_ids: Vec::new(),
                look: json!({}),
                display: json!({}),
                edited_at: now,
                published_at: now,
                password_digest: None,
                password_version: 0,
                expires_at: None,
                taken_down_at: None,
                takedown_reason: None,
                created_at: now,
                updated_at: now,
                domain_id: None,
                use_custom_css: false,
                files: json!({}),
                options: json!({}),
                host: None,
            },
            saved: None,
            password: None,
        }
    }

    fn loaded(row: Stored) -> Self {
        Self {
            saved: Some(row.clone()),
            row,
            password: None,
        }
    }

    pub(crate) fn live(&self) -> bool {
        super::live(self.row.taken_down_at, self.row.expires_at)
    }

    /// Restoring an archived page needs its snapshot, so only an unpublished
    /// or expired page drops it.
    fn clear_snapshot(&mut self) {
        self.row.title.clear();
        self.row.body.clear();
        self.row.link_targets = json!({});
        self.row.linked_page_ids.clear();
        self.row.files = json!({});
    }

    /// `"title", "path", "url"` as `Publication.guard!` lists it.
    pub(crate) fn link(&self) -> Value {
        super::link(&self.row.title, &self.row.slug, self.row.host.as_deref())
    }

    /// The stored record, read only.
    pub(crate) fn row(&self) -> &Stored {
        &self.row
    }

    pub(crate) fn account_id(&self) -> Uuid {
        self.row.account_id
    }

    /// The member who published it, while their account exists.
    pub(crate) fn author_id(&self) -> Option<Uuid> {
        self.row.author_user_id
    }

    /// `Publication#host`: "" is this server's own host.
    pub(crate) fn host(&self) -> &str {
        self.row.host.as_deref().unwrap_or("")
    }

    pub(crate) fn path(&self) -> String {
        super::path(&self.row.slug, self.row.host.as_deref())
    }

    pub(crate) fn url(&self) -> String {
        super::url(&self.row.slug, self.row.host.as_deref())
    }

    pub(crate) fn protected(&self) -> bool {
        self.row
            .password_digest
            .as_deref()
            .is_some_and(|d| !params::blank(d))
    }

    /// The saved publication. `closed` is only there when it is true: a form
    /// that can take no answers. `replacement_fields` is there for a form
    /// that has none of its fields left: the labels of those it would get.
    async fn serialize(
        &self,
        conn: &mut PgConnection,
        page: &PageRow,
        zone: Tz,
    ) -> Result<Value, ApiError> {
        let row = &self.row;
        let at = |at: Option<NaiveDateTime>| at.map(|at| time::json(at, zone));
        let mut out = json!({
            "path": super::path(&row.slug, row.host.as_deref()),
            "domain": row.host,
            "live": self.live(),
            "stale": super::stale(page, &row.title, &row.body, row.edited_at),
            "published_at": time::json(row.published_at, zone),
            "id": row.id.to_string(),
            "slug": row.slug,
            "author_name": row.author_name,
            "display": row.display,
            "edited_at": time::json(row.edited_at, zone),
            "taken_down_at": at(row.taken_down_at),
            "takedown_reason": row.takedown_reason,
            "expires_at": at(row.expires_at),
            "domain_id": row.domain_id.map(|id| id.to_string()),
            "password": self.protected(),
            "use_custom_css": row.use_custom_css,
            "kind": row.kind,
            "options": row.options,
        });
        if !public_form::form::closed(conn, &[page.id])
            .await?
            .is_empty()
        {
            out["closed"] = json!(true);
        }
        if row.kind == public_form::form::KIND {
            let options = public_form::form::Options::of(&row.options);
            let labels = public_form::form::replacements(conn, row.account_id, &options).await?;
            if !labels.is_empty() {
                out["replacement_fields"] = json!(labels);
            }
        }
        Ok(out)
    }

    /// The validation messages, in the order `Publication` declares them.
    fn errors(&self) -> Vec<String> {
        let row = &self.row;
        let mut out = Vec::new();
        if params::blank(&row.slug) {
            out.push("Slug can't be blank".to_string());
        }
        let length = row.slug.chars().count();
        if length < 3 {
            out.push("Slug is too short (minimum is 3 characters)".into());
        } else if length > 80 {
            out.push("Slug is too long (maximum is 80 characters)".into());
        }
        if !SLUG.is_match(&row.slug) {
            out.push("Slug is invalid".into());
        }
        if RESERVED.contains(&row.slug.as_str()) {
            out.push("Slug is reserved".into());
        }
        if params::blank(&row.author_name) {
            out.push("Author name can't be blank".into());
        }
        if let Some(password) = &self.password {
            let length = password.chars().count();
            if length < 4 {
                out.push("Password is too short (minimum is 4 characters)".into());
            } else if length > 72 {
                out.push("Password is too long (maximum is 72 characters)".into());
            }
        }
        if row.body.len() > MAX_BODY_BYTES {
            out.push(format!(
                "Body is {} KB; the limit is {} KB",
                row.body.len() / 1024,
                MAX_BODY_BYTES / 1024
            ));
        }
        let expiry_changed = match &self.saved {
            Some(saved) => saved.expires_at != row.expires_at,
            None => row.expires_at.is_some(),
        };
        if expiry_changed && row.expires_at.is_some_and(|at| at < time::now()) {
            out.push("Expires at must be in the future".into());
        }
        out
    }

    fn validate(&self) -> Result<(), ApiError> {
        let errors = self.errors();
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }

    /// `save!`: validates, then inserts, or updates when anything changed.
    async fn save(&mut self, conn: &mut PgConnection) -> Result<(), ApiError> {
        self.validate()?;
        agent_note::guard(conn, self.row.account_id, self.row.page_id.as_slice()).await?;
        Ok(self.write(conn).await?)
    }

    async fn write(&mut self, conn: &mut PgConnection) -> Result<(), sqlx::Error> {
        let now = time::now();
        let insert = match &self.saved {
            None => {
                self.row.created_at = now;
                self.row.updated_at = now;
                true
            }
            Some(saved) => {
                if saved.password_digest != self.row.password_digest {
                    // Changing or removing the password signs out everyone
                    // who entered it.
                    self.row.password_version += 1;
                }
                if *saved == self.row {
                    return Ok(());
                }
                self.row.updated_at = now;
                false
            }
        };
        let sql = if insert {
            "INSERT INTO publications (account_id, page_id, slug, author_user_id, author_name, \
             title, body, link_targets, linked_page_ids, look, display, edited_at, published_at, \
             password_digest, password_version, expires_at, taken_down_at, takedown_reason, \
             created_at, updated_at, domain_id, use_custom_css, id, files, kind, options) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, \
             $18, $19, $20, $21, $22, $23, $24, $25, $26)"
        } else {
            "UPDATE publications SET account_id = $1, page_id = $2, slug = $3, \
             author_user_id = $4, author_name = $5, title = $6, body = $7, link_targets = $8, \
             linked_page_ids = $9, look = $10, display = $11, edited_at = $12, \
             published_at = $13, password_digest = $14, password_version = $15, \
             expires_at = $16, taken_down_at = $17, takedown_reason = $18, created_at = $19, \
             updated_at = $20, domain_id = $21, use_custom_css = $22, files = $24, kind = $25, \
             options = $26 WHERE id = $23"
        };
        let row = &self.row;
        sqlx::query(sql)
            .bind(row.account_id)
            .bind(row.page_id)
            .bind(&row.slug)
            .bind(row.author_user_id)
            .bind(&row.author_name)
            .bind(&row.title)
            .bind(&row.body)
            .bind(&row.link_targets)
            .bind(&row.linked_page_ids)
            .bind(&row.look)
            .bind(&row.display)
            .bind(row.edited_at)
            .bind(row.published_at)
            .bind(&row.password_digest)
            .bind(row.password_version)
            .bind(row.expires_at)
            .bind(row.taken_down_at)
            .bind(&row.takedown_reason)
            .bind(row.created_at)
            .bind(row.updated_at)
            .bind(row.domain_id)
            .bind(row.use_custom_css)
            .bind(row.id)
            .bind(&row.files)
            .bind(&row.kind)
            .bind(&row.options)
            .execute(&mut *conn)
            .await?;
        self.saved = Some(self.row.clone());
        Ok(())
    }

    /// `after_commit :announce_page_change`, which every save sends.
    async fn announce(&self, conn: &mut PgConnection, maker: &Maker) -> Result<Events, ApiError> {
        match self.row.page_id {
            Some(page) => super::announce(conn, self.row.account_id, page, maker).await,
            None => Ok(Events::new(self.row.account_id)),
        }
    }

    /// `assign_access`: `password` ("" removes it) and `expires_at` ("" clears
    /// it) when the keys are sent.
    async fn assign_access(&mut self, params: &Params, zone: Tz) -> Result<(), ApiError> {
        if let Some(value) = params.scalar("password") {
            if params::present(value) {
                // `has_secure_password` calls `empty?` on what it is given,
                // which only a string has.
                let Value::String(password) = value else {
                    return Err(ApiError::internal());
                };
                self.row.password_digest = Some(digest(password.clone()).await?);
                self.password = Some(password.clone());
            } else {
                self.row.password_digest = None;
            }
        }
        if let Some(value) = params.scalar("expires_at") {
            self.row.expires_at = match value {
                // Refused, not dropped: the page would stay public for good.
                Value::String(text) if !params::blank(text) => Some(
                    time::parse_time(text, zone)
                        .ok_or_else(|| params::invalid(&["Expires at is not a time".into()]))?,
                ),
                _ => None,
            };
        }
        Ok(())
    }

    /// `assign_slug`: whether `slug` was sent and differs. The new slug is
    /// validated with everything else at once.
    fn assign_slug(&mut self, params: &Params) -> Result<bool, ApiError> {
        let sent = params.scalar("slug").map(params::to_s).unwrap_or_default();
        let wanted = params::strip(&sent).to_lowercase();
        if wanted.is_empty() || wanted == self.row.slug {
            return Ok(false);
        }
        self.row.slug = wanted;
        self.validate()?;
        Ok(true)
    }

    /// `assign_domain`: `domain_id` names one of the workspace's verified
    /// domains, or "" the main address. Whether it changed.
    async fn assign_domain(
        &mut self,
        conn: &mut PgConnection,
        params: &Params,
    ) -> Result<bool, ApiError> {
        let Some(value) = params.scalar("domain_id") else {
            return Ok(false);
        };
        let wanted = if params::present(value) {
            let id = Uuid::parse_str(&params::to_s(value)).map_err(|_| ApiError::not_found())?;
            let found: (Uuid, String) = sqlx::query_as(
                "SELECT id, host FROM publishing_domains \
                 WHERE account_id = $1 AND id = $2 AND status = 'verified'",
            )
            .bind(self.row.account_id)
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or_else(ApiError::not_found)?;
            Some(found)
        } else {
            None
        };
        if wanted.as_ref().map(|(id, _)| *id) == self.row.domain_id {
            return Ok(false);
        }
        self.row.domain_id = wanted.as_ref().map(|(id, _)| *id);
        self.row.host = wanted.map(|(_, host)| host);
        Ok(true)
    }

    /// `claim_slug!`: a new publication gets a fresh slug; one that is down
    /// keeps its slug while it is held and gets a fresh one if someone else
    /// took it. A `custom` slug someone else holds is refused instead.
    async fn claim_slug(&mut self, conn: &mut PgConnection, custom: bool) -> Result<(), ApiError> {
        if params::blank(&self.row.slug) {
            self.row.slug = default_slug(&self.row.title)?;
        }
        let mut held = held_slug(conn, self.host(), &self.row.slug).await?;
        if let Some(h) = &held {
            let claimable = h.released_at.is_some_and(|at| at <= time::now() - HOLD);
            if h.publication_id != Some(self.row.id) && !claimable {
                if custom {
                    return Err(slug_taken());
                }
                self.row.slug = default_slug(&self.row.title)?;
                held = None;
            }
        }
        if let Some(h) = held.filter(|h| h.publication_id != Some(self.row.id)) {
            sqlx::query("DELETE FROM published_slugs WHERE id = $1")
                .bind(h.id)
                .execute(&mut *conn)
                .await?;
        }
        if self.saved.is_none() {
            self.validate()?;
            self.write(conn).await.map_err(taken_on_conflict)?;
        }
        let now = time::now();
        sqlx::query(
            "INSERT INTO published_slugs (host, slug, publication_id, released_at, created_at, updated_at) \
             VALUES ($1, $2, $3, NULL, $4, $4) \
             ON CONFLICT (host, slug) DO UPDATE SET publication_id = EXCLUDED.publication_id, \
             released_at = NULL, updated_at = EXCLUDED.updated_at",
        )
        .bind(self.host())
        .bind(&self.row.slug)
        .bind(self.row.id)
        .bind(now)
        .execute(&mut *conn)
        .await
        .map_err(taken_on_conflict)?;
        Ok(())
    }

    /// `release_slugs`: the slugs start their hold.
    async fn release_slugs(&self, conn: &mut PgConnection) -> Result<(), ApiError> {
        sqlx::query(
            "UPDATE published_slugs SET released_at = $1 \
             WHERE publication_id = $2 AND released_at IS NULL",
        )
        .bind(time::now())
        .bind(self.row.id)
        .execute(&mut *conn)
        .await?;
        Ok(())
    }

    /// `move_to_main_host!`, for a domain being removed: the main address,
    /// keeping the slug unless another page has it there.
    pub(crate) async fn move_to_main_host(
        &mut self,
        conn: &mut PgConnection,
    ) -> Result<Events, ApiError> {
        self.row.domain_id = None;
        self.row.host = None;
        self.claim_slug(conn, false).await?;
        if !self.live() {
            self.release_slugs(conn).await?;
        }
        self.save(conn).await?;
        self.announce(conn, &Maker::default()).await
    }

    fn check_publishable(page: &PageRow) -> Result<(), ApiError> {
        let mut errors = Vec::new();
        if page.kind != "page" && page.kind != canvas::KIND {
            errors.push("Only pages can be published.".to_string());
        }
        if page.archived_at.is_some() {
            errors.push("Restore the page from the trash before publishing it.".into());
        }
        if page.title.ends_with("(conflict copy)") {
            errors.push("A conflict copy cannot be published.".into());
        }
        if saved_from(&page.body).is_some() {
            errors.push(SAVED_COPY.into());
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }

    /// `take_snapshot`, from what the check read.
    fn take_snapshot(&mut self, page: &PageRow, snapshot: Snapshot, preferences: &Value) {
        let Snapshot {
            body,
            targets,
            files,
        } = snapshot;
        self.row.title = page.display_title().to_string();
        self.row.body = body;
        // A note keeps the kind it was published as.
        if !(page.kind == "page" && self.visitor_kind()) {
            self.row.kind = page.kind.clone();
        }
        self.row.files = Value::Object(
            files
                .into_iter()
                .map(|(name, id)| (name, json!(id.to_string())))
                .collect(),
        );
        let mut linked = Vec::new();
        for (_, target) in &targets {
            if let Some(Linked::Note(id)) = target
                && !linked.contains(id)
            {
                linked.push(*id);
            }
        }
        self.row.link_targets = Value::Object(
            targets
                .into_iter()
                .map(|(key, target)| {
                    let target = match target {
                        Some(Linked::Note(id)) => json!(id.to_string()),
                        Some(Linked::Original(url)) => json!({ "url": url }),
                        None => Value::Null,
                    };
                    (key, target)
                })
                .collect(),
        );
        self.row.linked_page_ids = linked;
        let look: Map<String, Value> = LOOK_KEYS
            .iter()
            .map(|key| (key.to_string(), preferences::get(preferences, key)))
            .collect();
        self.row.look = json!({
            "look": look,
            "tokens": preferences::get(preferences, "theme_tokens"),
            "css": self.custom_css(preferences),
        });
        self.row.edited_at = page.updated_at;
        self.row.published_at = time::now();
    }

    /// The CSS the look carries: the publisher's custom CSS when
    /// `use_custom_css` is on, otherwise none.
    fn custom_css(&self, preferences: &Value) -> String {
        if self.row.use_custom_css {
            params::to_s(&preferences::get(preferences, "custom_css"))
        } else {
            String::new()
        }
    }

    /// Whether the note is published as one of [`VISITOR_KINDS`].
    pub(crate) fn visitor_kind(&self) -> bool {
        VISITOR_KINDS.contains(&self.row.kind.as_str())
    }

    /// `kind` and `options` when either is sent, else with `recheck` the
    /// kind and options the publication has, checked again. A note may be
    /// published as itself ("page") or as one of [`VISITOR_KINDS`]; a canvas
    /// only as itself.
    async fn assign_kind(
        &mut self,
        conn: &mut PgConnection,
        params: &Params,
        recheck: bool,
    ) -> Result<(), ApiError> {
        let sent_kind = params.scalar("kind").map(params::to_s);
        let sent_options = params.get("options").filter(|v| v.is_object()).cloned();
        if sent_kind.is_none() && sent_options.is_none() && !(recheck && self.visitor_kind()) {
            return Ok(());
        }
        let kind = sent_kind.unwrap_or_else(|| self.row.kind.clone());
        let stored = sent_options.is_none();
        let options = sent_options.unwrap_or_else(|| {
            if kind == self.row.kind {
                self.row.options.clone()
            } else {
                json!({})
            }
        });
        if kind == "page" || (kind == canvas::KIND && self.canvas()) {
            if !self.canvas() {
                self.row.kind = "page".into();
            }
            self.row.options = json!({});
            return Ok(());
        }
        if !VISITOR_KINDS.contains(&kind.as_str()) {
            return Err(params::invalid(&[format!(
                "Kind must be one of page, {}",
                VISITOR_KINDS.join(", ")
            )]));
        }
        if self.canvas() {
            return Err(params::invalid(&[
                "A canvas can only be published as a canvas".to_string(),
            ]));
        }
        self.row.options =
            public_form::options(conn, self.row.account_id, &kind, &options, stored).await?;
        self.row.kind = kind;
        Ok(())
    }

    /// `use_custom_css` when it is sent. Whether it changed.
    fn assign_custom_css(&mut self, params: &Params) -> bool {
        let Some(value) = params.scalar("use_custom_css") else {
            return false;
        };
        let wanted = boolean(value) == Some(true);
        let changed = wanted != self.row.use_custom_css;
        self.row.use_custom_css = wanted;
        changed
    }
}

/// `Publication::LINK`, which `view` reads link text with.
static LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]").unwrap());

/// Each wikilink as its text: the alias, or the title when the alias is
/// blank.
fn link_text(text: &str) -> String {
    LINK.replace_all(text, |caps: &regex::Captures| {
        let alias = caps.get(3).map(|m| params::strip(m.as_str()));
        match alias.filter(|a| !params::blank(a)) {
            Some(alias) => alias.to_string(),
            None => params::strip(&caps[2]).to_string(),
        }
    })
    .into_owned()
}

static MARKDOWN_IMAGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"!\[[^\]\n]*\]\([^)\n]*\)").unwrap());

/// Words as the app's editor counts them (`wordCount` in markdown.ts):
/// embeds and images count none, and a word needs a letter or digit.
fn word_count(read_body: &str) -> usize {
    let text = LINK.replace_all(read_body, |caps: &regex::Captures| {
        if &caps[1] == "!" {
            return " ".to_string();
        }
        let alias = caps.get(3).map(|m| params::strip(m.as_str()));
        match alias.filter(|a| !params::blank(a)) {
            Some(alias) => alias.to_string(),
            None => params::strip(&caps[2]).to_string(),
        }
    });
    MARKDOWN_IMAGE
        .replace_all(&text, " ")
        .split_whitespace()
        .filter(|w| w.chars().any(char::is_alphanumeric))
        .count()
}

impl Publication {
    fn canvas(&self) -> bool {
        self.row.kind == canvas::KIND
    }

    /// The Markdown the snapshot's links are read from: a note's body, or
    /// the links of a canvas's cards.
    fn source(&self) -> String {
        if self.canvas() {
            canvas::publish_source(&self.row.body)
        } else {
            self.row.body.clone()
        }
    }

    /// What the link title `key` went to when the snapshot was taken: a
    /// note's id, or `{"url"}` for a saved page's original.
    fn linked(&self, key: &str) -> Option<&Value> {
        self.row
            .link_targets
            .get(key)
            .filter(|target| !target.is_null())
    }

    /// The files the snapshot embeds outside kept code, by name without
    /// folder, leaving out links that resolved to a note.
    fn embedded_files(&self) -> Vec<String> {
        publish::checked_links(&self.source())
            .into_iter()
            .filter(|link| link.embed && publish::names_file(&link.title))
            .filter(|link| self.linked(&link.key()).is_none())
            .map(|link| publish::file_name(&link.title).to_lowercase())
            .collect()
    }

    /// The attachment that `name` named when the snapshot was taken, by
    /// lower-case name, for the embeds that did not resolve to a note.
    fn file_ids(&self) -> HashMap<String, Uuid> {
        let embedded = self.embedded_files();
        self.row
            .files
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(name, _)| embedded.contains(name))
            .filter_map(|(name, id)| Some((name.clone(), Uuid::parse_str(id.as_str()?).ok()?)))
            .collect()
    }

    /// The attachment named `name` when the snapshot shows it as an image,
    /// which is the only way a visitor may fetch it.
    pub(crate) async fn shown_image(
        &self,
        conn: &mut PgConnection,
        name: &str,
    ) -> Result<Option<PgRow>, ApiError> {
        let Some(id) = self.file_ids().get(&name.to_lowercase()).copied() else {
            return Ok(None);
        };
        Ok(attachments::public_image(conn, self.row.account_id, id, self.row.published_at).await?)
    }

    /// The owner's `date_format`: daily notes and links to them read as the
    /// owner writes dates.
    async fn date_format(&self, conn: &mut PgConnection) -> Result<String, ApiError> {
        let preferences: Option<Value> =
            sqlx::query_scalar("SELECT preferences FROM accounts WHERE id = $1")
                .bind(self.row.account_id)
                .fetch_optional(&mut *conn)
                .await?;
        let date_format =
            crate::preferences::get(&preferences.unwrap_or(Value::Null), "date_format");
        Ok(date_format.as_str().unwrap_or("day_month").to_string())
    }

    fn shown_title(&self, date_format: &str) -> String {
        aquamarine_core::markdown::day_label(&self.row.title, date_format)
            .unwrap_or_else(|| self.row.title.clone())
    }

    /// Whether the page shows `key` of [`DISPLAY`]. A canvas has no
    /// properties, and its text is not counted.
    fn shows(&self, key: &str) -> bool {
        self.row
            .display
            .get(key)
            .is_some_and(|v| !matches!(v, Value::Null | Value::Bool(false)))
            && !(self.canvas() && matches!(key, "properties" | "counts"))
    }

    /// The title and author the link preview card shows, as [`Self::view`]
    /// shows them.
    pub(crate) async fn card_text(
        &self,
        conn: &mut PgConnection,
    ) -> Result<(String, Option<String>), ApiError> {
        let title = self.shown_title(&self.date_format(conn).await?);
        let author = self.shows("author").then(|| self.row.author_name.clone());
        Ok((title, author))
    }

    /// `Publication#view`: what the public page renders, the snapshot with
    /// each link resolved against the publications live now, so a private
    /// page's title never leaves the server.
    pub(crate) async fn view(&self, conn: &mut PgConnection) -> Result<Value, ApiError> {
        let row = &self.row;
        let date_format = self.date_format(conn).await?;
        let date_format = date_format.as_str();
        // Links to pages on another host need the whole URL.
        let mut hrefs: HashMap<Uuid, String> = HashMap::new();
        for (page, domain, slug, host) in
            sqlx::query_as::<_, (Uuid, Option<Uuid>, String, Option<String>)>(
                "SELECT p.page_id, p.domain_id, p.slug, d.host FROM publications p \
                 LEFT JOIN publishing_domains d ON d.id = p.domain_id \
                 WHERE p.page_id = ANY($1) AND p.taken_down_at IS NULL \
                 AND (p.expires_at IS NULL OR p.expires_at > $2)",
            )
            .bind(&row.linked_page_ids)
            .bind(time::now())
            .fetch_all(&mut *conn)
            .await?
        {
            let href = if domain == row.domain_id {
                super::path(&slug, host.as_deref())
            } else {
                super::url(&slug, host.as_deref())
            };
            hrefs.insert(page, href);
        }
        let ids = self.file_ids();
        let shown = attachments::still_public(
            conn,
            row.account_id,
            &ids.values().copied().collect::<Vec<_>>(),
        )
        .await?;
        let images: HashSet<String> = ids
            .into_iter()
            .filter(|(_, id)| shown.contains(id))
            .map(|(name, _)| name)
            .collect();
        let files = format!("{}/files/", self.path());
        let href = |target: &Value| match target {
            Value::String(id) => hrefs.get(&Uuid::parse_str(id).ok()?).cloned(),
            original => original["url"].as_str().map(str::to_string),
        };
        let resolve = |link: &aquamarine_core::markdown::WikiLink| match self.linked(&link.key()) {
            Some(target) => publish::Target::Note { href: href(target) },
            _ if link.embed && images.contains(&publish::file_name(&link.title).to_lowercase()) => {
                publish::Target::Image {
                    src: files.clone()
                        + &attachments::path_segment(publish::file_name(&link.title)),
                }
            }
            _ => publish::Target::Missing,
        };
        let canvas = self.canvas().then(|| {
            canvas::viewed(
                &row.body,
                |text| publish::view_dated(text, resolve, Some(date_format)),
                |key| self.linked(key).and_then(href),
                |file| {
                    images
                        .contains(&file.to_lowercase())
                        .then(|| files.clone() + &attachments::path_segment(file))
                },
            )
        });
        // A gallery shows its images in a grid after the text, so their
        // embeds leave the text.
        let mut gallery = Vec::new();
        let mut source = std::borrow::Cow::Borrowed(row.body.as_str());
        if row.kind == public_form::GALLERY && canvas.is_none() {
            let mut kept = row.body.clone();
            for link in publish::checked_links(&row.body).iter().rev() {
                let name = publish::file_name(&link.title);
                let image = link.embed
                    && self.linked(&link.key()).is_none()
                    && images.contains(&name.to_lowercase());
                if image {
                    gallery.push(json!({
                        "src": files.clone() + &attachments::path_segment(name),
                        "caption": caption(link),
                    }));
                    kept.replace_range(link.range.clone(), "");
                }
            }
            gallery.reverse();
            source = std::borrow::Cow::Owned(kept);
        }
        // A canvas's summary is read from its text cards.
        let body = match &canvas {
            Some(canvas) => canvas["nodes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|node| node["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n\n"),
            None => publish::view_dated(&source, resolve, Some(date_format)),
        };
        let title = self.shown_title(date_format);
        let shows = |key: &str| self.shows(key);
        let at = |key: &str, at: NaiveDateTime| shows(key).then(|| time::json(at, Tz::UTC));
        let properties = if shows("properties") {
            let mut out = Map::new();
            if let Some(Yaml::Map(pairs)) = text::properties(&row.body) {
                for (key, value) in pairs {
                    // A clipping's mark for the AI, not a property its reader set.
                    if key.to_ruby_s() == "untrusted" {
                        continue;
                    }
                    let value = match value {
                        Yaml::Seq(items) => {
                            json!(
                                items
                                    .iter()
                                    .map(|i| link_text(&i.to_ruby_s()))
                                    .collect::<Vec<_>>()
                            )
                        }
                        other => json!(link_text(&other.to_ruby_s())),
                    };
                    out.insert(key.to_ruby_s(), value);
                }
            }
            Value::Object(out)
        } else {
            Value::Null
        };
        // A booking page or form ends with its form, not a reading length.
        let visitor_form =
            [public_form::booking::KIND, public_form::form::KIND].contains(&row.kind.as_str());
        let counts = if shows("counts") && !visitor_form {
            // Counted as visitors read it, so a hidden title's length stays
            // hidden.
            let read = link_text(text::without_frontmatter(&row.body));
            let words = word_count(text::without_frontmatter(&row.body));
            let backlinks: i64 = match row.page_id {
                Some(page) => {
                    sqlx::query_scalar(
                        "SELECT count(*) FROM publications WHERE taken_down_at IS NULL \
                         AND (expires_at IS NULL OR expires_at > $1) AND id <> $2 \
                         AND $3 = ANY(linked_page_ids)",
                    )
                    .bind(time::now())
                    .bind(row.id)
                    .bind(page)
                    .fetch_one(&mut *conn)
                    .await?
                }
                None => 0,
            };
            json!({ "words": words, "characters": read.chars().count(), "backlinks": backlinks })
        } else {
            Value::Null
        };
        Ok(json!({
            "title": title,
            "body": body,
            "look": row.look,
            "display": row.display,
            "author": shows("author").then_some(&row.author_name),
            "edited_at": at("edited", row.edited_at),
            "published_at": at("published", row.published_at),
            "properties": properties,
            "counts": counts,
            "canvas": canvas,
            "kind": row.kind,
            "gallery": gallery,
        }))
    }
}

/// A gallery image's caption: the embed's text after `|`, without a size
/// (`![[cat.png|Our cat|300]]` reads "Our cat"; `![[cat.png|300]]` none).
fn caption(link: &aquamarine_core::markdown::WikiLink) -> Option<String> {
    static SIZE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d+(x\d+)?$").unwrap());
    let text = link.text().trim();
    if text == link.title {
        return None;
    }
    let text = match text.rsplit_once('|') {
        Some((alt, size)) if SIZE.is_match(size.trim()) => alt.trim(),
        _ => text,
    };
    (!text.is_empty() && !SIZE.is_match(text)).then(|| text.to_string())
}

impl Publication {
    /// `Publication#authenticate_password`, off the runtime. A digest bcrypt
    /// cannot read fails the request, as `BCrypt::Errors::InvalidHash` does.
    pub(crate) async fn authenticate(&self, password: String) -> Result<bool, ApiError> {
        let Some(stored) = self.row.password_digest.clone() else {
            return Ok(false);
        };
        let failed = || {
            tracing::error!("a publication password could not be checked");
            ApiError::internal()
        };
        tokio::task::spawn_blocking(move || bcrypt::verify(password, &stored))
            .await
            .map_err(|_| failed())?
            .map_err(|_| failed())
    }
}

/// `BCrypt::Password.create` at bcrypt's default cost, off the runtime.
async fn digest(password: String) -> Result<String, ApiError> {
    let failed = || {
        tracing::error!("a publication password could not be hashed");
        ApiError::internal()
    };
    tokio::task::spawn_blocking(move || bcrypt::hash(password, bcrypt::DEFAULT_COST))
        .await
        .map_err(|_| failed())?
        .map_err(|_| failed())
}

fn slug_taken() -> ApiError {
    params::invalid(&["Slug is already taken".to_string()])
}

/// `rescue ActiveRecord::RecordNotUnique` in `claim_slug!`.
fn taken_on_conflict(error: sqlx::Error) -> ApiError {
    match error.as_database_error() {
        Some(e) if e.is_unique_violation() => slug_taken(),
        _ => error.into(),
    }
}

#[derive(sqlx::FromRow)]
struct Held {
    id: Uuid,
    publication_id: Option<Uuid>,
    released_at: Option<NaiveDateTime>,
}

async fn held_slug(
    conn: &mut PgConnection,
    host: &str,
    slug: &str,
) -> Result<Option<Held>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT id, publication_id, released_at FROM published_slugs WHERE host = $1 AND slug = $2",
    )
    .bind(host)
    .bind(slug)
    .fetch_optional(&mut *conn)
    .await?)
}

/// `Publication.default_slug`: the title parameterized, cut to 60
/// characters, and six random characters.
fn default_slug(title: &str) -> Result<String, ApiError> {
    let parameterized = parameterize(title);
    let cut: String = parameterized.chars().take(60).collect();
    let base = cut.strip_suffix('-').unwrap_or(&cut);
    let base = if params::blank(base) {
        "untitled"
    } else {
        base
    };
    Ok(format!("{base}-{}", token::alphanumeric(6)?.to_lowercase()))
}

/// `String#parameterize`: transliterated with I18n's Latin approximations,
/// runs of anything but letters, digits, `-` and `_` turned into `-`, no
/// `-` at either end, lower case. Like Rails, this keeps underscores, which
/// the slug format then refuses.
pub(crate) fn parameterize(text: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    let mut push = |c: char, out: &mut String| {
        if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
            if gap {
                out.push('-');
                gap = false;
            }
            out.push(c);
        } else {
            gap = true;
        }
    };
    for c in text.chars() {
        match transliterate(c) {
            Some(text) => text.chars().for_each(|c| push(c, &mut out)),
            None => push(c, &mut out),
        }
    }
    if gap {
        out.push('-');
    }
    let mut squeezed = String::with_capacity(out.len());
    for c in out.chars() {
        if !(c == '-' && squeezed.ends_with('-')) {
            squeezed.push(c);
        }
    }
    let trimmed = squeezed.strip_prefix('-').unwrap_or(&squeezed);
    let trimmed = trimmed.strip_suffix('-').unwrap_or(trimmed);
    trimmed.to_ascii_lowercase()
}

/// I18n's approximations for Latin-1, Latin Extended-A, Ǫǫ Ǭǭ and ẞ; `None` keeps
/// the character, which for anything outside ASCII becomes a separator.
fn transliterate(c: char) -> Option<&'static str> {
    const LATIN_1: [&str; 64] = [
        "A", "A", "A", "A", "A", "A", "AE", "C", "E", "E", "E", "E", "I", "I", "I", "I", "D", "N",
        "O", "O", "O", "O", "O", "x", "O", "U", "U", "U", "U", "Y", "Th", "ss", "a", "a", "a", "a",
        "a", "a", "ae", "c", "e", "e", "e", "e", "i", "i", "i", "i", "d", "n", "o", "o", "o", "o",
        "o", "?", "o", "u", "u", "u", "u", "y", "th", "y",
    ];
    const LATIN_EXTENDED_A: &str = "A a A a A a C c C c C c C c D d D d E e E e E e E e E e \
        G g G g G g G g H h H h I i I i I i I i I i IJ ij J j K k k L l L l L l L l L l \
        N n N n N n 'n NG ng O o O o O o OE oe R r R r R r S s S s S s S s T t T t T t \
        U u U u U u U u U u U u W w Y y Y Z z Z z Z z ?";
    let code = u32::from(c);
    match code {
        0xC0..=0xFF => Some(LATIN_1[(code - 0xC0) as usize]),
        0x100..=0x17F => LATIN_EXTENDED_A
            .split_whitespace()
            .nth((code - 0x100) as usize),
        0x1EA | 0x1EC => Some("O"),
        0x1EB | 0x1ED => Some("o"),
        0x1E9E => Some("SS"),
        _ => None,
    }
}

/// The page as the request has it: a sealed page carries the title and
/// body its app sent, and the link targets it resolved.
struct Draft {
    page: PageRow,
    stored_body: String,
    sent_targets: Option<HashMap<String, String>>,
}

/// Who acts on a publication: the API's caller or an MCP client's token.
pub(crate) struct Publisher<'a> {
    pub(crate) account_id: Uuid,
    pub(crate) preferences: &'a Value,
    pub(crate) user_id: Uuid,
    pub(crate) user_name: &'a str,
    pub(crate) zone: Tz,
    pub(crate) full_session: bool,
    /// Who the page's change is logged as made by.
    pub(crate) maker: Maker,
}

impl<'a> Publisher<'a> {
    fn of(ctx: &'a PublicationCtx) -> Self {
        Self {
            maker: Maker::default(),
            account_id: ctx.account.id,
            preferences: &ctx.account.preferences,
            user_id: ctx.user.id,
            user_name: &ctx.user.name,
            zone: ctx.zone,
            full_session: ctx.session.full(),
        }
    }
}

/// `set_page`. `sends` is true for the check and PUT, which publish a
/// sealed page from what its app sent.
async fn set_page(
    conn: &mut PgConnection,
    by: &Publisher<'_>,
    id: &str,
    params: &Params,
    sends: bool,
) -> Result<Draft, ApiError> {
    let mut page = super::find(conn, by.account_id, id).await?;
    let stored_body = page.body.clone();
    if page.readable() || !sends {
        return Ok(Draft {
            page,
            stored_body,
            sent_targets: None,
        });
    }
    let (Some(Value::String(body)), Some(Value::String(title))) =
        (params.get("body"), params.get("title"))
    else {
        return Err(locked(
            "this page is end-to-end encrypted; send the title and body to publish it",
        ));
    };
    if !by.full_session {
        return Err(locked(
            "this page is end-to-end encrypted; publish it from the app",
        ));
    }
    if page.kind == canvas::KIND
        && let Some(problem) = canvas::problem(body)
    {
        return Err(params::invalid(&[format!("Body {problem}")]));
    }
    page.title = title.clone();
    page.body = body.clone();
    let sent_targets = match params.get("link_targets") {
        Some(Value::Object(sent)) => sent
            .iter()
            .map(|(key, value)| (key.to_lowercase(), params::to_s(value)))
            .collect(),
        _ => HashMap::new(),
    };
    Ok(Draft {
        page,
        stored_body,
        sent_targets: Some(sent_targets),
    })
}

/// Why a saved page's note is refused: its text belongs to the site it was
/// read from.
const SAVED_COPY: &str = "This note is a copy of a web page, so it can't be published.";

/// The address a saved page's note was read from, by its frontmatter, or
/// `None` for any other note.
fn saved_from(body: &str) -> Option<String> {
    if !web_read::marked_untrusted(body) {
        return None;
    }
    let Some(Yaml::Map(pairs)) = text::properties(body) else {
        return None;
    };
    let (_, source) = pairs.iter().find(|(key, _)| key.to_ruby_s() == "source")?;
    web_address(&source.to_ruby_s())
}

/// `text` as the address of a Markdown link, when it is an http or https
/// one without a user name or password.
fn web_address(text: &str) -> Option<String> {
    let url = url::Url::parse(text).ok()?;
    let web = matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none();
    web.then(|| web_read::link_address(url.as_str()))
}

/// Where a link in a snapshot goes.
enum Linked {
    Note(Uuid),
    /// The web page a saved note is a copy of. The copy is never published,
    /// so links and embeds of it go to the original.
    Original(String),
}

/// Each link title in `body` and where it goes: the notes of
/// [`resolve_notes`], with the original in place of a saved page.
async fn resolve_links(
    conn: &mut PgConnection,
    account: Uuid,
    body: &str,
    draft: &Draft,
    cards: &[(String, Uuid)],
) -> Result<Vec<(String, Option<Linked>)>, ApiError> {
    let resolved = resolve_notes(conn, account, body, draft, cards).await?;
    let ids: Vec<Uuid> = resolved.iter().filter_map(|(_, id)| *id).collect();
    let originals: HashMap<Uuid, String> = sqlx::query_as::<_, (Uuid, String)>(
        "SELECT id, body FROM pages WHERE account_id = $1 AND id = ANY($2) \
         AND body LIKE '---%' AND position('untrusted' in body) > 0",
    )
    .bind(account)
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .filter_map(|(id, body)| Some((id, saved_from(&body)?)))
    .collect();
    Ok(resolved
        .into_iter()
        .map(|(key, id)| {
            // A sealed workspace's app sends the address of a saved page in
            // place of its id, as only the app can read it.
            let sent = draft.sent_targets.as_ref().and_then(|sent| sent.get(&key));
            let original = sent
                .and_then(|url| web_address(url))
                .or_else(|| originals.get(&id?).cloned());
            let target = original.map(Linked::Original).or(id.map(Linked::Note));
            (key, target)
        })
        .collect())
}

/// [`resolve_written`], with a canvas's note cards going to the note or
/// canvas each card carries the id of, when it is in this workspace.
async fn resolve_notes(
    conn: &mut PgConnection,
    account: Uuid,
    body: &str,
    draft: &Draft,
    cards: &[(String, Uuid)],
) -> Result<Vec<(String, Option<Uuid>)>, ApiError> {
    let mut resolved = resolve_written(conn, account, body, draft).await?;
    if cards.is_empty() {
        return Ok(resolved);
    }
    let ids: Vec<Uuid> = cards.iter().map(|(_, id)| *id).collect();
    let found: HashSet<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages WHERE account_id = $1 AND kind IN ('page', 'canvas') \
         AND id = ANY($2)",
    )
    .bind(account)
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    for (key, id) in cards.iter().filter(|(_, id)| found.contains(id)) {
        match resolved.iter_mut().find(|(k, _)| k == key) {
            Some((_, target)) => *target = Some(*id),
            None => resolved.push((key.clone(), Some(*id))),
        }
    }
    Ok(resolved)
}

/// `resolve_links`: each lowercased link title in `body` and the note it
/// goes to. A sealed page's targets come from its app; only the ids of the
/// workspace's notes are kept.
async fn resolve_written(
    conn: &mut PgConnection,
    account: Uuid,
    body: &str,
    draft: &Draft,
) -> Result<Vec<(String, Option<Uuid>)>, ApiError> {
    let mut keys: Vec<String> = Vec::new();
    for title in text::wikilink_titles(body) {
        let key = title.to_lowercase();
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    if let Some(sent) = &draft.sent_targets {
        let ids: Vec<Uuid> = keys
            .iter()
            .filter_map(|key| sent.get(key))
            .filter_map(|id| Uuid::parse_str(id).ok())
            .collect();
        let notes: HashSet<String> = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM pages WHERE account_id = $1 AND kind = 'page' AND id = ANY($2)",
        )
        .bind(account)
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|id| id.to_string())
        .collect();
        return Ok(keys
            .into_iter()
            .map(|key| {
                let id = sent
                    .get(&key)
                    .filter(|id| notes.contains(*id))
                    .and_then(|id| Uuid::parse_str(id).ok());
                (key, id)
            })
            .collect());
    }
    if keys.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<Option<Uuid>> = sqlx::query_scalar(&format!(
        "SELECT (SELECT id FROM pages WHERE account_id = $1 AND kind = 'page' AND {} \
         ORDER BY {}, archived_at IS NOT NULL LIMIT 1) \
         FROM unnest($2::text[]) WITH ORDINALITY k(key, n) ORDER BY n",
        super::link_match("k.key"),
        super::link_rank("k.key"),
    ))
    .bind(account)
    .bind(&keys)
    .fetch_all(&mut *conn)
    .await?;
    Ok(keys.into_iter().zip(ids).collect())
}

/// The snapshot body and its resolved links, which the check reads and
/// publishing stores.
struct Snapshot {
    body: String,
    targets: Vec<(String, Option<Linked>)>,
    /// The images it embeds, by lower-case name.
    files: HashMap<String, Uuid>,
}

/// `Publication.check`: what publishing the page as it is now would show
/// greyed out or leave out. `blocking` items need confirming.
async fn check_items(
    conn: &mut PgConnection,
    account: Uuid,
    draft: &Draft,
    existing: Option<&Publication>,
) -> Result<(Vec<Value>, Snapshot), ApiError> {
    let page = &draft.page;
    let display = existing
        .map(|p| &p.row.display)
        .filter(|d| params::present(d))
        .cloned()
        .unwrap_or_else(|| Value::Object(display_defaults()));
    let shows_properties = display
        .get("properties")
        .is_some_and(|v| !matches!(v, Value::Null | Value::Bool(false)));
    let is_canvas = page.kind == canvas::KIND;
    let (body, source, cards) = if is_canvas {
        let published = canvas::published(&page.body);
        let source = canvas::publish_source(&published.body);
        (published.body, source, published.notes)
    } else {
        let body = publish::snapshot(&page.body);
        (body.clone(), body, Vec::new())
    };
    let resolved = resolve_links(conn, account, &source, draft, &cards).await?;
    let targets: HashMap<&str, &Linked> = resolved
        .iter()
        .filter_map(|(key, target)| Some((key.as_str(), target.as_ref()?)))
        .collect();
    let ids: Vec<Uuid> = targets
        .values()
        .filter_map(|target| match target {
            Linked::Note(id) => Some(*id),
            Linked::Original(_) => None,
        })
        .collect();
    let archived: HashMap<Uuid, bool> = sqlx::query_as::<_, (Uuid, Option<NaiveDateTime>)>(
        "SELECT id, archived_at FROM pages WHERE account_id = $1 AND id = ANY($2)",
    )
    .bind(account)
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|(id, at)| (id, at.is_some()))
    .collect();
    let found: Vec<Uuid> = archived.keys().copied().collect();
    type Published = (
        Uuid,
        Option<NaiveDateTime>,
        Option<NaiveDateTime>,
        Option<String>,
    );
    let published: HashMap<Uuid, Target> = sqlx::query_as::<_, Published>(
        "SELECT page_id, taken_down_at, expires_at, password_digest FROM publications \
         WHERE page_id = ANY($1)",
    )
    .bind(&found)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|(page, taken_down_at, expires_at, digest)| {
        let target = Target {
            taken_down_at,
            expires_at,
            protected: digest.is_some_and(|d| !params::blank(&d)),
        };
        (page, target)
    })
    .collect();
    let own_expiry = existing.and_then(|p| p.row.expires_at);
    let shown = if is_canvas || shows_properties {
        source.as_str()
    } else {
        text::without_frontmatter(&source)
    };
    let mut seen: Vec<(bool, &str, Option<&str>)> = Vec::new();
    let links = publish::checked_links(shown);
    let files: Vec<String> = links
        .iter()
        .filter(|l| l.embed && publish::names_file(&l.title))
        .map(|l| publish::file_name(&l.title).to_string())
        .collect();
    let images = attachments::public_images(conn, account, &files).await?;
    let mut items = Vec::new();
    for link in &links {
        // Duplicates are dropped as written, before the title is stripped.
        let raw = &shown[link.range.clone()];
        // A Markdown link to a note's file names it by the file.
        let written = if raw.starts_with("[[") || raw.starts_with("![[") {
            let written = &shown[link.range.start + if link.embed { 3 } else { 2 }..link.range.end];
            &written[..written.find([']', '|', '#']).unwrap_or(written.len())]
        } else {
            link.title.as_str()
        };
        let key = (link.embed, written, link.alias.as_deref());
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        let linked = targets.get(link.title.to_lowercase().as_str());
        let target = match linked {
            Some(Linked::Note(id)) if archived.contains_key(id) => Some(*id),
            _ => None,
        };
        let reason = match target {
            _ if matches!(linked, Some(Linked::Original(_))) => Some("original"),
            Some(id) if id == page.id => None,
            None if link.embed
                && images.contains_key(&publish::file_name(&link.title).to_lowercase()) =>
            {
                None
            }
            None if link.embed && publish::names_file(&link.title) => Some("file"),
            None => Some("missing"),
            Some(id) if archived[&id] => Some("archived"),
            Some(id) => match published.get(&id) {
                None => Some("private"),
                Some(p) if p.taken_down_at.is_some() => Some("taken_down"),
                Some(p) if !super::live(p.taken_down_at, p.expires_at) => Some("expired"),
                Some(Target {
                    expires_at: Some(at),
                    ..
                }) if own_expiry.is_none_or(|own| *at < own) => Some("expires_first"),
                Some(p) if p.protected => Some("password"),
                Some(_) => None,
            },
        };
        if let Some(reason) = reason {
            let mut item = json!({
                "kind": if link.embed { "embed" } else { "link" },
                "title": link.title,
                "reason": reason,
                "blocking": !matches!(reason, "password" | "original"),
            });
            if let Some(Linked::Original(url)) = linked {
                let host = url::Url::parse(url).ok();
                item["host"] = json!(host.as_ref().and_then(|url| url.host_str()));
            }
            items.push(item);
        }
    }
    if shows_properties
        && !is_canvas
        && let Some(Yaml::Map(pairs)) = text::properties(&page.body)
        && !pairs.is_empty()
    {
        let keys: Vec<String> = pairs.iter().map(|(key, _)| key.to_ruby_s()).collect();
        items.push(json!({
            "kind": "properties",
            "title": keys.join(", "),
            "reason": "shown",
            "blocking": false,
        }));
    }
    Ok((
        items,
        Snapshot {
            body,
            targets: resolved,
            files: images,
        },
    ))
}

/// A linked page's publication, for the check.
struct Target {
    taken_down_at: Option<NaiveDateTime>,
    expires_at: Option<NaiveDateTime>,
    protected: bool,
}

async fn load(
    conn: &mut PgConnection,
    filter: &str,
    id: Uuid,
) -> Result<Vec<Publication>, ApiError> {
    let rows: Vec<Stored> = sqlx::query_as(&format!("SELECT {COLUMNS} {FROM} WHERE {filter}"))
        .bind(id)
        .fetch_all(&mut *conn)
        .await?;
    Ok(rows.into_iter().map(Publication::loaded).collect())
}

pub(super) async fn of_page(
    conn: &mut PgConnection,
    page: Uuid,
) -> Result<Option<Publication>, ApiError> {
    Ok(load(conn, "p.page_id = $1", page).await?.pop())
}

/// `PublishedSlug.find_by(host:, slug:)`: `None` when no one holds the
/// address, `Some(None)` when it is held for a publication since deleted.
pub(crate) async fn held_by(
    conn: &mut PgConnection,
    host: &str,
    slug: &str,
) -> Result<Option<Option<Publication>>, ApiError> {
    let Some(held) = held_slug(conn, host, slug).await? else {
        return Ok(None);
    };
    let Some(id) = held.publication_id else {
        return Ok(Some(None));
    };
    Ok(Some(load(conn, "p.id = $1", id).await?.pop()))
}

/// A domain's publications (`PublishingDomain#publications`).
pub(crate) async fn on_domain(
    conn: &mut PgConnection,
    domain: Uuid,
) -> Result<Vec<Publication>, ApiError> {
    load(conn, "p.domain_id = $1", domain).await
}

/// `Publication.linking_to`: other live publications whose links lead to
/// any of `publications`, as `guard!` lists them.
pub(crate) async fn linking_to(
    conn: &mut PgConnection,
    publications: &[&Publication],
) -> Result<Vec<Value>, ApiError> {
    let pages: Vec<Uuid> = publications.iter().filter_map(|p| p.row.page_id).collect();
    let ids: Vec<Uuid> = publications.iter().map(|p| p.row.id).collect();
    let rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT p.slug, p.title, d.host FROM publications p \
         LEFT JOIN publishing_domains d ON d.id = p.domain_id \
         WHERE p.taken_down_at IS NULL AND (p.expires_at IS NULL OR p.expires_at > $1) \
         AND p.linked_page_ids && $2::uuid[] AND NOT (p.id = ANY($3))",
    )
    .bind(time::now())
    .bind(&pages)
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .iter()
        .map(|(slug, title, host)| super::link(title, slug, host.as_deref()))
        .collect())
}

/// `Publication.clean_display`: the display keys sent, each true or false.
fn clean_display(params: &Params) -> Map<String, Value> {
    let Some(Value::Object(sent)) = params.get("display") else {
        return Map::new();
    };
    DISPLAY
        .iter()
        .filter_map(|key| {
            let value = sent.get(*key)?;
            if matches!(value, Value::Array(_) | Value::Object(_)) {
                return None;
            }
            Some((key.to_string(), Value::Bool(boolean(value) == Some(true))))
        })
        .collect()
}

fn confirmed(params: &Params, key: &str) -> bool {
    params.get(key).and_then(boolean) == Some(true)
}

/// `GET /pages/:page_id/publication`.
async fn show(
    ctx: PublicationCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let by = Publisher::of(&ctx);
    let draft = set_page(&mut conn, &by, &id, &params, false).await?;
    let publication = of_page(&mut conn, draft.page.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let body = publication
        .serialize(&mut conn, &draft.page, ctx.zone)
        .await?;
    Ok(json_response(StatusCode::OK, body))
}

/// The MCP tool `notes_publication_get`: the page's publication or null,
/// and what the check finds now.
pub(crate) async fn publication_state(
    conn: &mut PgConnection,
    by: &Publisher<'_>,
    id: &str,
) -> Result<Value, ApiError> {
    let draft = set_page(conn, by, id, &Params(Map::new()), false).await?;
    let existing = of_page(conn, draft.page.id).await?;
    let (items, _) = check_items(conn, by.account_id, &draft, existing.as_ref()).await?;
    let publication = match existing {
        Some(p) => Some(p.serialize(conn, &draft.page, by.zone).await?),
        None => None,
    };
    Ok(json!({
        "publication": publication,
        "check": items,
    }))
}

/// `GET` or `POST /pages/:page_id/publication/check`.
async fn check(
    ctx: PublicationCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let draft = set_page(&mut conn, &Publisher::of(&ctx), &id, &params, true).await?;
    if saved_from(&draft.page.body).is_some() {
        return Err(params::invalid(&[SAVED_COPY.to_string()]));
    }
    let existing = of_page(&mut conn, draft.page.id).await?;
    let (items, _) = check_items(&mut conn, ctx.account.id, &draft, existing.as_ref()).await?;
    Ok(json_response(StatusCode::OK, json!({ "items": items })))
}

/// `PUT /pages/:page_id/publication` (`Publication.publish_checked!`):
/// links that would go grey need `confirm`.
async fn publish_route(
    ctx: PublicationCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (body, events) = publish(&mut tx, &Publisher::of(&ctx), &id, &params, true).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::OK, body))
}

/// `Publication.publish_checked!`. `sends` is false for an MCP client,
/// which cannot send a sealed page's text.
pub(crate) async fn publish(
    conn: &mut PgConnection,
    by: &Publisher<'_>,
    id: &str,
    params: &Params,
    sends: bool,
) -> Result<(Value, Events), ApiError> {
    let draft = set_page(conn, by, id, params, sends).await?;
    let page = &draft.page;
    // A sealed page publishes only with the body its app decrypted, so its
    // public copy never goes blank.
    if !page.readable() && page.body == draft.stored_body {
        return Err(locked("this page is end-to-end encrypted"));
    }
    Publication::check_publishable(page)?;
    let existing = of_page(conn, page.id).await?;
    let (items, snapshot) = check_items(conn, by.account_id, &draft, existing.as_ref()).await?;
    if items.iter().any(|item| item["blocking"] == json!(true)) && !confirmed(params, "confirm") {
        return Err(ApiError::with(
            StatusCode::CONFLICT,
            json!({ "error": "Some links will not work for visitors.", "items": items }),
        ));
    }
    let mut publication = existing
        .unwrap_or_else(|| Publication::new(by.account_id, page.id, by.user_id, by.user_name));
    publication.assign_custom_css(params);
    publication.take_snapshot(page, snapshot, by.preferences);
    publication.assign_kind(conn, params, true).await?;
    let mut display = display_defaults();
    if let Value::Object(old) = &publication.row.display {
        for key in DISPLAY {
            if let Some(value) = old.get(*key) {
                display.insert(key.to_string(), value.clone());
            }
        }
    }
    display.extend(clean_display(params));
    publication.row.display = Value::Object(display);
    publication.assign_access(params, by.zone).await?;
    let slug = publication.assign_slug(params)?;
    let domain = publication.assign_domain(conn, params).await?;
    // A republish puts back a page that had expired.
    if publication
        .row
        .expires_at
        .is_some_and(|at| at < time::now())
        && params.scalar("expires_at").is_none()
    {
        publication.row.expires_at = None;
    }
    publication.row.taken_down_at = None;
    publication.row.takedown_reason = None;
    publication.claim_slug(conn, slug || domain).await?;
    publication.save(conn).await?;
    let events = publication.announce(conn, &by.maker).await?;
    let body = publication.serialize(conn, &draft.page, by.zone).await?;
    Ok((body, events))
}

/// `PATCH /pages/:page_id/publication` (`update_settings!`): settings only;
/// the snapshot stays as it is, except the CSS when `use_custom_css`
/// changes.
async fn update(
    ctx: PublicationCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let by = Publisher::of(&ctx);
    let draft = set_page(&mut tx, &by, &id, &params, false).await?;
    let mut publication = of_page(&mut tx, draft.page.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let was_live = publication.live();
    // Only the CSS changes; the rest of the look waits for a republish.
    if publication.assign_custom_css(&params) {
        let css = publication.custom_css(by.preferences);
        if let Value::Object(look) = &mut publication.row.look {
            look.insert("css".into(), json!(css));
        }
    }
    let mut display = match &publication.row.display {
        Value::Object(old) => old.clone(),
        _ => Map::new(),
    };
    display.extend(clean_display(&params));
    publication.row.display = Value::Object(display);
    publication.assign_kind(&mut tx, &params, false).await?;
    publication.assign_access(&params, ctx.zone).await?;
    // An expired page's snapshot is cleared, so a new expiry alone can't
    // bring it back.
    if !was_live && publication.live() {
        return Err(params::invalid(&[
            "Publish the page again to share it".to_string()
        ]));
    }
    let slug = publication.assign_slug(&params)?;
    let domain = publication.assign_domain(&mut tx, &params).await?;
    if slug || domain {
        publication.claim_slug(&mut tx, true).await?;
        // A page that is down holds its new slug for the hold, like its
        // old one.
        if !publication.live() {
            publication.release_slugs(&mut tx).await?;
        }
    }
    publication.save(&mut tx).await?;
    let events = publication.announce(&mut tx, &Maker::default()).await?;
    let body = publication
        .serialize(&mut tx, &draft.page, ctx.zone)
        .await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::OK, body))
}

/// `DELETE /pages/:page_id/publication` (`unpublish!`). Other live pages
/// linking here need `confirm_takedown`.
async fn unpublish(
    ctx: PublicationCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (body, events) = take_down(&mut tx, &Publisher::of(&ctx), &id, &params).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::OK, body))
}

/// `Publication#unpublish!`.
pub(crate) async fn take_down(
    conn: &mut PgConnection,
    by: &Publisher<'_>,
    id: &str,
    params: &Params,
) -> Result<(Value, Events), ApiError> {
    let draft = set_page(conn, by, id, params, false).await?;
    let mut publication = of_page(conn, draft.page.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    if publication.row.taken_down_at.is_some() {
        return Ok((
            publication.serialize(conn, &draft.page, by.zone).await?,
            Events::new(by.account_id),
        ));
    }
    let linked_from = linking_to(conn, &[&publication]).await?;
    if !linked_from.is_empty() && publication.live() && !confirmed(params, "confirm_takedown") {
        return Err(super::offline_conflict(publication.link(), linked_from));
    }
    publication.row.taken_down_at = Some(time::now());
    publication.row.takedown_reason = Some("unpublished".into());
    publication.clear_snapshot();
    publication.save(conn).await?;
    publication.release_slugs(conn).await?;
    let events = publication.announce(conn, &by.maker).await?;
    let body = publication.serialize(conn, &draft.page, by.zone).await?;
    Ok((body, events))
}

/// Before `page` is deleted: its publication goes offline as an unpublished
/// one does, without its snapshot, so that no text of the page stays on
/// the server.
pub(crate) async fn forget_page(conn: &mut PgConnection, page: Uuid) -> Result<(), ApiError> {
    let Some(mut publication) = of_page(conn, page).await? else {
        return Ok(());
    };
    publication.row.taken_down_at.get_or_insert_with(time::now);
    publication.row.takedown_reason = Some("unpublished".into());
    publication.clear_snapshot();
    publication.write(conn).await?;
    publication.release_slugs(conn).await
}

/// Drops the snapshot of every expired page that is not archived, for the
/// daily clean-up.
pub(crate) async fn clear_expired(pool: &sqlx::PgPool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE publications SET title = '', body = '', link_targets = '{}', \
         linked_page_ids = '{}', files = '{}', updated_at = $1 \
         WHERE expires_at < $1 AND takedown_reason IS DISTINCT FROM 'archived' \
         AND (title <> '' OR body <> '' OR link_targets <> '{}' OR linked_page_ids <> '{}' \
         OR files <> '{}')",
    )
    .bind(time::now())
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parameterize_matches_rails() {
        assert_eq!(parameterize("Café au lait!"), "cafe-au-lait");
        assert_eq!(parameterize("  --Straße  Æon_x--"), "strasse-aeon_x");
        assert_eq!(parameterize("日本"), "");
        assert_eq!(parameterize("Œuvre × 2"), "oeuvre-x-2");
    }

    /// The same table as "counts words and link targets without the
    /// frontmatter" in the app's markdown.test.js.
    #[test]
    fn counts_words_as_the_app_does() {
        for (text, words) in [
            (
                "See [[Trip to Lisbon#Day 1|the trip]] and ![[Packing list]].",
                4,
            ),
            ("![[Pasted image 20261205143629.png]]", 0),
            ("Trip ![[Pasted image 20261205143629.png]] photo", 2),
            ("Before ![[photo.png|300]], after.", 2),
            ("![a sunny beach](https://example.com/beach.png) Lisbon", 1),
            ("![](pics/a b.png)", 0),
            ("[[Trip to Lisbon]] [[Trip|the trip]]", 5),
            ("[a web link](https://example.com)", 3),
            ("Done — really", 2),
        ] {
            assert_eq!(word_count(text), words, "{text}");
        }
    }

    #[test]
    fn latin_extended_a_table_is_complete() {
        assert_eq!(transliterate('\u{17E}'), Some("z"));
        assert_eq!(transliterate('\u{17F}'), Some("?"));
        assert_eq!(transliterate('\u{149}'), Some("'n"));
    }
}
