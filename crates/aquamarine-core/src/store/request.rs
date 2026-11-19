//! Calls to the server outside the outbox: the one generic request the
//! endpoint functions in [`crate::api`] are built on, and the opening and
//! sealing of text they share with the store.
use serde::Serialize;
use serde::de::{DeserializeOwned, IgnoredAny};

use super::event::Collection;
use super::platform::{Clock, Encryption, Keys, Method, Request, Response, Storage, Transport};
use super::records::NotePage;
use super::sync::{EVENT_LOCKED, Failure, parse, refusal};
use super::text;
use super::{ApiError, Store};
use crate::api::ai::SealedRow;
use crate::api::calendar::{CalendarEvent, EventContent};
use crate::api::pages::{FoundPage, FoundTitle, ListedPage, Page, PageContent};
use crate::sealed::{EventText, PageText, SealedEvent};

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// Sends one request to `/api/v1` now, outside the outbox, and reads
    /// the answer as `R`. `query` is percent-encoded onto `path`; `body` is
    /// sent as JSON. An answer with no body reads as JSON `null`.
    ///
    /// Fails as the outbox does: status 0 when the server cannot be
    /// reached, 401 after the server signed the device out, 403 for a
    /// sealed record this device has no key for, and the server's `error`
    /// for any other refusal.
    pub async fn request<B, R>(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&B>,
    ) -> Result<R, ApiError>
    where
        B: Serialize + ?Sized,
        R: DeserializeOwned,
    {
        read(self.respond(method, path, query, body).await?)
    }

    /// As [`request`](Self::request), but an answer of status `refused`
    /// whose body reads as `E` comes back as `Ok(Err(E))`: a 409 that
    /// lists what needs confirming, or a 422 that carries the record.
    pub async fn request_or<B, R, E>(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&B>,
        refused: u16,
    ) -> Result<Result<R, E>, ApiError>
    where
        B: Serialize + ?Sized,
        R: DeserializeOwned,
        E: DeserializeOwned,
    {
        let response = self.respond(method, path, query, body).await?;
        if response.status == refused
            && let Ok(body) = serde_json::from_str(&response.body)
        {
            return Ok(Err(body));
        }
        read(response).map(Ok)
    }

    /// As [`request`](Self::request), but sent with `token` instead of the
    /// device's session, such as an extension's own token, so the server
    /// holds it to that token's scopes. A 401 does not sign the device out.
    pub async fn request_as<B, R>(
        &self,
        token: &str,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&B>,
    ) -> Result<R, ApiError>
    where
        B: Serialize + ?Sized,
        R: DeserializeOwned,
    {
        let request = Request {
            method,
            path: with_query(path, query),
            body: body.map(|b| serde_json::to_string(b).expect("API requests serialize")),
            token: token.to_string(),
            account: self.account(),
        };
        match self.transport.send(request).await {
            Ok(response) if response.status != 0 => read(response),
            _ => Err(Failure::Unreachable.into_error()),
        }
    }

    /// A request whose answer is not read, such as a 204.
    pub(crate) async fn request_unread<B: Serialize + ?Sized>(
        &self,
        method: Method,
        path: &str,
        body: Option<&B>,
    ) -> Result<(), ApiError> {
        self.request::<B, IgnoredAny>(method, path, &[], body)
            .await
            .map(|_| ())
    }

    async fn respond<B: Serialize + ?Sized>(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&B>,
    ) -> Result<Response, ApiError> {
        let body = body.map(|b| serde_json::to_string(b).expect("API requests serialize"));
        self.exchange(method, with_query(path, query), body)
            .await
            .map_err(Failure::into_error)
    }

    // Sealed text ------------------------------------------------------------

    /// The event with its text opened, when this device holds the key it
    /// was sealed with. One it cannot open stays sealed.
    pub(crate) fn open_event(&self, mut event: CalendarEvent) -> CalendarEvent {
        if let EventContent::Sealed {
            sealed,
            record_refs,
        } = &event.content
            && let Some(key) = self.keys.events_at(sealed.key_version())
            && let Ok(text) = sealed.open(&key, &event.fields.id)
        {
            event.content = EventContent::Plain {
                title: text.title,
                location: Some(text.location).filter(|s| !s.is_empty()),
                meeting_url: Some(text.meeting_url).filter(|s| !s.is_empty()),
                description: Some(text.description).filter(|s| !s.is_empty()),
                record_refs: text
                    .record_refs
                    .or_else(|| record_refs.clone())
                    .unwrap_or_default(),
            };
        }
        event
    }

    pub(crate) fn open_events(&self, events: Vec<CalendarEvent>) -> Vec<CalendarEvent> {
        events.into_iter().map(|e| self.open_event(e)).collect()
    }

    /// A search hit with its title opened, as [`open_event`](Self::open_event).
    pub(crate) fn open_found(&self, mut page: FoundPage) -> FoundPage {
        if let FoundTitle::Sealed { sealed, title } = &page.title
            && let Some(key) = self.keys.pages_at(sealed.key_version())
            && let Ok(text) = sealed.open(&key, &page.fields.id)
        {
            page.title =
                FoundTitle::Plain(text.title.or_else(|| title.clone()).unwrap_or_default());
        }
        page
    }

    pub(crate) fn note_page(&self, page: Page) -> NotePage {
        let key = match &page.content {
            PageContent::Sealed { sealed, .. } => self.keys.pages_at(sealed.key_version()),
            PageContent::Plain { .. } => None,
        };
        NotePage::from_page(page, key.as_deref())
    }

    /// A listed page, with the text this device already holds for it.
    pub(crate) fn listed_note(&self, row: ListedPage) -> NotePage {
        let known = self.page(&row.fields.id);
        NotePage::from_listed(row, known.as_ref())
    }

    /// A page the server made or changed outside the outbox, kept in the
    /// device's copy unless an edit of it waits or the workspace changed
    /// while the request was out.
    pub(crate) fn keep_page(&self, page: Page, generation: u64) -> NotePage {
        let page = self.note_page(page);
        let id = page.id().to_string();
        if !self.stale(generation) && !self.state.borrow().waiting(&id) {
            self.put(Collection::Pages, id, page.clone(), |r| &mut r.pages);
            self.save();
        }
        page
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation.get()
    }

    pub(crate) fn page_encryption(&self) -> Encryption<PageText> {
        self.keys.pages()
    }

    /// A new event's text sealed under an id picked here, while the
    /// workspace encrypts its calendar; `None` while it does not.
    pub(crate) fn seal_new_event(&self, text: &EventText) -> Result<Option<SealedRow>, ApiError> {
        let locked = || ApiError {
            status: 403,
            message: EVENT_LOCKED.into(),
        };
        let key = match self.keys.events() {
            Encryption::Plain => return Ok(None),
            Encryption::Sealed(None) => return Err(locked()),
            Encryption::Sealed(Some(key)) => key,
        };
        let id = text::uuid();
        let sealed = SealedEvent::seal(&key, &id, text).map_err(|_| locked())?;
        Ok(Some(SealedRow {
            id,
            ciphertext: sealed.ciphertext().to_string(),
            key_version: sealed.key_version(),
        }))
    }
}

fn read<R: DeserializeOwned>(response: Response) -> Result<R, ApiError> {
    if !(200..300).contains(&response.status) {
        return Err(refusal(response.status, &response.body).into_error());
    }
    let body = match response.body.trim() {
        "" => "null",
        body => body,
    };
    parse(body).map_err(Failure::into_error)
}

fn with_query(path: &str, query: &[(&str, &str)]) -> String {
    if query.is_empty() {
        return path.to_string();
    }
    let pairs: Vec<String> = query
        .iter()
        .map(|(name, value)| format!("{}={}", encode(name), encode(value)))
        .collect();
    format!("{path}?{}", pairs.join("&"))
}

// Everything but RFC 3986's unreserved characters.
fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}
