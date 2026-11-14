//! Onboarding (docs/behaviour/start/profile-and-onboarding.md): "Your
//! workday", "Look" and "First projects" for a workspace that has not
//! finished it, over the shell (`OnboardingHost` in app.slint). The shell
//! calls [`check`] each time it reads the workspace, so onboarding replaces
//! the main window once `GET /me` says the workspace needs it, and goes
//! once it says it is done.
//!
//! A workspace with no folder on this device starts on the "Workspace
//! folder" screen (docs/behaviour/start/choose-a-workspace-folder.md),
//! which comes before onboarding.
//!
//! The calls wait for the server rather than going through the outbox.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use aquamarine_core::api::workspace::{Onboarding as Saved, OnboardingUpdate};
use aquamarine_core::preferences::{self, Field};
use aquamarine_kit::theme::Scheme;
use aquamarine_kit::theme::schema::SchemeChoice;
use serde_json::{Map, Value, json};
use slint::{ComponentHandle, Model, ModelRc, VecModel};

use crate::fields::preference::PreferenceField;
use crate::look::{self, Preset};
use crate::{AppState, AppWindow, OnboardingState, OnboardingStep, PreferenceKind, gate, shell};

/// The workday preferences, in the order the step shows them.
const WORKDAY: [&str; 6] = [
    "work_start",
    "work_end",
    "work_days",
    "timezone",
    "time_format",
    "week_start",
];
const FONT: &str = "font";
/// Light and Dark each switch to a preset of that scheme.
const MODE: Field = Field {
    key: "theme",
    label: "Mode",
    kind: "segment",
    hint: None,
    options: &[("light", "Light"), ("dark", "Dark")],
    min: None,
    max: None,
    unit: None,
};
/// The keys of the preset rows; they are not preferences.
const COLOURS: &str = "colours";
const STYLES: &str = "styles";
const PROJECT_NAME_MAX: usize = 80;
const NEW_FOLDER: &str = "Choose where to make the workspace folder";
const EXISTING_FOLDER: &str = "Choose the workspace folder";

#[derive(Default)]
pub(crate) struct Onboarding {
    /// The workspace shown, or `None` while hidden.
    shown: RefCell<Option<String>>,
    /// Workspaces finished on this device, which `GET /me` may not show as
    /// done until it is read again.
    finished: RefCell<Vec<String>>,
    /// Raised each time onboarding is shown, so an older read is dropped.
    run: Cell<u32>,
    workday: RefCell<Vec<PreferenceField>>,
    /// The workday values as edited; sent with "Next".
    values: RefCell<Map<String, Value>>,
    look: RefCell<Vec<PreferenceField>>,
    projects: RefCell<[String; 3]>,
    /// The step the server recorded, taken once the folder is chosen.
    resume: Cell<Option<OnboardingStep>>,
}

pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let g = window.global::<OnboardingState>();
    g.on_workday_changed(with(state, |s, i| workday_changed(s, i as usize)));
    let weak = Rc::downgrade(state);
    g.on_workday_toggled(move |i, index, on| {
        if let Some(state) = weak.upgrade() {
            workday_toggled(&state, i as usize, index, on);
        }
    });
    g.on_look_changed(with(state, |s, i| look_changed(s, i as usize)));
    let weak = Rc::downgrade(state);
    g.on_project_edited(move |i, text| {
        if let Some(state) = weak.upgrade()
            && let Some(name) = state.onboarding.projects.borrow_mut().get_mut(i as usize)
        {
            *name = text.into();
        }
    });
    g.on_next(act(state, next));
    g.on_back(act(state, back));
    g.on_skip(act(state, |s| finish(s, Vec::new(), false)));
    g.on_finish(act(state, |s| {
        let names = s
            .onboarding
            .projects
            .borrow()
            .iter()
            .map(|p| p.trim().chars().take(PROJECT_NAME_MAX).collect::<String>())
            .filter(|p| !p.is_empty())
            .collect();
        let starter = ui(s, |g| g.get_starter()).unwrap_or(false);
        finish(s, names, starter);
    }));
    g.on_retry(act(state, load));
    g.on_new_folder(act(state, |s| pick_folder(s, true)));
    g.on_use_existing_folder(act(state, |s| pick_folder(s, false)));
    g.on_sign_out(act(state, gate::sign_out));
}

fn act(state: &Rc<AppState>, f: fn(&Rc<AppState>)) -> impl Fn() + 'static {
    let weak = Rc::downgrade(state);
    move || {
        if let Some(state) = weak.upgrade() {
            f(&state);
        }
    }
}

fn with(state: &Rc<AppState>, f: fn(&Rc<AppState>, i32)) -> impl Fn(i32) + 'static {
    let weak = Rc::downgrade(state);
    move |i| {
        if let Some(state) = weak.upgrade() {
            f(&state, i);
        }
    }
}

fn ui<R>(state: &AppState, f: impl FnOnce(&OnboardingState) -> R) -> Option<R> {
    let window = state.window.upgrade()?;
    Some(f(&window.global::<OnboardingState>()))
}

/// Shows onboarding when the store's workspace has not finished it, hides
/// it when it has, and otherwise redraws "Look" from the saved values.
pub(crate) fn check(state: &Rc<AppState>) {
    let Some(me) = state.store().and_then(|s| s.me()) else {
        return;
    };
    let account = me.account.id.clone();
    let this = &state.onboarding;
    if me.account.onboarded || this.finished.borrow().contains(&account) {
        hide(state);
        return;
    }
    if this.shown.borrow().as_deref() == Some(account.as_str()) {
        draw_look(state, &me.account.preferences);
        return;
    }
    let step = if cfg!(target_arch = "wasm32") || state.folder.path(&account).is_some() {
        OnboardingStep::Workday
    } else {
        OnboardingStep::Folder
    };
    *this.shown.borrow_mut() = Some(account);
    *this.projects.borrow_mut() = Default::default();
    this.resume.set(None);
    ui(state, |g| {
        g.set_workspace(me.account.name.as_str().into());
        g.set_step(step);
        g.set_starter(true);
        g.set_busy(false);
        g.set_shown(true);
    });
    draw_look(state, &me.account.preferences);
    load(state);
}

/// "New folder" makes a folder named after the workspace inside the
/// picked one; "Use existing folder" uses the picked one. A refusal shows
/// in the note and the screen stays.
fn pick_folder(state: &Rc<AppState>, new: bool) {
    let Some(store) = state.store() else { return };
    ui(state, |g| {
        g.set_error("".into());
        g.set_busy(true);
    });
    let asked = state
        .picker
        .folder(if new { NEW_FOLDER } else { EXISTING_FOLDER });
    let account = state.onboarding.shown.borrow().clone();
    let state = state.clone();
    state.clone().spawn(async move {
        let picked = asked.await;
        if *state.onboarding.shown.borrow() != account {
            return;
        }
        ui(&state, |g| g.set_busy(false));
        let Some(path) = picked else { return };
        let done = if new {
            state.folder.new_folder(&store, &path)
        } else {
            state.folder.choose(&store, &path)
        };
        let resume = state.onboarding.resume.get();
        ui(&state, |g| match done {
            Ok(()) => g.set_step(resume.unwrap_or(OnboardingStep::Workday)),
            Err(e) => g.set_error(e.into()),
        });
    });
}

pub(crate) fn hide(state: &AppState) {
    state.onboarding.run.set(state.onboarding.run.get() + 1);
    *state.onboarding.shown.borrow_mut() = None;
    ui(state, |g| {
        g.set_shown(false);
        g.set_error("".into());
    });
}

/// Reads the step reached and the workday values.
fn load(state: &Rc<AppState>) {
    let Some(store) = state.store() else { return };
    let run = state.onboarding.run.get() + 1;
    state.onboarding.run.set(run);
    ui(state, |g| {
        g.set_loading(true);
        g.set_error("".into());
    });
    let state = state.clone();
    state.clone().spawn(async move {
        let read = store.onboarding().await;
        if state.onboarding.run.get() != run {
            return;
        }
        match read {
            Ok(saved) => loaded(&state, saved),
            Err(e) => {
                ui(&state, |g| g.set_error(e.message.into()));
            }
        }
    });
}

fn loaded(state: &AppState, saved: Saved) {
    let fields: Vec<PreferenceField> = WORKDAY
        .iter()
        .filter_map(|key| field(key))
        .map(|f| PreferenceField::of(f, saved.preferences.get(f.key).unwrap_or(&Value::Null)))
        .collect();
    let values: Map<String, Value> = WORKDAY
        .iter()
        .filter_map(|key| Some((key.to_string(), saved.preferences.get(*key)?.clone())))
        .collect();
    let rows = fields
        .iter()
        .map(|f| f.row(values.get(&f.key).unwrap_or(&Value::Null)))
        .collect::<Vec<_>>();
    *state.onboarding.workday.borrow_mut() = fields;
    *state.onboarding.values.borrow_mut() = values;
    let step = match saved.step.as_str() {
        "look" => Some(OnboardingStep::Look),
        "first" => Some(OnboardingStep::First),
        "workday" => Some(OnboardingStep::Workday),
        _ => None,
    };
    state.onboarding.resume.set(step);
    ui(state, |g| {
        g.set_workday(ModelRc::new(VecModel::from(rows)));
        if let Some(step) = step
            && g.get_step() != OnboardingStep::Folder
        {
            g.set_step(step);
        }
        g.set_loading(false);
    });
}

fn field(key: &str) -> Option<&'static Field> {
    preferences::GROUPS
        .iter()
        .flat_map(|g| g.fields)
        .find(|f| f.key == key)
}

/// Mode, the Colours and Styles presets of the scheme on screen, and Font.
fn draw_look(state: &AppState, saved: &Map<String, Value>) {
    let scheme = active_scheme(state, saved);
    let current = look::matching_preset(saved).map(|p| json!(p.id));
    let none = Value::Null;
    let mode = match scheme {
        Scheme::Light => json!("light"),
        Scheme::Dark => json!("dark"),
    };
    let mut rows = vec![(PreferenceField::of(&MODE, &mode), mode.clone())];
    for (key, label, style) in [(COLOURS, "Colours", false), (STYLES, "Styles", true)] {
        let field = presets_field(key, label, scheme, style);
        let value = current.clone().unwrap_or_default();
        rows.push((field, value));
    }
    if let Some(font) = field(FONT) {
        let value = saved.get(FONT).unwrap_or(&none);
        rows.push((PreferenceField::of(font, value), value.clone()));
    }
    let shown = rows.iter().map(|(f, v)| f.row(v)).collect::<Vec<_>>();
    *state.onboarding.look.borrow_mut() = rows.into_iter().map(|(f, _)| f).collect();
    ui(state, |g| g.set_look(ModelRc::new(VecModel::from(shown))));
}

fn active_scheme(state: &AppState, saved: &Map<String, Value>) -> Scheme {
    let dark = state.window.upgrade().is_some_and(|w| w.get_system_dark());
    crate::preferences(saved).active_scheme(dark)
}

fn choice(scheme: Scheme) -> SchemeChoice {
    match scheme {
        Scheme::Light => SchemeChoice::Light,
        Scheme::Dark => SchemeChoice::Dark,
    }
}

/// A select of the presets in `scheme` that restyle the layout (`style`)
/// or only change colours. A family with several of them names each
/// variant.
fn presets_field(key: &str, label: &str, scheme: Scheme, style: bool) -> PreferenceField {
    let shown: Vec<&Preset> = look::presets()
        .iter()
        .filter(|p| p.scheme == choice(scheme) && p.style == style)
        .collect();
    let options = shown
        .iter()
        .map(|p| {
            let alone = shown.iter().filter(|o| o.family == p.family).count() == 1;
            let name = if alone {
                p.family.clone()
            } else {
                format!("{} {}", p.family, p.variant)
            };
            (p.id.clone(), name)
        })
        .collect();
    PreferenceField {
        key: key.into(),
        label: label.into(),
        kind: "select".into(),
        options,
        ..Default::default()
    }
}

/// The preset of `scheme` in the family of `current`, or the default one.
fn scheme_preset(current: Option<&Preset>, scheme: SchemeChoice) -> Option<&'static Preset> {
    let family = current.map_or("Default", |p| p.family.as_str());
    let of = |family: &str| {
        look::presets()
            .iter()
            .find(|p| p.family == family && p.scheme == scheme)
    };
    of(family).or_else(|| of("Default"))
}

fn workday_changed(state: &AppState, i: usize) {
    let Some(field) = state.onboarding.workday.borrow().get(i).cloned() else {
        return;
    };
    let Some(shown) = ui(state, |g| g.get_workday().row_data(i)).flatten() else {
        return;
    };
    let value = match field.control() {
        PreferenceKind::Segment | PreferenceKind::Select => field.value_of_selected(shown.selected),
        _ => field.value_of_text(&shown.text),
    };
    if let Some(value) = value {
        state
            .onboarding
            .values
            .borrow_mut()
            .insert(field.key, value);
    }
}

fn workday_toggled(state: &AppState, i: usize, index: i32, on: bool) {
    let Some(field) = state.onboarding.workday.borrow().get(i).cloned() else {
        return;
    };
    let mut values = state.onboarding.values.borrow_mut();
    let current = values.get(&field.key).cloned().unwrap_or(Value::Null);
    values.insert(field.key.clone(), field.toggled(&current, index, on));
}

/// Sends one "Look" choice at once, so the theme changes while the user
/// looks.
fn look_changed(state: &Rc<AppState>, i: usize) {
    let Some(field) = state.onboarding.look.borrow().get(i).cloned() else {
        return;
    };
    let Some(shown) = ui(state, |g| g.get_look().row_data(i)).flatten() else {
        return;
    };
    let Some(value) = field.value_of_selected(shown.selected) else {
        return;
    };
    let chosen = value.as_str().unwrap_or_default();
    let preset = |id: &str| look::presets().iter().find(|p| p.id == id);
    let preferences = match field.key.as_str() {
        "theme" => {
            let saved = state
                .store()
                .and_then(|s| s.me())
                .map(|me| me.account.preferences)
                .unwrap_or_default();
            let scheme = if chosen == "dark" {
                SchemeChoice::Dark
            } else {
                SchemeChoice::Light
            };
            match scheme_preset(look::matching_preset(&saved), scheme) {
                Some(p) => look::preset_prefs(p),
                None => return,
            }
        }
        COLOURS | STYLES => match preset(chosen) {
            Some(p) => look::preset_prefs(p),
            None => return,
        },
        _ => Map::from_iter([(field.key, value)]),
    };
    let update = OnboardingUpdate {
        step: Some("look".into()),
        preferences: Some(preferences),
        ..Default::default()
    };
    send(state, update, false, |state, saved| {
        let mut look = state
            .store()
            .and_then(|s| s.me())
            .map(|me| me.account.preferences)
            .unwrap_or_default();
        look.extend(saved.preferences);
        state.apply_preferences(&look);
        draw_look(state, &look);
        shell::sync(state);
    });
}

fn next(state: &Rc<AppState>) {
    match ui(state, |g| g.get_step()) {
        Some(OnboardingStep::Workday) => {
            let update = OnboardingUpdate {
                step: Some("workday".into()),
                preferences: Some(state.onboarding.values.borrow().clone()),
                at: Some("look".into()),
                ..Default::default()
            };
            send(state, update, true, |state, _| {
                ui(state, |g| g.set_step(OnboardingStep::Look));
                shell::sync(state);
            });
        }
        Some(OnboardingStep::Look) => go(state, OnboardingStep::First, "first"),
        _ => {}
    }
}

fn back(state: &Rc<AppState>) {
    match ui(state, |g| g.get_step()) {
        Some(OnboardingStep::Look) => go(state, OnboardingStep::Workday, "workday"),
        Some(OnboardingStep::First) => go(state, OnboardingStep::Look, "look"),
        _ => {}
    }
}

/// Moves at once and records the step for other devices; a failure to
/// record it only loses that, so it is not shown.
fn go(state: &Rc<AppState>, step: OnboardingStep, at: &str) {
    ui(state, |g| {
        g.set_error("".into());
        g.set_step(step);
    });
    let Some(store) = state.store() else { return };
    let update = OnboardingUpdate {
        at: Some(at.into()),
        ..Default::default()
    };
    state.spawn(async move {
        let _ = store.update_onboarding(&update).await;
    });
}

/// Marks the workspace onboarded with `projects` and, if `starter`, the
/// starter content, then shows the main window.
fn finish(state: &Rc<AppState>, projects: Vec<String>, starter: bool) {
    let update = OnboardingUpdate {
        step: Some("first".into()),
        projects: Some(projects),
        starter: Some(starter),
        ..Default::default()
    };
    send(state, update, true, |state, _| {
        if let Some(account) = state.onboarding.shown.borrow().clone() {
            state.onboarding.finished.borrow_mut().push(account);
        }
        hide(state);
        shell::sync(state);
    });
}

/// Sends `update`; `waits` disables the buttons that wait for it. A
/// refusal shows the server's message and leaves the step as it is.
fn send(
    state: &Rc<AppState>,
    update: OnboardingUpdate,
    waits: bool,
    done: impl FnOnce(&Rc<AppState>, Saved) + 'static,
) {
    let Some(store) = state.store() else { return };
    let run = state.onboarding.run.get();
    ui(state, |g| {
        g.set_error("".into());
        if waits {
            g.set_busy(true);
        }
    });
    let state = state.clone();
    state.clone().spawn(async move {
        let answer = store.update_onboarding(&update).await;
        if state.onboarding.run.get() != run {
            return;
        }
        ui(&state, |g| {
            if waits {
                g.set_busy(false);
            }
        });
        match answer {
            Ok(saved) => done(&state, saved),
            Err(e) => {
                ui(&state, |g| g.set_error(e.message.into()));
            }
        }
    });
}
