//! Published pages anyone may read (`PublishedPagesController`): under /p/
//! on this server's own host, and at the root of a workspace's verified
//! domains. Also the TLS proxy's check for a domain
//! (`PublishingDomainsController`).
mod booking;
mod canvas;
mod form;
mod page;

use std::sync::LazyLock;
use std::time::Duration;

use axum::Router;
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use regex::Regex;
use serde_json::{Value, json};
use sqlx::PgConnection;
use tower_service::Service;

use super::attachments;
use super::home::nonce;
use super::pages::publications::{self, Publication};
use crate::browser::{Browser, Visitor, esc, html, redirect};
use crate::params::{self, Params};
use crate::{ApiError, AppState, link_preview, public_form, site, time};
use chrono::{NaiveDateTime, TimeDelta};

const UNLOCKED_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const NO_PAGE: &str = "There’s no page at this address.";

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/p/{slug}",
            get(show_here).post(unlock_here).fallback(super::not_found),
        )
        .route("/p/{slug}/files/{name}", get(file_here))
        .route("/p/{slug}/book", post(book_here).fallback(super::not_found))
        .route(
            "/p/{slug}/form",
            post(answer_here).fallback(super::not_found),
        )
        .route("/p/{slug}/preview.png", get(preview_here))
        .route(
            "/domains/tls_allowed",
            get(tls_allowed).fallback(super::not_found),
        )
        .route(page::STYLESHEET, get(page::stylesheet))
        .route(page::SCRIPT, get(page::script))
}

/// The routes a verified domain answers with in place of this server's own.
static DOMAIN: LazyLock<Router<AppState>> = LazyLock::new(|| {
    Router::new()
        .route("/", get(index))
        .route(page::STYLESHEET, get(page::stylesheet))
        .route(page::SCRIPT, get(page::script))
        .route(
            "/{slug}",
            get(show_there).post(unlock_there).fallback(missing),
        )
        .route("/{slug}/files/{name}", get(file_there))
        .route("/{slug}/book", post(book_there).fallback(missing))
        .route("/{slug}/form", post(answer_there).fallback(missing))
        .route("/{slug}/preview.png", get(preview_there))
        .fallback(missing)
});

/// The `constraints(PublishingDomain)` block of config/routes.rb: a request
/// for a verified host other than this server's own gets that domain's
/// pages, except `/up` and a `/` that is not a GET, which no route in the
/// block takes.
pub async fn custom_domain(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    let host = request_host(request.headers());
    let path = request.uri().path();
    let passes = host.is_empty()
        || host == site::host()
        || path == "/up"
        || (path == "/" && !matches!(*request.method(), Method::GET | Method::HEAD));
    if passes {
        return next.run(request).await;
    }
    match verified_domain(&state, &host).await {
        Ok(None) => next.run(request).await,
        Ok(Some(_)) => {
            let mut domain = DOMAIN.clone().with_state(state);
            match domain.call(request).await {
                Ok(response) => response,
                Err(never) => match never {},
            }
        }
        Err(e) => e.into_response(),
    }
}

/// `request.host`: the Host header without its port.
fn request_host(headers: &HeaderMap) -> String {
    headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .and_then(|h| h.split(':').next())
        .unwrap_or("")
        .to_string()
}

/// `PublishingDomain.verified.find_by(host:)`.
async fn verified_domain(state: &AppState, host: &str) -> Result<Option<uuid::Uuid>, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM publishing_domains WHERE status = 'verified' AND host = $1 LIMIT 1",
    )
    .bind(host)
    .fetch_optional(&state.pool)
    .await?)
}

/// `:slug` as Rails reads the segment: up to a dot, after which one more
/// segment is the format.
fn slug_param(segment: &str) -> Option<&str> {
    match segment.split_once('.') {
        None => Some(segment),
        Some((slug, format)) if !slug.is_empty() && !format.is_empty() && !format.contains('.') => {
            Some(slug)
        }
        _ => None,
    }
}

/// `GET /p/:slug`. A segment no route takes is this server's 404, where on a
/// domain `*path` takes it.
async fn show_here(
    visitor: Visitor,
    state: State<AppState>,
    Path(segment): Path<String>,
    Query(query): Query<Vec<(String, String)>>,
) -> Response {
    if slug_param(&segment).is_none() {
        return ApiError::not_found().into_response();
    }
    show(visitor, state, String::new(), segment, query).await
}

/// `GET /:slug` on a domain.
async fn show_there(
    visitor: Visitor,
    state: State<AppState>,
    headers: HeaderMap,
    Path(segment): Path<String>,
    Query(query): Query<Vec<(String, String)>>,
) -> Response {
    show(visitor, state, request_host(&headers), segment, query).await
}

/// `?requested=`: the UTC start of the booking request just sent, which
/// the page confirms. Anyone can write the address, so it only repeats a
/// time back.
fn requested(query: &[(String, String)]) -> Option<NaiveDateTime> {
    query
        .iter()
        .rev()
        .find(|(key, _)| key == "requested")
        .and_then(|(_, value)| {
            NaiveDateTime::parse_from_str(value, public_form::booking::START_FORMAT).ok()
        })
}

/// `?sent=1`: a form's answers were just saved.
fn answered(query: &[(String, String)]) -> bool {
    query
        .iter()
        .any(|(key, value)| key == "sent" && value == "1")
}

/// `POST /p/:slug/form`.
async fn answer_here(
    visitor: Visitor,
    state: State<AppState>,
    Path(slug): Path<String>,
    params: Result<Params, ApiError>,
) -> Response {
    answer(visitor, state, String::new(), slug, params).await
}

/// `POST /:slug/form` on a domain.
async fn answer_there(
    visitor: Visitor,
    state: State<AppState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    params: Result<Params, ApiError>,
) -> Response {
    answer(visitor, state, request_host(&headers), slug, params).await
}

/// A visitor's answers to a form: a new record of the form's collection,
/// marked as outside text. A field left wrong or too many answers show the
/// form again with what to change.
async fn answer(
    Visitor(mut b): Visitor,
    State(state): State<AppState>,
    host: String,
    slug: String,
    params: Result<Params, ApiError>,
) -> Response {
    let nonce = nonce();
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        let mut conn = state.pool.acquire().await?;
        let p = open_to(&b, &mut conn, &host, &slug).await?;
        if p.row().kind != public_form::form::KIND {
            return Err(ApiError::not_found());
        }
        let done = see_other(&format!("{}?sent=1", p.path()));
        // Answered as if it worked, and nothing is kept.
        if public_form::caught(&params) {
            return Ok(done);
        }
        let sent = params
            .get("field")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let mut answers = form::Answers {
            values: sent.clone(),
            ..form::Answers::default()
        };
        let limited = public_form::limited(&state, "published_forms", b.ip).is_some()
            || public_form::limited_on(&state, "published_form_pages", b.ip, p.row().id);
        if limited {
            answers.general = Some("Too many answers. Try again in a few minutes.".into());
            return render(
                &mut b,
                &mut conn,
                &p,
                &nonce,
                StatusCode::TOO_MANY_REQUESTS,
                Visit::Form(answers, None),
            )
            .await;
        }
        let options = public_form::form::Options::of(&p.row().options);
        let closed = |answers| Visit::Form(answers, Some(form::Notice::Closed));
        let open = public_form::form::collection(&mut conn, p.account_id(), &options)
            .await?
            .ok()
            .map(|install| {
                let schema = install
                    .schema_for(&options.collection)
                    .unwrap_or(&Value::Null);
                public_form::form::answerable(schema, &options.fields)
            })
            .filter(|fields| !fields.is_empty());
        let Some(fields) = open else {
            return render(
                &mut b,
                &mut conn,
                &p,
                &nonce,
                StatusCode::SERVICE_UNAVAILABLE,
                closed(answers),
            )
            .await;
        };
        let data = match public_form::form::read(&fields, &sent) {
            Ok(data) => data,
            Err(errors) => {
                answers.errors = errors;
                return render(
                    &mut b,
                    &mut conn,
                    &p,
                    &nonce,
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Visit::Form(answers, None),
                )
                .await;
            }
        };
        drop(conn);
        let mut tx = state.pool.begin().await?;
        use public_form::form::Answered;
        match public_form::form::save(&mut tx, &state, p.account_id(), &options, data).await? {
            Answered::Saved(events) => {
                tx.commit().await?;
                events.send(&state.pool);
                Ok(done)
            }
            Answered::Refused(message) => {
                tx.rollback().await?;
                answers.general = Some(message);
                let mut conn = state.pool.acquire().await?;
                render(
                    &mut b,
                    &mut conn,
                    &p,
                    &nonce,
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Visit::Form(answers, None),
                )
                .await
            }
            Answered::Closed => {
                tx.rollback().await?;
                let mut conn = state.pool.acquire().await?;
                render(
                    &mut b,
                    &mut conn,
                    &p,
                    &nonce,
                    StatusCode::SERVICE_UNAVAILABLE,
                    closed(answers),
                )
                .await
            }
        }
    }
    .await;
    respond(&mut b, &nonce, r)
}

/// `POST /p/:slug/book`.
async fn book_here(
    visitor: Visitor,
    state: State<AppState>,
    Path(slug): Path<String>,
    params: Result<Params, ApiError>,
) -> Response {
    book(visitor, state, String::new(), slug, params).await
}

/// `POST /:slug/book` on a domain.
async fn book_there(
    visitor: Visitor,
    state: State<AppState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
    params: Result<Params, ApiError>,
) -> Response {
    book(visitor, state, request_host(&headers), slug, params).await
}

/// A visitor's booking request: it waits for the page's author as a
/// proposed event, and the page then confirms it. A time taken meanwhile,
/// a field left wrong, or too many requests show the page again with what
/// to change.
async fn book(
    Visitor(mut b): Visitor,
    State(state): State<AppState>,
    host: String,
    slug: String,
    params: Result<Params, ApiError>,
) -> Response {
    let nonce = nonce();
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        let mut conn = state.pool.acquire().await?;
        let p = open_to(&b, &mut conn, &host, &slug).await?;
        if p.row().kind != public_form::booking::KIND {
            return Err(ApiError::not_found());
        }
        let back = |start: NaiveDateTime| {
            see_other(&format!(
                "{}?requested={}",
                p.path(),
                start.format(public_form::booking::START_FORMAT)
            ))
        };
        let parsed = public_form::booking::read(&params);
        // Answered as if it worked, and nothing is kept.
        if public_form::caught(&params) {
            return Ok(match &parsed {
                Ok(sent) => back(sent.start),
                Err(_) => see_other(&p.path()),
            });
        }
        let mut entered = booking::Entered {
            start: params.text("start"),
            name: params.text("name"),
            email: params.text("email"),
            message: params.text("message"),
            errors: Vec::new(),
        };
        let limited = public_form::limited(&state, "published_forms", b.ip).is_some()
            || public_form::limited_on(&state, "published_form_pages", b.ip, p.row().id);
        if limited {
            entered.errors.push((
                "start",
                "Too many requests. Try again in a few minutes.".into(),
            ));
            return render(
                &mut b,
                &mut conn,
                &p,
                &nonce,
                StatusCode::TOO_MANY_REQUESTS,
                Visit::Booking(entered, None),
            )
            .await;
        }
        let sent = match parsed {
            Ok(sent) => sent,
            Err(errors) => {
                entered.errors = errors;
                return render(
                    &mut b,
                    &mut conn,
                    &p,
                    &nonce,
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Visit::Booking(entered, None),
                )
                .await;
            }
        };
        drop(conn);
        let url = p.url();
        let page = public_form::booking::Page {
            id: p.row().id,
            account: p.account_id(),
            author: p.author_id(),
            title: &p.row().title,
            url: &url,
            options: public_form::booking::Options::of(&p.row().options),
        };
        let mut tx = state.pool.begin().await?;
        let outcome = public_form::booking::request(&mut tx, &page, &sent, time::now()).await?;
        use public_form::booking::Requested;
        match outcome {
            Requested::Waiting(start, _) => {
                tx.commit().await?;
                Ok(back(start))
            }
            Requested::Taken => {
                tx.rollback().await?;
                entered.start.clear();
                entered
                    .errors
                    .push(("start", "That time was just taken. Pick another.".into()));
                let mut conn = state.pool.acquire().await?;
                render(
                    &mut b,
                    &mut conn,
                    &p,
                    &nonce,
                    StatusCode::CONFLICT,
                    Visit::Booking(entered, None),
                )
                .await
            }
            Requested::Full | Requested::Closed => {
                tx.rollback().await?;
                let mut conn = state.pool.acquire().await?;
                render(
                    &mut b,
                    &mut conn,
                    &p,
                    &nonce,
                    StatusCode::SERVICE_UNAVAILABLE,
                    Visit::Booking(entered, Some(booking::Notice::Closed)),
                )
                .await
            }
        }
    }
    .await;
    respond(&mut b, &nonce, r)
}

/// `POST /p/:slug`.
async fn unlock_here(
    visitor: Visitor,
    state: State<AppState>,
    Path(segment): Path<String>,
    params: Result<Params, ApiError>,
) -> Response {
    if slug_param(&segment).is_none() {
        return ApiError::not_found().into_response();
    }
    unlock(visitor, state, String::new(), segment, params).await
}

/// `POST /:slug` on a domain.
async fn unlock_there(
    visitor: Visitor,
    state: State<AppState>,
    headers: HeaderMap,
    Path(segment): Path<String>,
    params: Result<Params, ApiError>,
) -> Response {
    unlock(visitor, state, request_host(&headers), segment, params).await
}

/// `GET /p/:slug/files/:name`.
async fn file_here(
    visitor: Visitor,
    state: State<AppState>,
    Path((segment, name)): Path<(String, String)>,
) -> Response {
    file(visitor, state, String::new(), segment, name).await
}

/// `GET /:slug/files/:name` on a domain.
async fn file_there(
    visitor: Visitor,
    state: State<AppState>,
    headers: HeaderMap,
    Path((segment, name)): Path<(String, String)>,
) -> Response {
    file(visitor, state, request_host(&headers), segment, name).await
}

/// An image the published note shows, while it is published and open to
/// this visitor; anything else is 404.
async fn file(
    Visitor(mut b): Visitor,
    State(state): State<AppState>,
    host: String,
    slug: String,
    name: String,
) -> Response {
    let r = async {
        let mut conn = state.pool.acquire().await?;
        let p = open_to(&b, &mut conn, &host, &slug).await?;
        let row = p
            .shown_image(&mut conn, &name)
            .await?
            .ok_or_else(ApiError::not_found)?;
        drop(conn);
        let mut response = attachments::serve(&state.files, p.account_id(), &row).await?;
        // Unpublishing has to reach visitors soon.
        let cache = if p.protected() {
            "private, max-age=300"
        } else {
            "public, max-age=300"
        };
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
        Ok(response)
    }
    .await;
    b.finish(r)
}

/// The publication at exactly `slug` on `host` while it is published and
/// open to this visitor; anything else is 404.
async fn open_to(
    b: &Browser,
    conn: &mut PgConnection,
    host: &str,
    slug: &str,
) -> Result<Publication, ApiError> {
    publications::held_by(conn, host, &slug.to_lowercase())
        .await?
        .flatten()
        .filter(|p| p.row().takedown_reason.as_deref() != Some("archived"))
        .filter(|p| p.live() && p.host() == host && p.row().slug == slug)
        .filter(|p| !p.protected() || unlocked(b, p))
        .ok_or_else(ApiError::not_found)
}

/// `GET /p/:slug/preview.png`.
async fn preview_here(
    visitor: Visitor,
    state: State<AppState>,
    Path(slug): Path<String>,
) -> Response {
    preview(visitor, state, String::new(), slug).await
}

/// `GET /:slug/preview.png` on a domain.
async fn preview_there(
    visitor: Visitor,
    state: State<AppState>,
    headers: HeaderMap,
    Path(slug): Path<String>,
) -> Response {
    preview(visitor, state, request_host(&headers), slug).await
}

/// The link preview card of a page whose meta tags link one: see
/// [`meta_tags`].
async fn preview(
    Visitor(mut b): Visitor,
    State(state): State<AppState>,
    host: String,
    slug: String,
) -> Response {
    let r = async {
        let mut conn = state.pool.acquire().await?;
        let p = open_to(&b, &mut conn, &host, &slug).await?;
        if !has_card(&p) {
            return Err(ApiError::not_found());
        }
        let (title, author) = p.card_text(&mut conn).await?;
        drop(conn);
        // The site card stands in for one that cannot be drawn.
        let card = match link_preview::post_card(title, author).await {
            Some(card) => card,
            None => axum::body::Bytes::from(link_preview::site_card().into_owned()),
        };
        let mut response = card.into_response();
        let out = response.headers_mut();
        out.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
        // Unpublishing has to reach visitors soon.
        out.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=300"),
        );
        Ok(response)
    }
    .await;
    b.finish(r)
}

/// Locked and expiring pages show their title only, so they get no card.
fn has_card(p: &Publication) -> bool {
    !p.protected() && p.row().expires_at.is_none()
}

/// `show`: the page, or its password form while it is locked.
async fn show(
    Visitor(mut b): Visitor,
    State(state): State<AppState>,
    host: String,
    segment: String,
    query: Vec<(String, String)>,
) -> Response {
    let nonce = nonce();
    let r = async {
        let mut conn = state.pool.acquire().await?;
        let p = match find(&mut b, &mut conn, &host, &segment, &nonce).await? {
            Found::Page(p) => p,
            Found::Answer(answer) => return Ok(answer),
        };
        if p.protected() && !unlocked(&b, &p) {
            return Ok(password_form(
                &mut b,
                &nonce,
                &p,
                StatusCode::UNAUTHORIZED,
                None,
            ));
        }
        let visit = match p.row().kind.as_str() {
            public_form::booking::KIND => {
                let minutes = public_form::booking::Options::of(&p.row().options).minutes;
                let sent = requested(&query)
                    .map(|start| booking::Notice::Sent(start, start + TimeDelta::minutes(minutes)));
                Visit::Booking(booking::Entered::default(), sent)
            }
            public_form::form::KIND => Visit::Form(
                form::Answers::default(),
                answered(&query).then_some(form::Notice::Sent),
            ),
            _ => Visit::Read,
        };
        render(&mut b, &mut conn, &p, &nonce, StatusCode::OK, visit).await
    }
    .await;
    respond(&mut b, &nonce, r)
}

/// What a visitor is doing on a page besides reading it.
enum Visit {
    Read,
    /// On a booking page: what they sent last, and what the block says in
    /// place of the form.
    Booking(booking::Entered, Option<booking::Notice>),
    /// On a form: what they sent last, and what the block says in place of
    /// the form.
    Form(form::Answers, Option<form::Notice>),
}

/// The page as `p` shows it now, with the block of its kind under the text.
async fn render(
    b: &mut Browser,
    conn: &mut PgConnection,
    p: &Publication,
    nonce: &str,
    status: StatusCode,
    visit: Visit,
) -> Result<Response, ApiError> {
    let view = p.view(conn).await?;
    let after = match visit {
        Visit::Read => String::new(),
        Visit::Booking(entered, notice) => {
            let options = public_form::booking::Options::of(&p.row().options);
            let offer =
                public_form::booking::offer(conn, p.account_id(), options, time::now()).await?;
            booking::block(
                &format!("{}/book", p.path()),
                &b.csrf_field(),
                &offer,
                options.minutes,
                &entered,
                notice.as_ref(),
            )
        }
        Visit::Form(answers, notice) => {
            let options = public_form::form::Options::of(&p.row().options);
            let fields = match public_form::form::collection(conn, p.account_id(), &options).await?
            {
                Ok(install) => public_form::form::answerable(
                    install
                        .schema_for(&options.collection)
                        .unwrap_or(&Value::Null),
                    &options.fields,
                ),
                Err(_) => Vec::new(),
            };
            let notice = match notice {
                None if fields.is_empty() => Some(form::Notice::Closed),
                notice => notice,
            };
            form::block(
                &format!("{}/form", p.path()),
                &b.csrf_field(),
                &fields,
                &answers,
                notice.as_ref(),
            )
        }
    };
    if has_card(p) {
        link_preview::prepare(
            view["title"].as_str().unwrap_or(""),
            view["author"].as_str(),
        );
    }
    let mut response = page::respond(
        status,
        &meta_tags(p, &view),
        &view["look"],
        nonce,
        &page::article(&view, &after),
        if view["canvas"].is_object() {
            page::Script::Canvas
        } else if p.row().kind == public_form::booking::KIND {
            page::Script::Booking
        } else {
            page::Script::None
        },
    );
    if p.protected() || p.row().expires_at.is_some() {
        noindex(&mut response);
    }
    Ok(response)
}

/// `unlock`: the password the form sent, which leaves a cookie that opens
/// the page for 30 days or until the password changes.
async fn unlock(
    Visitor(mut b): Visitor,
    State(state): State<AppState>,
    host: String,
    segment: String,
    params: Result<Params, ApiError>,
) -> Response {
    let nonce = nonce();
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        let mut conn = state.pool.acquire().await?;
        let p = match find(&mut b, &mut conn, &host, &segment, &nonce).await? {
            Found::Page(p) => p,
            Found::Answer(answer) => return Ok(answer),
        };
        drop(conn);
        let limited = state.rate_limits.exceeded_for(
            "published_pages",
            b.ip,
            Some(p.row().id),
            10,
            Duration::from_secs(300),
        );
        if limited {
            let message = "Too many tries. Try again in a few minutes.";
            return Ok(password_form(
                &mut b,
                &nonce,
                &p,
                StatusCode::TOO_MANY_REQUESTS,
                Some(message),
            ));
        }
        if !p.protected() {
            return Ok(see_other(&p.path()));
        }
        if !p.authenticate(params.text("password")).await? {
            return Ok(password_form(
                &mut b,
                &nonce,
                &p,
                StatusCode::UNAUTHORIZED,
                Some("Wrong password."),
            ));
        }
        b.set_encrypted_cookie(
            &cookie_name(&p),
            &json!(p.row().password_version),
            &p.path(),
            UNLOCKED_FOR,
        );
        Ok(see_other(&p.path()))
    }
    .await;
    respond(&mut b, &nonce, r)
}

/// `index`: `/` on a domain, the pages on it anyone may open.
async fn index(
    Visitor(mut b): Visitor,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let nonce = nonce();
    let host = request_host(&headers);
    let r = async {
        let Some(domain) = verified_domain(&state, &host).await? else {
            return Ok(status_page(&mut b, &nonce, StatusCode::NOT_FOUND, NO_PAGE));
        };
        let mut conn = state.pool.acquire().await?;
        let mut listed: Vec<Publication> = publications::on_domain(&mut conn, domain)
            .await?
            .into_iter()
            .filter(|p| p.live() && p.row().password_digest.is_none())
            .collect();
        listed.sort_by_key(|p| std::cmp::Reverse(p.row().published_at));
        let list = if listed.is_empty() {
            "<p>Nothing is published here yet.</p>\n".to_string()
        } else {
            let items: String = listed
                .iter()
                .map(|p| {
                    let row = p.row();
                    let title = if params::blank(&row.title) {
                        "Untitled"
                    } else {
                        &row.title
                    };
                    format!(
                        "      <li>\n        <a href=\"{}\">{}</a>\n        <time datetime=\"{}\">{}</time>\n      </li>\n",
                        esc(&p.path()),
                        esc(title),
                        row.published_at.format("%Y-%m-%dT%H:%M:%SZ"),
                        row.published_at.format("%-d %b %Y"),
                    )
                })
                .collect();
            format!("  <ul class=\"published-list\">\n{items}  </ul>\n")
        };
        let body = format!("<h1>{}</h1>\n{list}", esc(&host));
        let mut response = html(b.public_page(&host, Some("560px"), &body, Some(&nonce)));
        if listed.is_empty() {
            noindex(&mut response);
        }
        Ok(response)
    }
    .await;
    respond(&mut b, &nonce, r)
}

/// `missing`: any other address on a domain.
async fn missing(Visitor(mut b): Visitor) -> Response {
    let nonce = nonce();
    let r = Ok(status_page(&mut b, &nonce, StatusCode::NOT_FOUND, NO_PAGE));
    respond(&mut b, &nonce, r)
}

/// `GET /domains/tls_allowed?domain=`: 200 when the host is a verified
/// domain, else 404, with no body either way.
async fn tls_allowed(
    State(state): State<AppState>,
    Query(query): Query<Vec<(String, String)>>,
) -> Response {
    let host = query
        .iter()
        .rev()
        .find(|(key, _)| key == "domain")
        .map(|(_, value)| value.to_lowercase())
        .unwrap_or_default();
    match verified_domain(&state, &host).await {
        Ok(Some(_)) => StatusCode::OK.into_response(),
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(e) => e.into_response(),
    }
}

enum Found {
    Page(Box<Publication>),
    Answer(Response),
}

/// `find_publication`: the publication holding `segment` on `host`, or the
/// answer for an address that has none, has moved, or is spelled another
/// way.
async fn find(
    b: &mut Browser,
    conn: &mut PgConnection,
    host: &str,
    segment: &str,
    nonce: &str,
) -> Result<Found, ApiError> {
    let gone =
        |b: &mut Browser, message| Found::Answer(status_page(b, nonce, StatusCode::GONE, message));
    let Some(slug) = slug_param(segment) else {
        return Ok(Found::Answer(status_page(
            b,
            nonce,
            StatusCode::NOT_FOUND,
            NO_PAGE,
        )));
    };
    let Some(held) = publications::held_by(conn, host, &slug.to_lowercase()).await? else {
        return Ok(Found::Answer(status_page(
            b,
            nonce,
            StatusCode::NOT_FOUND,
            NO_PAGE,
        )));
    };
    let Some(p) = held.filter(|p| p.row().takedown_reason.as_deref() != Some("archived")) else {
        return Ok(gone(b, "This page was removed."));
    };
    if !p.live() {
        return Ok(gone(b, "This page is no longer shared."));
    }
    if p.host() != host {
        return Ok(Found::Answer(moved(&p.url())));
    }
    if p.row().slug != slug {
        return Ok(Found::Answer(moved(&p.path())));
    }
    Ok(Found::Page(Box::new(p)))
}

fn cookie_name(p: &Publication) -> String {
    format!("aquamarine_unlock_{}", p.row().id)
}

/// `cookies.encrypted[cookie_name] == password_version`.
fn unlocked(b: &Browser, p: &Publication) -> bool {
    b.encrypted_cookie(&cookie_name(p))
        .and_then(|v| v.as_i64())
        .is_some_and(|version| version == i64::from(p.row().password_version))
}

/// `meta_tags`: a locked or expiring page shows its title only.
fn meta_tags(p: &Publication, view: &Value) -> String {
    let plain_title = view["title"].as_str().unwrap_or("");
    let title = esc(plain_title);
    if !has_card(p) {
        return format!("<title>{title}</title>");
    }
    let summary = esc(&description(view["body"].as_str().unwrap_or("")));
    let author = view["author"].as_str();
    let image = format!(
        "{}/preview.png?v={}",
        p.url(),
        link_preview::version(plain_title, author)
    );
    format!(
        "<title>{title}</title>\n<meta name=\"description\" content=\"{summary}\">\n\
         <meta property=\"og:title\" content=\"{title}\">\n\
         <meta property=\"og:description\" content=\"{summary}\">\n\
         <meta property=\"og:type\" content=\"article\">\n{}",
        image_tags(&image, plain_title)
    )
}

/// The Open Graph and Twitter tags of a link preview card at `url`.
pub(crate) fn image_tags(url: &str, alt: &str) -> String {
    format!(
        "<meta property=\"og:image\" content=\"{url}\">\n\
         <meta property=\"og:image:width\" content=\"{width}\">\n\
         <meta property=\"og:image:height\" content=\"{height}\">\n\
         <meta property=\"og:image:alt\" content=\"{alt}\">\n\
         <meta name=\"twitter:card\" content=\"summary_large_image\">\n",
        url = esc(url),
        width = link_preview::WIDTH,
        height = link_preview::HEIGHT,
        alt = esc(alt),
    )
}

/// `description`: the body without markup, squished and cut to 160
/// characters.
fn description(body: &str) -> String {
    static MARKUP: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"<[^>]+>|\]\([^)]*\)|[#*_`>\[\]!=|~-]").unwrap());
    let body = aquamarine_core::markdown::publish::without_column_markers(body);
    let plain = MARKUP.replace_all(&body, " ");
    let squished = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    if squished.chars().count() > 160 {
        format!("{}...", squished.chars().take(157).collect::<String>())
    } else {
        squished
    }
}

/// `password_form`: the form in the author's look with nothing of the page
/// but that. The field never gets a value, so custom CSS attribute
/// selectors cannot read what is typed.
fn password_form(
    b: &mut Browser,
    nonce: &str,
    p: &Publication,
    status: StatusCode,
    error: Option<&str>,
) -> Response {
    let (invalid, error) = match error {
        Some(message) => (
            r#"true" aria-describedby="password-error"#,
            format!(
                "\n      <p class=\"published-lock-error\" id=\"password-error\" role=\"alert\">{}</p>",
                esc(message)
            ),
        ),
        None => ("false", String::new()),
    };
    let form = format!(
        r#"<main class="published-lock">
  <h1>This page is password protected</h1>
  <form action="{action}" accept-charset="UTF-8" method="post">{csrf}
    <label for="password">Password</label>
    <input required="required" autofocus="autofocus" autocomplete="current-password" aria-invalid="{invalid}" type="password" name="password" id="password" />{error}
    <button name="button" type="submit">Open page</button>
</form></main>
"#,
        action = esc(&p.path()),
        csrf = b.csrf_field(),
    );
    let mut response = page::respond(
        status,
        "<title>Password required</title>",
        &p.row().look,
        nonce,
        &form,
        page::Script::None,
    );
    noindex(&mut response);
    response
}

/// `status_page`: `message` alone in the public layout.
fn status_page(b: &mut Browser, nonce: &str, status: StatusCode, message: &str) -> Response {
    let body = format!(
        "<h1>{message}</h1>\n<p><a href=\"{}/\">Go to Aquamarine</a></p>\n",
        esc(&site::origin()),
        message = esc(message),
    );
    let mut response = (
        status,
        html(b.public_page(message, None, &body, Some(nonce))),
    )
        .into_response();
    noindex(&mut response);
    response
}

fn noindex(response: &mut Response) {
    response
        .headers_mut()
        .insert("x-robots-tag", HeaderValue::from_static("noindex"));
}

fn moved(location: &str) -> Response {
    with_status(redirect(location), StatusCode::MOVED_PERMANENTLY)
}

fn see_other(location: &str) -> Response {
    with_status(redirect(location), StatusCode::SEE_OTHER)
}

fn with_status(mut response: Response, status: StatusCode) -> Response {
    *response.status_mut() = status;
    response
}

/// The answer with the controller's content security policy, whose script
/// nonce the public layout's `csp_meta_tag` repeats, unless it is a
/// published page or form with its own.
fn respond(b: &mut Browser, nonce: &str, r: Result<Response, ApiError>) -> Response {
    let own = r
        .as_ref()
        .is_ok_and(|r| r.headers().contains_key(header::CONTENT_SECURITY_POLICY));
    let mut response = b.finish(r);
    if own {
        return response;
    }
    let csp = format!(
        "default-src 'self'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'unsafe-inline'; \
         img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; \
         base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    );
    if let Ok(value) = HeaderValue::from_str(&csp) {
        response
            .headers_mut()
            .insert(header::CONTENT_SECURITY_POLICY, value);
    }
    response
}
