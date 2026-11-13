//! Tabs and routes: the route a saved tab opens, the tab a route is saved
//! as, and the name on each tab (docs/behaviour/shell/tabs.md).

use serde_json::{Map, json};

use super::layout::Tab;
use crate::AppStore;
use crate::route::Route;

fn filter<'a>(tab: &'a Tab, key: &str) -> Option<&'a str> {
    tab.filter.as_ref()?.get(key)?.as_str()
}

/// The route a tab shows. A task list filtered to the inbox is the inbox;
/// other filters this client has no screen for show the plain list.
pub fn route(tab: &Tab) -> Route {
    let route = Route::parse(&tab.route);
    match route {
        Route::Tasks { view, .. } if filter(tab, "status") == Some("inbox") => Route::Tasks {
            view: view.or(Some("list".into())),
            inbox: true,
        },
        route => route,
    }
}

/// How `route` is saved as a tab.
pub fn tab(route: &Route) -> Tab {
    match route {
        Route::Tasks { inbox: true, .. } => Tab {
            route: route.path(),
            filter: Some(Map::from_iter([("status".into(), json!("inbox"))])),
        },
        route => Tab::new(&route.path()),
    }
}

/// The name on a tab, from the route and the records it names.
pub fn name(store: &AppStore, tab: &Tab) -> String {
    if tab.route.starts_with("tasks") {
        if let Some(tag) = filter(tab, "tag") {
            return format!("#{tag}");
        }
        if filter(tab, "status") == Some("inbox") {
            return "Inbox".into();
        }
        if let Some(id) = filter(tab, "project_id") {
            return project(store, id);
        }
        if let Some(date) = filter(tab, "from").or_else(|| filter(tab, "date")) {
            return date.to_string();
        }
    }
    let route = route(tab);
    match &route {
        Route::Page(id) if id != "new" => store
            .page(id)
            .and_then(|p| p.title().filter(|t| !t.is_empty()).map(str::to_string))
            .unwrap_or_else(|| "Note".into()),
        Route::Routines(Some(id)) => store
            .routines()
            .into_iter()
            .find(|r| &r.id == id)
            .map_or_else(|| "Routine".into(), |r| r.name),
        Route::Project(id) => project(store, id),
        _ => route.title(),
    }
}

fn project(store: &AppStore, id: &str) -> String {
    store
        .projects()
        .into_iter()
        .find(|p| p.id == id)
        .map_or_else(|| "Project".into(), |p| p.name)
}
