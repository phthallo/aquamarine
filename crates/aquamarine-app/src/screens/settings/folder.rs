//! The Workspace tab's "Folder" row over `FolderState` in
//! ui/settings/folder.slint; the folder itself is
//! `crate::workspace_folder`.

use std::rc::Rc;

use slint::ComponentHandle;

use super::{note, spawn};
use crate::screens::Context;
use crate::{AppWindow, FolderState, ToastKind};

const NEW: &str = "Choose where to make the workspace folder";
const EXISTING: &str = "Choose the workspace folder";
const CHANGE: &str = "Move the workspace to another folder";

#[derive(Clone, Copy)]
enum Pick {
    New,
    Existing,
}

pub(super) fn show(window: &AppWindow, cx: &Context, shown: bool) {
    let g = window.global::<FolderState>();
    g.set_shown(shown);
    if !shown {
        return;
    }
    g.set_picking(false);
    cx.folder.show(&cx.store);
    let c = cx.clone();
    g.on_new_folder(move || pick(&c, NEW, Pick::New));
    let c = cx.clone();
    g.on_use_existing(move || pick(&c, EXISTING, Pick::Existing));
    let c = cx.clone();
    g.on_change(move || pick(&c, CHANGE, Pick::Existing));
    let c = cx.clone();
    g.on_retry(move || c.folder.clone().start(c.store.clone()));
    let c = cx.clone();
    g.on_stop(move || {
        if let Err(e) = c.folder.stop(&c.store) {
            toast(&c, &e);
        }
    });
    let c = cx.clone();
    g.on_open(move || {
        let path = c.store.account().and_then(|a| c.folder.path(&a));
        if let Some(path) = path
            && let Err(e) = c.browser.open(&format!("file://{}", path.display()))
        {
            toast(&c, &e);
        }
    });
}

fn toast(cx: &Context, message: &str) {
    if let Some(window) = cx.window.upgrade() {
        note(&window, message, ToastKind::Error);
    }
}

fn picking(cx: &Context, on: bool) {
    if let Some(window) = cx.window.upgrade() {
        window.global::<FolderState>().set_picking(on);
    }
}

fn pick(cx: &Context, title: &'static str, how: Pick) {
    let cx = cx.clone();
    picking(&cx, true);
    let asked = cx.picker.folder(title);
    spawn(async move {
        let picked = asked.await;
        picking(&cx, false);
        let Some(path) = picked else { return };
        let folder = Rc::clone(&cx.folder);
        let done = match how {
            Pick::New => folder.new_folder(&cx.store, &path),
            Pick::Existing => folder.choose(&cx.store, &path),
        };
        if let Err(e) = done {
            toast(&cx, &e);
        }
    });
}
