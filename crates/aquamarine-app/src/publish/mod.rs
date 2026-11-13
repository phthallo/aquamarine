//! The Publish panel of a note (docs/behaviour/notes/publishing.md). The
//! window hosts it once (`PublishHost` in app.slint); the note screen opens
//! it with [`open`]. Custom domains are in [`domains`].
//!
//! Before the first publish the settings wait in the panel and go with it;
//! once the note is live each change is sent at once.

pub(crate) mod domains;

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use aquamarine_core::api::pages::{
    CheckItem, Display, Publication, PublicationInput, PublishingDomain,
};
use aquamarine_core::store::public_url;
use aquamarine_kit::{CheckOption, IconName, OptionItem};
use chrono::{DateTime, Local, Utc};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

use crate::fields::{Ask, confirm};
use crate::{AppStore, AppWindow, CheckLine, PublishState};

/// The "Show on page" switches, in the order the server lists them.
const DISPLAY: [&str; 7] = [
    "Author",
    "Edited date",
    "Publish date",
    "Contents",
    "Word count",
    "Properties",
    "Aquamarine badge",
];

const EXPIRY: [(&str, i64); 4] = [("Never", 0), ("1 day", 1), ("7 days", 7), ("30 days", 30)];

/// Opens the panel for note `id`.
pub(crate) fn open(window: &AppWindow, store: Rc<AppStore>, changed: Rc<dyn Fn()>, id: String) {
    let panel = Rc::new(Panel {
        window: window.as_weak(),
        store,
        changed,
        id,
        full: RefCell::default(),
        draft: RefCell::default(),
        check: RefCell::default(),
        checking: Cell::new(true),
        domains: RefCell::default(),
        slug: RefCell::default(),
        busy: Cell::new(false),
        closed: Cell::new(false),
    });
    let g = window.global::<PublishState>();
    g.set_password(SharedString::new());
    g.set_message(SharedString::new());
    g.set_url_copied(false);
    bind(&panel, &g);
    panel.show();
    g.set_open_requests(g.get_open_requests().wrapping_add(1));
    spawn(async move { panel.load().await });
}

struct Panel {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    changed: Rc<dyn Fn()>,
    id: String,
    full: RefCell<Option<Publication>>,
    /// Settings chosen before the first publish.
    draft: RefCell<PublicationInput>,
    check: RefCell<Vec<CheckItem>>,
    checking: Cell<bool>,
    /// The verified ones.
    domains: RefCell<Vec<PublishingDomain>>,
    /// The address being typed, until it is saved or dropped.
    slug: RefCell<Option<String>>,
    busy: Cell<bool>,
    closed: Cell<bool>,
}

impl Panel {
    fn state(&self, f: impl FnOnce(&PublishState)) {
        if self.closed.get() {
            return;
        }
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<PublishState>());
        }
    }

    async fn load(self: Rc<Self>) {
        let summary = self.store.page(&self.id).and_then(|p| p.fields.publication);
        if summary.is_some() {
            // A 404 means it was never published; the panel shows that.
            if let Ok(full) = self.store.publication(&self.id).await {
                *self.full.borrow_mut() = Some(full);
            }
        }
        if let Ok(domains) = self.store.publishing_domains().await {
            *self.domains.borrow_mut() = domains
                .into_iter()
                .filter(|d| d.status == "verified")
                .collect();
        }
        self.show();
        self.recheck().await;
    }

    async fn recheck(&self) {
        self.checking.set(true);
        self.show();
        match self.store.check_publication(&self.id).await {
            Ok(check) => *self.check.borrow_mut() = check.items,
            Err(e) => self.say(&e.message, true),
        }
        self.checking.set(false);
        self.show();
    }

    fn say(&self, text: &str, failed: bool) {
        self.state(|g| {
            g.set_message(text.into());
            g.set_message_failed(failed);
        });
    }

    /// "none", "live", "stale", "expired" or "down".
    fn kind(&self) -> &'static str {
        let Some(summary) = self.store.page(&self.id).and_then(|p| p.fields.publication) else {
            return "none";
        };
        if summary.live {
            return if summary.stale { "stale" } else { "live" };
        }
        let full = self.full.borrow();
        match full.as_ref() {
            Some(f) if f.taken_down_at.is_some() => match f.takedown_reason.as_deref() {
                Some("unpublished") => "none",
                _ => "down",
            },
            Some(f) if f.expires_at.is_some() => "expired",
            _ => "down",
        }
    }

    fn published(&self) -> bool {
        matches!(self.kind(), "live" | "stale")
    }

    fn blocking(&self) -> bool {
        self.check.borrow().iter().any(|i| i.blocking)
    }

    fn display(&self) -> [bool; 7] {
        let full = self.full.borrow();
        let saved = full.as_ref().map(|f| &f.display);
        let draft = self.draft.borrow();
        let draft = draft.display.as_ref();
        let pick = |get: fn(&Display) -> Option<bool>, default: bool| {
            draft
                .and_then(get)
                .or_else(|| saved.and_then(get))
                .unwrap_or(default)
        };
        [
            pick(|d| d.author, true),
            pick(|d| d.edited, true),
            pick(|d| d.published, true),
            pick(|d| d.outline, true),
            pick(|d| d.counts, true),
            pick(|d| d.properties, false),
            pick(|d| d.badge, true),
        ]
    }

    fn domain_id(&self) -> Option<String> {
        if let Some(chosen) = &self.draft.borrow().domain_id {
            return chosen.clone();
        }
        self.full
            .borrow()
            .as_ref()
            .and_then(|f| f.domain_id.clone())
    }

    fn saved_slug(&self) -> String {
        if let Some(slug) = &self.draft.borrow().slug {
            return slug.clone();
        }
        self.full
            .borrow()
            .as_ref()
            .map(|f| f.slug.clone())
            .unwrap_or_default()
    }

    fn expires_at(&self) -> Option<String> {
        if let Some(chosen) = &self.draft.borrow().expires_at {
            return chosen.clone();
        }
        self.full
            .borrow()
            .as_ref()
            .and_then(|f| f.expires_at.clone())
    }

    fn show(&self) {
        let kind = self.kind();
        let published = self.published();
        let summary = self.store.page(&self.id).and_then(|p| p.fields.publication);
        let when = summary
            .as_ref()
            .filter(|_| kind != "none")
            .and_then(|s| s.published_at.as_deref())
            .and_then(ago)
            .map(|ago| {
                if kind == "live" {
                    ago
                } else {
                    format!("Published {ago}")
                }
            })
            .unwrap_or_default();
        let url = summary
            .as_ref()
            .filter(|_| published)
            .map(|s| public_url(s, &self.store.transport().server))
            .unwrap_or_default();
        let check: Vec<CheckLine> = if kind == "live" {
            Vec::new()
        } else {
            self.check.borrow().iter().map(line).collect()
        };
        let blocking = kind != "live" && self.blocking();
        let shown = self.display();
        let display = DISPLAY
            .iter()
            .zip(shown)
            .map(|(label, checked)| CheckOption {
                label: (*label).into(),
                hint: if *label == "Aquamarine badge" {
                    "“Written with Aquamarine” in the corner of the page".into()
                } else {
                    SharedString::new()
                },
                checked,
                disabled: false,
            });
        let domain_id = self.domain_id();
        let domains = self.domains.borrow();
        let domain = domains
            .iter()
            .position(|d| Some(&d.id) == domain_id.as_ref())
            .map_or(0, |i| i + 1);
        let domain_options: Vec<OptionItem> = if domains.is_empty() {
            Vec::new()
        } else {
            std::iter::once("Main address")
                .chain(domains.iter().map(|d| d.host.as_str()))
                .map(option)
                .collect()
        };
        let expires = self.expires_at().and_then(|at| date(&at));
        let expiry: Vec<OptionItem> = expires
            .iter()
            .map(String::as_str)
            .chain(EXPIRY.iter().map(|(label, _)| *label))
            .map(option)
            .collect();
        let password_set = self.full.borrow().as_ref().is_some_and(|f| f.password)
            || self
                .draft
                .borrow()
                .password
                .as_deref()
                .is_some_and(|p| !p.is_empty());
        let action = if kind == "live" {
            "Republish"
        } else if blocking {
            "Publish anyway"
        } else if kind == "none" {
            "Publish"
        } else {
            "Republish"
        };
        let slug = self
            .slug
            .borrow()
            .clone()
            .unwrap_or_else(|| self.saved_slug());
        self.state(|g| {
            g.set_state(kind.into());
            g.set_state_label(label(kind).into());
            g.set_when(when.into());
            g.set_url(url.into());
            g.set_checking(self.checking.get());
            g.set_check(model(check));
            g.set_blocking(blocking);
            g.set_display(model(display.collect()));
            g.set_domains(model(domain_options));
            g.set_domain(domain as i32);
            g.set_address_prefix(if domain_id.is_some() { "/" } else { "/p/" }.into());
            g.set_slug(slug.into());
            g.set_password_set(password_set);
            g.set_published(published);
            g.set_expiry(model(expiry));
            g.set_expiry_selected(0);
            g.set_action_label(action.into());
            g.set_busy(self.busy.get());
        });
    }

    /// Saves `input` on a live note, or keeps it for the first publish.
    async fn change(&self, input: PublicationInput) -> bool {
        if !self.published() {
            merge(&mut self.draft.borrow_mut(), input);
            self.show();
            return true;
        }
        match self.store.change_publication(&self.id, &input).await {
            Ok(publication) => {
                *self.full.borrow_mut() = Some(publication);
                (self.changed)();
                self.show();
                true
            }
            Err(e) => {
                self.say(&e.message, true);
                false
            }
        }
    }

    async fn display_toggled(&self, index: usize, on: bool) {
        let mut display = Display::default();
        let field = match index {
            0 => &mut display.author,
            1 => &mut display.edited,
            2 => &mut display.published,
            3 => &mut display.outline,
            4 => &mut display.counts,
            5 => &mut display.properties,
            6 => &mut display.badge,
            _ => return,
        };
        *field = Some(on);
        let input = PublicationInput {
            display: Some(display),
            ..PublicationInput::default()
        };
        if !self.change(input).await {
            self.show();
        }
    }

    async fn domain_chosen(&self, index: usize) {
        let id = match index {
            0 => None,
            i => match self.domains.borrow().get(i - 1) {
                Some(d) => Some(d.id.clone()),
                None => return,
            },
        };
        let input = PublicationInput {
            domain_id: Some(id),
            ..PublicationInput::default()
        };
        let live = self.published();
        if self.change(input).await && live {
            self.say("Moved. The old address redirects here.", false);
        }
        self.show();
    }

    fn slug_edited(&self, text: &str) {
        let clean = clean_slug(text);
        if clean != text {
            self.state(|g| g.set_slug(clean.as_str().into()));
        }
        *self.slug.borrow_mut() = Some(clean);
    }

    async fn slug_committed(&self) {
        let Some(typed) = self.slug.borrow().clone() else {
            return;
        };
        let wanted = typed.trim_matches('-').to_string();
        if wanted == self.saved_slug() {
            *self.slug.borrow_mut() = None;
            self.show();
            return;
        }
        if wanted.len() < 3 {
            self.say("Use at least 3 letters or numbers", true);
            return;
        }
        let live = self.published();
        let input = PublicationInput {
            slug: Some(wanted),
            ..PublicationInput::default()
        };
        if self.change(input).await {
            *self.slug.borrow_mut() = None;
            if live {
                self.say("Address changed. The old one redirects here.", false);
            }
            self.show();
        }
    }

    async fn password_set(&self, password: String) {
        let removing = password.is_empty();
        let live = self.published();
        let input = PublicationInput {
            password: Some(password),
            ..PublicationInput::default()
        };
        if self.change(input).await {
            self.state(|g| g.set_password(SharedString::new()));
            if live && !removing {
                self.say("Password set", false);
            }
            self.show();
        }
    }

    async fn expiry_chosen(&self, index: usize) {
        let offset = usize::from(self.expires_at().and_then(|at| date(&at)).is_some());
        let Some((_, days)) = index.checked_sub(offset).and_then(|i| EXPIRY.get(i)) else {
            return;
        };
        let at = (*days > 0).then(|| (Utc::now() + chrono::Duration::days(*days)).to_rfc3339());
        let input = PublicationInput {
            expires_at: Some(at),
            ..PublicationInput::default()
        };
        self.change(input).await;
        self.show();
    }

    async fn publish(&self) {
        if self.busy.replace(true) {
            return;
        }
        self.say("", false);
        self.show();
        let mut input = self.draft.borrow().clone();
        let password = self
            .window
            .upgrade()
            .map(|w| w.global::<PublishState>().get_password().to_string())
            .unwrap_or_default();
        if !password.is_empty() {
            input.password = Some(password);
        }
        if self.blocking() {
            input.confirm = Some(true);
        }
        let answer = self.store.publish_note(&self.id, input).await;
        self.busy.set(false);
        match answer {
            Ok(Ok(publication)) => {
                *self.full.borrow_mut() = Some(publication);
                *self.draft.borrow_mut() = PublicationInput::default();
                self.state(|g| g.set_password(SharedString::new()));
                (self.changed)();
                self.recheck().await;
            }
            // A link went private since the list was read.
            Ok(Err(check)) => {
                *self.check.borrow_mut() = check.items;
                self.say(
                    "Some links changed. Check the list and publish again.",
                    true,
                );
                self.show();
            }
            Err(e) => {
                self.say(&e.message, true);
                self.show();
            }
        }
    }

    async fn unpublish(&self) {
        if self.busy.replace(true) {
            return;
        }
        self.say("", false);
        self.show();
        let mut answer = self.store.unpublish_note(&self.id, false).await;
        if let Ok(Err(needed)) = &answer {
            let title = self
                .store
                .page(&self.id)
                .and_then(|p| p.title().map(str::to_string))
                .filter(|t| !t.is_empty())
                .unwrap_or_else(|| "Untitled".into());
            let names: Vec<String> = needed
                .linked_from
                .iter()
                .map(|l| format!("“{}”", l.title))
                .collect();
            let ask = Ask {
                title: format!("Unpublish “{title}”?"),
                body: format!(
                    "Links to it from {} turn grey. Publishing again puts it back at the same address.",
                    short_list(&names)
                ),
                action: "Unpublish".into(),
                danger: true,
            };
            let Some(window) = self.window.upgrade() else {
                return;
            };
            if !confirm(&window, ask).await {
                self.busy.set(false);
                self.show();
                return;
            }
            answer = self.store.unpublish_note(&self.id, true).await;
        }
        self.busy.set(false);
        match answer {
            Ok(Ok(publication)) => {
                *self.full.borrow_mut() = Some(publication);
                (self.changed)();
                self.recheck().await;
            }
            Ok(Err(_)) => self.show(),
            Err(e) => {
                self.say(&e.message, true);
                self.show();
            }
        }
    }
}

/// A callback that runs `f` on the panel as a task.
fn task<F: Future<Output = ()> + 'static>(
    panel: &Rc<Panel>,
    f: impl Fn(Rc<Panel>) -> F + 'static,
) -> impl Fn() + 'static {
    let p = panel.clone();
    move || spawn(f(p.clone()))
}

fn bind(panel: &Rc<Panel>, g: &PublishState) {
    let p = panel.clone();
    g.on_display_toggled(move |i, on| {
        let p = p.clone();
        spawn(async move { p.display_toggled(i as usize, on).await });
    });
    let p = panel.clone();
    g.on_domain_chosen(move |i| {
        let p = p.clone();
        spawn(async move { p.domain_chosen(i as usize).await });
    });
    let p = panel.clone();
    g.on_slug_edited(move |text| p.slug_edited(&text));
    g.on_slug_committed(task(panel, |p| async move { p.slug_committed().await }));
    let p = panel.clone();
    g.on_password_committed(move || {
        let Some(window) = p.window.upgrade() else {
            return;
        };
        let password = window.global::<PublishState>().get_password().to_string();
        if password.is_empty() {
            return;
        }
        let p = p.clone();
        spawn(async move { p.password_set(password).await });
    });
    g.on_password_removed(task(panel, |p| async move {
        p.password_set(String::new()).await
    }));
    let p = panel.clone();
    g.on_expiry_chosen(move |i| {
        let p = p.clone();
        spawn(async move { p.expiry_chosen(i as usize).await });
    });
    g.on_publish(task(panel, |p| async move { p.publish().await }));
    g.on_unpublish(task(panel, |p| async move { p.unpublish().await }));
    let p = panel.clone();
    g.on_domains_opened(move || {
        let Some(window) = p.window.upgrade() else {
            return;
        };
        let g = window.global::<PublishState>();
        g.set_close_requests(g.get_close_requests().wrapping_add(1));
        p.closed.set(true);
        domains::open(&window, p.store.clone(), p.changed.clone());
    });
    let p = panel.clone();
    g.on_dismissed(move || p.closed.set(true));
}

fn label(kind: &str) -> &'static str {
    match kind {
        "live" => "Published",
        "stale" => "Changes not published",
        "expired" => "Expired",
        "down" => "Taken down",
        _ => "Not published",
    }
}

fn line(item: &CheckItem) -> CheckLine {
    let text = match item.kind.as_str() {
        "properties" => format!("Properties: {}", item.title),
        "embed" => format!("![[{}]]", item.title),
        _ => format!("[[{}]]", item.title),
    };
    let reason = match item.reason.as_str() {
        "missing" => "no such page",
        "file" => "file not included",
        "archived" => "in trash",
        "private" => "not published",
        "taken_down" => "unpublished",
        "expired" => "expired",
        "expires_first" => "expires before this page",
        "password" => "needs a password",
        "shown" => "visible to readers",
        other => other,
    };
    CheckLine {
        text: text.into(),
        reason: reason.into(),
        blocking: item.blocking,
    }
}

fn merge(draft: &mut PublicationInput, change: PublicationInput) {
    if let Some(display) = change.display {
        let into = draft.display.get_or_insert_with(Display::default);
        let fields = [
            (&mut into.author, display.author),
            (&mut into.edited, display.edited),
            (&mut into.published, display.published),
            (&mut into.outline, display.outline),
            (&mut into.counts, display.counts),
            (&mut into.properties, display.properties),
            (&mut into.badge, display.badge),
        ];
        for (into, value) in fields {
            if value.is_some() {
                *into = value;
            }
        }
    }
    if change.password.is_some() {
        draft.password = change.password;
    }
    if change.expires_at.is_some() {
        draft.expires_at = change.expires_at;
    }
    if change.slug.is_some() {
        draft.slug = change.slug;
    }
    if change.domain_id.is_some() {
        draft.domain_id = change.domain_id;
    }
}

/// Lowercase letters, digits and single hyphens, as the address allows.
fn clean_slug(text: &str) -> String {
    let mut out = String::new();
    for c in text.to_lowercase().chars() {
        let c = if c.is_ascii_lowercase() || c.is_ascii_digit() {
            c
        } else {
            '-'
        };
        if !(c == '-' && out.ends_with('-')) {
            out.push(c);
        }
    }
    out.chars().take(80).collect()
}

/// Up to three items, then a count, so a confirmation stays readable.
pub(crate) fn short_list(items: &[String]) -> String {
    if items.len() <= 3 {
        return items.join(", ");
    }
    format!("{} and {} more", items[..3].join(", "), items.len() - 3)
}

/// "2 d ago" for an ISO time.
pub(crate) fn ago(at: &str) -> Option<String> {
    let at = DateTime::parse_from_rfc3339(at).ok()?;
    let ms = Utc::now().signed_duration_since(at).num_milliseconds();
    Some(crate::shell::relative(ms.max(0)))
}

/// The local date and time of an ISO time.
fn date(at: &str) -> Option<String> {
    let at = DateTime::parse_from_rfc3339(at).ok()?.with_timezone(&Local);
    Some(at.format("%-d %b %Y, %H:%M").to_string())
}

fn option(label: &str) -> OptionItem {
    OptionItem {
        label: label.into(),
        detail: SharedString::new(),
        icon: IconName::None,
        disabled: false,
    }
}

fn model<T: Clone + 'static>(items: Vec<T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(items))
}

fn spawn(future: impl Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
