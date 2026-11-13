//! The Tags tab (docs/behaviour/settings/tags.md), in
//! ui/settings/tags.slint. Changes go straight to the server and are not
//! queued; the rows show what the server last answered, except a name field
//! whose rename was refused, which keeps what was typed.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::api::settings::{TagInput, TagUse};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use super::{note, spawn};
use crate::fields::colors::{index_of, name_at, swatches};
use crate::fields::{Ask, confirm};
use crate::{AppStore, AppWindow, TagRow, TagsState, ToastKind};

/// The longest name the field takes.
const NAME_LENGTH: usize = 40;

/// Clears the tab and reads the tag list.
pub(super) fn fill(window: &AppWindow, store: Rc<AppStore>) {
    let tags = Rc::new(Tags {
        window: window.as_weak(),
        store,
        list: RefCell::default(),
        rows: Rc::new(VecModel::default()),
        sent: RefCell::default(),
    });
    let g = window.global::<TagsState>();
    g.set_loading(true);
    g.set_problem(SharedString::new());
    g.set_swatches(swatches());
    g.set_rows(ModelRc::from(tags.rows.clone()));
    bind(&tags, &g);
    spawn(async move { tags.load().await });
}

struct Tags {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    list: RefCell<Vec<TagUse>>,
    rows: Rc<VecModel<TagRow>>,
    /// The tag id and name of the last rename sent and not accepted.
    sent: RefCell<Option<(String, String)>>,
}

impl Tags {
    async fn load(&self) {
        let read = self.store.tag_uses().await;
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<TagsState>();
        g.set_loading(false);
        match read {
            Ok(list) => {
                self.rows.set_vec(list.iter().map(row).collect::<Vec<_>>());
                *self.list.borrow_mut() = list;
            }
            Err(e) => g.set_problem(e.message.into()),
        }
    }

    fn tag(&self, index: i32) -> Option<(usize, TagUse)> {
        let index = usize::try_from(index).ok()?;
        Some((index, self.list.borrow().get(index)?.clone()))
    }

    fn fail(&self, message: &str) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, ToastKind::Error);
        }
    }

    /// Puts the server's answer for `id` in the list and its row.
    fn accepted(&self, id: &str, saved: TagUse) {
        let mut list = self.list.borrow_mut();
        if let Some(i) = list.iter().position(|t| t.id == id) {
            self.rows.set_row_data(i, row(&saved));
            list[i] = saved;
        }
    }

    /// Sends the name in row `index`'s field. Enter and then focus leaving
    /// commit the same text twice; the second is not sent.
    async fn rename(&self, index: i32) {
        let Some((i, tag)) = self.tag(index) else {
            return;
        };
        let Some(shown) = self.rows.row_data(i) else {
            return;
        };
        let name: String = shown.name.trim().chars().take(NAME_LENGTH).collect();
        let attempt = (tag.id.clone(), name.clone());
        if name.is_empty() || name == tag.name || self.sent.borrow().as_ref() == Some(&attempt) {
            return;
        }
        *self.sent.borrow_mut() = Some(attempt);
        let input = TagInput {
            name: Some(name),
            color: None,
        };
        match self.store.update_tag(&tag.id, &input).await {
            Ok(saved) => {
                *self.sent.borrow_mut() = None;
                self.accepted(&tag.id, saved);
            }
            Err(e) => self.fail(&e.message),
        }
    }

    async fn recolor(&self, index: i32) {
        let Some((i, tag)) = self.tag(index) else {
            return;
        };
        let Some(shown) = self.rows.row_data(i) else {
            return;
        };
        let Some(color) = name_at(shown.color) else {
            return;
        };
        let input = TagInput {
            name: None,
            color: Some(color.to_string()),
        };
        match self.store.update_tag(&tag.id, &input).await {
            Ok(saved) => self.accepted(&tag.id, saved),
            Err(e) => {
                if let Some(mut shown) = self.rows.row_data(i) {
                    shown.color = index_of(&tag.color);
                    self.rows.set_row_data(i, shown);
                }
                self.fail(&e.message);
            }
        }
    }

    async fn delete(&self, index: i32) {
        let Some((_, tag)) = self.tag(index) else {
            return;
        };
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let items = if tag.uses == 1 { "item" } else { "items" };
        let ask = Ask {
            title: format!("Delete #{} from {} {items}?", tag.name, tag.uses),
            body: String::new(),
            action: "Delete".into(),
            danger: true,
        };
        if !confirm(&window, ask).await {
            return;
        }
        match self.store.delete_tag(&tag.id).await {
            Ok(()) => {
                let mut list = self.list.borrow_mut();
                if let Some(i) = list.iter().position(|t| t.id == tag.id) {
                    list.remove(i);
                    self.rows.remove(i);
                }
            }
            Err(e) => self.fail(&e.message),
        }
    }
}

fn row(tag: &TagUse) -> TagRow {
    let uses = if tag.uses == 1 { "use" } else { "uses" };
    TagRow {
        saved: tag.name.as_str().into(),
        name: tag.name.as_str().into(),
        uses: format!("{} {uses}", tag.uses).into(),
        color: index_of(&tag.color),
    }
}

fn bind(tags: &Rc<Tags>, g: &TagsState) {
    let t = tags.clone();
    g.on_renamed(move |i| {
        let t = t.clone();
        spawn(async move { t.rename(i).await });
    });
    let t = tags.clone();
    g.on_recolored(move |i| {
        let t = t.clone();
        spawn(async move { t.recolor(i).await });
    });
    let t = tags.clone();
    g.on_delete(move |i| {
        let t = t.clone();
        spawn(async move { t.delete(i).await });
    });
}
