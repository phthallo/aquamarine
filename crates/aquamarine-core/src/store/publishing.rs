//! Publishing a note (docs/behaviour/notes/publishing.md). The endpoint
//! calls are in [`crate::api::pages`]; this adds what the app does around
//! them: queued edits go first, a sealed note is sent opened, and the
//! answer is kept on the note's row.
use serde_json::{Map, Value};

use super::platform::{Clock, Encryption, Keys, Storage, Transport};
use super::sync::PAGE_LOCKED;
use super::{ApiError, Collection, Store};
use crate::api::pages::{
    ConfirmationNeeded, OpenedText, Publication, PublicationCheck, PublicationInput,
    PublicationSummary,
};
use crate::links::LinkIndex;

pub const UNSYNCED: &str = "Not published: this page has edits that haven't synced yet.";

/// The public address of a published note: on its custom domain, or under
/// `server`, the app's own address.
pub fn public_url(publication: &PublicationSummary, server: &str) -> String {
    match &publication.domain {
        Some(host) => format!("https://{host}{}", publication.path),
        None => format!("{}{}", server.trim_end_matches('/'), publication.path),
    }
}

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// What would not work for visitors if note `id` were published now.
    pub async fn check_publication(&self, id: &str) -> Result<PublicationCheck, ApiError> {
        let text = self.text_to_publish(id).await?;
        self.publication_check(id, text.as_ref()).await
    }

    /// Publishes note `id`, or republishes it, with `input`'s settings. Its
    /// queued edits are sent first so the snapshot has them; while any
    /// cannot be sent nothing is published. `Ok(Err(check))` when links
    /// changed since the check and `input.confirm` was not set.
    pub async fn publish_note(
        &self,
        id: &str,
        mut input: PublicationInput,
    ) -> Result<Result<Publication, PublicationCheck>, ApiError> {
        self.flush().await;
        if self.state.borrow().waiting(&self.server_id(id)) {
            return Err(ApiError {
                status: 0,
                message: UNSYNCED.into(),
            });
        }
        input.text = self.text_to_publish(id).await?;
        let answer = self.publish(id, &input).await?;
        if let Ok(publication) = &answer {
            self.keep_publication(id, publication);
        }
        Ok(answer)
    }

    /// Changes a live note's settings; the snapshot stays.
    pub async fn change_publication(
        &self,
        id: &str,
        input: &PublicationInput,
    ) -> Result<Publication, ApiError> {
        let publication = self.update_publication(id, input).await?;
        self.keep_publication(id, &publication);
        Ok(publication)
    }

    /// Takes note `id`'s public copy down. `Ok(Err(..))` names the
    /// published notes linking it, which turn grey, until `confirm_takedown`.
    pub async fn unpublish_note(
        &self,
        id: &str,
        confirm_takedown: bool,
    ) -> Result<Result<Publication, ConfirmationNeeded>, ApiError> {
        let answer = self.unpublish(id, confirm_takedown).await?;
        if let Ok(publication) = &answer {
            self.keep_publication(id, publication);
        }
        Ok(answer)
    }

    /// The server cannot read a sealed note, so while the workspace
    /// encrypts its notes the device sends the opened title and body, and
    /// the note each `[[link]]` goes to, as the server cannot read titles.
    async fn text_to_publish(&self, id: &str) -> Result<Option<OpenedText>, ApiError> {
        let locked = || ApiError {
            status: 403,
            message: PAGE_LOCKED.into(),
        };
        match self.keys.pages() {
            Encryption::Plain => return Ok(None),
            Encryption::Sealed(None) => return Err(locked()),
            Encryption::Sealed(Some(_)) => {}
        }
        let page = self.load_page(id).await?;
        let (Some(title), Some(body)) = (page.title(), page.body()) else {
            return Err(locked());
        };
        let mut links = LinkIndex::new(&self.pages());
        links.update(&page);
        let targets: Map<String, Value> = links
            .outgoing(page.id())
            .into_iter()
            .filter_map(|link| Some((link.name, Value::String(self.server_id(&link.target?)))))
            .collect();
        Ok(Some(OpenedText {
            title: title.to_string(),
            body: body.to_string(),
            link_targets: Some(targets),
        }))
    }

    fn keep_publication(&self, id: &str, publication: &Publication) {
        let id = self.server_id(id);
        let Some(mut page) = self.page(&id) else {
            return;
        };
        page.fields.publication = Some(publication.summary.clone());
        self.put(Collection::Pages, id, page, |r| &mut r.pages);
        self.save();
    }
}
