//! The workspace around the main view (docs/behaviour/shell/tabs.md,
//! panes-and-widgets.md, narrow-window.md): tabs, the widget tray, and
//! panes of widgets split around the main view. The arrangement is the
//! `layout` preference, saved 400 ms after the last change.

mod layout;
mod tabs;
mod widgets;

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::store::{Event, TaskAction, Write};
use aquamarine_kit::shortcuts::{BindingHandle, ScopeId};
use aquamarine_kit::{DragItem, IconName, OptionItem, TabItem};
use serde_json::{Map, Value};
use slint::{ComponentHandle, Model, ModelRc, Timer, VecModel};

use self::layout::{Layout, MIN_SHARE, Part, Side, Target, Widget};
use self::widgets::{Needs, TRAY};
use crate::drops::OnDrop;
use crate::extensions;
use crate::route::Route;
use crate::shell::{context, navigate};
use crate::task_editor::{self, TaskTarget};
use crate::{
    AppState, AppWindow, DividerView, PaneView, TileSize, TrayTile, WidgetTask, WorkspaceState,
};

const SAVE_AFTER: Duration = Duration::from_millis(400);
const PREFERENCE: &str = "layout";

/// What a pane's rows, tasks and button lead to.
#[derive(Default)]
struct Leads {
    rows: Vec<Option<Route>>,
    rows_2: Vec<Option<Route>>,
    tasks: Vec<String>,
    action: Option<Route>,
}

/// A tray widget waiting for its record from the picker.
struct Pending {
    widget: Widget,
    needs: Needs,
    target: Option<Target>,
    ids: Vec<String>,
}

#[derive(Default)]
pub(crate) struct Workspace {
    layout: RefCell<Layout>,
    /// Edits not yet saved; a layout from the server does not replace them.
    dirty: Cell<bool>,
    /// A divider drag holds the layout until it is released.
    resizing: Cell<bool>,
    /// The saved layout as last read or written.
    synced: RefCell<Option<Value>>,
    /// The saved active tab has been opened.
    restored: Cell<bool>,
    route: RefCell<Option<Route>>,
    /// The pane shown in a narrow window; not saved.
    shown: Cell<u64>,
    /// Each narrow label's pane and widget.
    labels: RefCell<Vec<(u64, Option<usize>)>>,
    leads: RefCell<HashMap<u64, Leads>>,
    months: RefCell<HashMap<u64, i32>>,
    /// Each pane's size class, as its tile measured it.
    sizes: RefCell<HashMap<u64, TileSize>>,
    loading: RefCell<HashSet<String>>,
    pending: RefCell<Option<Pending>>,
    timer: Timer,
    panes: Rc<VecModel<PaneView>>,
    dividers: Rc<VecModel<DividerView>>,
    tabs: Rc<VecModel<TabItem>>,
    narrow_labels: Rc<VecModel<TabItem>>,
    tray: Rc<VecModel<TrayTile>>,
    handles: RefCell<Vec<BindingHandle>>,
    on_drop: RefCell<Option<Rc<OnDrop>>>,
}

pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let ws = &state.shell.workspace;
    let g = window.global::<WorkspaceState>();
    g.set_tray(ModelRc::from(ws.tray.clone()));
    set_tray(state);
    g.set_min_share(MIN_SHARE as f32);
    g.set_panes(ModelRc::from(ws.panes.clone()));
    g.set_dividers(ModelRc::from(ws.dividers.clone()));
    g.set_tabs(ModelRc::from(ws.tabs.clone()));
    g.set_labels(ModelRc::from(ws.narrow_labels.clone()));

    let on = |f: fn(&Rc<AppState>)| {
        let weak = Rc::downgrade(state);
        move || {
            if let Some(state) = weak.upgrade() {
                f(&state);
            }
        }
    };
    macro_rules! with {
        ($state:ident, $($arg:ident),* => $body:expr) => {{
            let weak = Rc::downgrade(state);
            move |$($arg),*| {
                if let Some($state) = weak.upgrade() {
                    $body
                }
            }
        }};
    }
    g.on_tab_chosen(with!(s, i => choose_tab(&s, i as usize)));
    g.on_tab_closed(with!(s, i => close_tab(&s, i as usize)));
    g.on_tab_moved(with!(s, from, to => edit(&s, |l| l.move_tab(from as usize, to as usize))));
    g.on_new_tab(on(new_tab));
    g.on_tile_clicked(with!(s, kind => add_from_tray(&s, &kind, None)));
    g.on_widget_chosen(with!(s, pane, i => edit(&s, |l| { l.select(pane as u64, i as usize); })));
    g.on_widget_removed(with!(s, pane, i => remove(&s, pane as u64, i as usize)));
    g.on_widget_moved(with!(s, pane, from, to => {
        let to = if to > from { to + 1 } else { to };
        edit(&s, |l| {
            l.move_widget(pane as u64, from as usize, Target::Stack { leaf: pane as u64, at: Some(to as usize) });
        })
    }));
    g.on_widget_docked(with!(s, pane, side => dock(&s, pane as u64, &side)));
    g.on_resized(with!(s, i, share => resized(&s, i as usize, share as f64)));
    g.on_resize_ended(on(resize_ended));
    g.on_label_chosen(with!(s, i => label_chosen(&s, i as usize)));
    g.on_picked(with!(s, i => picked(&s, i as usize)));
    g.on_pick_closed(with!(s, => { s.shell.workspace.pending.borrow_mut().take(); }));
    g.on_row(
        with!(s, pane, i => lead(&s, pane as u64, |l| l.rows.get(i as usize).cloned().flatten())),
    );
    g.on_row_2(
        with!(s, pane, i => lead(&s, pane as u64, |l| l.rows_2.get(i as usize).cloned().flatten())),
    );
    g.on_action(with!(s, pane => lead(&s, pane as u64, |l| l.action.clone())));
    g.on_task_toggled(with!(s, pane, i, done => toggle_task(&s, pane as u64, i as usize, done)));
    g.on_task_opened(with!(s, pane, i => open_task(&s, pane as u64, i as usize)));
    g.on_day(with!(s, _pane, _day => navigate(&s, Route::Calendar)));
    g.on_month(with!(s, pane, delta => {
        *s.shell.workspace.months.borrow_mut().entry(pane as u64).or_default() += delta;
        render(&s);
    }));
    g.on_tile_sized(with!(s, pane, size => {
        let ws = &s.shell.workspace;
        if ws.sizes.borrow_mut().insert(pane as u64, size) != Some(size) {
            render(&s);
        }
    }));

    let weak = Rc::downgrade(state);
    let on_drop: Rc<OnDrop> = Rc::new(move |item: &DragItem, target: &str, index: i32| {
        if let Some(state) = weak.upgrade() {
            dropped(&state, item, target, index);
        }
    });
    *ws.on_drop.borrow_mut() = Some(on_drop);

    bind_shortcuts(state, window);
}

fn bind_shortcuts(state: &Rc<AppState>, window: &AppWindow) {
    let registry = &state.shell.registry;
    let bind = |action: &str, f: fn(&Rc<AppState>)| {
        let weak = Rc::downgrade(state);
        registry
            .bind_default(
                ScopeId::GLOBAL,
                action,
                Box::new(move || {
                    if let Some(state) = weak.upgrade() {
                        f(&state);
                    }
                }),
            )
            .unwrap_or_else(|e| panic!("workspace shortcut {action}: {e:?}"))
    };
    *state.shell.workspace.handles.borrow_mut() = vec![
        bind("tab.new", new_tab),
        bind("tab.close", |s| {
            let active = s.shell.workspace.layout.borrow().active;
            close_tab(s, active);
        }),
        bind("tab.next", |s| step_tab(s, 1)),
        bind("tab.previous", |s| step_tab(s, -1)),
    ];
    let label = registry.label("tab.new").unwrap_or_default();
    window
        .global::<WorkspaceState>()
        .set_new_tab_shortcut(label.into());
}

fn saved(state: &AppState) -> Option<Value> {
    let me = state.store()?.me()?;
    Some(
        me.account
            .preferences
            .get(PREFERENCE)
            .cloned()
            .unwrap_or(Value::Null),
    )
}

/// Reads the saved layout for a workspace that just opened, and returns
/// the route of its active tab.
pub(crate) fn opened(state: &Rc<AppState>) -> Route {
    let ws = &state.shell.workspace;
    reset(state);
    let saved = saved(state);
    ws.restored.set(saved.is_some());
    *ws.layout.borrow_mut() = Layout::read(saved.as_ref());
    *ws.synced.borrow_mut() = saved;
    ws.shown.set(ws.layout.borrow().main_id());
    if let (Some(cx), Some(on_drop)) = (context(state), ws.on_drop.borrow().as_ref()) {
        cx.drops.route("ws/", on_drop);
    }
    let layout = ws.layout.borrow();
    tabs::route(&layout.tabs[layout.active])
}

/// Forgets the open workspace's layout, without saving.
pub(crate) fn reset(state: &AppState) {
    let ws = &state.shell.workspace;
    ws.timer.stop();
    ws.dirty.set(false);
    ws.resizing.set(false);
    ws.restored.set(false);
    ws.synced.borrow_mut().take();
    ws.route.borrow_mut().take();
    ws.pending.borrow_mut().take();
    ws.months.borrow_mut().clear();
    ws.sizes.borrow_mut().clear();
    ws.loading.borrow_mut().clear();
    *ws.layout.borrow_mut() = Layout::default();
}

/// The main view moved to `route`: the active tab follows it.
pub(crate) fn navigated(state: &Rc<AppState>, route: &Route) {
    let ws = &state.shell.workspace;
    *ws.route.borrow_mut() = Some(route.clone());
    let changed = {
        let mut layout = ws.layout.borrow_mut();
        let active = layout.active;
        let tab = &mut layout.tabs[active];
        if tabs::route(tab) == *route {
            false
        } else {
            *tab = tabs::tab(route);
            true
        }
    };
    if changed {
        save_later(state);
    }
    render(state);
}

/// The app's widgets and those of the running extensions.
fn set_tray(state: &AppState) {
    let mut tiles: Vec<TrayTile> = TRAY
        .iter()
        .map(|(kind, label, _)| TrayTile {
            kind: (*kind).into(),
            label: (*label).into(),
        })
        .collect();
    tiles.extend(
        extensions::tray(state)
            .into_iter()
            .map(|(kind, label)| TrayTile {
                kind: kind.into(),
                label: label.into(),
            }),
    );
    update(&state.shell.workspace.tray, tiles);
}

/// An extension started, stopped, or drew a widget again.
#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
pub(crate) fn extensions_changed(state: &Rc<AppState>) {
    crate::shell::set_views(state);
    set_tray(state);
    render(state);
}

/// The store's events: a layout from another device, and the records the
/// tabs and widgets show.
pub(crate) fn changed(state: &Rc<AppState>, events: &[Event]) {
    if events.is_empty() {
        return;
    }
    // A redraw replaces what was typed into a view's form, so a sync status
    // alone does not cause one.
    if events.iter().any(|e| !matches!(e, Event::Status(_))) {
        extensions::redraw(state);
    }
    if events
        .iter()
        .any(|e| matches!(e, Event::ProfileChanged | Event::Reloaded))
    {
        synced(state);
    }
    render(state);
}

fn synced(state: &Rc<AppState>) {
    let ws = &state.shell.workspace;
    if ws.dirty.get() || ws.resizing.get() {
        return;
    }
    let Some(saved) = saved(state) else { return };
    if ws.synced.borrow().as_ref() == Some(&saved) && ws.restored.get() {
        return;
    }
    let replaced = ws.synced.borrow().as_ref() != Some(&saved);
    if replaced {
        *ws.layout.borrow_mut() = Layout::read(Some(&saved));
        *ws.synced.borrow_mut() = Some(saved);
        if ws.layout.borrow().node(ws.shown.get()).is_none() {
            ws.shown.set(ws.layout.borrow().main_id());
        }
    }
    ws.restored.set(true);
    let route = {
        let layout = ws.layout.borrow();
        tabs::route(&layout.tabs[layout.active])
    };
    if ws.route.borrow().as_ref() != Some(&route) {
        navigate(state, route);
    }
}

/// Saves the layout once no change has come for 400 ms.
fn save_later(state: &Rc<AppState>) {
    let ws = &state.shell.workspace;
    // Before the first sync the layout is a placeholder: the saved one
    // replaces it rather than being overwritten by it.
    if saved(state).is_none() {
        return;
    }
    ws.dirty.set(true);
    ws.restored.set(true);
    let weak = Rc::downgrade(state);
    ws.timer
        .start(slint::TimerMode::SingleShot, SAVE_AFTER, move || {
            if let Some(state) = weak.upgrade() {
                save(&state);
            }
        });
}

fn save(state: &Rc<AppState>) {
    let ws = &state.shell.workspace;
    // The divider's release saves again.
    if ws.resizing.get() || !ws.dirty.get() {
        return;
    }
    let Some(store) = state.store() else { return };
    let value = ws.layout.borrow().to_value();
    ws.dirty.set(false);
    *ws.synced.borrow_mut() = Some(value.clone());
    store.write(Write::Preferences {
        preferences: Map::from_iter([(PREFERENCE.to_string(), value)]),
    });
    after_write(state);
}

fn after_write(state: &Rc<AppState>) {
    let Some(store) = state.store() else { return };
    if let Some(cx) = context(state) {
        (cx.changed)();
        let changed = cx.changed.clone();
        state.spawn(async move {
            store.flush().await;
            changed();
        });
    }
}

/// Changes the layout, shows it and saves it later.
fn edit(state: &Rc<AppState>, f: impl FnOnce(&mut Layout)) {
    f(&mut state.shell.workspace.layout.borrow_mut());
    save_later(state);
    render(state);
}

fn show_active(state: &Rc<AppState>) {
    let route = {
        let layout = state.shell.workspace.layout.borrow();
        tabs::route(&layout.tabs[layout.active])
    };
    if state.shell.workspace.route.borrow().as_ref() != Some(&route) {
        navigate(state, route);
    } else {
        render(state);
    }
}

fn choose_tab(state: &Rc<AppState>, index: usize) {
    {
        let mut layout = state.shell.workspace.layout.borrow_mut();
        if index >= layout.tabs.len() || index == layout.active {
            return;
        }
        layout.active = index;
    }
    save_later(state);
    show_active(state);
}

fn step_tab(state: &Rc<AppState>, by: isize) {
    let next = {
        let layout = state.shell.workspace.layout.borrow();
        let count = layout.tabs.len() as isize;
        (layout.active as isize + by).rem_euclid(count) as usize
    };
    choose_tab(state, next);
}

fn close_tab(state: &Rc<AppState>, index: usize) {
    state.shell.workspace.layout.borrow_mut().close_tab(index);
    save_later(state);
    show_active(state);
}

fn new_tab(state: &Rc<AppState>) {
    let start = state
        .store()
        .and_then(|s| s.me())
        .and_then(|me| {
            me.account
                .preferences
                .get("start_page")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "today".into());
    let route = Route::parse(&start);
    state
        .shell
        .workspace
        .layout
        .borrow_mut()
        .open_tab(tabs::tab(&route));
    save_later(state);
    show_active(state);
}

/// A tray tile: on the right of the window, or at `target` when dropped.
/// A widget that needs a record asks for it first.
fn add_from_tray(state: &Rc<AppState>, kind: &str, target: Option<Target>) {
    let Some(store) = state.store() else { return };
    let widget = widgets::widget(kind, &[]);
    let Some(needs) = widgets::needs(kind) else {
        return place(state, widget, target);
    };
    let picks = widgets::picks(&store, needs);
    let Some(window) = state.window.upgrade() else {
        return;
    };
    let g = window.global::<WorkspaceState>();
    g.set_pick_label(
        match needs {
            Needs::Page => "Pick a note",
            Needs::Task => "Pick a task",
            Needs::Routine => "Pick a routine",
        }
        .into(),
    );
    g.set_picks(ModelRc::new(VecModel::from(
        picks
            .iter()
            .map(|(_, label, detail)| OptionItem {
                label: label.as_str().into(),
                detail: detail.as_str().into(),
                icon: match needs {
                    Needs::Page => IconName::File,
                    Needs::Task => IconName::Check,
                    Needs::Routine => IconName::Clock,
                },
                disabled: false,
            })
            .collect::<Vec<_>>(),
    )));
    *state.shell.workspace.pending.borrow_mut() = Some(Pending {
        widget,
        needs,
        target,
        ids: picks.into_iter().map(|(id, ..)| id).collect(),
    });
    g.set_picker_requests(g.get_picker_requests() + 1);
}

fn picked(state: &Rc<AppState>, index: usize) {
    let Some(mut pending) = state.shell.workspace.pending.borrow_mut().take() else {
        return;
    };
    let Some(id) = pending.ids.get(index) else {
        return;
    };
    pending.widget.insert(
        widgets::record_field(pending.needs).into(),
        Value::String(id.clone()),
    );
    place(state, pending.widget, pending.target);
}

/// Adds `widget` at `target`, or as a pane on the right of the window.
fn place(state: &Rc<AppState>, widget: Widget, target: Option<Target>) {
    edit(state, |layout| match target {
        Some(Target::Stack { leaf, at }) => {
            layout.stack(leaf, widget, at);
        }
        Some(Target::Split { node, side }) => {
            layout.dock(widget, node, side);
        }
        None => {
            let root = layout.root.id;
            layout.dock(widget, root, Side::Right);
        }
    });
}

fn remove(state: &Rc<AppState>, pane: u64, index: usize) {
    edit(state, |layout| {
        layout.remove(pane, index);
    });
}

fn dock(state: &Rc<AppState>, pane: u64, side: &str) {
    let Some(side) = Side::parse(side) else {
        return;
    };
    edit(state, |layout| {
        let Some((_, active)) = layout.widgets(pane) else {
            return;
        };
        let root = layout.root.id;
        layout.move_widget(pane, active, Target::Split { node: root, side });
    });
}

fn resized(state: &Rc<AppState>, divider: usize, share: f64) {
    let ws = &state.shell.workspace;
    let Some(d) = ws.layout.borrow().areas().1.get(divider).copied() else {
        return;
    };
    ws.resizing.set(true);
    if ws.layout.borrow_mut().resize(d.split, d.a, share) {
        ws.dirty.set(true);
        render(state);
    }
}

fn resize_ended(state: &Rc<AppState>) {
    let ws = &state.shell.workspace;
    if !ws.resizing.replace(false) {
        return;
    }
    if ws.dirty.get() {
        save_later(state);
    }
}

fn label_chosen(state: &Rc<AppState>, index: usize) {
    let ws = &state.shell.workspace;
    let Some((pane, widget)) = ws.labels.borrow().get(index).copied() else {
        return;
    };
    ws.shown.set(pane);
    match widget {
        Some(i) => edit(state, |layout| {
            layout.select(pane, i);
        }),
        None => render(state),
    }
}

fn lead(state: &Rc<AppState>, pane: u64, f: impl FnOnce(&Leads) -> Option<Route>) {
    let route = state.shell.workspace.leads.borrow().get(&pane).and_then(f);
    let Some(route) = route else { return };
    // A screen widget's button opens it as a tab of its own.
    let screen = state
        .shell
        .workspace
        .layout
        .borrow()
        .widgets(pane)
        .is_some_and(|(w, active)| layout::kind(&w[active]) == widgets::SCREEN);
    if screen {
        state
            .shell
            .workspace
            .layout
            .borrow_mut()
            .open_tab(tabs::tab(&route));
        save_later(state);
        show_active(state);
    } else {
        navigate(state, route);
    }
}

fn task_id(state: &AppState, pane: u64, index: usize) -> Option<String> {
    state
        .shell
        .workspace
        .leads
        .borrow()
        .get(&pane)?
        .tasks
        .get(index)
        .cloned()
}

fn toggle_task(state: &Rc<AppState>, pane: u64, index: usize, done: bool) {
    let (Some(id), Some(store)) = (task_id(state, pane, index), state.store()) else {
        return;
    };
    store.write(Write::Task {
        id,
        action: if done {
            TaskAction::Complete
        } else {
            TaskAction::Reopen
        },
    });
    after_write(state);
}

fn open_task(state: &Rc<AppState>, pane: u64, index: usize) {
    if let (Some(id), Some(cx)) = (task_id(state, pane, index), context(state)) {
        task_editor::open(&cx, TaskTarget::Existing(id));
    }
}

/// Drops on `ws/<pane>/<zone>`: a pane's edge splits there, its middle or
/// tab row stacks the widget in it.
fn dropped(state: &Rc<AppState>, item: &DragItem, target: &str, index: i32) {
    let mut parts = target.trim_start_matches("ws/").split('/');
    let (Some(Ok(node)), Some(zone)) = (parts.next().map(str::parse::<u64>), parts.next()) else {
        return;
    };
    let target = match zone {
        "stack" => Target::Stack {
            leaf: node,
            at: None,
        },
        "row" => Target::Stack {
            leaf: node,
            at: usize::try_from(index).ok(),
        },
        side => match Side::parse(side) {
            Some(side) => Target::Split { node, side },
            None => return,
        },
    };
    if state.shell.workspace.layout.borrow().node(node).is_none() {
        return;
    }
    match item.kind.as_str() {
        "widget" => {
            let Ok(from) = item.id.parse::<u64>() else {
                return;
            };
            edit(state, |layout| {
                // A sync during the drag may have replaced the pane.
                let Some((_, active)) = layout.widgets(from) else {
                    return;
                };
                layout.move_widget(from, active, target);
            });
        }
        "tray" => add_from_tray(state, &item.id, Some(target)),
        "page" => place(
            state,
            widgets::widget("note", &[("page_id", &item.id)]),
            Some(target),
        ),
        "task" => place(
            state,
            widgets::widget("task", &[("task_id", &item.id)]),
            Some(target),
        ),
        _ => {}
    }
}

fn load(state: &Rc<AppState>, id: String) {
    let ws = &state.shell.workspace;
    if !ws.loading.borrow_mut().insert(id.clone()) {
        return;
    }
    let Some(store) = state.store() else { return };
    let weak = Rc::downgrade(state);
    state.spawn(async move {
        let found = store.load_page(&id).await.is_ok();
        if let Some(state) = weak.upgrade() {
            if found {
                state.shell.workspace.loading.borrow_mut().remove(&id);
            }
            render(&state);
        }
    });
}

/// Replaces the rows of `model` that differ, so the views made for rows
/// that stay (a divider being dragged) are kept.
fn update<T: Clone + PartialEq + 'static>(model: &VecModel<T>, rows: Vec<T>) {
    if model.row_count() != rows.len() {
        model.set_vec(rows);
        return;
    }
    for (i, row) in rows.into_iter().enumerate() {
        if model.row_data(i).as_ref() != Some(&row) {
            model.set_row_data(i, row);
        }
    }
}

fn model<T: Clone + 'static>(rows: Vec<T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(rows))
}

/// Shows the layout: the tabs, every pane with its widget's body, the
/// dividers, and the narrow window's labels.
fn render(state: &Rc<AppState>) {
    let (Some(store), Some(window)) = (state.store(), state.window.upgrade()) else {
        return;
    };
    let ws = &state.shell.workspace;
    let g = window.global::<WorkspaceState>();
    let open = match ws.route.borrow().as_ref() {
        Some(Route::Page(id)) if id != "new" => Some(id.clone()),
        _ => None,
    };
    let layout = ws.layout.borrow();
    let views = extensions::views(state);
    let view_name = |route: &str| {
        let view: Vec<&str> = route.splitn(4, '/').take(3).collect();
        let view = view.join("/");
        views.iter().find(|v| v.0 == view).map(|v| v.1.clone())
    };
    let names: Vec<String> = layout
        .tabs
        .iter()
        .map(|t| view_name(&t.route).unwrap_or_else(|| tabs::name(&store, t)))
        .collect();
    update(
        &ws.tabs,
        names
            .iter()
            .enumerate()
            .map(|(i, name)| TabItem {
                id: i.to_string().into(),
                label: name.as_str().into(),
                closable: true,
                ..TabItem::default()
            })
            .collect(),
    );
    g.set_active(layout.active as i32);

    let (areas, dividers) = layout.areas();
    let main = layout.main_id();
    let mut panes = Vec::new();
    let mut leads = HashMap::new();
    let mut labels = vec![(main, None)];
    let mut label_items = vec![TabItem {
        id: "main".into(),
        label: names[layout.active].as_str().into(),
        ..TabItem::default()
    }];
    let mut to_load = Vec::new();
    let mut ext_panes = Vec::new();
    for area in &areas {
        let [x, y, w, h] = area.rect.map(|v| v as f32);
        if area.id == main {
            g.set_main_id(main as i32);
            g.set_main_x(x);
            g.set_main_y(y);
            g.set_main_w(w);
            g.set_main_h(h);
            continue;
        }
        let Some(node) = layout.node(area.id) else {
            continue;
        };
        let Part::Leaf {
            widgets: list,
            active,
        } = &node.part
        else {
            continue;
        };
        let names: Vec<String> = list
            .iter()
            .map(|w| {
                extensions::widget_name(state, layout::kind(w))
                    .unwrap_or_else(|| widgets::name(&store, w))
            })
            .collect();
        for (i, name) in names.iter().enumerate() {
            labels.push((area.id, Some(i)));
            label_items.push(TabItem {
                id: format!("{}:{i}", area.id).into(),
                label: name.as_str().into(),
                ..TabItem::default()
            });
        }
        let widget = &list[*active];
        let months = ws.months.borrow().get(&area.id).copied().unwrap_or(0);
        let kind = layout::kind(widget);
        let mut ext_view = -1;
        let body = if kind.starts_with(extensions::PREFIX) {
            ext_panes.push(area.id);
            // A pane not yet measured reports full, as its tile does.
            let size = ws.sizes.borrow().get(&area.id).copied();
            let size = size.unwrap_or(TileSize::Full);
            match extensions::widget_view(state, area.id, kind, open.as_deref(), size) {
                Ok(Some(view)) => {
                    ext_view = view;
                    widgets::Body::default()
                }
                Ok(None) => widgets::message("Loading"),
                Err(text) => widgets::message(text),
            }
        } else {
            widgets::body(&store, widget, open.as_deref(), months)
        };
        if let Some(id) = &body.load
            && !ws.loading.borrow().contains(id)
        {
            to_load.push(id.clone());
        }
        let tasks: Vec<WidgetTask> = body
            .tasks
            .iter()
            .map(|t| {
                let (meta, project, overdue) = widgets::task_line(&store, t);
                WidgetTask {
                    id: t.id.as_str().into(),
                    title: t.title.as_str().into(),
                    meta: meta.into(),
                    project: project.into(),
                    done: t.status == "done",
                    overdue,
                }
            })
            .collect();
        let month = body.month.as_ref();
        panes.push(PaneView {
            id: area.id as i32,
            x,
            y,
            w,
            h,
            widgets: model(
                names
                    .iter()
                    .enumerate()
                    .map(|(i, name)| TabItem {
                        id: i.to_string().into(),
                        label: name.as_str().into(),
                        closable: true,
                        ..TabItem::default()
                    })
                    .collect(),
            ),
            active: *active as i32,
            name: names[*active].as_str().into(),
            message: body.message.into(),
            text: body.text.into(),
            heading: body.heading.into(),
            rows: model(body.rows),
            heading_2: body.heading_2.into(),
            rows_2: model(body.rows_2),
            empty: body.empty.into(),
            tasks: model(tasks),
            calendar: month.is_some(),
            month_label: month.map(|m| m.label()).unwrap_or_default().into(),
            year: month.map_or(0, |m| m.year),
            month: month.map_or(1, |m| i32::from(m.month)),
            today: month.map_or(0, |m| i32::from(m.today)),
            busy: model(month.map(|m| m.busy.clone()).unwrap_or_default()),
            action: body
                .action
                .as_ref()
                .map(|a| a.0.clone())
                .unwrap_or_default()
                .into(),
            ext_view,
        });
        leads.insert(
            area.id,
            Leads {
                rows: body.opens,
                rows_2: body.opens_2,
                tasks: body.tasks.into_iter().map(|t| t.id).collect(),
                action: body.action.map(|a| a.1),
            },
        );
    }
    update(&ws.panes, panes);
    update(
        &ws.dividers,
        dividers
            .iter()
            .map(|d| DividerView {
                row: d.row,
                x: d.at[0] as f32,
                y: d.at[1] as f32,
                length: d.at[2] as f32,
                span: d.span as f32,
                share: d.share as f32,
                both: d.both as f32,
            })
            .collect(),
    );

    // The shown pane went with its last widget: back to the main view.
    if layout.node(ws.shown.get()).is_none() {
        ws.shown.set(main);
    }
    let shown = ws.shown.get();
    g.set_shown(shown as i32);
    let current = labels
        .iter()
        .position(|(pane, widget)| {
            *pane == shown
                && widget.is_none_or(|i| layout.widgets(*pane).is_some_and(|(_, a)| a == i))
        })
        .unwrap_or(0);
    // The main view alone needs no labels.
    if label_items.len() == 1 {
        label_items.clear();
    }
    update(&ws.narrow_labels, label_items);
    g.set_label(current as i32);
    *ws.labels.borrow_mut() = labels;
    *ws.leads.borrow_mut() = leads;
    drop(layout);
    extensions::keep(state, &ext_panes);
    ws.sizes
        .borrow_mut()
        .retain(|pane, _| areas.iter().any(|a| a.id == *pane));
    for id in to_load {
        load(state, id);
    }
}
