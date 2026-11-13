//! The Settings screen (docs/behaviour/settings/preferences.md): the twelve
//! tabs, `settings/<tab>` routes, and the preference tabs, whose controls
//! save the moment they change as one folded preference write. The Theme
//! tab holds the custom CSS fields and the Workspace tab the custom domains
//! (`crate::publish::domains`); the other tabs' pages come with their own
//! units. Tags and Integrations (connections and webhooks) are in the
//! submodules; their changes go straight to the server.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use aquamarine_core::preferences::{self, Field};
use aquamarine_core::store::{Event, Write};
use aquamarine_kit::{IconName, OptionItem, TabItem};
use serde_json::{Map, Value};
use slint::{ComponentHandle, Model, ModelRc, VecModel};

use crate::fields::preference::PreferenceField;
use crate::publish::domains;
use crate::route::Route;
use crate::screens::{Context, Shown};
use crate::{PreferenceKind, PreferenceRow, SettingsState};
use crate::{AppWindow, SettingsNote, ToastKind};

mod account_key;
mod ai;
mod ai_history;
mod ask_key;
mod connections;
mod data;
mod devices;
mod folder;
mod members;
mod passkeys;
mod tags;
mod theme;
mod webhooks;

pub(crate) const TABS: [&str; 12] = [
    "Appearance",
    "Theme",
    "Preferences",
    "Workday",
    "Notifications",
    "Ask",
    "AI",
    "Workspace",
    "Tags",
    "Account",
    "Integrations",
    "Data",
];

const UNBUILT: [&str; 0] = [];

thread_local! {
    // The tab stays chosen while the app runs.
    static LAST_TAB: Cell<usize> = const { Cell::new(0) };
}

pub fn open(cx: &Context, route: &Route) -> Box<dyn Shown> {
    if let Route::Settings(Some(path)) = route {
        let name = path.split('/').next().unwrap_or_default();
        if let Some(i) = TABS.iter().position(|t| t.eq_ignore_ascii_case(name)) {
            LAST_TAB.set(i);
        }
    }
    let screen = Rc::new(Settings {
        cx: cx.clone(),
        fields: RefCell::default(),
        drawn: RefCell::default(),
        rows: Rc::new(VecModel::default()),
        theme: RefCell::default(),
    });
    if let Some(window) = cx.window.upgrade() {
        let g = window.global::<SettingsState>();
        let tabs: Vec<TabItem> = TABS
            .iter()
            .map(|name| TabItem {
                id: (*name).into(),
                label: (*name).into(),
                icon: IconName::None,
                count: Default::default(),
                closable: false,
                disabled: false,
            })
            .collect();
        let options: Vec<OptionItem> = TABS
            .iter()
            .map(|name| OptionItem {
                label: (*name).into(),
                detail: Default::default(),
                icon: IconName::None,
                disabled: false,
            })
            .collect();
        g.set_tabs(ModelRc::new(VecModel::from(tabs)));
        g.set_tab_options(ModelRc::new(VecModel::from(options)));
        g.set_rows(ModelRc::from(screen.rows.clone()));
        let weak = Rc::downgrade(&screen);
        g.on_tab_chosen(move |i| {
            if let (Some(s), Ok(i)) = (weak.upgrade(), usize::try_from(i)) {
                s.show_tab(i);
            }
        });
        let weak = Rc::downgrade(&screen);
        g.on_changed(move |i| {
            if let Some(s) = weak.upgrade() {
                s.changed(i as usize);
            }
        });
        let weak = Rc::downgrade(&screen);
        g.on_toggled(move |i, index, on| {
            if let Some(s) = weak.upgrade() {
                s.toggled(i as usize, index, on);
            }
        });
    }
    screen.show_tab(LAST_TAB.get());
    Box::new(SettingsScreen(screen))
}

struct SettingsScreen(Rc<Settings>);

impl Shown for SettingsScreen {
    fn changed(&self, events: &[Event]) {
        if events
            .iter()
            .any(|e| matches!(e, Event::ProfileChanged | Event::Reloaded))
        {
            self.0.redraw();
            if let Some(editor) = self.0.theme.borrow().as_ref() {
                editor.redraw();
            }
        }
    }
}

struct Settings {
    cx: Context,
    /// The shown tab's preferences, one per row.
    fields: RefCell<Vec<PreferenceField>>,
    /// The saved value each row was last drawn from.
    drawn: RefCell<Vec<Value>>,
    rows: Rc<VecModel<PreferenceRow>>,
    /// The Theme tab's editor while that tab is shown.
    theme: RefCell<Option<Rc<theme::Editor>>>,
}

impl Settings {
    fn saved(&self) -> Map<String, Value> {
        self.cx
            .store
            .me()
            .map(|me| me.account.preferences)
            .unwrap_or_default()
    }

    fn show_tab(&self, index: usize) {
        let Some(name) = TABS.get(index) else { return };
        LAST_TAB.set(index);
        let saved = self.saved();
        let mut fields = Vec::new();
        let mut drawn = Vec::new();
        for field in tab_fields(name) {
            let value = saved.get(field.key).cloned().unwrap_or(Value::Null);
            fields.push(PreferenceField::of(field, &value));
            drawn.push(value);
        }
        let rows: Vec<PreferenceRow> = fields.iter().zip(&drawn).map(|(f, v)| row(f, v)).collect();
        self.rows.set_vec(rows);
        *self.fields.borrow_mut() = fields;
        *self.drawn.borrow_mut() = drawn;
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let workspace = *name == "Workspace";
        if workspace {
            domains::fill(&window, self.cx.store.clone(), self.cx.changed.clone());
        }
        if workspace {
            members::fill(&window, self.cx.store.clone());
        }
        let account = *name == "Account";
        if account {
            passkeys::fill(&window, self.cx.store.clone());
            devices::fill(&window, self.cx.store.clone());
        }
        let tags = *name == "Tags";
        if tags {
            tags::fill(&window, self.cx.store.clone());
        }
        let integrations = *name == "Integrations";
        if integrations {
            connections::fill(&window, self.cx.store.clone(), self.cx.browser.clone());
            webhooks::fill(&window, self.cx.store.clone());
        }
        if account {
            account_key::fill(&window, self.cx.store.clone(), self.cx.changed.clone());
        }
        ai::show(&window, &self.cx, *name == "AI");
        ask_key::show(&window, &self.cx, *name == "Ask");
        let theme = *name == "Theme";
        *self.theme.borrow_mut() = theme.then(|| theme::fill(&window, &self.cx));
        data::show(&window, &self.cx, *name == "Data");
        folder::show(&window, &self.cx, workspace);
        let g = window.global::<SettingsState>();
        g.set_tab(index as i32);
        g.set_domains(workspace);
        g.set_tags(tags);
        g.set_integrations(integrations);
        g.set_members(workspace);
        g.set_account(account);
        g.set_account_key(account);
        g.set_theme(theme);
        g.set_unbuilt(UNBUILT.contains(name));
    }

    /// Draws again the rows whose saved value changed since they were
    /// drawn, so a field being typed in keeps its text otherwise.
    fn redraw(&self) {
        let saved = self.saved();
        let fields = self.fields.borrow();
        let mut drawn = self.drawn.borrow_mut();
        for (i, field) in fields.iter().enumerate() {
            let value = saved.get(&field.key).cloned().unwrap_or(Value::Null);
            if drawn.get(i) != Some(&value) {
                self.rows.set_row_data(i, row(field, &value));
                drawn[i] = value;
            }
        }
    }

    /// Saves row `i`'s control value; one that is not a change, or a
    /// number that does not parse, puts the saved value back.
    fn changed(&self, i: usize) {
        let (Some(field), Some(shown)) = (self.fields.borrow().get(i).cloned(), self.rows.row_data(i))
        else {
            return;
        };
        let current = self.saved().get(&field.key).cloned().unwrap_or(Value::Null);
        let value = match field.control() {
            PreferenceKind::Segment | PreferenceKind::Select | PreferenceKind::Accent => {
                field.value_of_selected(shown.selected)
            }
            PreferenceKind::Check => Some(Value::Bool(shown.checked)),
            _ => field.value_of_text(&shown.text),
        };
        match value {
            Some(value) if value != current => self.save(&field.key, value),
            _ => self.rows.set_row_data(i, row(&field, &current)),
        }
    }

    fn toggled(&self, i: usize, index: i32, on: bool) {
        let Some(field) = self.fields.borrow().get(i).cloned() else {
            return;
        };
        let current = self.saved().get(&field.key).cloned().unwrap_or(Value::Null);
        self.save(&field.key, field.toggled(&current, index, on));
    }

    fn save(&self, key: &str, value: Value) {
        self.cx.store.write(Write::Preferences {
            preferences: Map::from_iter([(key.to_string(), value)]),
        });
        (self.cx.changed)();
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        if let Err(e) = slint::spawn_local(async move {
            store.flush().await;
            changed();
        }) {
            eprintln!("aquamarine: could not start a task: {e}");
        }
    }
}

/// The preferences on tab `name`. Theme and accent are set by the Theme
/// tab's presets and colours, so Appearance leaves them out; custom CSS
/// sits on the Theme tab.
fn tab_fields(name: &str) -> Vec<&'static Field> {
    let on_theme_tab = |f: &&Field| f.kind == "css" || f.key == "custom_css_in_extensions";
    let appearance = preferences::group("Appearance").iter();
    match name {
        "Appearance" => appearance
            .filter(|f| !on_theme_tab(f) && f.key != "theme" && f.key != "accent")
            .collect(),
        "Theme" => appearance.filter(on_theme_tab).collect(),
        name => preferences::group(name).iter().collect(),
    }
}

fn row(field: &PreferenceField, value: &Value) -> PreferenceRow {
    PreferenceRow {
        label: field.label.as_str().into(),
        hint: field.hint.as_deref().unwrap_or_default().into(),
        kind: field.control(),
        segments: field.segments(),
        options: field.select_options(),
        swatches: field.swatches(),
        checks: field.checks(value),
        unit: field.unit.as_deref().unwrap_or_default().into(),
        selected: field.selected(value),
        text: field.text(value).into(),
        checked: value.as_bool() == Some(true),
    }
}

/// Shows `message` in the screen's toast.
fn note(window: &AppWindow, message: &str, kind: ToastKind) {
    let g = window.global::<SettingsNote>();
    g.set_message(message.into());
    g.set_kind(kind);
    g.set_requests(g.get_requests().wrapping_add(1));
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
