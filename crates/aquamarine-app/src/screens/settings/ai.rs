//! Settings, AI (docs/behaviour/ai/models-and-servers.md): "Use AI", the
//! models, web search and MCP servers, over `AiSettingsState` in
//! ui/settings/ai.slint. Nothing is queued: each action waits for the
//! server, and the panel shows what it last answered. The conversations
//! under them are `super::ai_history`.

use std::cell::{Cell, RefCell};
use std::future::Future;
use std::rc::Rc;

use aquamarine_core::api::ai::{
    AiSettings, AiSettingsInput, McpServer, McpServerInput, Provider, ProviderInput, WebSearch,
    WebSearchInput,
};
use aquamarine_kit::{IconName, OptionItem};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

use super::{ai_history, note, spawn};
use crate::browser::Browser;
use crate::fields::{Ask, confirm};
use crate::screens::Context;
use crate::{
    AiProviderRow, AiServerRow, AiSettingsState, AiToolRow, AppStore, AppWindow, ToastKind,
};

const PROVIDER_KINDS: [(&str, &str); 2] =
    [("anthropic", "Anthropic"), ("openai", "OpenAI-compatible")];

/// Kind, name and the Base URL placeholder.
const SEARCH_KINDS: [(&str, &str, &str); 5] = [
    (
        "brave",
        "Brave Search",
        "https://api.search.brave.com/res/v1 (default)",
    ),
    ("tavily", "Tavily", "https://api.tavily.com (default)"),
    ("exa", "Exa", "https://api.exa.ai (default)"),
    (
        "serper",
        "Serper (Google)",
        "https://google.serper.dev (default)",
    ),
    ("searxng", "SearXNG", "https://searx.example.com"),
];

const AUTH_KINDS: [(&str, &str); 3] = [
    ("oauth", "OAuth sign-in"),
    ("header", "Header or token"),
    ("none", "None"),
];

/// Shows the AI tab's panel when `shown`, reading the settings and the
/// history again.
pub(super) fn show(window: &AppWindow, cx: &Context, shown: bool) {
    let g = window.global::<AiSettingsState>();
    g.set_shown(shown);
    if !shown {
        return;
    }
    let ai = Rc::new(Ai {
        window: window.as_weak(),
        store: cx.store.clone(),
        changed: cx.changed.clone(),
        browser: cx.browser.clone(),
        settings: RefCell::default(),
        editing: RefCell::default(),
        tools_open: RefCell::default(),
        away: Cell::new(false),
    });
    g.set_provider_kinds(options(PROVIDER_KINDS.iter().map(|k| k.1)));
    g.set_search_kinds(options(SEARCH_KINDS.iter().map(|k| k.1)));
    g.set_search_urls(model(
        SEARCH_KINDS.iter().map(|k| SharedString::from(k.2)).collect(),
    ));
    g.set_auth_kinds(options(AUTH_KINDS.iter().map(|k| k.1)));
    g.set_loading(true);
    g.set_error(SharedString::new());
    ai.reset_provider();
    g.set_server_name(SharedString::new());
    g.set_server_url(SharedString::new());
    g.set_server_auth(0);
    g.set_header_name("Authorization".into());
    g.set_header_value(SharedString::new());
    bind(&ai, &g);
    ai_history::show(window, cx);
    spawn(async move { ai.load(true).await });
}

pub(super) fn model<T: Clone + 'static>(rows: Vec<T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(rows))
}

fn bind(ai: &Rc<Ai>, g: &AiSettingsState) {
    let a = ai.clone();
    g.on_toggled(move |on| a.go(move |a| async move { a.toggle(on).await }));
    let a = ai.clone();
    g.on_use_provider(move |id| a.go(move |a| async move { a.use_provider(&id).await }));
    let a = ai.clone();
    g.on_edit_provider(move |id| a.edit_provider(&id));
    let a = ai.clone();
    g.on_test_provider(move |id| a.go(move |a| async move { a.test_provider(&id).await }));
    let a = ai.clone();
    g.on_remove_provider(move |id| a.go(move |a| async move { a.remove_provider(&id).await }));
    let a = ai.clone();
    g.on_save_provider(move || a.go(|a| async move { a.save_provider().await }));
    let a = ai.clone();
    g.on_cancel_provider(move || a.reset_provider());
    let a = ai.clone();
    g.on_save_search(move || a.go(|a| async move { a.save_search().await }));
    let a = ai.clone();
    g.on_test_search(move || a.go(|a| async move { a.test_search().await }));
    let a = ai.clone();
    g.on_remove_search(move || a.go(|a| async move { a.remove_search().await }));
    let a = ai.clone();
    g.on_add_server(move || a.go(|a| async move { a.add_server().await }));
    let a = ai.clone();
    g.on_sign_in(move |id| a.go(move |a| async move { a.sign_in(&id).await }));
    let a = ai.clone();
    g.on_refresh_server(move |id| a.go(move |a| async move { a.refresh(&id).await }));
    let a = ai.clone();
    g.on_switch_server(move |id| a.go(move |a| async move { a.switch_server(&id).await }));
    let a = ai.clone();
    g.on_remove_server(move |id| a.go(move |a| async move { a.remove_server(&id).await }));
    let a = ai.clone();
    g.on_tools_pressed(move |id| a.tools_pressed(&id));
    let a = ai.clone();
    g.on_allow_tool(move |id, tool, on| {
        a.go(move |a| async move { a.allow_tool(&id, &tool, on).await })
    });
    let a = ai.clone();
    g.on_returned(move || a.go(|a| async move { a.returned().await }));
}

struct Ai {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    changed: Rc<dyn Fn()>,
    browser: Rc<dyn Browser>,
    /// What the server last answered.
    settings: RefCell<Option<AiSettings>>,
    /// The model the form edits; none while it adds one.
    editing: RefCell<Option<Provider>>,
    /// The server whose tools are listed.
    tools_open: RefCell<Option<String>>,
    /// The browser was opened to sign in and the window has not been
    /// active since.
    away: Cell<bool>,
}

impl Ai {
    fn go<F: Future<Output = ()> + 'static>(self: &Rc<Self>, task: impl FnOnce(Rc<Self>) -> F) {
        spawn(task(self.clone()));
    }

    fn state(&self, f: impl FnOnce(&AiSettingsState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<AiSettingsState>());
        }
    }

    fn say(&self, message: &str, kind: ToastKind) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, kind);
        }
    }

    fn fail(&self, message: &str) {
        self.say(message, ToastKind::Error);
    }

    async fn confirmed(&self, title: String, body: &str, action: &str) -> bool {
        let Some(window) = self.window.upgrade() else {
            return false;
        };
        let ask = Ask {
            title,
            body: body.into(),
            action: action.into(),
            danger: true,
        };
        confirm(&window, ask).await
    }

    /// Reads the settings; the first read also fills the web search form
    /// from the saved search.
    async fn load(&self, first: bool) {
        match self.store.ai_settings().await {
            Ok(settings) => {
                if first {
                    self.fill_search_form(settings.web_search.as_ref());
                }
                *self.settings.borrow_mut() = Some(settings);
            }
            Err(e) if first => self.state(|g| g.set_error(e.message.as_str().into())),
            Err(e) => self.fail(&e.message),
        }
        self.state(|g| g.set_loading(false));
        self.draw();
    }

    fn change(&self, f: impl FnOnce(&mut AiSettings)) {
        if let Some(settings) = self.settings.borrow_mut().as_mut() {
            f(settings);
        }
        self.draw();
    }

    fn draw(&self) {
        let settings = self.settings.borrow();
        let Some(s) = settings.as_ref() else { return };
        let open = self.tools_open.borrow().clone();
        let providers: Vec<AiProviderRow> = s.providers.iter().map(provider_row).collect();
        let servers: Vec<AiServerRow> = s
            .servers
            .iter()
            .map(|server| server_row(server, open.as_deref() == Some(server.id.as_str())))
            .collect();
        let enabled = s.ai_enabled;
        let search = s.web_search.clone();
        drop(settings);
        self.state(|g| {
            g.set_enabled(enabled);
            g.set_providers(model(providers));
            g.set_servers(model(servers));
            g.set_has_search(search.is_some());
            let Some(search) = search else {
                g.set_saved_search_kind(-1);
                g.set_saved_search_key(SharedString::new());
                return;
            };
            let kind = search_kind(&search.kind);
            g.set_search_label(SEARCH_KINDS[kind].1.into());
            g.set_search_hint(
                [
                    search.endpoint.clone(),
                    key_text(search.key_set, search.key_hint.as_deref()),
                ]
                .join(" · ")
                .into(),
            );
            g.set_saved_search_kind(kind as i32);
            g.set_saved_search_key(if search.key_set {
                ending(search.key_hint.as_deref()).into()
            } else {
                SharedString::new()
            });
        });
    }

    async fn toggle(&self, on: bool) {
        let input = AiSettingsInput {
            ai_enabled: Some(on),
        };
        match self.store.update_ai_settings(&input).await {
            Ok(settings) => {
                self.store.set_ai_enabled(settings.ai_enabled);
                (self.changed)();
                *self.settings.borrow_mut() = Some(settings);
            }
            Err(e) => self.fail(&e.message),
        }
        self.draw();
    }

    fn provider(&self, id: &str) -> Option<Provider> {
        let settings = self.settings.borrow();
        settings
            .as_ref()?
            .providers
            .iter()
            .find(|p| p.id == id)
            .cloned()
    }

    fn server(&self, id: &str) -> Option<McpServer> {
        let settings = self.settings.borrow();
        settings
            .as_ref()?
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
    }

    async fn use_provider(&self, id: &str) {
        let input = ProviderInput {
            selected: Some(true),
            ..ProviderInput::default()
        };
        match self.store.update_ai_provider(id, &input).await {
            Ok(_) => self.change(|s| {
                for p in &mut s.providers {
                    p.selected = p.id == id;
                }
            }),
            Err(e) => self.fail(&e.message),
        }
    }

    fn edit_provider(&self, id: &str) {
        let Some(p) = self.provider(id) else { return };
        let kind = PROVIDER_KINDS
            .iter()
            .position(|k| k.0 == p.kind)
            .unwrap_or(0);
        self.state(|g| {
            g.set_provider_kind(kind as i32);
            g.set_provider_name(p.name.as_str().into());
            g.set_provider_model(p.model.as_str().into());
            g.set_provider_url(p.base_url.as_deref().unwrap_or_default().into());
            g.set_provider_key(SharedString::new());
            g.set_editing(p.name.as_str().into());
            g.set_editing_key(if p.key_set {
                ending(p.key_hint.as_deref()).into()
            } else {
                SharedString::new()
            });
        });
        *self.editing.borrow_mut() = Some(p);
    }

    fn reset_provider(&self) {
        *self.editing.borrow_mut() = None;
        self.state(|g| {
            g.set_provider_kind(0);
            g.set_provider_name(SharedString::new());
            g.set_provider_model(SharedString::new());
            g.set_provider_url(SharedString::new());
            g.set_provider_key(SharedString::new());
            g.set_editing(SharedString::new());
            g.set_editing_key(SharedString::new());
        });
    }

    /// A blank key keeps the saved one; a blank base URL clears it.
    async fn save_provider(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<AiSettingsState>();
        if g.get_saving_provider() {
            return;
        }
        let kind = usize::try_from(g.get_provider_kind())
            .ok()
            .and_then(|i| PROVIDER_KINDS.get(i))
            .map_or("anthropic", |k| k.0);
        let input = ProviderInput {
            kind: Some(kind.into()),
            name: Some(g.get_provider_name().trim().into()),
            base_url: Some(g.get_provider_url().trim().into()),
            model: Some(g.get_provider_model().trim().into()),
            api_key: filled(&g.get_provider_key()),
            ..ProviderInput::default()
        };
        g.set_saving_provider(true);
        drop(window);
        let editing = self.editing.borrow().clone();
        let answer = match &editing {
            Some(p) => self.store.update_ai_provider(&p.id, &input).await,
            None => self.store.create_ai_provider(&input).await,
        };
        self.state(|g| g.set_saving_provider(false));
        match answer {
            Ok(_) => {
                self.reset_provider();
                self.load(false).await;
            }
            Err(e) => self.fail(&e.message),
        }
    }

    async fn test_provider(&self, id: &str) {
        let Some(p) = self.provider(id) else { return };
        match self.store.test_ai_provider(id).await {
            Ok(result) if result.ok => {
                self.say(&format!("{} answered", p.name), ToastKind::Info);
            }
            Ok(result) => self.fail(result.error.as_deref().unwrap_or("The test failed")),
            Err(e) => self.fail(&e.message),
        }
    }

    async fn remove_provider(&self, id: &str) {
        let Some(p) = self.provider(id) else { return };
        if !self
            .confirmed(format!("Remove {}?", p.name), "", "Remove")
            .await
        {
            return;
        }
        if let Err(e) = self.store.delete_ai_provider(id).await {
            self.fail(&e.message);
            return;
        }
        if self.editing.borrow().as_ref().is_some_and(|e| e.id == id) {
            self.reset_provider();
        }
        self.load(false).await;
    }

    fn fill_search_form(&self, search: Option<&WebSearch>) {
        let kind = search.map_or(0, |s| search_kind(&s.kind));
        let url = search
            .and_then(|s| s.base_url.as_deref())
            .unwrap_or_default();
        self.state(|g| {
            g.set_search_kind(kind as i32);
            g.set_search_url(url.into());
            g.set_search_key(SharedString::new());
        });
    }

    /// A blank key keeps the saved one; the server drops it when the kind
    /// changes.
    async fn save_search(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<AiSettingsState>();
        if g.get_saving_search() {
            return;
        }
        let kind = usize::try_from(g.get_search_kind())
            .ok()
            .and_then(|i| SEARCH_KINDS.get(i))
            .map_or("brave", |k| k.0);
        let input = WebSearchInput {
            kind: Some(kind.into()),
            base_url: Some(g.get_search_url().trim().into()),
            api_key: filled(&g.get_search_key()),
        };
        g.set_saving_search(true);
        drop(window);
        let answer = self.store.save_web_search(&input).await;
        self.state(|g| g.set_saving_search(false));
        match answer {
            Ok(search) => {
                self.state(|g| g.set_search_key(SharedString::new()));
                self.change(|s| s.web_search = Some(search));
            }
            Err(e) => self.fail(&e.message),
        }
    }

    async fn test_search(&self) {
        match self.store.test_web_search().await {
            Ok(result) if result.ok => {
                let count = result.count.unwrap_or(0);
                let text = format!(
                    "Web search answered with {count} result{}",
                    if count == 1 { "" } else { "s" }
                );
                self.say(&text, ToastKind::Info);
            }
            Ok(result) => self.fail(result.error.as_deref().unwrap_or("The test failed")),
            Err(e) => self.fail(&e.message),
        }
    }

    async fn remove_search(&self) {
        if !self
            .confirmed(
                "Remove web search?".into(),
                "The AI can no longer search the web.",
                "Remove",
            )
            .await
        {
            return;
        }
        match self.store.delete_web_search().await {
            Ok(()) => {
                self.state(|g| {
                    g.set_search_url(SharedString::new());
                    g.set_search_key(SharedString::new());
                });
                self.change(|s| s.web_search = None);
            }
            Err(e) => self.fail(&e.message),
        }
    }

    fn replace(&self, server: McpServer) {
        self.change(|s| {
            for old in s.servers.iter_mut().filter(|old| old.id == server.id) {
                *old = server.clone();
            }
        });
    }

    /// Adds the server; with AI on, a server with OAuth then signs in in
    /// the browser and any other lists its tools.
    async fn add_server(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<AiSettingsState>();
        if g.get_adding_server() {
            return;
        }
        let auth = usize::try_from(g.get_server_auth())
            .ok()
            .and_then(|i| AUTH_KINDS.get(i))
            .map_or("oauth", |k| k.0);
        let header = auth == "header";
        let input = McpServerInput {
            name: Some(g.get_server_name().trim().into()),
            url: Some(g.get_server_url().trim().into()),
            auth_kind: Some(auth.into()),
            header_name: header.then(|| g.get_header_name().trim().into()),
            header_value: header.then(|| g.get_header_value().into()),
            ..McpServerInput::default()
        };
        g.set_adding_server(true);
        drop(window);
        let answer = self.store.create_mcp_server(&input).await;
        self.state(|g| g.set_adding_server(false));
        let server = match answer {
            Ok(server) => server,
            Err(e) => {
                self.fail(&e.message);
                return;
            }
        };
        self.state(|g| {
            g.set_server_name(SharedString::new());
            g.set_server_url(SharedString::new());
            g.set_header_value(SharedString::new());
        });
        let enabled = self.settings.borrow().as_ref().is_some_and(|s| s.ai_enabled);
        let added = server.clone();
        self.change(|s| s.servers.push(added));
        if !enabled {
            return;
        }
        if server.auth_kind == "oauth" {
            self.sign_in(&server.id).await;
        } else {
            self.refresh(&server.id).await;
        }
    }

    /// Connects again and lists the server's tools; a failed connection
    /// shows its error and the server as the server recorded it.
    async fn refresh(&self, id: &str) {
        match self.store.refresh_mcp_server(id).await {
            Ok(Ok(server)) => self.replace(server),
            Ok(Err(failed)) => {
                self.replace(failed.server);
                self.fail(&failed.error);
            }
            Err(e) => {
                self.fail(&e.message);
                self.load(false).await;
            }
        }
    }

    async fn sign_in(&self, id: &str) {
        let opened = match self.store.mcp_server_sign_in(id).await {
            Ok(page) => self.browser.sign_in(&page.url),
            Err(e) => Err(e.message),
        };
        match opened {
            Ok(()) => self.away.set(true),
            Err(message) => self.fail(&message),
        }
    }

    /// Reads the servers again once the window is back from a sign-in.
    async fn returned(&self) {
        if self.away.replace(false) {
            self.load(false).await;
        }
    }

    async fn switch_server(&self, id: &str) {
        let Some(server) = self.server(id) else {
            return;
        };
        let input = McpServerInput {
            enabled: Some(!server.enabled),
            ..McpServerInput::default()
        };
        match self.store.update_mcp_server(id, &input).await {
            Ok(server) => self.replace(server),
            Err(e) => self.fail(&e.message),
        }
    }

    async fn remove_server(&self, id: &str) {
        let Some(server) = self.server(id) else {
            return;
        };
        if !self
            .confirmed(
                format!("Remove {}?", server.name),
                "Its saved sign-in is deleted.",
                "Remove",
            )
            .await
        {
            return;
        }
        match self.store.delete_mcp_server(id).await {
            Ok(()) => self.change(|s| s.servers.retain(|x| x.id != id)),
            Err(e) => self.fail(&e.message),
        }
    }

    fn tools_pressed(&self, id: &str) {
        {
            let mut open = self.tools_open.borrow_mut();
            *open = if open.as_deref() == Some(id) {
                None
            } else {
                Some(id.to_string())
            };
        }
        self.draw();
    }

    /// Sends the server's whole list of tools that run without asking.
    async fn allow_tool(&self, id: &str, tool: &str, allowed: bool) {
        let Some(server) = self.server(id) else {
            return;
        };
        let allowed_tools = server
            .tools
            .iter()
            .filter(|t| if t.name == tool { allowed } else { t.allowed })
            .map(|t| t.name.clone())
            .collect();
        let input = McpServerInput {
            allowed_tools: Some(allowed_tools),
            ..McpServerInput::default()
        };
        match self.store.update_mcp_server(id, &input).await {
            Ok(server) => self.replace(server),
            Err(e) => {
                self.fail(&e.message);
                self.draw();
            }
        }
    }
}

fn options<'a>(labels: impl Iterator<Item = &'a str>) -> ModelRc<OptionItem> {
    model(
        labels
            .map(|label| OptionItem {
                label: label.into(),
                detail: SharedString::new(),
                icon: IconName::None,
                disabled: false,
            })
            .collect(),
    )
}

fn search_kind(kind: &str) -> usize {
    SEARCH_KINDS.iter().position(|k| k.0 == kind).unwrap_or(0)
}

/// The trimmed text, or none when blank.
fn filled(text: &str) -> Option<String> {
    Some(text.trim().to_string()).filter(|t| !t.is_empty())
}

/// A saved key's last characters, without the server's leading "…".
fn ending(hint: Option<&str>) -> String {
    hint.unwrap_or_default().replace('…', "")
}

fn key_text(key_set: bool, hint: Option<&str>) -> String {
    if key_set {
        format!("key ending {}", ending(hint))
    } else {
        "no key".into()
    }
}

fn provider_row(p: &Provider) -> AiProviderRow {
    AiProviderRow {
        id: p.id.as_str().into(),
        label: if p.selected {
            format!("{} (in use)", p.name).into()
        } else {
            p.name.as_str().into()
        },
        hint: [
            p.model.clone(),
            p.endpoint.clone(),
            key_text(p.key_set, p.key_hint.as_deref()),
        ]
        .join(" · ")
        .into(),
        selected: p.selected,
    }
}

fn server_row(s: &McpServer, tools_open: bool) -> AiServerRow {
    let status = match s.status.as_str() {
        "ready" => "Ready",
        "disabled" => "Off",
        "needs_sign_in" => "Needs sign-in",
        "error" => "Error",
        other => other,
    };
    let tools = match s.tools.len() {
        0 => String::new(),
        1 => "1 tool".into(),
        n => format!("{n} tools"),
    };
    let hint: Vec<&str> = [
        status,
        s.url.as_str(),
        tools.as_str(),
        s.last_error.as_deref().unwrap_or_default(),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect();
    let tools: Vec<AiToolRow> = s
        .tools
        .iter()
        .map(|t| {
            let mut hint = vec![if t.allowed {
                "runs without asking"
            } else {
                "asks first"
            }];
            if t.read_only == Some(true) {
                hint.push("the server says it only reads");
            }
            if let Some(description) = t.description.as_deref().filter(|d| !d.is_empty()) {
                hint.push(description);
            }
            AiToolRow {
                name: t.name.as_str().into(),
                hint: hint.join(" · ").into(),
                allowed: t.allowed,
            }
        })
        .collect();
    AiServerRow {
        id: s.id.as_str().into(),
        name: s.name.as_str().into(),
        hint: hint.join(" · ").into(),
        oauth: s.auth_kind == "oauth",
        sign_in_label: if s.status == "needs_sign_in" {
            "Sign in"
        } else {
            "Sign in again"
        }
        .into(),
        enabled: s.enabled,
        tools: model(tools),
        tools_open: tools_open && !s.tools.is_empty(),
    }
}
