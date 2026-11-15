//! The Extensions group of the Integrations tab
//! (docs/behaviour/extensions/manage-extensions.md), in
//! ui/settings/extensions.slint, on the desktop only. Install reads an
//! index entry's manifest and code into the data folder. Enable registers
//! the extension's collections and tools with the server and mints an
//! extension token holding only the manifest's scopes, kept in the
//! keychain; Disable revokes it. Nothing is queued.

use std::cell::RefCell;
use std::rc::{Rc, Weak};
use std::sync::Arc;

use aquamarine_core::api::extensions::InstallRequest;
use aquamarine_core::api::settings::SessionInput;
use aquamarine_ext::{Bundle, Manifest, parse_version};
use serde::Deserialize;
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

use super::{note, spawn};
use crate::api;
use crate::extensions::{self as runtime, Grant};
use crate::fields::{Ask, confirm};
use crate::keychain::Keychain;
use crate::{AppState, AppStore, AppWindow, ExtensionsState, IndexRow, InstalledRow, ToastKind};

/// Where a custom index address is kept on this device.
const INDEX_KEY: &str = "extensions_index";

/// An entry of `index.json` (community/CONTRIBUTING.md).
#[derive(Deserialize, Clone, Debug)]
struct Entry {
    id: String,
    name: String,
    #[serde(default)]
    description: String,
    version: String,
    /// The extension's folder, relative to the index.
    url: String,
}

/// Shows the installed extensions and reads the index.
pub(super) fn fill(window: &AppWindow, store: Rc<AppStore>) {
    let Some(app) = runtime::app() else { return };
    let manager = Rc::new(Manager {
        window: window.as_weak(),
        store,
        app: Rc::downgrade(&app),
        index: RefCell::default(),
        problem: RefCell::default(),
        ids: RefCell::default(),
    });
    let g = window.global::<ExtensionsState>();
    g.set_busy(false);
    g.set_address(app.files.get(INDEX_KEY).unwrap_or_default().into());
    manager.show();
    bind(&manager, &g);
    spawn(async move { manager.load_index().await });
}

struct Manager {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    app: Weak<AppState>,
    index: RefCell<Vec<Entry>>,
    /// Why the index could not be read.
    problem: RefCell<String>,
    /// The id of each installed row.
    ids: RefCell<Vec<String>>,
}

impl Manager {
    fn state(&self, f: impl FnOnce(&ExtensionsState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<ExtensionsState>());
        }
    }

    fn fail(&self, message: &str) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, ToastKind::Error);
        }
    }

    fn index_url(&self, app: &AppState) -> (String, bool) {
        match app.files.get(INDEX_KEY) {
            Some(url) => (url, false),
            None => (
                format!("{}/extensions/index.json", self.store.transport().server),
                true,
            ),
        }
    }

    async fn load_index(&self) {
        let Some(app) = self.app.upgrade() else {
            return;
        };
        let (url, _) = self.index_url(&app);
        let backend = self.store.transport().backend.clone();
        let read = api::read(&*backend, &url).await.and_then(|text| {
            serde_json::from_str::<Vec<Entry>>(&text)
                .map_err(|_| format!("{url} is not an extension index"))
        });
        match read {
            Ok(entries) => {
                *self.index.borrow_mut() = entries;
                self.problem.borrow_mut().clear();
            }
            Err(e) => {
                self.index.borrow_mut().clear();
                *self.problem.borrow_mut() = e;
            }
        }
        self.show();
    }

    fn show(&self) {
        let Some(app) = self.app.upgrade() else {
            return;
        };
        let grants = runtime::grants(&app);
        let index = self.index.borrow();
        let mut ids = Vec::new();
        let mut installed = Vec::new();
        for bundle in aquamarine_ext::installed(&app.extensions.dir) {
            match bundle {
                Ok(bundle) => {
                    let m = &bundle.manifest;
                    let grant = grants.get(&m.id);
                    let held = grant.is_some_and(|g| !g.covers(m));
                    let failure = runtime::failure(&app, &m.id);
                    let update = index
                        .iter()
                        .find(|e| e.id == m.id && newer(&e.version, &m.version))
                        .map(|e| format!("Update to {}", e.version))
                        .unwrap_or_default();
                    let hint = match (grant, &failure) {
                        (Some(g), _) if held => {
                            let more: Vec<&str> = m
                                .scopes
                                .iter()
                                .filter(|s| !g.scopes.contains(s))
                                .map(String::as_str)
                                .collect();
                            format!("This version also asks to: {}.", more.join(", "))
                        }
                        (_, Some(failure)) => format!("Did not start: {failure}"),
                        _ => m.description.clone(),
                    };
                    installed.push(InstalledRow {
                        label: format!("{} {}", m.name, m.version).into(),
                        hint: hint.into(),
                        enabled: grant.is_some(),
                        update: update.into(),
                        held,
                        failed: failure.is_some(),
                    });
                    ids.push(m.id.clone());
                }
                Err((id, e)) => {
                    installed.push(InstalledRow {
                        label: id.as_str().into(),
                        hint: format!("Does not load: {e}").into(),
                        enabled: grants.contains_key(&id),
                        update: SharedString::new(),
                        held: false,
                        failed: true,
                    });
                    ids.push(id);
                }
            }
        }
        let listed: Vec<IndexRow> = index
            .iter()
            .map(|e| IndexRow {
                label: format!("{} {}", e.name, e.version).into(),
                hint: e.description.as_str().into(),
                installed: ids.contains(&e.id),
            })
            .collect();
        *self.ids.borrow_mut() = ids;
        let (url, official) = self.index_url(&app);
        let problem = self.problem.borrow().clone();
        self.state(|g| {
            g.set_installed(ModelRc::new(VecModel::from(installed)));
            g.set_index(ModelRc::new(VecModel::from(listed)));
            g.set_problem(problem.into());
            g.set_official(official);
            g.set_source(url.into());
            g.set_shown(true);
        });
    }

    fn id(&self, index: i32) -> Option<String> {
        let index = usize::try_from(index).ok()?;
        self.ids.borrow().get(index).cloned()
    }

    fn bundle(&self, app: &AppState, id: &str) -> Result<Bundle, String> {
        aquamarine_ext::installed(&app.extensions.dir)
            .into_iter()
            .find_map(|b| match b {
                Ok(b) if b.manifest.id == id => Some(Ok(b)),
                Err((name, e)) if name == id => Some(Err(e.to_string())),
                _ => None,
            })
            .unwrap_or_else(|| Err(format!("{id} is not installed")))
    }

    /// Runs `work` with the buttons waiting, then shows its error, if any,
    /// and the list again.
    async fn busy(&self, work: impl Future<Output = Result<(), String>>) {
        self.state(|g| g.set_busy(true));
        let result = work.await;
        self.state(|g| g.set_busy(false));
        if let Err(e) = result {
            self.fail(&e);
        }
        self.show();
    }

    /// Reads the index entry's manifest and code and installs them over any
    /// installed copy. An enabled extension is registered again and keeps
    /// running unless the new version asks for more than was granted.
    async fn install(&self, entry: Entry) -> Result<(), String> {
        let app = self.app.upgrade().ok_or("the app closed")?;
        let (index, _) = self.index_url(&app);
        let folder = folder(&index, &entry.url);
        let backend = self.store.transport().backend.clone();
        let manifest_json = api::read(&*backend, &format!("{folder}manifest.json")).await?;
        let manifest = Manifest::parse(&manifest_json).map_err(|e| e.to_string())?;
        if manifest.id != entry.id {
            return Err(format!(
                "The index entry {} holds the extension {}.",
                entry.id, manifest.id
            ));
        }
        let code = api::read(&*backend, &format!("{folder}{}", manifest.main)).await?;
        let bundle = Bundle::new(&manifest_json, code).map_err(|e| e.to_string())?;
        let grant = runtime::grants(&app).get(&bundle.manifest.id).cloned();
        let covered = grant.as_ref().is_some_and(|g| g.covers(&bundle.manifest));
        // Registered first, so a refused registration leaves the installed
        // copy as it was.
        if covered {
            register(&self.store, &bundle.manifest).await?;
        }
        aquamarine_ext::install(&app.extensions.dir, &bundle).map_err(|e| e.to_string())?;
        if covered {
            runtime::run(&app, bundle);
        } else if grant.is_some() {
            runtime::halt(&app, &bundle.manifest.id);
        }
        crate::workspace::extensions_changed(&app);
        Ok(())
    }

    async fn update(&self, id: &str) -> Result<(), String> {
        let entry = self.index.borrow().iter().find(|e| e.id == id).cloned();
        self.install(entry.ok_or("The index no longer lists it.")?)
            .await
    }

    /// Asks first, then registers the extension with the server and mints
    /// its token; also "Allow access" for a held update, which replaces the
    /// token.
    async fn enable(&self, id: &str) -> Result<(), String> {
        let app = self.app.upgrade().ok_or("the app closed")?;
        let window = self.window.upgrade().ok_or("the window closed")?;
        let bundle = self.bundle(&app, id)?;
        let m = bundle.manifest.clone();
        let earlier = runtime::grants(&app).get(id).cloned();
        let body = if m.scopes.is_empty() {
            "It asks for no access to your data.".to_string()
        } else {
            format!(
                "It asks to: {}. It gets a token with only these scopes.",
                m.scopes.join(", ")
            )
        };
        let ask = Ask {
            title: format!("Enable {}?", m.name),
            body,
            action: if earlier.is_some() { "Allow access" } else { "Enable" }.into(),
            danger: false,
        };
        if !confirm(&window, ask).await {
            return Ok(());
        }
        register(&self.store, &m).await?;
        let message = |e: aquamarine_core::store::ApiError| e.message;
        if let Some(earlier) = &earlier {
            self.revoke(&earlier.session).await?;
        }
        let input = SessionInput {
            name: Some(format!("{} extension", m.name)),
            scopes: Some(m.scopes.clone()),
            kind: Some("extension".into()),
            extension_id: Some(id.to_string()),
            key_token: None,
        };
        let made = self.store.create_device(&input).await.map_err(message)?;
        let token = made.token.ok_or("The server did not answer a token.")?;
        let account = self.store.account().ok_or("no workspace is open")?;
        let slot = runtime::token_slot(&account, id);
        in_keychain(&app, move |k| k.set(&slot, &token)).await?;
        let mut grants = runtime::grants(&app);
        grants.insert(
            id.to_string(),
            Grant {
                session: made.session.id,
                scopes: m.scopes.clone(),
            },
        );
        runtime::set_grants(&app, &grants)?;
        runtime::run(&app, bundle);
        crate::workspace::extensions_changed(&app);
        Ok(())
    }

    /// Revokes an extension token's session; one already gone counts as
    /// revoked, so a grant whose session was removed elsewhere can be cleared.
    async fn revoke(&self, session: &str) -> Result<(), String> {
        match self.store.delete_device(session).await {
            Err(e) if e.status != 404 => Err(e.message),
            _ => Ok(()),
        }
    }

    /// Revokes the token, unregisters the extension on the server and
    /// stops it.
    async fn disable(&self, id: &str) -> Result<(), String> {
        let app = self.app.upgrade().ok_or("the app closed")?;
        let mut grants = runtime::grants(&app);
        if let Some(grant) = grants.get(id) {
            self.revoke(&grant.session).await?;
        }
        runtime::unregister(&self.store, id).await;
        let account = self.store.account().ok_or("no workspace is open")?;
        let slot = runtime::token_slot(&account, id);
        in_keychain(&app, move |k| k.delete(&slot)).await?;
        grants.remove(id);
        runtime::set_grants(&app, &grants)?;
        runtime::halt(&app, id);
        crate::workspace::extensions_changed(&app);
        Ok(())
    }

    /// Asks first; the server keeps the extension's records.
    async fn uninstall(&self, id: &str) -> Result<(), String> {
        let app = self.app.upgrade().ok_or("the app closed")?;
        let window = self.window.upgrade().ok_or("the window closed")?;
        let name = self
            .bundle(&app, id)
            .map_or(id.to_string(), |b| b.manifest.name);
        let ask = Ask {
            title: format!("Uninstall {name}?"),
            body: "Its token is revoked and its settings on this device are removed.".into(),
            action: "Uninstall".into(),
            danger: true,
        };
        if !confirm(&window, ask).await {
            return Ok(());
        }
        if runtime::grants(&app).contains_key(id) {
            self.disable(id).await?;
        } else {
            runtime::unregister(&self.store, id).await;
        }
        runtime::halt(&app, id);
        aquamarine_ext::uninstall(&app.extensions.dir, id).map_err(|e| e.to_string())?;
        if let Some(account) = self.store.account() {
            app.files.remove(&runtime::settings_key(&account, id));
        }
        crate::workspace::extensions_changed(&app);
        Ok(())
    }

    async fn change_index(&self) {
        let Some(app) = self.app.upgrade() else {
            return;
        };
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let address = window
            .global::<ExtensionsState>()
            .get_address()
            .trim()
            .to_string();
        if address.is_empty() {
            app.files.remove(INDEX_KEY);
        } else if !(address.starts_with("http://") || address.starts_with("https://")) {
            self.fail("The index address must start with http:// or https://.");
            return;
        } else if let Err(e) = app.files.set(INDEX_KEY, &address) {
            self.fail(&e.0);
            return;
        }
        self.load_index().await;
    }
}

/// Registers the extension's name, version, collections and tools with the
/// server, replacing an earlier registration.
async fn register(store: &AppStore, m: &Manifest) -> Result<(), String> {
    let install = InstallRequest {
        name: m.name.clone(),
        version: m.version.clone(),
        collections: m.collections.clone().into_iter().collect(),
        tools: (!m.tools.is_empty()).then(|| m.tools.clone()),
    };
    store
        .install_extension(&m.id, &install)
        .await
        .map(|_| ())
        .map_err(|e| e.message)
}

/// `version` is newer than `installed` by semver.
fn newer(version: &str, installed: &str) -> bool {
    match (parse_version(version), parse_version(installed)) {
        (Some(v), Some(i)) => v > i,
        _ => false,
    }
}

/// The folder of an index entry, ending in `/`: `url` as given when it is
/// absolute, otherwise next to the index.
fn folder(index: &str, url: &str) -> String {
    let joined = if url.starts_with("http://") || url.starts_with("https://") {
        url.to_string()
    } else {
        let base = index.rsplit_once('/').map_or(index, |(base, _)| base);
        format!("{base}/{}", url.trim_start_matches("./"))
    };
    if joined.ends_with('/') {
        joined
    } else {
        format!("{joined}/")
    }
}

/// Runs `f` on a thread, since the keychain may wait to be unlocked.
async fn in_keychain(
    app: &AppState,
    f: impl FnOnce(&dyn Keychain) -> Result<(), crate::keychain::KeychainError> + Send + 'static,
) -> Result<(), String> {
    let keychain: Arc<dyn Keychain> = app.keychain.borrow().clone();
    let (tx, rx) = futures_channel::oneshot::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f(&*keychain).map_err(|e| e.message().to_string()));
    });
    rx.await
        .unwrap_or_else(|_| Err("The keychain did not answer.".into()))
}

type Work = std::pin::Pin<Box<dyn Future<Output = ()>>>;

fn bind(manager: &Rc<Manager>, g: &ExtensionsState) {
    let by_id = |work: fn(Rc<Manager>, String) -> Work| {
        let manager = manager.clone();
        move |index: i32| {
            if let Some(id) = manager.id(index) {
                spawn(work(manager.clone(), id));
            }
        }
    };
    g.on_enable(by_id(|m, id| {
        Box::pin(async move { m.busy(m.enable(&id)).await })
    }));
    g.on_disable(by_id(|m, id| {
        Box::pin(async move { m.busy(m.disable(&id)).await })
    }));
    g.on_update(by_id(|m, id| {
        Box::pin(async move { m.busy(m.update(&id)).await })
    }));
    g.on_uninstall(by_id(|m, id| {
        Box::pin(async move { m.busy(m.uninstall(&id)).await })
    }));
    let m = manager.clone();
    g.on_install(move |index| {
        let entry = usize::try_from(index)
            .ok()
            .and_then(|i| m.index.borrow().get(i).cloned());
        if let Some(entry) = entry {
            let m = m.clone();
            spawn(async move { m.busy(m.install(entry)).await });
        }
    });
    let m = manager.clone();
    g.on_refresh(move || {
        let m = m.clone();
        spawn(async move { m.load_index().await });
    });
    let m = manager.clone();
    g.on_change_index(move || {
        let m = m.clone();
        spawn(async move { m.change_index().await });
    });
}
