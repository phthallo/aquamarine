//! `KitDrag.dropped` has one handler per window. The shell owns it and
//! hands each drop to whoever routed its target name: the page tree takes
//! every target, and a screen takes the names it gives its own DropZones,
//! such as `tasks:` for the task views.

use std::cell::RefCell;
use std::rc::{Rc, Weak};

use aquamarine_kit::{DragItem, KitDrag};
use slint::ComponentHandle;

use crate::AppWindow;

pub(crate) type OnDrop = dyn Fn(&DragItem, &str, i32);

#[derive(Default)]
pub(crate) struct Drops {
    routes: RefCell<Vec<(String, Weak<OnDrop>)>>,
}

impl Drops {
    pub(crate) fn connect(self: &Rc<Self>, window: &AppWindow) {
        let weak = Rc::downgrade(self);
        window
            .global::<KitDrag>()
            .on_dropped(move |item, target, index| {
                if let Some(drops) = weak.upgrade() {
                    drops.dropped(&item, &target, index);
                }
            });
    }

    /// Drops on targets whose name starts with `prefix` go to `handler`
    /// while the caller holds it. The longest matching prefix wins.
    pub(crate) fn route(&self, prefix: &str, handler: &Rc<OnDrop>) {
        let mut routes = self.routes.borrow_mut();
        routes.retain(|(p, h)| p != prefix && h.strong_count() > 0);
        routes.push((prefix.to_string(), Rc::downgrade(handler)));
    }

    fn dropped(&self, item: &DragItem, target: &str, index: i32) {
        let handler = self
            .routes
            .borrow()
            .iter()
            .filter(|(prefix, _)| target.starts_with(prefix.as_str()))
            .filter_map(|(prefix, h)| Some((prefix.len(), h.upgrade()?)))
            .max_by_key(|(len, _)| *len)
            .map(|(_, h)| h);
        if let Some(handler) = handler {
            handler(item, target, index);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::rc::Rc;

    use aquamarine_kit::DragItem;

    use super::{Drops, OnDrop};

    fn recorder(log: &Rc<RefCell<Vec<String>>>, name: &'static str) -> Rc<OnDrop> {
        let log = log.clone();
        Rc::new(move |_: &DragItem, target: &str, _| {
            log.borrow_mut().push(format!("{name} {target}"));
        })
    }

    #[test]
    fn a_drop_goes_to_the_longest_live_prefix() {
        let drops = Drops::default();
        let log = Rc::new(RefCell::new(Vec::new()));
        let tree = recorder(&log, "tree");
        drops.route("", &tree);
        let item = DragItem::default();
        {
            let tasks = recorder(&log, "tasks");
            drops.route("tasks:", &tasks);
            drops.dropped(&item, "tasks:2", 0);
            drops.dropped(&item, "f-clients", 0);
        }
        drops.dropped(&item, "tasks:2", 0);
        assert_eq!(
            *log.borrow(),
            ["tasks tasks:2", "tree f-clients", "tree tasks:2"]
        );
    }
}
