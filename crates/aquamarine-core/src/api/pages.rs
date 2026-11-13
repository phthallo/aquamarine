//! /pages, with publishing (/pages/:id/publication) and /publishing_domains.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{Empty, NO_BODY, nullable};
use crate::sealed::SealedPage;
use crate::store::{ApiError, Clock, Keys, Method, NotePage, Storage, Store, Transport};

// Page writes and the archive, restore and favorite actions go through the
// outbox; `Store::load_page` fetches one page.
impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// `GET /pages/daily`: today's daily note, made if it was missing, and
    /// whether this call made it. Kept in the device's copy.
    pub async fn daily_page(&self) -> Result<(NotePage, bool), ApiError> {
        let g = self.generation();
        let daily: DailyPage = self
            .request(Method::Get, "/pages/daily", &[], NO_BODY)
            .await?;
        Ok((self.keep_page(daily.page, g), daily.created))
    }

    /// `POST /pages/:id/duplicate`. The copy is kept in the device's copy.
    /// The server refuses a sealed page (403), as it cannot read it.
    pub async fn duplicate_page(&self, id: &str) -> Result<NotePage, ApiError> {
        let g = self.generation();
        let path = format!("/pages/{}/duplicate", self.server_id(id));
        let page = self
            .request(Method::Post, &path, &[], Some(&Empty {}))
            .await?;
        Ok(self.keep_page(page, g))
    }

    /// `GET /pages?reference=`: plain notes that refer to an extension
    /// record, "<extension>/<record id>".
    pub async fn pages_linking(&self, reference: &str) -> Result<Vec<NotePage>, ApiError> {
        let rows: Vec<ListedPage> = self
            .request(Method::Get, "/pages", &[("reference", reference)], NO_BODY)
            .await?;
        Ok(rows.into_iter().map(|row| self.listed_note(row)).collect())
    }

    pub async fn publication(&self, page_id: &str) -> Result<Publication, ApiError> {
        let path = self.publication_path(page_id, "");
        self.request(Method::Get, &path, &[], NO_BODY).await
    }

    /// `PUT /pages/:id/publication`: snapshots the page as it is now. A
    /// sealed page needs `input.text`. Without `input.confirm`, links that
    /// would go grey are refused (409) with the check.
    pub async fn publish(
        &self,
        page_id: &str,
        input: &PublicationInput,
    ) -> Result<Result<Publication, PublicationCheck>, ApiError> {
        let path = self.publication_path(page_id, "");
        self.request_or(Method::Put, &path, &[], Some(input), 409)
            .await
    }

    /// `PATCH /pages/:id/publication`: changes the settings and keeps the
    /// snapshot.
    pub async fn update_publication(
        &self,
        page_id: &str,
        input: &PublicationInput,
    ) -> Result<Publication, ApiError> {
        let path = self.publication_path(page_id, "");
        self.request(Method::Patch, &path, &[], Some(input)).await
    }

    /// `DELETE /pages/:id/publication`. Without `confirm_takedown`, a page
    /// other published pages link to is refused (409) with them.
    pub async fn unpublish(
        &self,
        page_id: &str,
        confirm_takedown: bool,
    ) -> Result<Result<Publication, ConfirmationNeeded>, ApiError> {
        let path = self.publication_path(page_id, "");
        let body = ConfirmTakedown {
            confirm_takedown: confirm_takedown.then_some(true),
        };
        self.request_or(Method::Delete, &path, &[], Some(&body), 409)
            .await
    }

    /// `GET /pages/:id/publication/check`, or for a sealed page, which the
    /// server cannot read, `POST` with its opened text.
    pub async fn publication_check(
        &self,
        page_id: &str,
        text: Option<&OpenedText>,
    ) -> Result<PublicationCheck, ApiError> {
        let path = self.publication_path(page_id, "/check");
        match text {
            None => self.request(Method::Get, &path, &[], NO_BODY).await,
            Some(text) => self.request(Method::Post, &path, &[], Some(text)).await,
        }
    }

    fn publication_path(&self, page_id: &str, rest: &str) -> String {
        format!("/pages/{}/publication{rest}", self.server_id(page_id))
    }

    pub async fn publishing_domains(&self) -> Result<Vec<PublishingDomain>, ApiError> {
        self.request(Method::Get, "/publishing_domains", &[], NO_BODY)
            .await
    }

    pub async fn publishing_domain(&self, id: &str) -> Result<PublishingDomain, ApiError> {
        let path = format!("/publishing_domains/{id}");
        self.request(Method::Get, &path, &[], NO_BODY).await
    }

    pub async fn add_publishing_domain(&self, host: &str) -> Result<PublishingDomain, ApiError> {
        let body = NewDomain { host: host.into() };
        self.request(Method::Post, "/publishing_domains", &[], Some(&body))
            .await
    }

    /// `POST /publishing_domains/:id/check`: looks up its DNS records again.
    pub async fn check_publishing_domain(&self, id: &str) -> Result<PublishingDomain, ApiError> {
        let path = format!("/publishing_domains/{id}/check");
        self.request(Method::Post, &path, &[], Some(&Empty {}))
            .await
    }

    /// `DELETE /publishing_domains/:id`. Without `confirm`, a domain with
    /// live pages is refused (409) with them.
    pub async fn remove_publishing_domain(
        &self,
        id: &str,
        confirm: bool,
    ) -> Result<Result<DomainRemoved, ConfirmationNeeded>, ApiError> {
        let path = format!("/publishing_domains/{id}");
        let body = RemoveDomain {
            confirm: confirm.then_some(true),
        };
        self.request_or(Method::Delete, &path, &[], Some(&body), 409)
            .await
    }
}

/// What every page row carries besides its text.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PageFields {
    pub id: String,
    /// "page", "folder", "database" and so on; notes are "page".
    pub kind: String,
    pub icon: Option<String>,
    pub parent_id: Option<String>,
    pub position: i64,
    pub template: bool,
    pub favorite: bool,
    pub archived_at: Option<String>,
    pub updated_at: String,
    /// Tag names.
    pub tags: Vec<String>,
    /// The titles this page links to.
    pub links: Vec<String>,
    pub aliases: Vec<String>,
    pub category: Option<String>,
    /// The day a daily note is for.
    pub date: Option<String>,
    pub publication: Option<PublicationSummary>,
}

/// A page's title and body: plain, or sealed on a device.
///
/// The sealed slot takes only a [`SealedPage`], which only
/// [`Sealed::seal`](crate::sealed::Sealed::seal) or a ciphertext read from
/// the server makes, so a plain title or body cannot be put there:
///
/// ```compile_fail
/// use aquamarine_core::api::pages::PageContent;
/// use aquamarine_core::sealed::PageText;
/// let content = PageContent::Sealed {
///     sealed: PageText { title: Some("Diary".into()), body: "plain".into() },
///     title: None,
/// };
/// ```
///
/// ```compile_fail
/// use aquamarine_core::api::pages::PageContent;
/// let content = PageContent::Sealed { sealed: "Diary".to_string(), title: None };
/// ```
///
/// ```
/// use aquamarine_core::api::pages::PageContent;
/// use aquamarine_core::{crypto, sealed::{CollectionKey, PageText, SealedPage}};
/// let key = CollectionKey::<PageText>::new("a1", 1, crypto::random::<32>().as_ref()).unwrap();
/// let text = PageText { title: Some("Diary".into()), body: "Hello".into() };
/// let content = PageContent::Sealed { sealed: SealedPage::seal(&key, "p1", &text).unwrap(), title: None };
/// ```
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(try_from = "ContentWire", into = "ContentWire")]
pub enum PageContent {
    Plain {
        title: String,
        body: String,
    },
    Sealed {
        sealed: SealedPage,
        /// The plain title of a page sealed before titles were. `None` once
        /// the title is sealed too.
        title: Option<String>,
    },
}

// The server sends a sealed page's body as null and its title as null, or
// as the plain title of a page sealed before titles were.
#[derive(Serialize, Deserialize)]
struct ContentWire {
    title: Option<String>,
    body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ciphertext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key_version: Option<u32>,
}

impl TryFrom<ContentWire> for PageContent {
    type Error = &'static str;

    fn try_from(wire: ContentWire) -> Result<Self, Self::Error> {
        match (wire.ciphertext, wire.key_version) {
            (Some(ciphertext), Some(key_version)) => {
                if wire.body.is_some() {
                    return Err("a sealed page has a plain body");
                }
                let sealed = SealedPage::from_wire(ciphertext, key_version)
                    .map_err(|_| "malformed ciphertext")?;
                Ok(Self::Sealed {
                    sealed,
                    title: wire.title,
                })
            }
            (None, None) => Ok(Self::Plain {
                title: wire.title.ok_or("a plain page has no title")?,
                body: wire.body.ok_or("a plain page has no body")?,
            }),
            _ => Err("ciphertext and key_version come together"),
        }
    }
}

impl From<PageContent> for ContentWire {
    fn from(content: PageContent) -> Self {
        match content {
            PageContent::Plain { title, body } => Self {
                title: Some(title),
                body: Some(body),
                ciphertext: None,
                key_version: None,
            },
            PageContent::Sealed { sealed, title } => Self {
                title,
                body: None,
                ciphertext: Some(sealed.ciphertext().to_string()),
                key_version: Some(sealed.key_version()),
            },
        }
    }
}

/// A page as `GET /pages/:id`, create, update and the page actions send it.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Page {
    #[serde(flatten)]
    pub fields: PageFields,
    #[serde(flatten)]
    pub content: PageContent,
}

/// `GET /pages/daily`: today's daily note, made if it was missing (201).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DailyPage {
    #[serde(flatten)]
    pub page: Page,
    pub created: bool,
}

/// A row of `GET /pages`, which leaves out the body and the ciphertext.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ListedPage {
    #[serde(flatten)]
    pub fields: PageFields,
    #[serde(flatten)]
    pub title: ListedTitle,
}

/// A listed page's title. A sealed page's title is only on the device.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(try_from = "ListedWire", into = "ListedWire")]
pub enum ListedTitle {
    Plain(String),
    Sealed {
        key_version: u32,
        /// As [`PageContent::Sealed`]'s `title`.
        title: Option<String>,
    },
}

#[derive(Serialize, Deserialize)]
struct ListedWire {
    title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key_version: Option<u32>,
}

impl TryFrom<ListedWire> for ListedTitle {
    type Error = &'static str;

    fn try_from(wire: ListedWire) -> Result<Self, Self::Error> {
        match wire.key_version {
            Some(key_version) => Ok(Self::Sealed {
                key_version,
                title: wire.title,
            }),
            None => Ok(Self::Plain(wire.title.ok_or("a plain page has no title")?)),
        }
    }
}

impl From<ListedTitle> for ListedWire {
    fn from(title: ListedTitle) -> Self {
        match title {
            ListedTitle::Plain(title) => Self {
                title: Some(title),
                key_version: None,
            },
            ListedTitle::Sealed { key_version, title } => Self {
                title,
                key_version: Some(key_version),
            },
        }
    }
}

/// A page found by `GET /search`, which leaves out the body but keeps a
/// sealed page's ciphertext so the device can open its title.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FoundPage {
    #[serde(flatten)]
    pub fields: PageFields,
    #[serde(flatten)]
    pub title: FoundTitle,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(try_from = "FoundWire", into = "FoundWire")]
pub enum FoundTitle {
    Plain(String),
    Sealed {
        sealed: SealedPage,
        /// As [`PageContent::Sealed`]'s `title`.
        title: Option<String>,
    },
}

#[derive(Serialize, Deserialize)]
struct FoundWire {
    title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ciphertext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key_version: Option<u32>,
}

impl TryFrom<FoundWire> for FoundTitle {
    type Error = &'static str;

    fn try_from(wire: FoundWire) -> Result<Self, Self::Error> {
        match (wire.ciphertext, wire.key_version) {
            (Some(ciphertext), Some(key_version)) => Ok(Self::Sealed {
                sealed: SealedPage::from_wire(ciphertext, key_version)
                    .map_err(|_| "malformed ciphertext")?,
                title: wire.title,
            }),
            (None, None) => Ok(Self::Plain(wire.title.ok_or("a plain page has no title")?)),
            _ => Err("ciphertext and key_version come together"),
        }
    }
}

impl From<FoundTitle> for FoundWire {
    fn from(title: FoundTitle) -> Self {
        match title {
            FoundTitle::Plain(title) => Self {
                title: Some(title),
                ciphertext: None,
                key_version: None,
            },
            FoundTitle::Sealed { sealed, title } => Self {
                title,
                ciphertext: Some(sealed.ciphertext().to_string()),
                key_version: Some(sealed.key_version()),
            },
        }
    }
}

/// `POST /pages` and `PATCH /pages/:id`.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct PageInput {
    /// Create only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub icon: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub parent_id: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorite: Option<bool>,
    /// Comma-separated tag names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_names: Option<String>,
    #[serde(flatten)]
    pub text: PageInputText,
}

/// The text a page request changes. The server refuses a request that
/// sends `ciphertext` with `title` or `body`.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(try_from = "InputWire", into = "InputWire")]
pub enum PageInputText {
    /// Leaves the text as it is.
    #[default]
    Unchanged,
    Plain {
        title: Option<String>,
        body: Option<String>,
    },
    Sealed {
        /// Create only: a sealed page's id is chosen on the device, since
        /// the ciphertext is bound to it.
        id: Option<String>,
        sealed: SealedPage,
        /// Sent plain with a sealed page, since the server sorts and
        /// files by them.
        category: Option<Option<String>>,
        date: Option<Option<String>>,
    },
}

#[derive(Serialize, Deserialize)]
struct InputWire {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ciphertext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key_version: Option<u32>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    category: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    date: Option<Option<String>>,
}

impl TryFrom<InputWire> for PageInputText {
    type Error = &'static str;

    fn try_from(wire: InputWire) -> Result<Self, Self::Error> {
        match (wire.ciphertext, wire.key_version) {
            (Some(ciphertext), Some(key_version)) => {
                if wire.title.is_some() || wire.body.is_some() {
                    return Err("send the title and body or ciphertext, not both");
                }
                Ok(Self::Sealed {
                    id: wire.id,
                    sealed: SealedPage::from_wire(ciphertext, key_version)
                        .map_err(|_| "malformed ciphertext")?,
                    category: wire.category,
                    date: wire.date,
                })
            }
            (None, None) if wire.id.is_some() || wire.category.is_some() || wire.date.is_some() => {
                Err("id, category and date go only with a ciphertext")
            }
            (None, None) if wire.title.is_none() && wire.body.is_none() => Ok(Self::Unchanged),
            (None, None) => Ok(Self::Plain {
                title: wire.title,
                body: wire.body,
            }),
            _ => Err("ciphertext and key_version come together"),
        }
    }
}

impl From<PageInputText> for InputWire {
    fn from(text: PageInputText) -> Self {
        let mut wire = InputWire {
            title: None,
            body: None,
            id: None,
            ciphertext: None,
            key_version: None,
            category: None,
            date: None,
        };
        match text {
            PageInputText::Unchanged => {}
            PageInputText::Plain { title, body } => {
                wire.title = title;
                wire.body = body;
            }
            PageInputText::Sealed {
                id,
                sealed,
                category,
                date,
            } => {
                wire.id = id;
                wire.ciphertext = Some(sealed.ciphertext().to_string());
                wire.key_version = Some(sealed.key_version());
                wire.category = category;
                wire.date = date;
            }
        }
        wire
    }
}

/// `POST /pages/:id/archive` and `DELETE /pages/:id/publication`. A live
/// page goes offline only with `confirm_takedown`, or the server answers
/// 409 with [`ConfirmationNeeded`].
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ConfirmTakedown {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm_takedown: Option<bool>,
}

/// A 409 from a change that takes live pages offline or moves them
/// (archiving or unpublishing a page, removing a domain) without
/// confirming: those pages, and the published pages that link to them.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ConfirmationNeeded {
    pub error: String,
    pub publications: Vec<PublishedLink>,
    pub linked_from: Vec<PublishedLink>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PublishedLink {
    pub title: String,
    pub path: String,
    pub url: String,
}

/// The publication on a page row.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PublicationSummary {
    pub path: String,
    /// The custom domain's host, if the page is published on one.
    pub domain: Option<String>,
    pub live: bool,
    /// The page changed since the published copy was taken.
    pub stale: bool,
    pub published_at: Option<String>,
}

/// `GET /pages/:id/publication` and the publish, update and unpublish
/// responses.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Publication {
    #[serde(flatten)]
    pub summary: PublicationSummary,
    pub id: String,
    pub slug: String,
    pub author_name: Option<String>,
    pub display: Display,
    pub edited_at: Option<String>,
    pub taken_down_at: Option<String>,
    pub takedown_reason: Option<String>,
    pub expires_at: Option<String>,
    pub domain_id: Option<String>,
    /// Whether a password is set.
    pub password: bool,
}

/// What a published page shows besides its text.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Display {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edited: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counts: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub properties: Option<bool>,
}

/// `PUT` (publish) and `PATCH` (update) `/pages/:id/publication`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct PublicationInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display: Option<Display>,
    /// An empty string removes the password.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub expires_at: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slug: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub domain_id: Option<Option<String>>,
    /// Publishes despite the non-blocking items of the check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm: Option<bool>,
    /// Required to publish a sealed page, whose text the server cannot read.
    #[serde(flatten)]
    pub text: Option<OpenedText>,
}

/// A sealed page's text, opened on the device and sent so the server can
/// publish it. `link_targets` maps each linked title to its page id.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct OpenedText {
    pub title: String,
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_targets: Option<Map<String, Value>>,
}

/// `GET` or, with a sealed page's [`OpenedText`], `POST
/// /pages/:id/publication/check`; also the body of a 409 from publishing.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PublicationCheck {
    /// Set on the 409 only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub items: Vec<CheckItem>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CheckItem {
    pub kind: String,
    pub title: String,
    pub reason: String,
    /// Publishing waits for this to be fixed; `confirm` does not skip it.
    pub blocking: bool,
}

/// A custom domain pages are published on.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PublishingDomain {
    pub id: String,
    pub host: String,
    /// "pending", "verified" or "failed".
    pub status: String,
    pub failure: Option<String>,
    pub checked_at: Option<String>,
    pub verified_at: Option<String>,
    pub created_at: String,
    /// The DNS records the owner adds.
    pub records: Vec<DnsRecord>,
    pub publications: Vec<DomainPublication>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DnsRecord {
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub value: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DomainPublication {
    pub title: String,
    pub path: String,
    pub live: bool,
}

/// `DELETE /publishing_domains/:id`. Live pages on the domain move only
/// with `confirm`, or the server answers 409.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RemoveDomain {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm: Option<bool>,
}

/// `POST /publishing_domains`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NewDomain {
    pub host: String,
}

/// `DELETE /publishing_domains/:id`: the pages moved back to the default
/// host.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DomainRemoved {
    pub moved: Vec<PublishedLink>,
}
