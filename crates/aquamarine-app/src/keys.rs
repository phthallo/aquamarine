//! The workspace's encryption state and the collection keys this device
//! holds. The keys themselves stay in [`AccountKeys`]; the device key and
//! pins are kept in the system keychain, read on a thread, and on the web
//! sealed in IndexedDB.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;

use aquamarine_core::account_key::{AccountKeys, CORE, Secrets};
use aquamarine_core::api::extensions::ExtensionInstall;
use aquamarine_core::sealed::{CollectionKey, EventText, PageText};
use aquamarine_core::store::{Encryption, Keys, Method};
use zeroize::Zeroizing;

use crate::AppStore;
use crate::api::Api;
use crate::keychain::Keychain;

#[derive(Clone, Default)]
pub struct AppKeys {
    #[cfg(target_arch = "wasm32")]
    browser: Rc<RefCell<crate::platform::WebSecrets>>,
    pages_sealed: Rc<Cell<bool>>,
    events_sealed: Rc<Cell<bool>>,
    ring: Rc<AccountKeys>,
    keychain: Rc<RefCell<Option<Arc<dyn Keychain>>>>,
    /// The open workspace, which the held keys belong to.
    account: Rc<RefCell<Option<String>>>,
    pages: Rc<RefCell<Option<Rc<CollectionKey<PageText>>>>>,
    events: Rc<RefCell<Option<Rc<CollectionKey<EventText>>>>>,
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

    /// Where the device key and pins are kept: the keychain the session
    /// was read from. On the web, `use_browser_secrets` instead.
    pub fn use_keychain(&self, keychain: Arc<dyn Keychain>) {
        *self.keychain.borrow_mut() = Some(keychain);
    }

    #[cfg(target_arch = "wasm32")]
    pub fn use_browser_secrets(&self, secrets: crate::platform::WebSecrets) {
        *self.browser.borrow_mut() = secrets;
    }

    pub fn ring(&self) -> &AccountKeys {
        &self.ring
    }

    /// Opens the keys this device holds for the open workspace. A failure
    /// leaves the collections waiting for their keys; Settings, Account
    /// shows why.
    pub async fn open(&self, store: &AppStore) {
        let _ = self.ring.load(store, self, false).await;
        self.refresh(store);
    }

    /// Takes the keys the last load or key action left in the ring.
    pub fn refresh(&self, store: &AppStore) {
        let account = store.account();
        let ring = &self.ring;
        let version = |collection| ring.version(CORE, collection);
        let pages = version("pages");
        let events = version("calendar_events");
        // Without a status nothing past the encrypted collections was read.
        if ring.status().is_some() || ring.lost_device_key() {
            self.pages_sealed.set(pages.is_some());
            self.events_sealed.set(events.is_some());
        }
        let page_key = account
            .as_deref()
            .zip(pages)
            .and_then(|(a, v)| ring.page_key(a, v, true));
        let event_key = account
            .as_deref()
            .zip(events)
            .and_then(|(a, v)| ring.event_key(a, v, true));
        *self.pages.borrow_mut() = page_key.map(Rc::new);
        *self.events.borrow_mut() = event_key.map(Rc::new);
        *self.account.borrow_mut() = account;
    }

    /// Drops every key, on sign-out.
    pub fn forget(&self) {
        self.ring.forget();
        *self.pages.borrow_mut() = None;
        *self.events.borrow_mut() = None;
        *self.account.borrow_mut() = None;
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn keychain(&self) -> Result<Arc<dyn Keychain>, String> {
        self.keychain
            .borrow()
            .clone()
            .ok_or_else(|| "The system keychain is not open yet.".to_string())
    }
}

#[cfg(not(target_arch = "wasm32"))]
const NOT_ANSWERED: &str = "The system keychain did not answer. Try again.";

#[cfg(not(target_arch = "wasm32"))]
impl Secrets for AppKeys {
    async fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        let keychain = self.keychain()?;
        let name = name.to_string();
        crate::off_thread(move || keychain.get_secret(&name))
            .await
            .ok_or_else(|| NOT_ANSWERED.to_string())?
            .map_err(|e| e.message().to_string())
    }

    async fn write(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let keychain = self.keychain()?;
        let (name, bytes) = (name.to_string(), Zeroizing::new(bytes.to_vec()));
        crate::off_thread(move || keychain.set_secret(&name, &bytes))
            .await
            .ok_or_else(|| NOT_ANSWERED.to_string())?
            .map_err(|e| e.message().to_string())
    }
}

#[cfg(target_arch = "wasm32")]
impl Secrets for AppKeys {
    async fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        let secrets = self.browser.borrow().clone();
        secrets.read(name).await
    }

    async fn write(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let secrets = self.browser.borrow().clone();
        secrets.write(name, bytes).await
    }
}

impl Keys for AppKeys {
    fn pages(&self) -> Encryption<PageText> {
        if self.pages_sealed.get() {
            Encryption::Sealed(self.pages.borrow().clone())
        } else {
            Encryption::Plain
        }
    }

    fn events(&self) -> Encryption<EventText> {
        if self.events_sealed.get() {
            Encryption::Sealed(self.events.borrow().clone())
        } else {
            Encryption::Plain
        }
    }

    fn pages_at(&self, version: u32) -> Option<Rc<CollectionKey<PageText>>> {
        let account = self.account.borrow();
        self.ring
            .page_key(account.as_deref()?, version, false)
            .map(Rc::new)
    }

    fn events_at(&self, version: u32) -> Option<Rc<CollectionKey<EventText>>> {
        let account = self.account.borrow();
        self.ring
            .event_key(account.as_deref()?, version, false)
            .map(Rc::new)
    }

    /// The server refused plain text, so another device turned encryption
    /// on. Until the next load opens the new keys, both collections wait.
    async fn reload(&self) {
        self.pages_sealed.set(true);
        self.events_sealed.set(true);
    }
}
