//! The workspace's encryption state. Opening collection keys is not built
//! yet, so an encrypted collection is `Sealed(None)`: its sealed text stays
//! locked and writes that need sealing wait.

use std::cell::Cell;
use std::rc::Rc;

use aquamarine_core::api::extensions::ExtensionInstall;
use aquamarine_core::sealed::{CollectionKey, EventText, PageText};
use aquamarine_core::store::{Encryption, Keys, Method};

use crate::api::Api;

#[derive(Clone, Default)]
pub struct AppKeys {
    pages_sealed: Rc<Cell<bool>>,
    events_sealed: Rc<Cell<bool>>,
}

impl AppKeys {
    /// Reads which collections the workspace encrypts from the app's own
    /// install (`aquamarine`) in `GET /extensions`. Unreachable leaves the
    /// state as it was.
    pub async fn load(&self, api: &Api, token: &str, account: &str) {
        let request = aquamarine_core::store::Request {
            method: Method::Get,
            path: "/extensions".into(),
            body: None,
            token: token.to_string(),
            account: Some(account.to_string()),
        };
        let Ok(response) = api.backend.send(&api.server, request).await else {
            return;
        };
        if response.status >= 400 {
            return;
        }
        let Ok(installs) = serde_json::from_str::<Vec<ExtensionInstall>>(&response.body) else {
            return;
        };
        let own = installs.iter().find(|i| i.extension_id == "aquamarine");
        let sealed = |name: &str| own.is_some_and(|i| i.encrypted_collections.contains_key(name));
        self.pages_sealed.set(sealed("pages"));
        self.events_sealed.set(sealed("calendar_events"));
    }
}

fn state<T>(sealed: bool) -> Encryption<T> {
    if sealed {
        Encryption::Sealed(None)
    } else {
        Encryption::Plain
    }
}

impl Keys for AppKeys {
    fn pages(&self) -> Encryption<PageText> {
        state(self.pages_sealed.get())
    }

    fn events(&self) -> Encryption<EventText> {
        state(self.events_sealed.get())
    }

    fn pages_at(&self, _version: u32) -> Option<Rc<CollectionKey<PageText>>> {
        None
    }

    fn events_at(&self, _version: u32) -> Option<Rc<CollectionKey<EventText>>> {
        None
    }

    /// The server refused plain text, so another device turned encryption
    /// on; without the keys, both collections wait.
    async fn reload(&self) {
        self.pages_sealed.set(true);
        self.events_sealed.set(true);
    }
}
