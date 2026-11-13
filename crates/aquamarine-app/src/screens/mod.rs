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

use crate::route::Route;
use crate::{AppStore, AppWindow};

macro_rules! screens {
    ($($name:ident),* $(,)?) => {
        $(mod $name;)*
        const SCREENS: &[(&str, Open)] = &[$((stringify!($name), $name::open)),*];
    };
}

screens! {}

/// What a screen gets when its route opens.
#[expect(dead_code, reason = "no screen is registered yet")]
pub struct Context {
    pub window: slint::Weak<AppWindow>,
    pub store: Rc<AppStore>,
    pub navigate: Rc<dyn Fn(Route)>,
}

/// A screen while it is shown; dropped when the route changes.
pub trait Shown {
    /// The store's events since the last call, after a sync or a write.
    fn changed(&self, _events: &[Event]) {}
}

pub type Open = fn(&Context, &Route) -> Box<dyn Shown>;

pub fn open(cx: &Context, route: &Route) -> Option<Box<dyn Shown>> {
    SCREENS
        .iter()
        .find(|(name, _)| *name == route.screen())
        .map(|(_, open)| open(cx, route))
}
