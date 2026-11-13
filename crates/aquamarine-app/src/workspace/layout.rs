//! The workspace layout (clients/app/src/layout.ts): the tabs on the main
//! view and a tree of splits around it, each leaf holding one or more
//! widgets as tabs. Saved as the `layout` preference; every change goes
//! through these functions so the saved shape matches the Tauri client's.

use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{Map, Value, json};

/// No pane goes below this share of its split.
pub const MIN_SHARE: f64 = 0.08;
/// A leaf docked on the edge of a whole row of panes takes this much of it
/// at most; dropped beside a single pane it takes half of that pane.
const DOCK_SHARE: f64 = 0.3;

/// A widget as saved: `kind` and the fields that kind reads (`page_id`,
/// `task_id`, `routine_id`, `route`, `view`, `filter`). Fields this client
/// does not read are kept.
pub type Widget = Map<String, Value>;

pub fn kind(widget: &Widget) -> &str {
    widget.get("kind").and_then(Value::as_str).unwrap_or("")
}

pub fn field<'a>(widget: &'a Widget, key: &str) -> Option<&'a str> {
    widget.get(key).and_then(Value::as_str)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tab {
    pub route: String,
    pub filter: Option<Map<String, Value>>,
}

impl Tab {
    pub fn new(route: &str) -> Tab {
        Tab {
            route: route.to_string(),
            filter: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dir {
    Row,
    Col,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
    Top,
    Bottom,
}

impl Side {
    fn dir(self) -> Dir {
        match self {
            Side::Left | Side::Right => Dir::Row,
            Side::Top | Side::Bottom => Dir::Col,
        }
    }

    fn before(self) -> bool {
        matches!(self, Side::Left | Side::Top)
    }

    pub fn parse(name: &str) -> Option<Side> {
        Some(match name {
            "left" => Side::Left,
            "right" => Side::Right,
            "top" => Side::Top,
            "bottom" => Side::Bottom,
            _ => return None,
        })
    }
}

/// `id` names a node while the app runs; it is not saved.
#[derive(Clone, Debug)]
pub struct Node {
    pub id: u64,
    pub part: Part,
}

#[derive(Clone, Debug)]
pub enum Part {
    Main,
    Leaf {
        widgets: Vec<Widget>,
        active: usize,
    },
    Split {
        dir: Dir,
        children: Vec<Node>,
        sizes: Vec<f64>,
    },
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

impl Node {
    fn new(part: Part) -> Node {
        Node {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            part,
        }
    }

    pub fn leaf(widgets: Vec<Widget>) -> Node {
        Node::new(Part::Leaf { widgets, active: 0 })
    }

    fn count_main(&self) -> usize {
        match &self.part {
            Part::Main => 1,
            Part::Leaf { .. } => 0,
            Part::Split { children, .. } => children.iter().map(Node::count_main).sum(),
        }
    }

    fn path_to(&self, id: u64, path: &mut Vec<usize>) -> bool {
        if self.id == id {
            return true;
        }
        if let Part::Split { children, .. } = &self.part {
            for (i, child) in children.iter().enumerate() {
                path.push(i);
                if child.path_to(id, path) {
                    return true;
                }
                path.pop();
            }
        }
        false
    }

    fn at_mut(&mut self, path: &[usize]) -> &mut Node {
        let Some((i, rest)) = path.split_first() else {
            return self;
        };
        if !matches!(self.part, Part::Split { .. }) {
            return self;
        }
        let Part::Split { children, .. } = &mut self.part else {
            unreachable!()
        };
        children[*i].at_mut(rest)
    }

    fn at(&self, path: &[usize]) -> &Node {
        match (path.split_first(), &self.part) {
            (Some((i, rest)), Part::Split { children, .. }) => children[*i].at(rest),
            _ => self,
        }
    }

    fn collect<'a>(&'a self, out: &mut Vec<&'a Node>) {
        match &self.part {
            Part::Split { children, .. } => children.iter().for_each(|c| c.collect(out)),
            _ => out.push(self),
        }
    }

    fn to_value(&self) -> Value {
        match &self.part {
            Part::Main => json!({ "type": "main" }),
            Part::Leaf { widgets, active } => {
                json!({ "type": "leaf", "widgets": widgets, "active": active })
            }
            Part::Split {
                dir,
                children,
                sizes,
            } => json!({
                "type": "split",
                "dir": if *dir == Dir::Row { "row" } else { "col" },
                "children": children.iter().map(Node::to_value).collect::<Vec<_>>(),
                "sizes": sizes,
            }),
        }
    }
}

/// Where a widget goes: a place in a leaf's tab row (the end when `at` is
/// `None`), or a side of a node to split.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Target {
    Stack { leaf: u64, at: Option<usize> },
    Split { node: u64, side: Side },
}

#[derive(Clone, Debug)]
pub struct Layout {
    pub tabs: Vec<Tab>,
    pub active: usize,
    pub root: Node,
}

impl Default for Layout {
    fn default() -> Layout {
        Layout {
            tabs: vec![Tab::new("today")],
            active: 0,
            root: Node::new(Part::Main),
        }
    }
}

/// Routes of screens merged into others, as saved tabs may still hold them.
fn merged(route: &str) -> Option<Tab> {
    Some(match route {
        "inbox" => Tab {
            route: "tasks/list".into(),
            filter: Some(Map::from_iter([("status".into(), json!("inbox"))])),
        },
        "report" | "notifications" => Tab::new("today"),
        _ => return None,
    })
}

fn share(sizes: &[f64]) -> Vec<f64> {
    let total: f64 = sizes.iter().sum();
    let total = if total > 0.0 { total } else { 1.0 };
    sizes.iter().map(|s| s / total).collect()
}

fn widgets_of(raw: Option<&Value>) -> Vec<Widget> {
    raw.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .filter(|w| w.get("kind").is_some_and(Value::is_string))
        .cloned()
        .collect()
}

fn index(raw: Option<&Value>, len: usize) -> usize {
    let n = raw.and_then(Value::as_f64).unwrap_or(0.0);
    let n = if n.is_finite() && n > 0.0 {
        n as usize
    } else {
        0
    };
    n.min(len.saturating_sub(1))
}

fn read_node(raw: &Value) -> Option<Node> {
    let raw = raw.as_object()?;
    match raw.get("type").and_then(Value::as_str)? {
        "main" => Some(Node::new(Part::Main)),
        "leaf" => {
            // Older layouts could hide a leaf; those leaves are dropped.
            if raw.get("hidden") == Some(&Value::Bool(true)) {
                return None;
            }
            let widgets = widgets_of(raw.get("widgets"));
            if widgets.is_empty() {
                return None;
            }
            let active = index(raw.get("active"), widgets.len());
            Some(Node::new(Part::Leaf { widgets, active }))
        }
        "split" => {
            let given = raw.get("sizes").and_then(Value::as_array);
            let mut children = Vec::new();
            let mut sizes = Vec::new();
            for (i, child) in raw.get("children")?.as_array()?.iter().enumerate() {
                let Some(node) = read_node(child) else {
                    continue;
                };
                children.push(node);
                let size = given
                    .and_then(|s| s.get(i))
                    .and_then(Value::as_f64)
                    .filter(|s| *s > 0.0 && s.is_finite());
                sizes.push(size.unwrap_or(1.0));
            }
            match children.len() {
                0 => None,
                1 => children.pop(),
                _ => Some(Node::new(Part::Split {
                    dir: if raw.get("dir").and_then(Value::as_str) == Some("col") {
                        Dir::Col
                    } else {
                        Dir::Row
                    },
                    children,
                    sizes: share(&sizes),
                })),
            }
        }
        _ => None,
    }
}

/// Layouts saved before the tree: widgets docked on four sides of the main
/// view.
fn from_panes(panes: &Map<String, Value>) -> Node {
    let leaf = |side: &str| {
        let pane = panes.get(side)?;
        let widgets = widgets_of(pane.get("widgets"));
        if widgets.is_empty() || pane.get("hidden") == Some(&Value::Bool(true)) {
            return None;
        }
        Some(Node::leaf(widgets))
    };
    let part = |side: &str, across: f64| {
        let size = panes
            .get(side)
            .and_then(|p| p.get("size"))
            .and_then(Value::as_f64)
            .filter(|s| *s > 0.0)
            .unwrap_or(240.0);
        (size / across).clamp(MIN_SHARE, 0.4)
    };
    let mut node = Node::new(Part::Main);
    for (dir, first, last, across) in [
        (Dir::Col, "top", "bottom", 800.0),
        (Dir::Row, "left", "right", 1200.0),
    ] {
        let (a, b) = (leaf(first), leaf(last));
        if a.is_none() && b.is_none() {
            continue;
        }
        let mut children = Vec::new();
        let mut sizes = Vec::new();
        if let Some(a) = a {
            children.push(a);
            sizes.push(part(first, across));
        }
        children.push(node);
        sizes.push(1.0);
        if let Some(b) = b {
            children.push(b);
            sizes.push(part(last, across));
        }
        node = Node::new(Part::Split {
            dir,
            children,
            sizes: share(&sizes),
        });
    }
    node
}

impl Layout {
    /// The saved preference, repaired: a default fills in what is missing
    /// or malformed, merged routes are replaced, and a tree without exactly
    /// one main view is dropped.
    pub fn read(raw: Option<&Value>) -> Layout {
        let mut out = Layout::default();
        let Some(data) = raw.and_then(Value::as_object) else {
            return out;
        };
        let tabs: Vec<Tab> = data
            .get("tabs")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|t| {
                let route = t.get("route")?.as_str()?;
                let filter = t.get("filter").and_then(Value::as_object).cloned();
                Some(match merged(route) {
                    Some(tab) => Tab {
                        filter: tab.filter.or(filter),
                        ..tab
                    },
                    None => Tab {
                        route: route.to_string(),
                        filter,
                    },
                })
            })
            .collect();
        if !tabs.is_empty() {
            out.tabs = tabs;
        }
        out.active = index(data.get("active"), out.tabs.len());
        let root = match (
            data.get("root"),
            data.get("panes").and_then(Value::as_object),
        ) {
            (Some(root), _) => read_node(root),
            (None, Some(panes)) => Some(from_panes(panes)),
            _ => None,
        };
        if let Some(root) = root.filter(|r| r.count_main() == 1) {
            out.root = root;
        }
        out
    }

    pub fn to_value(&self) -> Value {
        let tabs: Vec<Value> = self
            .tabs
            .iter()
            .map(|t| match &t.filter {
                Some(filter) => json!({ "route": t.route, "filter": filter }),
                None => json!({ "route": t.route }),
            })
            .collect();
        json!({ "tabs": tabs, "active": self.active, "root": self.root.to_value() })
    }

    /// The main view and every leaf, in reading order.
    pub fn leaves(&self) -> Vec<&Node> {
        let mut out = Vec::new();
        self.root.collect(&mut out);
        out
    }

    pub fn node(&self, id: u64) -> Option<&Node> {
        let path = self.path(id)?;
        Some(self.root.at(&path))
    }

    fn path(&self, id: u64) -> Option<Vec<usize>> {
        let mut path = Vec::new();
        self.root.path_to(id, &mut path).then_some(path)
    }

    pub fn widgets(&self, leaf: u64) -> Option<(&[Widget], usize)> {
        match &self.node(leaf)?.part {
            Part::Leaf { widgets, active } => Some((widgets, *active)),
            _ => None,
        }
    }

    fn leaf_mut(&mut self, id: u64) -> Option<(&mut Vec<Widget>, &mut usize)> {
        let path = self.path(id)?;
        match &mut self.root.at_mut(&path).part {
            Part::Leaf { widgets, active } => Some((widgets, active)),
            _ => None,
        }
    }

    pub fn main_id(&self) -> u64 {
        self.leaves()
            .iter()
            .find(|n| matches!(n.part, Part::Main))
            .map_or(self.root.id, |n| n.id)
    }

    /// Splits node `id` on `side` with a new leaf holding `widget`, and
    /// returns the leaf's id. A split already running that way gains a
    /// sibling of up to DOCK_SHARE instead of a nested split.
    pub fn dock(&mut self, widget: Widget, id: u64, side: Side) -> Option<u64> {
        let path = self.path(id)?;
        let leaf = Node::leaf(vec![widget]);
        let leaf_id = leaf.id;
        let (dir, before) = (side.dir(), side.before());
        if let Part::Split {
            dir: d,
            children,
            sizes,
        } = &mut self.root.at_mut(&path).part
            && *d == dir
        {
            let take = DOCK_SHARE.min(1.0 / (sizes.len() + 1) as f64);
            sizes.iter_mut().for_each(|s| *s *= 1.0 - take);
            let at = if before { 0 } else { children.len() };
            children.insert(at, leaf);
            sizes.insert(at, take);
            return Some(leaf_id);
        }
        if let Some((i, parent)) = path.split_last()
            && let Part::Split {
                dir: d,
                children,
                sizes,
            } = &mut self.root.at_mut(parent).part
            && *d == dir
        {
            let take = sizes[*i] / 2.0;
            sizes[*i] -= take;
            let at = if before { *i } else { i + 1 };
            children.insert(at, leaf);
            sizes.insert(at, take);
            return Some(leaf_id);
        }
        let slot = self.root.at_mut(&path);
        let node = std::mem::replace(slot, Node::new(Part::Main));
        let children = if before {
            vec![leaf, node]
        } else {
            vec![node, leaf]
        };
        *slot = Node::new(Part::Split {
            dir,
            children,
            sizes: vec![0.5, 0.5],
        });
        Some(leaf_id)
    }

    /// Adds `widget` as a tab of `leaf` at `at` (the end when `None`) and
    /// shows it.
    pub fn stack(&mut self, leaf: u64, widget: Widget, at: Option<usize>) -> bool {
        let Some((widgets, active)) = self.leaf_mut(leaf) else {
            return false;
        };
        let i = at.unwrap_or(widgets.len()).min(widgets.len());
        widgets.insert(i, widget);
        *active = i;
        true
    }

    pub fn select(&mut self, leaf: u64, index: usize) -> bool {
        match self.leaf_mut(leaf) {
            Some((widgets, active)) if index < widgets.len() && *active != index => {
                *active = index;
                true
            }
            _ => false,
        }
    }

    /// Takes a widget out of its leaf; an emptied leaf leaves the tree and
    /// a split left with one child is replaced by it.
    pub fn remove(&mut self, leaf: u64, index: usize) -> Option<Widget> {
        let (widgets, active) = self.leaf_mut(leaf)?;
        if index >= widgets.len() {
            return None;
        }
        let widget = widgets.remove(index);
        if widgets.is_empty() {
            self.remove_node(leaf);
        } else {
            *active = (*active).min(widgets.len() - 1);
        }
        Some(widget)
    }

    fn remove_node(&mut self, id: u64) {
        let Some(path) = self.path(id) else { return };
        let Some((i, parent)) = path.split_last() else {
            return;
        };
        let slot = self.root.at_mut(parent);
        let Part::Split {
            children, sizes, ..
        } = &mut slot.part
        else {
            return;
        };
        children.remove(*i);
        sizes.remove(*i);
        if children.len() == 1 {
            let only = children.pop().expect("one child");
            *slot = only;
        } else {
            *sizes = share(sizes);
        }
    }

    /// Moves widget `index` of `from` to `target`. A move that would change
    /// nothing (a leaf's only widget onto its own edge) does nothing.
    /// Returns the id of the leaf now holding the widget.
    pub fn move_widget(&mut self, from: u64, index: usize, target: Target) -> Option<u64> {
        let (widgets, _) = self.widgets(from)?;
        let count = widgets.len();
        if index >= count {
            return None;
        }
        match target {
            Target::Stack { leaf, at } if leaf == from => {
                let mut at = at.unwrap_or(count).min(count);
                if at > index {
                    at -= 1;
                }
                let (widgets, active) = self.leaf_mut(from)?;
                let widget = widgets.remove(index);
                widgets.insert(at, widget);
                *active = at;
                Some(from)
            }
            Target::Split { node, .. } if node == from && count == 1 => Some(from),
            Target::Stack { leaf, at } => {
                self.widgets(leaf)?;
                let widget = self.remove(from, index)?;
                self.stack(leaf, widget, at);
                Some(leaf)
            }
            Target::Split { node, side } => {
                self.node(node)?;
                let widget = self.remove(from, index)?;
                // Removing the widget can collapse `node` into its parent's
                // place, which keeps its id.
                self.dock(widget, node, side)
            }
        }
    }

    /// Sets child `a` of split `id` to `share` of the split, taking the
    /// difference from child `a + 1`; neither goes below MIN_SHARE.
    pub fn resize(&mut self, id: u64, a: usize, share: f64) -> bool {
        let Some(path) = self.path(id) else {
            return false;
        };
        let Part::Split { sizes, .. } = &mut self.root.at_mut(&path).part else {
            return false;
        };
        if a + 1 >= sizes.len() || !share.is_finite() {
            return false;
        }
        let both = sizes[a] + sizes[a + 1];
        let next = share.clamp(
            MIN_SHARE.min(both / 2.0),
            (both - MIN_SHARE).max(both / 2.0),
        );
        if (next - sizes[a]).abs() < 1e-9 {
            return false;
        }
        sizes[a] = next;
        sizes[a + 1] = both - next;
        true
    }

    /// Moves tab `from` so it has index `to` after the move; the active tab
    /// stays the same tab.
    pub fn move_tab(&mut self, from: usize, to: usize) {
        if from == to || from >= self.tabs.len() {
            return;
        }
        let tab = self.tabs.remove(from);
        let to = to.min(self.tabs.len());
        self.tabs.insert(to, tab);
        self.active = if self.active == from {
            to
        } else {
            let mut active = self.active;
            if from < active {
                active -= 1;
            }
            if to <= active {
                active += 1;
            }
            active
        };
    }

    /// Opens a tab at the end and makes it active. A tab with a filter
    /// retargets an open tab with the same route and the same filter keys
    /// instead.
    pub fn open_tab(&mut self, tab: Tab) {
        let keys = |f: &Map<String, Value>| f.keys().cloned().collect::<Vec<_>>();
        let same = tab.filter.as_ref().and_then(|filter| {
            self.tabs.iter().position(|t| {
                t.route == tab.route && t.filter.as_ref().is_some_and(|f| keys(f) == keys(filter))
            })
        });
        match same {
            Some(i) => {
                self.tabs[i] = tab;
                self.active = i;
            }
            None => {
                self.tabs.push(tab);
                self.active = self.tabs.len() - 1;
            }
        }
    }

    /// Closes tab `index`. Closing the only tab leaves Today.
    pub fn close_tab(&mut self, index: usize) {
        if index >= self.tabs.len() {
            return;
        }
        if self.tabs.len() == 1 {
            self.tabs[0] = Tab::new("today");
            self.active = 0;
            return;
        }
        self.tabs.remove(index);
        if self.active > index {
            self.active -= 1;
        }
        self.active = self.active.min(self.tabs.len() - 1);
    }

    /// Each pane's place as shares of the whole area, and each divider.
    pub fn areas(&self) -> (Vec<Area>, Vec<Divider>) {
        let mut areas = Vec::new();
        let mut dividers = Vec::new();
        place(&self.root, [0.0, 0.0, 1.0, 1.0], &mut areas, &mut dividers);
        (areas, dividers)
    }
}

/// A pane's place: x, y, width and height as shares of the area.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub id: u64,
    pub rect: [f64; 4],
}

/// The line between children `a` and `a + 1` of split `split`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Divider {
    pub split: u64,
    pub a: usize,
    /// Between side-by-side panes (a vertical line).
    pub row: bool,
    /// Where the line is, as shares of the area: x and y of its start and
    /// its length.
    pub at: [f64; 3],
    /// The split's extent along its direction, as a share of the area.
    pub span: f64,
    /// The share of child `a`, and of `a` and `a + 1` together.
    pub share: f64,
    pub both: f64,
}

fn place(node: &Node, rect: [f64; 4], areas: &mut Vec<Area>, dividers: &mut Vec<Divider>) {
    let Part::Split {
        dir,
        children,
        sizes,
    } = &node.part
    else {
        areas.push(Area { id: node.id, rect });
        return;
    };
    let [x, y, w, h] = rect;
    let row = *dir == Dir::Row;
    let span = if row { w } else { h };
    let mut start = 0.0;
    for (i, child) in children.iter().enumerate() {
        let size = sizes[i];
        if i > 0 {
            dividers.push(Divider {
                split: node.id,
                a: i - 1,
                row,
                at: if row {
                    [x + start * w, y, h]
                } else {
                    [x, y + start * h, w]
                },
                span,
                share: sizes[i - 1],
                both: sizes[i - 1] + size,
            });
        }
        let part = if row {
            [x + start * w, y, size * w, h]
        } else {
            [x, y + start * h, w, size * h]
        };
        place(child, part, areas, dividers);
        start += size;
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn widget(kind: &str) -> Widget {
        json!({ "kind": kind }).as_object().unwrap().clone()
    }

    fn shape(node: &Node) -> String {
        match &node.part {
            Part::Main => "main".into(),
            Part::Leaf { widgets, .. } => widgets.iter().map(kind).collect::<Vec<_>>().join("+"),
            Part::Split {
                dir,
                children,
                sizes,
            } => format!(
                "{}({})",
                if *dir == Dir::Row { "row" } else { "col" },
                children
                    .iter()
                    .zip(sizes)
                    .map(|(c, s)| format!("{} {:.2}", shape(c), s))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        }
    }

    #[test]
    fn reads_a_layout_saved_with_four_side_panes() {
        let layout = Layout::read(Some(&json!({
            "tabs": [{ "route": "inbox" }, { "route": "report" }, { "nope": 1 }],
            "active": 7,
            "panes": {
                "left": { "widgets": [{ "kind": "toc" }], "size": 240 },
                "bottom": { "widgets": [{ "kind": "links" }], "size": 160 },
                "right": { "widgets": [{ "kind": "tags" }], "hidden": true },
            },
        })));
        assert_eq!(
            layout.tabs,
            [
                Tab {
                    route: "tasks/list".into(),
                    filter: Some(json!({ "status": "inbox" }).as_object().unwrap().clone()),
                },
                Tab::new("today"),
            ]
        );
        assert_eq!(layout.active, 1);
        assert_eq!(
            shape(&layout.root),
            "row(toc 0.17, col(main 0.83, links 0.17) 0.83)"
        );
    }

    #[test]
    fn fills_in_a_default_and_drops_malformed_parts() {
        let layout = Layout::read(Some(&json!({
            "tabs": [],
            "root": { "type": "split", "dir": "row", "children": [
                { "type": "main" },
                { "type": "leaf", "widgets": [] },
                { "type": "leaf", "widgets": [{ "kind": "toc" }, { "no": "kind" }], "active": 3 },
                { "type": "what" },
            ], "sizes": [3, 1, "x"] },
        })));
        assert_eq!(layout.tabs, [Tab::new("today")]);
        assert_eq!(shape(&layout.root), "row(main 0.75, toc 0.25)");
        assert_eq!(layout.widgets(layout.leaves()[1].id).unwrap().1, 0);

        let two_mains = json!({ "root": { "type": "split", "children": [{ "type": "main" }, { "type": "main" }] } });
        assert_eq!(shape(&Layout::read(Some(&two_mains)).root), "main");
    }

    #[test]
    fn docks_by_splitting_and_joins_a_split_running_the_same_way() {
        let mut layout = Layout::default();
        let main = layout.main_id();
        let right = layout.dock(widget("links"), main, Side::Right).unwrap();
        assert_eq!(shape(&layout.root), "row(main 0.50, links 0.50)");
        layout
            .dock(widget("toc"), layout.root.id, Side::Left)
            .unwrap();
        assert_eq!(shape(&layout.root), "row(toc 0.30, main 0.35, links 0.35)");
        // Beside one pane in a split the other way: half of that pane.
        layout.dock(widget("tags"), right, Side::Bottom).unwrap();
        assert_eq!(
            shape(&layout.root),
            "row(toc 0.30, main 0.35, col(links 0.50, tags 0.50) 0.35)"
        );
        layout.dock(widget("counts"), right, Side::Top).unwrap();
        assert_eq!(
            shape(&layout.root),
            "row(toc 0.30, main 0.35, col(counts 0.25, links 0.25, tags 0.50) 0.35)"
        );
    }

    #[test]
    fn removes_and_moves_widgets_collapsing_emptied_leaves() {
        let mut layout = Layout::default();
        let main = layout.main_id();
        let right = layout.dock(widget("links"), main, Side::Right).unwrap();
        layout.stack(right, widget("toc"), Some(0));
        assert_eq!(layout.widgets(right).unwrap().1, 0);
        // Within the leaf: to the end.
        assert_eq!(
            layout.move_widget(
                right,
                0,
                Target::Stack {
                    leaf: right,
                    at: None
                }
            ),
            Some(right)
        );
        assert_eq!(shape(&layout.root), "row(main 0.50, links+toc 0.50)");
        // Onto its own edge with company: a new split.
        let below = layout
            .move_widget(
                right,
                1,
                Target::Split {
                    node: right,
                    side: Side::Bottom,
                },
            )
            .unwrap();
        assert_eq!(
            shape(&layout.root),
            "row(main 0.50, col(links 0.50, toc 0.50) 0.50)"
        );
        // A leaf's only widget onto its own edge changes nothing.
        let before = shape(&layout.root);
        layout.move_widget(
            below,
            0,
            Target::Split {
                node: below,
                side: Side::Left,
            },
        );
        assert_eq!(shape(&layout.root), before);
        // Out of its leaf: the leaf goes and the split collapses.
        layout.move_widget(
            below,
            0,
            Target::Stack {
                leaf: right,
                at: Some(0),
            },
        );
        assert_eq!(shape(&layout.root), "row(main 0.50, toc+links 0.50)");
        layout.remove(right, 0);
        layout.remove(right, 0);
        assert_eq!(shape(&layout.root), "main");
    }

    #[test]
    fn resizes_within_limits() {
        let mut layout = Layout::default();
        let main = layout.main_id();
        layout.dock(widget("links"), main, Side::Right);
        let split = layout.root.id;
        assert!(layout.resize(split, 0, 0.99));
        assert_eq!(shape(&layout.root), "row(main 0.92, links 0.08)");
        assert!(!layout.resize(split, 0, 2.0));
        let (areas, dividers) = layout.areas();
        assert_eq!(areas.len(), 2);
        assert_eq!(dividers[0].at, [0.92, 0.0, 1.0]);
    }

    #[test]
    fn opens_retargets_moves_and_closes_tabs() {
        let mut layout = Layout::default();
        let filter =
            |key: &str, value: &str| Some(json!({ key: value }).as_object().unwrap().clone());
        layout.open_tab(Tab::new("calendar"));
        layout.open_tab(Tab {
            route: "tasks/list".into(),
            filter: filter("tag", "home"),
        });
        layout.open_tab(Tab {
            route: "tasks/list".into(),
            filter: filter("tag", "work"),
        });
        layout.open_tab(Tab {
            route: "tasks/list".into(),
            filter: filter("project_id", "p1"),
        });
        let routes = |l: &Layout| l.tabs.iter().map(|t| t.route.clone()).collect::<Vec<_>>();
        assert_eq!(
            routes(&layout),
            ["today", "calendar", "tasks/list", "tasks/list"]
        );
        assert_eq!(layout.tabs[2].filter, filter("tag", "work"));
        assert_eq!(layout.active, 3);

        layout.active = 1;
        layout.move_tab(1, 3);
        assert_eq!(layout.tabs[3].route, "calendar");
        assert_eq!(layout.active, 3);
        layout.move_tab(0, 2);
        assert_eq!(layout.active, 3);

        layout.close_tab(0);
        assert_eq!(layout.active, 2);
        layout.close_tab(2);
        assert_eq!(layout.active, 1);
        layout.close_tab(0);
        layout.close_tab(0);
        assert_eq!(routes(&layout), ["today"]);
    }
}
