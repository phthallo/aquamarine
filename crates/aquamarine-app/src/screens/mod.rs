//! The screen registry. To add a screen named `<name>` (the value of
//! `Route::screen` for its routes):
//!
//! - `ui/screens/<name>.slint` exports `component Screen`, plus any
//!   globals with names of their own that the Rust side sets. build.rs
//!   adds it to the shell.
//! - `src/screens/<name>.rs` has `pub fn open(cx: &Context, route: &Route)
//!   -> Box<dyn Shown>`.
//! - Its name goes in `screens!` below.
//!
//! A route whose screen is not registered shows "Not built yet".

use std::rc::Rc;

use aquamarine_core::store::Event;
use aquamarine_kit::shortcuts::Registry;

use crate::browser::Browser;
use crate::drops::Drops;
use crate::models::Models;
use crate::route::Route;
use crate::{AppStore, AppWindow};

macro_rules! screens {
    ($($name:ident),* $(,)?) => {
        $(mod $name;)*
        const SCREENS: &[(&str, Open)] = &[$((stringify!($name), $name::open)),*];
    };
}

screens! { calendar, ext, focus, page, projects, routines, search, settings, tag, tasks, today }

pub(crate) use settings::TABS as SETTINGS_TABS;

pub(crate) use focus::{
    is_running as focus_running, start as start_focus, start_now as focus_now, stop as stop_focus,
};
pub(crate) use search::blocks as markdown_blocks;

/// What a screen gets when its route opens.
#[derive(Clone)]
pub struct Context {
    pub window: slint::Weak<AppWindow>,
    pub store: Rc<AppStore>,
    /// The window's shortcuts; a screen adds its scope under the global one.
    pub registry: Registry,
    pub navigate: Rc<dyn Fn(Route)>,
    /// Add the screen's view models here; the shell keeps them current.
    pub models: Rc<Models<AppStore>>,
    /// Route drops on the screen's own DropZones here.
    pub drops: Rc<Drops>,
    /// Hands the store's events to the models and the screen at once.
    /// Call after `store.write`, so the change shows before the next sync.
    pub changed: Rc<dyn Fn()>,
    pub browser: Rc<dyn Browser>,
    pub picker: Rc<dyn crate::picker::Picker>,
    pub(crate) folder: Rc<crate::workspace_folder::WorkspaceFolder>,
}

/// A screen while it is shown; dropped when the route changes.
pub trait Shown {
    /// The store's events since the last call, after a sync or a write.
    fn changed(&self, _events: &[Event]) {}

    /// The text selected on the screen, for the AI bar's context.
    fn selection(&self) -> String {
        String::new()
    }
}

pub type Open = fn(&Context, &Route) -> Box<dyn Shown>;

pub fn open(cx: &Context, route: &Route) -> Option<Box<dyn Shown>> {
    SCREENS
        .iter()
        .find(|(name, _)| *name == route.screen())
        .map(|(_, open)| open(cx, route))
}
