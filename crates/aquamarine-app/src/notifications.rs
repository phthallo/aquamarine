//! The notifications list behind the sidebar bell
//! (docs/behaviour/shell/notifications.md): unread first, a click marks
//! one read and follows its link, "Mark all read" marks the rest.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::api::notifications::Notification;
use aquamarine_core::store::{Clock, Collection, Event, Write};
use aquamarine_kit::{IconName, RowItem};
use slint::{ComponentHandle, ModelRc, VecModel};

use crate::route::Route;
use crate::shell;
use crate::task_editor::{self, TaskTarget};
use crate::{AppState, AppWindow, NotificationsState, SystemClock};

/// The notifications in the order the popover lists them.
#[derive(Default)]
pub(crate) struct Notifications {
    listed: RefCell<Vec<Notification>>,
}

/// Where a notification's link leads.
enum Target {
    Route(Route),
    Task(String),
}

pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let g = window.global::<NotificationsState>();
    let weak = Rc::downgrade(state);
    g.on_opened(move |index| {
        let Some(state) = weak.upgrade() else {
            return false;
        };
        let picked = usize::try_from(index)
            .ok()
            .and_then(|i| state.shell.notifications.listed.borrow().get(i).cloned());
        picked.is_some_and(|n| opened(&state, &n))
    });
    let weak = Rc::downgrade(state);
    g.on_read_all(move || {
        if let Some(state) = weak.upgrade() {
            write(&state, Write::ReadAllNotifications);
        }
    });
}

/// Opens the popover, from the palette.
pub(crate) fn open(state: &AppState) {
    if let Some(window) = state.window.upgrade() {
        let g = window.global::<NotificationsState>();
        g.set_pending(true);
        g.set_open_requests(g.get_open_requests().wrapping_add(1));
    }
}

pub(crate) fn concerns(event: &Event) -> bool {
    match event {
        Event::Changed { collection, .. }
        | Event::Removed { collection, .. }
        | Event::Adopted { collection, .. } => *collection == Collection::Notifications,
        Event::Reloaded => true,
        _ => false,
    }
}

/// Lists the store's notifications again.
pub(crate) fn refresh(state: &AppState) {
    let Some(store) = state.store() else { return };
    let mut all = store.notifications();
    all.sort_by(|a, b| {
        (a.read_at.is_some(), &b.created_at).cmp(&(b.read_at.is_some(), &a.created_at))
    });
    let now = SystemClock.now_ms();
    let rows: Vec<RowItem> = all.iter().map(|n| row(n, now)).collect();
    let unread = all.iter().filter(|n| n.read_at.is_none()).count();
    *state.shell.notifications.listed.borrow_mut() = all;
    if let Some(window) = state.window.upgrade() {
        let g = window.global::<NotificationsState>();
        g.set_items(ModelRc::new(VecModel::from(rows)));
        g.set_unread(i32::try_from(unread).unwrap_or(i32::MAX));
    }
}

fn row(n: &Notification, now_ms: i64) -> RowItem {
    let made = chrono::DateTime::parse_from_rfc3339(&n.created_at)
        .map(|t| shell::relative(now_ms - t.timestamp_millis()))
        .unwrap_or_default();
    RowItem {
        title: n.title.as_str().into(),
        subtitle: n.body.as_deref().unwrap_or("").into(),
        trailing: made.into(),
        icon: if n.read_at.is_none() {
            IconName::Dot
        } else {
            IconName::None
        },
        ..RowItem::default()
    }
}

/// Marks `n` read if it was unread, then follows its link; true when the
/// link opened something.
fn opened(state: &Rc<AppState>, n: &Notification) -> bool {
    if n.read_at.is_none() {
        write(
            state,
            Write::MarkNotification {
                id: n.id.clone(),
                read: true,
            },
        );
    }
    match n.path.as_deref().and_then(target) {
        Some(Target::Route(route)) => shell::navigate(state, route),
        Some(Target::Task(id)) => {
            let Some(cx) = shell::context(state) else {
                return false;
            };
            task_editor::open(&cx, TaskTarget::Existing(id));
        }
        None => return false,
    }
    true
}

fn write(state: &Rc<AppState>, write: Write) {
    let Some(cx) = shell::context(state) else {
        return;
    };
    cx.store.write(write);
    (cx.changed)();
    let store = cx.store.clone();
    let changed = cx.changed.clone();
    state.spawn(async move {
        store.flush().await;
        changed();
    });
}

/// The server's link is "/<account id>/<rest>"; only the screens the app
/// has are followed.
fn target(path: &str) -> Option<Target> {
    let rest = path.trim_start_matches('/');
    let rest = rest.split_once('/').map_or("", |(_, rest)| rest);
    let mut parts = rest.split('/');
    let head = parts.next().unwrap_or("");
    let id = parts.next().filter(|id| !id.is_empty());
    let more = parts.next().is_some();
    match (head, id) {
        ("routines", Some(id)) => Some(Target::Route(Route::Routines(Some(id.to_string())))),
        ("pages", Some(id)) if !more => Some(Target::Route(Route::Page(id.to_string()))),
        ("tasks", Some(id)) if !more => Some(Target::Task(id.to_string())),
        _ if head.starts_with("settings") => Some(Target::Route(Route::Settings(None))),
        ("today" | "tasks" | "inbox", None) => Some(Target::Route(Route::parse(head))),
        _ => None,
    }
}
