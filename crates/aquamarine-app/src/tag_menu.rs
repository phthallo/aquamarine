//! The tag menu (`TagMenuHost` in app.slint): "Open #name" and the tag's
//! colour. Open it from Slint with `TagMenuState.open(name, x, y)`. A tag
//! exists on the server only once something carries it, so the colour
//! shows only after the server's tag list names it.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::api::settings::{TagInput, TagUse};
use slint::ComponentHandle;

use crate::fields::colors::{index_of, name_at, swatches};
use crate::route::Route;
use crate::{AppState, AppWindow, TagMenuState, TagState};

pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let g = window.global::<TagMenuState>();
    g.set_swatches(swatches());
    let tag: Rc<RefCell<Option<TagUse>>> = Rc::default();

    let weak = Rc::downgrade(state);
    let shown = tag.clone();
    g.on_opened(move |name| {
        let Some(state) = weak.upgrade() else { return };
        let (Some(store), Some(window)) = (state.store(), state.window.upgrade()) else {
            return;
        };
        *shown.borrow_mut() = None;
        let g = window.global::<TagMenuState>();
        g.set_loading(true);
        g.set_found(false);
        g.set_color(-1);
        let weak = state.window.clone();
        let shown = shown.clone();
        state.spawn(async move {
            let found = store
                .tag_uses()
                .await
                .ok()
                .and_then(|all| all.into_iter().find(|t| t.name == name.as_str()));
            let Some(window) = weak.upgrade() else { return };
            let g = window.global::<TagMenuState>();
            // The menu was opened again on another tag meanwhile.
            if g.get_name() != name {
                return;
            }
            g.set_loading(false);
            g.set_found(found.is_some());
            g.set_color(found.as_ref().map_or(-1, |t| index_of(&t.color)));
            *shown.borrow_mut() = found;
        });
    });

    let weak = Rc::downgrade(state);
    g.on_open_tag(move |name| {
        let Some(state) = weak.upgrade() else { return };
        let route = Route::Tag(name.to_string());
        let target = state.clone();
        state.spawn(async move { crate::shell::navigate(&target, route) });
    });

    let weak = Rc::downgrade(state);
    g.on_recolored(move |index| {
        let Some(state) = weak.upgrade() else { return };
        let (Some(store), Some(color)) = (state.store(), name_at(index)) else {
            return;
        };
        let Some(id) = tag.borrow().as_ref().map(|t| t.id.clone()) else {
            return;
        };
        let window = state.window.clone();
        let shown = tag.clone();
        state.spawn(async move {
            let input = TagInput {
                name: None,
                color: Some(color.to_string()),
            };
            let saved = store.update_tag(&id, &input).await;
            let Some(window) = window.upgrade() else {
                return;
            };
            let g = window.global::<TagMenuState>();
            match saved {
                Ok(saved) => {
                    let tag_screen = window.global::<TagState>();
                    if tag_screen.get_name() == saved.name.as_str() {
                        tag_screen.set_color(index_of(&saved.color));
                    }
                    *shown.borrow_mut() = Some(saved);
                }
                Err(e) => {
                    eprintln!("aquamarine: could not colour the tag: {}", e.message);
                    let before = shown.borrow().as_ref().map_or(-1, |t| index_of(&t.color));
                    g.set_color(before);
                }
            }
        });
    });
}
