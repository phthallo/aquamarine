//! The ext screen (ui/screens/ext.slint): an extension's view, which
//! `crate::extensions` asks for and draws.

use slint::ComponentHandle;

use super::{Context, Shown};
use crate::ExtScreenState;
use crate::extensions;
use crate::route::Route;

pub fn open(cx: &Context, route: &Route) -> Box<dyn Shown> {
    let rest = match route {
        Route::Extension(rest) => rest.as_str(),
        _ => "",
    };
    let app = extensions::app();
    if let Some(window) = cx.window.upgrade() {
        let g = window.global::<ExtScreenState>();
        g.on_sized(|size| {
            if let Some(state) = extensions::app() {
                extensions::view_sized(&state, size);
            }
        });
        if app.is_none() {
            g.set_view(-1);
            g.set_problem("Extensions are not available on the web.".into());
        }
    }
    let serial = app.map(|state| extensions::open_view(&state, rest));
    Box::new(Open(serial))
}

/// The opening's serial, when extensions run here.
struct Open(Option<u64>);

impl Shown for Open {}

impl Drop for Open {
    fn drop(&mut self) {
        if let (Some(serial), Some(state)) = (self.0, extensions::app()) {
            extensions::close_view(&state, serial);
        }
    }
}
