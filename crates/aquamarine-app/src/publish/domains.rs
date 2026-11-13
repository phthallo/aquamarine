//! Custom domains (docs/behaviour/notes/custom-domains.md): the `Domains`
//! group in ui/publish/domains.slint, filled here. Nothing is queued: every
//! action needs the server. The rows show what the server last answered.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::api::pages::PublishingDomain;
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

use super::{ago, short_list, spawn};
use crate::fields::{Ask, confirm};
use crate::{AppStore, AppWindow, DomainRow, DomainsState};

/// Opens the domains dialog and reads the list.
pub(crate) fn open(window: &AppWindow, store: Rc<AppStore>, changed: Rc<dyn Fn()>) {
    fill(window, store, changed);
    let g = window.global::<DomainsState>();
    g.set_open_requests(g.get_open_requests().wrapping_add(1));
}

/// Clears the group and reads the list, for the dialog or the Workspace
/// settings.
pub(crate) fn fill(window: &AppWindow, store: Rc<AppStore>, changed: Rc<dyn Fn()>) {
    let domains = Rc::new(Domains {
        window: window.as_weak(),
        store,
        changed,
        list: RefCell::default(),
        checking: RefCell::default(),
    });
    let g = window.global::<DomainsState>();
    g.set_host(SharedString::new());
    g.set_message(SharedString::new());
    g.set_adding(false);
    g.set_loading(true);
    domains.show();
    bind(&domains, &g);
    spawn(async move { domains.load().await });
}

struct Domains {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    changed: Rc<dyn Fn()>,
    list: RefCell<Vec<PublishingDomain>>,
    /// The domain whose "Check now" is waiting for an answer.
    checking: RefCell<Option<String>>,
}

impl Domains {
    fn state(&self, f: impl FnOnce(&DomainsState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<DomainsState>());
        }
    }

    fn say(&self, text: &str, failed: bool) {
        self.state(|g| {
            g.set_message(text.into());
            g.set_message_failed(failed);
        });
    }

    async fn load(&self) {
        match self.store.publishing_domains().await {
            Ok(list) => *self.list.borrow_mut() = list,
            Err(e) => self.say(&e.message, true),
        }
        self.state(|g| g.set_loading(false));
        self.show();
    }

    fn show(&self) {
        let checking = self.checking.borrow().clone();
        let rows: Vec<DomainRow> = self
            .list
            .borrow()
            .iter()
            .map(|d| row(d, checking.as_deref() == Some(d.id.as_str())))
            .collect();
        self.state(|g| g.set_rows(ModelRc::new(VecModel::from(rows))));
    }

    fn domain(&self, index: i32) -> Option<PublishingDomain> {
        let index = usize::try_from(index).ok()?;
        self.list.borrow().get(index).cloned()
    }

    async fn add(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<DomainsState>();
        let host = g.get_host().trim().to_string();
        if host.is_empty() || g.get_adding() {
            return;
        }
        g.set_adding(true);
        self.say("", false);
        let answer = self.store.add_publishing_domain(&host).await;
        self.state(|g| g.set_adding(false));
        match answer {
            Ok(domain) => {
                self.list.borrow_mut().push(domain);
                self.state(|g| g.set_host(SharedString::new()));
                self.show();
            }
            Err(e) => self.say(&e.message, true),
        }
    }

    async fn check(&self, index: i32) {
        let Some(domain) = self.domain(index) else {
            return;
        };
        if self.checking.borrow().is_some() {
            return;
        }
        *self.checking.borrow_mut() = Some(domain.id.clone());
        self.say("", false);
        self.show();
        let answer = self.store.check_publishing_domain(&domain.id).await;
        *self.checking.borrow_mut() = None;
        match answer {
            Ok(checked) => {
                if checked.status == "verified" {
                    self.say(&format!("{} is verified", checked.host), false);
                }
                if let Some(d) = self
                    .list
                    .borrow_mut()
                    .iter_mut()
                    .find(|d| d.id == checked.id)
                {
                    *d = checked;
                }
            }
            Err(e) => self.say(&e.message, true),
        }
        self.show();
    }

    async fn remove(&self, index: i32) {
        let Some(domain) = self.domain(index) else {
            return;
        };
        let live: Vec<String> = domain
            .publications
            .iter()
            .filter(|p| p.live)
            .map(|p| format!("https://{}{}", domain.host, p.path))
            .collect();
        if !self.ask(&domain.host, &live).await {
            return;
        }
        self.say("", false);
        let mut answer = self
            .store
            .remove_publishing_domain(&domain.id, !live.is_empty())
            .await;
        // Pages moved onto it since the list was read.
        if let Ok(Err(needed)) = &answer {
            let urls: Vec<String> = needed.publications.iter().map(|p| p.url.clone()).collect();
            if !self.ask(&domain.host, &urls).await {
                return;
            }
            answer = self.store.remove_publishing_domain(&domain.id, true).await;
        }
        match answer {
            Ok(Ok(removed)) => {
                self.list.borrow_mut().retain(|d| d.id != domain.id);
                self.show();
                if !removed.moved.is_empty() {
                    self.store.refresh().await;
                    (self.changed)();
                }
            }
            Ok(Err(_)) => {}
            Err(e) => self.say(&e.message, true),
        }
    }

    async fn ask(&self, host: &str, live: &[String]) -> bool {
        let Some(window) = self.window.upgrade() else {
            return false;
        };
        let body = if live.is_empty() {
            "No published pages use it.".to_string()
        } else {
            let verb = if live.len() == 1 { "moves" } else { "move" };
            format!(
                "{} {verb} to the main address. Links shared with the old address stop working.",
                short_list(live)
            )
        };
        let ask = Ask {
            title: format!("Remove {host}?"),
            body,
            action: "Remove domain".into(),
            danger: true,
        };
        confirm(&window, ask).await
    }
}

fn row(d: &PublishingDomain, checking: bool) -> DomainRow {
    let status_label = match d.status.as_str() {
        "verified" => "Verified",
        "failed" => "Failed",
        _ => "Waiting for DNS",
    };
    let hint = if d.status == "verified" {
        let n = d.publications.len();
        format!("{n} published {}", if n == 1 { "page" } else { "pages" })
    } else {
        let checked = d
            .checked_at
            .as_deref()
            .and_then(ago)
            .map(|ago| format!(" Checked {ago}."))
            .unwrap_or_default();
        format!("{}{checked}", d.failure.as_deref().unwrap_or_default())
            .trim()
            .to_string()
    };
    let records: Vec<ModelRc<SharedString>> = d
        .records
        .iter()
        .map(|r| {
            let cells: Vec<SharedString> = vec![
                r.kind.as_str().into(),
                r.name.as_str().into(),
                r.value.as_str().into(),
            ];
            ModelRc::new(VecModel::from(cells))
        })
        .collect();
    DomainRow {
        host: d.host.as_str().into(),
        status: d.status.as_str().into(),
        status_label: status_label.into(),
        hint: hint.into(),
        checking,
        records: ModelRc::new(VecModel::from(records)),
    }
}

fn bind(domains: &Rc<Domains>, g: &DomainsState) {
    let d = domains.clone();
    g.on_add(move || {
        let d = d.clone();
        spawn(async move { d.add().await });
    });
    let d = domains.clone();
    g.on_check(move |i| {
        let d = d.clone();
        spawn(async move { d.check(i).await });
    });
    let d = domains.clone();
    g.on_remove(move |i| {
        let d = d.clone();
        spawn(async move { d.remove(i).await });
    });
}
