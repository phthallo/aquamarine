//! Shows validated trees in `ExtensionView`s and turns their use into
//! `Event`s.
//!
//! Slint has no recursive components, so a tree is flattened into a list of
//! `ExtNode`s with the root first; each container lists its children by
//! index, and `ExtensionView` unrolls `MAX_DEPTH` levels of containers.

use std::cell::RefCell;
use std::rc::Rc;

use serde_json::{Map, Value};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use super::schema::{self, Choice, Node, On};
use crate::{
    Action, ChartPoint, CheckOption, ExtKind, ExtNode, ExtView, Fact, KitExtensions, OptionItem,
    RowItem, SegmentOption, TabItem, TableColumn,
};

/// Something a person did in an extension's view.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    /// The node's JSON Pointer in the tree, such as
    /// `/stack/children/2/button`.
    pub node: String,
    pub action: String,
    /// A button's, link's or row's `value`, an input's new value, or a
    /// form's fields as a JSON object. Inputs give text as is, toggles
    /// `true` or `false`, choices the option's `value`, checklists a JSON
    /// list of the checked values and dates `YYYY-MM-DD`.
    pub value: String,
}

/// The value an input holds, as a form submits it.
#[derive(Clone, Debug)]
enum Input {
    Text(String),
    Toggle(bool),
    Choice {
        values: Vec<String>,
        selected: Option<usize>,
    },
    Checks {
        values: Vec<String>,
        checked: Vec<bool>,
    },
    Date(Option<(i32, i32, i32)>),
}

impl Input {
    fn json(&self) -> Value {
        match self {
            Input::Text(text) => Value::String(text.clone()),
            Input::Toggle(on) => Value::Bool(*on),
            Input::Choice { values, selected } => selected
                .and_then(|i| values.get(i))
                .map_or(Value::Null, |v| Value::String(v.clone())),
            Input::Checks { values, checked } => Value::Array(
                values
                    .iter()
                    .zip(checked)
                    .filter(|(_, on)| **on)
                    .map(|(v, _)| Value::String(v.clone()))
                    .collect(),
            ),
            Input::Date(date) => date.map_or(Value::Null, |(y, m, d)| {
                Value::String(format!("{y:04}-{m:02}-{d:02}"))
            }),
        }
    }

    fn event_value(&self) -> String {
        match self.json() {
            Value::String(s) => s,
            Value::Null => String::new(),
            other => other.to_string(),
        }
    }

    /// Takes what `KitExtensions.used` reported; false if it does not fit.
    fn set(&mut self, item: i32, text: &str) -> bool {
        match self {
            Input::Text(value) => *value = text.to_string(),
            Input::Toggle(on) => *on = text == "true",
            Input::Choice { values, selected } => {
                *selected = usize::try_from(item).ok().filter(|i| *i < values.len());
            }
            Input::Checks { checked, .. } => {
                match usize::try_from(item).ok().and_then(|i| checked.get_mut(i)) {
                    Some(on) => *on = text == "true",
                    None => return false,
                }
            }
            Input::Date(date) => *date = schema::parse_date(&normalise_date(text)),
        }
        true
    }
}

/// Slint's `year-month-day` with unpadded numbers, as `YYYY-MM-DD`.
fn normalise_date(text: &str) -> String {
    let parts: Vec<i32> = text.split('-').filter_map(|p| p.parse().ok()).collect();
    match parts[..] {
        [y, m, d] => format!("{y:04}-{m:02}-{d:02}"),
        _ => String::new(),
    }
}

/// What using a node does.
enum Use {
    None,
    Run(On),
    /// Item `i` runs `items[i]`.
    Items(Vec<On>),
    Input {
        name: Option<String>,
        action: Option<String>,
        required: bool,
        input: Input,
    },
    Form {
        action: String,
        cancel: Option<String>,
        fields: Vec<usize>,
    },
}

struct Meta {
    path: String,
    uses: Use,
}

struct Shown {
    meta: Vec<Meta>,
    nodes: Rc<VecModel<ExtNode>>,
    on_event: Rc<dyn Fn(Event)>,
}

struct Host {
    shown: Vec<Option<Shown>>,
    views: Rc<VecModel<ExtView>>,
}

/// The extension views of one window. Clones share the same views.
#[derive(Clone)]
pub struct ExtensionHost {
    host: Rc<RefCell<Host>>,
}

impl ExtensionHost {
    /// Sets `KitExtensions` on `component`. Every window that shows an
    /// `ExtensionView` needs one host.
    pub fn install<C>(component: &C) -> ExtensionHost
    where
        C: ComponentHandle,
        for<'a> KitExtensions<'a>: slint::Global<'a, C>,
    {
        let views = Rc::new(VecModel::default());
        let host = ExtensionHost {
            host: Rc::new(RefCell::new(Host {
                shown: Vec::new(),
                views: views.clone(),
            })),
        };
        let global = component.global::<KitExtensions>();
        global.set_views(ModelRc::from(views));
        let h = host.clone();
        global.on_used(move |view, node, item, text| h.used(view, node, item, &text));
        host
    }

    /// Shows `tree` and returns the number to set as the `ExtensionView`'s
    /// `view`. `on_event` receives everything done in it.
    pub fn show(&self, tree: &Node, on_event: impl Fn(Event) + 'static) -> i32 {
        let mut host = self.host.borrow_mut();
        let (nodes, meta) = flatten(tree);
        let nodes = Rc::new(VecModel::from(nodes));
        let view = ExtView {
            nodes: ModelRc::from(nodes.clone()),
        };
        let shown = Shown {
            meta,
            nodes,
            on_event: Rc::new(on_event),
        };
        let free = host.shown.iter().position(Option::is_none);
        let index = match free {
            Some(i) => {
                host.shown[i] = Some(shown);
                host.views.set_row_data(i, view);
                i
            }
            None => {
                host.shown.push(Some(shown));
                host.views.push(view);
                host.shown.len() - 1
            }
        };
        i32::try_from(index).expect("fewer than 2^31 views")
    }

    /// Shows `tree` in place of view `view`'s tree, keeping its handler.
    /// Inputs start again from the values in `tree`.
    pub fn replace(&self, view: i32, tree: &Node) -> bool {
        let mut host = self.host.borrow_mut();
        let Some(Some(shown)) = usize::try_from(view)
            .ok()
            .and_then(|i| host.shown.get_mut(i))
        else {
            return false;
        };
        let (nodes, meta) = flatten(tree);
        let nodes = Rc::new(VecModel::from(nodes));
        shown.meta = meta;
        shown.nodes = nodes.clone();
        host.views.set_row_data(
            view as usize,
            ExtView {
                nodes: ModelRc::from(nodes),
            },
        );
        true
    }

    /// Clears view `view`; its number may be given to a later `show`.
    pub fn remove(&self, view: i32) {
        let mut host = self.host.borrow_mut();
        if let Some(slot) = usize::try_from(view)
            .ok()
            .and_then(|i| host.shown.get_mut(i))
            && slot.take().is_some()
        {
            host.views.set_row_data(view as usize, ExtView::default());
        }
    }

    fn used(&self, view: i32, node: i32, item: i32, text: &str) {
        let event = {
            let mut host = self.host.borrow_mut();
            let Some(Some(shown)) = usize::try_from(view)
                .ok()
                .and_then(|i| host.shown.get_mut(i))
            else {
                return;
            };
            let Some(index) = usize::try_from(node).ok().filter(|i| *i < shown.meta.len()) else {
                return;
            };
            event(&mut shown.meta, &shown.nodes, index, item, text)
                .map(|e| (e, shown.on_event.clone()))
        };
        if let Some((event, on_event)) = event {
            on_event(event);
        }
    }
}

fn event(
    meta: &mut [Meta],
    nodes: &VecModel<ExtNode>,
    index: usize,
    item: i32,
    text: &str,
) -> Option<Event> {
    let make = |meta: &[Meta], action: &str, value: String| Event {
        node: meta[index].path.clone(),
        action: action.to_string(),
        value,
    };
    match &mut meta[index].uses {
        Use::None => None,
        Use::Run(on) => {
            let on = on.clone();
            Some(make(meta, &on.action, on.value))
        }
        Use::Items(items) => {
            let on = usize::try_from(item)
                .ok()
                .and_then(|i| items.get(i))?
                .clone();
            Some(make(meta, &on.action, on.value))
        }
        Use::Input { action, input, .. } => {
            if !input.set(item, text) {
                return None;
            }
            let action = action.clone()?;
            let value = input.event_value();
            Some(make(meta, &action, value))
        }
        Use::Form {
            action,
            cancel,
            fields,
        } => {
            if item == 1 {
                let cancel = cancel.clone()?;
                return Some(make(meta, &cancel, String::new()));
            }
            let (action, fields) = (action.clone(), fields.clone());
            let mut values = Map::new();
            let mut complete = true;
            for &field in &fields {
                if let Use::Input {
                    name: Some(name),
                    required,
                    input,
                    ..
                } = &meta[field].uses
                {
                    let value = input.json();
                    let empty = value.is_null() || value.as_str() == Some("");
                    complete &= !(*required && empty);
                    values.insert(name.clone(), value);
                }
            }
            if !complete {
                // Like the kit's Form: every field shows its problems once
                // a submit was tried.
                for field in fields {
                    if let Some(mut node) = nodes.row_data(field) {
                        node.problems = true;
                        nodes.set_row_data(field, node);
                    }
                }
                return None;
            }
            Some(make(meta, &action, Value::Object(values).to_string()))
        }
    }
}

fn flatten(tree: &Node) -> (Vec<ExtNode>, Vec<Meta>) {
    let mut nodes = Vec::new();
    let mut meta = Vec::new();
    add(
        tree,
        format!("/{}", tree.kind()),
        &mut nodes,
        &mut meta,
        None,
    );
    (nodes, meta)
}

fn strings<T: Into<SharedString> + Clone>(items: &[T]) -> ModelRc<SharedString> {
    model(items.iter().cloned().map(Into::into).collect())
}

fn model<T: Clone + 'static>(items: Vec<T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(items))
}

fn options(choices: &[Choice]) -> ModelRc<OptionItem> {
    model(
        choices
            .iter()
            .map(|c| OptionItem {
                label: c.label.as_str().into(),
                ..OptionItem::default()
            })
            .collect(),
    )
}

/// Adds `node` and its subtree, returning its index. `form` is the index
/// of the form the node is in.
fn add(
    node: &Node,
    path: String,
    nodes: &mut Vec<ExtNode>,
    meta: &mut Vec<Meta>,
    form: Option<usize>,
) -> usize {
    let index = nodes.len();
    // The form's `Use` has to be in place before its fields add themselves.
    let (mut n, uses) = node_data(node);
    if let Some(f) = node.field() {
        n.label = f.label.as_str().into();
        n.hint = f.hint.as_str().into();
        n.error = f.error.as_str().into();
        n.required = f.required;
        n.enabled = !f.disabled;
    }
    nodes.push(n);
    meta.push(Meta {
        path: path.clone(),
        uses,
    });
    let form = if matches!(node, Node::Form(_)) {
        Some(index)
    } else {
        form
    };
    let children: Vec<i32> = node
        .children()
        .iter()
        .enumerate()
        .map(|(i, child)| {
            let path = format!("{path}/children/{i}/{}", child.kind());
            let child = add(child, path, nodes, meta, form);
            i32::try_from(child).expect("trees are limited to MAX_NODES")
        })
        .collect();
    nodes[index].children = model(children);
    if let (Some(form), Some(_)) = (form, node.field())
        && let Use::Form { fields, .. } = &mut meta[form].uses
    {
        fields.push(index);
    }
    index
}

fn input(field: &schema::Field, input: Input) -> Use {
    Use::Input {
        name: field.name.clone(),
        action: field.action.clone(),
        required: field.required,
        input,
    }
}

fn node_data(node: &Node) -> (ExtNode, Use) {
    let mut n = ExtNode {
        enabled: true,
        selected: -1,
        ..ExtNode::default()
    };
    let mut uses = Use::None;
    match node {
        Node::Stack(_) => n.kind = ExtKind::Stack,
        Node::Row(r) => {
            n.kind = ExtKind::Row;
            n.on = r.wraps;
        }
        Node::Columns(_) => n.kind = ExtKind::Columns,
        Node::Card(c) => {
            n.kind = ExtKind::Card;
            n.label = c.title.as_str().into();
            n.on = c.soft;
        }
        Node::Section(s) => {
            n.kind = ExtKind::Section;
            n.label = s.title.as_str().into();
            n.detail = s.count.as_str().into();
        }
        Node::Form(f) => {
            n.kind = ExtKind::Form;
            n.label = f.label.as_str().into();
            n.submit = f.submit.as_str().into();
            n.error = f.error.as_str().into();
            if let Some((label, _)) = &f.cancel {
                n.cancel = label.as_str().into();
            }
            uses = Use::Form {
                action: f.action.clone(),
                cancel: f.cancel.as_ref().map(|(_, action)| action.clone()),
                fields: Vec::new(),
            };
        }
        Node::Heading(h) => {
            n.kind = ExtKind::Heading;
            n.label = h.text.as_str().into();
            n.level = h.level;
        }
        Node::Text(t) => {
            n.kind = ExtKind::Text;
            n.label = t.text.as_str().into();
            n.text_tone = t.tone;
            n.text_style = t.style;
            n.level = t.max_lines;
        }
        Node::Button(b) => {
            n.kind = ExtKind::Button;
            n.label = b.label.as_str().into();
            n.button_variant = b.variant;
            n.size = b.size;
            n.icon = b.icon;
            n.enabled = !b.disabled;
            n.active = true;
            uses = Use::Run(b.on.clone());
        }
        Node::ActionBar(a) => {
            n.kind = ExtKind::ActionBar;
            n.label = a.label.as_str().into();
            n.actions = model(
                a.actions
                    .iter()
                    .enumerate()
                    .map(|(i, a)| Action {
                        id: i.to_string().into(),
                        label: a.label.as_str().into(),
                        icon: a.icon,
                        collapse: a.collapse,
                        primary: a.primary,
                        danger: a.danger,
                        disabled: a.disabled,
                    })
                    .collect(),
            );
            n.active = true;
            uses = Use::Items(a.actions.iter().map(|a| a.on.clone()).collect());
        }
        Node::BackButton(b) => {
            n.kind = ExtKind::BackButton;
            n.label = b.label.as_str().into();
            n.active = true;
            uses = Use::Run(b.on.clone());
        }
        Node::Link(l) => {
            n.kind = ExtKind::Link;
            n.label = l.label.as_str().into();
            n.link_kind = l.kind;
            n.detail = l.url.as_str().into();
            n.active = true;
            uses = Use::Run(l.on.clone());
        }
        Node::Badge(b) => {
            n.kind = ExtKind::Badge;
            n.label = b.label.as_str().into();
            n.badge_tone = b.tone;
        }
        Node::Chip(c) => {
            n.kind = ExtKind::Chip;
            n.label = c.label.as_str().into();
            n.chip_kind = c.kind;
            n.detail = c.count.as_str().into();
            if let Some(on) = &c.on {
                n.active = true;
                uses = Use::Run(on.clone());
            }
        }
        Node::Notice(o) => {
            n.kind = ExtKind::Notice;
            n.label = o.text.as_str().into();
            n.detail = o.heading.as_str().into();
            n.notice_kind = o.kind;
        }
        Node::Empty(e) => {
            n.kind = ExtKind::Empty;
            n.label = e.text.as_str().into();
            n.empty_kind = e.kind;
            if let Some((label, on)) = &e.button {
                n.detail = label.as_str().into();
                n.active = true;
                uses = Use::Run(on.clone());
            }
        }
        Node::Loading(l) => {
            n.kind = ExtKind::Loading;
            n.label = l.text.as_str().into();
        }
        Node::Separator => n.kind = ExtKind::Separator,
        Node::Progress(p) => {
            n.kind = ExtKind::Progress;
            n.label = p.label.as_str().into();
            n.number = p.value as f32;
            n.maximum = p.max as f32;
            n.text = p.text.as_str().into();
        }
        Node::Stat(s) => {
            n.kind = ExtKind::Stat;
            n.label = s.label.as_str().into();
            n.text = s.value.as_str().into();
            n.hint = s.hint.as_str().into();
        }
        Node::Chart(c) => {
            n.kind = ExtKind::Chart;
            n.label = c.label.as_str().into();
            n.chart_kind = c.kind;
            n.detail = c.summary.as_str().into();
            let largest = c.points.iter().map(|p| p.value).fold(0.0, f64::max);
            n.maximum = if largest > 0.0 { largest as f32 } else { 1.0 };
            n.points = model(
                c.points
                    .iter()
                    .map(|p| ChartPoint {
                        label: p.label.as_str().into(),
                        value: p.value as f32,
                        shown: p.shown.as_str().into(),
                    })
                    .collect(),
            );
        }
        Node::Facts(f) => {
            n.kind = ExtKind::Facts;
            n.label = f.label.as_str().into();
            n.on = f.inline;
            n.facts = model(
                f.items
                    .iter()
                    .map(|(term, value)| Fact {
                        term: term.as_str().into(),
                        value: value.as_str().into(),
                    })
                    .collect(),
            );
        }
        Node::Table(t) => {
            n.kind = ExtKind::Table;
            n.label = t.label.as_str().into();
            n.columns = model(
                t.columns
                    .iter()
                    .map(|c| TableColumn {
                        title: c.title.as_str().into(),
                        end: c.end,
                        sortable: false,
                        weight: 1.0,
                    })
                    .collect(),
            );
            n.cells = model(t.rows.iter().map(|row| strings(row)).collect());
            if let Some(action) = &t.action {
                n.active = true;
                uses = Use::Items(
                    (0..t.rows.len())
                        .map(|i| On {
                            action: action.clone(),
                            value: t.values.get(i).cloned().unwrap_or_else(|| i.to_string()),
                        })
                        .collect(),
                );
            }
        }
        Node::List(l) => {
            n.kind = ExtKind::List;
            n.label = l.label.as_str().into();
            n.text = l.empty.as_str().into();
            n.rows = model(
                l.items
                    .iter()
                    .map(|i| RowItem {
                        title: i.title.as_str().into(),
                        subtitle: i.subtitle.as_str().into(),
                        trailing: i.trailing.as_str().into(),
                        initials: i.initials.as_str().into(),
                        ..RowItem::default()
                    })
                    .collect(),
            );
            if let Some(action) = &l.action {
                n.active = true;
                uses = Use::Items(
                    l.items
                        .iter()
                        .map(|i| On {
                            action: action.clone(),
                            value: i.value.clone(),
                        })
                        .collect(),
                );
            }
        }
        Node::Tabs(t) => {
            n.kind = ExtKind::Tabs;
            n.label = t.label.as_str().into();
            n.tabs = model(
                t.items
                    .iter()
                    .map(|i| TabItem {
                        id: i.value.as_str().into(),
                        label: i.label.as_str().into(),
                        count: i.count.as_str().into(),
                        ..TabItem::default()
                    })
                    .collect(),
            );
            n.selected = t
                .items
                .iter()
                .position(|i| i.value == t.selected)
                .map_or(0, |i| i as i32);
            n.active = true;
            uses = Use::Items(
                t.items
                    .iter()
                    .map(|i| On {
                        action: t.action.clone(),
                        value: i.value.clone(),
                    })
                    .collect(),
            );
        }
        Node::TextField(f) => {
            n.kind = ExtKind::TextField;
            n.text_kind = f.kind;
            n.text = f.value.as_str().into();
            n.placeholder = f.placeholder.as_str().into();
            n.detail = f.unit.as_str().into();
            uses = input(&f.field, Input::Text(f.value.clone()));
        }
        Node::TextArea(f) => {
            n.kind = ExtKind::TextArea;
            n.text = f.value.as_str().into();
            n.placeholder = f.placeholder.as_str().into();
            n.on = f.mono;
            uses = input(&f.field, Input::Text(f.value.clone()));
        }
        Node::Checkbox(t) | Node::Switch(t) => {
            n.kind = if matches!(node, Node::Checkbox(_)) {
                ExtKind::Checkbox
            } else {
                ExtKind::Switch
            };
            n.on = t.checked;
            uses = input(&t.field, Input::Toggle(t.checked));
        }
        Node::Select(s) => {
            n.kind = ExtKind::Select;
            n.options = options(&s.options);
            n.selected = s.selected.map_or(-1, |i| i as i32);
            uses = input(
                &s.field,
                Input::Choice {
                    values: s.options.iter().map(|o| o.value.clone()).collect(),
                    selected: s.selected,
                },
            );
        }
        Node::Segmented(s) => {
            n.kind = ExtKind::Segmented;
            n.segments = model(
                s.options
                    .iter()
                    .map(|o| SegmentOption {
                        label: o.label.as_str().into(),
                        ..SegmentOption::default()
                    })
                    .collect(),
            );
            n.selected = s.selected as i32;
            uses = input(
                &s.field,
                Input::Choice {
                    values: s.options.iter().map(|o| o.value.clone()).collect(),
                    selected: Some(s.selected),
                },
            );
        }
        Node::Checklist(c) => {
            n.kind = ExtKind::Checklist;
            n.checks = model(
                c.options
                    .iter()
                    .zip(&c.checked)
                    .map(|(o, checked)| CheckOption {
                        label: o.label.as_str().into(),
                        checked: *checked,
                        ..CheckOption::default()
                    })
                    .collect(),
            );
            uses = input(
                &c.field,
                Input::Checks {
                    values: c.options.iter().map(|o| o.value.clone()).collect(),
                    checked: c.checked.clone(),
                },
            );
        }
        Node::DateField(d) => {
            n.kind = ExtKind::DateField;
            if let Some((y, m, day)) = d.value {
                (n.year, n.month, n.day) = (y, m, day);
            }
            uses = input(&d.field, Input::Date(d.value));
        }
    }
    (n, uses)
}
