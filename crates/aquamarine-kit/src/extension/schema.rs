//! The extension vocabulary as a typed tree, and the validation that builds
//! it from JSON.
//!
//! A node is a JSON object with one key, its kind, whose value holds its
//! props: `{ "button": { "label": "Save", "variant": "primary", "action":
//! "save" } }`. Containers list their nodes under `children`. A `null`
//! prop counts as absent.

use std::fmt;

use serde_json::{Map, Value};

use crate::{
    BadgeTone, ButtonVariant, ChartKind, ChipKind, Collapse, ControlSize, EmptyKind, IconName,
    LinkKind, NoticeKind, TextKind, TextStyle, TextTone,
};

use super::{MAX_DEPTH, MAX_ITEMS, MAX_JSON_BYTES, MAX_NODES};

/// Every node kind, in the order of `Node`.
pub const KINDS: &[&str] = &[
    "stack",
    "row",
    "columns",
    "card",
    "section",
    "form",
    "heading",
    "text",
    "button",
    "action-bar",
    "back-button",
    "link",
    "badge",
    "chip",
    "notice",
    "empty",
    "loading",
    "separator",
    "progress",
    "stat",
    "chart",
    "facts",
    "table",
    "list",
    "tabs",
    "text-field",
    "text-area",
    "checkbox",
    "switch",
    "select",
    "segmented",
    "checklist",
    "date-field",
];

#[derive(Clone, Debug, PartialEq)]
pub enum Node {
    Stack(Stack),
    Row(Row),
    Columns(Columns),
    Card(Card),
    Section(Section),
    Form(Form),
    Heading(Heading),
    Text(Text),
    Button(Button),
    ActionBar(ActionBar),
    BackButton(BackButton),
    Link(Link),
    Badge(Badge),
    Chip(Chip),
    Notice(Notice),
    Empty(Empty),
    Loading(Loading),
    Separator,
    Progress(Progress),
    Stat(Stat),
    Chart(Chart),
    Facts(Facts),
    Table(Table),
    List(List),
    Tabs(Tabs),
    TextField(TextField),
    TextArea(TextArea),
    Checkbox(Toggle),
    Switch(Toggle),
    Select(Select),
    Segmented(Segmented),
    Checklist(Checklist),
    DateField(DateField),
}

/// What a button, link or row runs: the extension's `action` with `value`.
#[derive(Clone, Debug, PartialEq)]
pub struct On {
    pub action: String,
    pub value: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stack {
    pub children: Vec<Node>,
}

/// Short nodes side by side: only the kinds in `INLINE`.
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub wraps: bool,
    pub children: Vec<Node>,
}

/// The kinds a row holds.
pub const INLINE: &[&str] = &["button", "back-button", "link", "badge", "chip"];

/// Nodes side by side in columns of equal width.
#[derive(Clone, Debug, PartialEq)]
pub struct Columns {
    pub children: Vec<Node>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Card {
    pub title: String,
    pub soft: bool,
    pub children: Vec<Node>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Section {
    pub title: String,
    pub count: String,
    pub children: Vec<Node>,
}

/// Submitting runs `action` with the form's fields as a JSON object, keyed
/// by field name.
#[derive(Clone, Debug, PartialEq)]
pub struct Form {
    pub label: String,
    pub action: String,
    pub submit: String,
    /// The Cancel button's label and action; no Cancel button without it.
    pub cancel: Option<(String, String)>,
    pub error: String,
    pub children: Vec<Node>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Heading {
    pub text: String,
    pub level: i32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Text {
    pub text: String,
    pub tone: TextTone,
    pub style: TextStyle,
    /// 0 for no limit.
    pub max_lines: i32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Button {
    pub label: String,
    pub variant: ButtonVariant,
    pub size: ControlSize,
    pub icon: IconName,
    pub disabled: bool,
    pub on: On,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ActionBar {
    pub label: String,
    pub actions: Vec<BarAction>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct BarAction {
    pub label: String,
    pub icon: IconName,
    pub collapse: Collapse,
    pub primary: bool,
    pub danger: bool,
    pub disabled: bool,
    pub on: On,
}

#[derive(Clone, Debug, PartialEq)]
pub struct BackButton {
    pub label: String,
    pub on: On,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Link {
    pub label: String,
    pub kind: LinkKind,
    pub url: String,
    pub on: On,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Badge {
    pub label: String,
    pub tone: BadgeTone,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Chip {
    pub label: String,
    pub kind: ChipKind,
    pub count: String,
    pub on: Option<On>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Notice {
    pub text: String,
    pub heading: String,
    pub kind: NoticeKind,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Empty {
    pub text: String,
    pub kind: EmptyKind,
    /// The button under the text, with its label.
    pub button: Option<(String, On)>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Loading {
    pub text: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Progress {
    pub label: String,
    pub value: f64,
    pub max: f64,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stat {
    pub label: String,
    pub value: String,
    pub hint: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Chart {
    pub label: String,
    pub kind: ChartKind,
    pub summary: String,
    pub points: Vec<Point>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Point {
    pub label: String,
    pub value: f64,
    /// The value as the reader sees it; the number when empty.
    pub shown: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Facts {
    pub label: String,
    pub inline: bool,
    pub items: Vec<(String, String)>,
}

/// Activating row `i` runs `action` with `values[i]`, or with `i` when
/// `values` is empty.
#[derive(Clone, Debug, PartialEq)]
pub struct Table {
    pub label: String,
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<String>>,
    pub action: Option<String>,
    pub values: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Column {
    pub title: String,
    /// Numbers and dates line up at the end.
    pub end: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct List {
    pub label: String,
    pub items: Vec<ListItem>,
    pub empty: String,
    /// Without one, the rows are static.
    pub action: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ListItem {
    pub title: String,
    pub subtitle: String,
    pub trailing: String,
    pub initials: String,
    pub value: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tabs {
    pub label: String,
    pub items: Vec<Tab>,
    /// The `value` of the tab shown.
    pub selected: String,
    pub action: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tab {
    pub label: String,
    pub value: String,
    pub count: String,
}

/// The props every input shares. Inside a form, `name` is required and
/// unique. `action`, when set, runs on every change with the new value.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Field {
    pub name: Option<String>,
    pub label: String,
    pub hint: String,
    pub error: String,
    pub required: bool,
    pub disabled: bool,
    pub action: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TextField {
    pub field: Field,
    pub kind: TextKind,
    pub value: String,
    pub placeholder: String,
    pub unit: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TextArea {
    pub field: Field,
    pub value: String,
    pub placeholder: String,
    pub mono: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Toggle {
    pub field: Field,
    pub checked: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Choice {
    pub value: String,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Select {
    pub field: Field,
    pub options: Vec<Choice>,
    /// The chosen option's index.
    pub selected: Option<usize>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Segmented {
    pub field: Field,
    pub options: Vec<Choice>,
    pub selected: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Checklist {
    pub field: Field,
    pub options: Vec<Choice>,
    pub checked: Vec<bool>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DateField {
    pub field: Field,
    /// Year, month and day.
    pub value: Option<(i32, i32, i32)>,
}

impl Node {
    /// Validates a JSON tree. Errors name the first problem found.
    pub fn from_json(json: &str) -> Result<Node> {
        if json.len() > MAX_JSON_BYTES {
            return Err(Error::new(
                "",
                Problem::TooLarge {
                    max: MAX_JSON_BYTES,
                },
            ));
        }
        let value: Value =
            serde_json::from_str(json).map_err(|e| Error::new("", Problem::Json(e.to_string())))?;
        Node::from_value(&value)
    }

    pub fn from_value(value: &Value) -> Result<Node> {
        let mut count = 0;
        node(value, String::new(), 1, &mut count, &mut None)
    }

    /// The node's key in JSON, one of `KINDS`.
    pub fn kind(&self) -> &'static str {
        match self {
            Node::Stack(_) => "stack",
            Node::Row(_) => "row",
            Node::Columns(_) => "columns",
            Node::Card(_) => "card",
            Node::Section(_) => "section",
            Node::Form(_) => "form",
            Node::Heading(_) => "heading",
            Node::Text(_) => "text",
            Node::Button(_) => "button",
            Node::ActionBar(_) => "action-bar",
            Node::BackButton(_) => "back-button",
            Node::Link(_) => "link",
            Node::Badge(_) => "badge",
            Node::Chip(_) => "chip",
            Node::Notice(_) => "notice",
            Node::Empty(_) => "empty",
            Node::Loading(_) => "loading",
            Node::Separator => "separator",
            Node::Progress(_) => "progress",
            Node::Stat(_) => "stat",
            Node::Chart(_) => "chart",
            Node::Facts(_) => "facts",
            Node::Table(_) => "table",
            Node::List(_) => "list",
            Node::Tabs(_) => "tabs",
            Node::TextField(_) => "text-field",
            Node::TextArea(_) => "text-area",
            Node::Checkbox(_) => "checkbox",
            Node::Switch(_) => "switch",
            Node::Select(_) => "select",
            Node::Segmented(_) => "segmented",
            Node::Checklist(_) => "checklist",
            Node::DateField(_) => "date-field",
        }
    }

    pub fn children(&self) -> &[Node] {
        match self {
            Node::Stack(n) => &n.children,
            Node::Row(n) => &n.children,
            Node::Columns(n) => &n.children,
            Node::Card(n) => &n.children,
            Node::Section(n) => &n.children,
            Node::Form(n) => &n.children,
            _ => &[],
        }
    }

    /// The input props of a field node.
    pub fn field(&self) -> Option<&Field> {
        match self {
            Node::TextField(n) => Some(&n.field),
            Node::TextArea(n) => Some(&n.field),
            Node::Checkbox(n) | Node::Switch(n) => Some(&n.field),
            Node::Select(n) => Some(&n.field),
            Node::Segmented(n) => Some(&n.field),
            Node::Checklist(n) => Some(&n.field),
            Node::DateField(n) => Some(&n.field),
            _ => None,
        }
    }
}

/// A validation failure at `path`, a JSON Pointer into the tree such as
/// `/stack/children/2/button/variant`.
#[derive(Clone, Debug, PartialEq)]
pub struct Error {
    pub path: String,
    pub problem: Problem,
}

impl Error {
    fn new(path: &str, problem: Problem) -> Error {
        Error {
            path: path.to_string(),
            problem,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Problem {
    /// Not JSON; the message names the line and column.
    Json(String),
    TooLarge {
        max: usize,
    },
    /// A node is an object with exactly one key, its kind.
    NotANode,
    UnknownNode(String),
    UnknownProp {
        prop: String,
        allowed: Vec<&'static str>,
    },
    WrongType {
        expected: &'static str,
    },
    Missing,
    /// A label or title is empty; screen readers need one.
    Empty,
    BadChoice {
        value: String,
        allowed: Vec<String>,
    },
    /// Action ids are 1 to 64 lowercase letters, digits, `-`, `_`, `.` and
    /// `:`.
    BadAction,
    OutOfRange {
        min: f64,
        max: f64,
    },
    BadDate,
    /// A table row has another number of cells than there are columns.
    RowLength {
        expected: usize,
    },
    TooDeep {
        max: usize,
    },
    TooManyNodes {
        max: usize,
    },
    TooManyItems {
        max: usize,
    },
    NestedForm,
    /// A row holds only the kinds in `INLINE`.
    NotInline,
    /// An input inside a form needs a `name`.
    NeedsName,
    DuplicateName(String),
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Problem::Json(e) => write!(f, "not valid JSON: {e}"),
            Problem::TooLarge { max } => write!(f, "the tree is larger than {max} bytes"),
            Problem::NotANode => write!(f, "a node is an object with one key, its kind"),
            Problem::UnknownNode(kind) => {
                write!(f, "unknown node {kind:?}; nodes are {}", KINDS.join(", "))
            }
            Problem::UnknownProp { prop, allowed } => {
                write!(f, "unknown prop {prop:?}; allowed: {}", allowed.join(", "))
            }
            Problem::WrongType { expected } => write!(f, "expected {expected}"),
            Problem::Missing => write!(f, "required"),
            Problem::Empty => write!(f, "must not be empty"),
            Problem::BadChoice { value, allowed } => {
                write!(f, "{value:?} is not one of {}", allowed.join(", "))
            }
            Problem::BadAction => write!(
                f,
                "an action is 1 to 64 lowercase letters, digits, '-', '_', '.' and ':'"
            ),
            Problem::OutOfRange { min, max } => write!(f, "must be from {min} to {max}"),
            Problem::BadDate => write!(f, "expected a date as YYYY-MM-DD"),
            Problem::RowLength { expected } => write!(f, "expected {expected} cells"),
            Problem::TooDeep { max } => write!(f, "nodes nest at most {max} deep"),
            Problem::TooManyNodes { max } => write!(f, "a tree has at most {max} nodes"),
            Problem::TooManyItems { max } => write!(f, "a list has at most {max} items"),
            Problem::NestedForm => write!(f, "a form cannot be inside another form"),
            Problem::NotInline => write!(f, "a row holds only {}", INLINE.join(", ")),
            Problem::NeedsName => write!(f, "an input inside a form needs a name"),
            Problem::DuplicateName(name) => write!(f, "the form already has a field {name:?}"),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let path = if self.path.is_empty() {
            "/"
        } else {
            &self.path
        };
        write!(f, "{path}: {}", self.problem)
    }
}

impl std::error::Error for Error {}

type Result<T> = std::result::Result<T, Error>;

fn pointer(path: &str, key: &str) -> String {
    format!("{path}/{}", key.replace('~', "~0").replace('/', "~1"))
}

/// The field names of the form being read, if any.
type FormNames = Option<Vec<String>>;

fn node(
    value: &Value,
    path: String,
    depth: usize,
    count: &mut usize,
    form: &mut FormNames,
) -> Result<Node> {
    if depth > MAX_DEPTH {
        return Err(Error::new(&path, Problem::TooDeep { max: MAX_DEPTH }));
    }
    *count += 1;
    if *count > MAX_NODES {
        return Err(Error::new(&path, Problem::TooManyNodes { max: MAX_NODES }));
    }
    let (kind, props) = match value.as_object() {
        Some(map) if map.len() == 1 => map.iter().next().expect("one key"),
        _ => return Err(Error::new(&path, Problem::NotANode)),
    };
    let path = pointer(&path, kind);
    let Some(kind) = KINDS.iter().copied().find(|k| k == kind) else {
        return Err(Error::new(&path, Problem::UnknownNode(kind.clone())));
    };
    let Some(map) = props.as_object() else {
        return Err(Error::new(
            &path,
            Problem::WrongType {
                expected: "an object of props",
            },
        ));
    };
    let mut p = Props::new(path, map);
    let node = match kind {
        "stack" => Node::Stack(Stack {
            children: p.children(depth, count, form)?,
        }),
        "row" => {
            let wraps = p.flag("wraps")?;
            let children = p.children(depth, count, form)?;
            if let Some((i, child)) = children
                .iter()
                .enumerate()
                .find(|(_, c)| !INLINE.contains(&c.kind()))
            {
                let at = pointer(&pointer(&p.at("children"), &i.to_string()), child.kind());
                return Err(Error::new(&at, Problem::NotInline));
            }
            Node::Row(Row { wraps, children })
        }
        "columns" => Node::Columns(Columns {
            children: p.children(depth, count, form)?,
        }),
        "card" => Node::Card(Card {
            title: p.label("title")?,
            soft: p.flag("soft")?,
            children: p.children(depth, count, form)?,
        }),
        "section" => Node::Section(Section {
            title: p.label("title")?,
            count: p.text("count")?,
            children: p.children(depth, count, form)?,
        }),
        "form" => {
            if form.is_some() {
                return Err(Error::new(&p.path, Problem::NestedForm));
            }
            let label = p.label("label")?;
            let action = p.required_action("action")?;
            let submit = p.string("submit")?.unwrap_or_else(|| "Save".to_string());
            let cancel_label = p.string("cancel-label")?;
            let cancel = match (p.action("cancel")?, cancel_label) {
                (Some(action), label) => {
                    Some((label.unwrap_or_else(|| "Cancel".to_string()), action))
                }
                (None, Some(_)) => return Err(Error::new(&p.at("cancel"), Problem::Missing)),
                (None, None) => None,
            };
            let error = p.text("error")?;
            let mut names = Some(Vec::new());
            let children = p.children(depth, count, &mut names)?;
            Node::Form(Form {
                label,
                action,
                submit,
                cancel,
                error,
                children,
            })
        }
        "heading" => Node::Heading(Heading {
            text: p.label("text")?,
            level: p.int("level", 1, 3)?.unwrap_or(1),
        }),
        "text" => Node::Text(Text {
            text: p.label("text")?,
            tone: p.choice("tone", TEXT_TONES)?.unwrap_or(TextTone::Normal),
            style: p.choice("style", TEXT_STYLES)?.unwrap_or(TextStyle::Body),
            max_lines: p.int("max-lines", 1, 100)?.unwrap_or(0),
        }),
        "button" => Node::Button(Button {
            label: p.label("label")?,
            variant: p
                .choice("variant", BUTTON_VARIANTS)?
                .unwrap_or(ButtonVariant::Default),
            size: p.choice("size", SIZES)?.unwrap_or(ControlSize::Medium),
            icon: p.choice("icon", ICONS)?.unwrap_or(IconName::None),
            disabled: p.flag("disabled")?,
            on: p.on()?,
        }),
        "action-bar" => Node::ActionBar(ActionBar {
            label: p.label("label")?,
            actions: p.items("actions", "an action", |a| {
                Ok(BarAction {
                    label: a.label("label")?,
                    icon: a.choice("icon", ICONS)?.unwrap_or(IconName::None),
                    collapse: a
                        .choice("collapse", COLLAPSES)?
                        .unwrap_or(Collapse::Compact),
                    primary: a.flag("primary")?,
                    danger: a.flag("danger")?,
                    disabled: a.flag("disabled")?,
                    on: a.on()?,
                })
            })?,
        }),
        "back-button" => Node::BackButton(BackButton {
            label: p.string("label")?.unwrap_or_else(|| "Back".to_string()),
            on: p.on()?,
        }),
        "link" => Node::Link(Link {
            label: p.label("label")?,
            kind: p.choice("kind", LINK_KINDS)?.unwrap_or(LinkKind::Note),
            url: p.text("url")?,
            on: p.on()?,
        }),
        "badge" => Node::Badge(Badge {
            label: p.label("label")?,
            tone: p.choice("tone", BADGE_TONES)?.unwrap_or(BadgeTone::Neutral),
        }),
        "chip" => Node::Chip(Chip {
            label: p.label("label")?,
            kind: p.choice("kind", CHIP_KINDS)?.unwrap_or(ChipKind::Plain),
            count: p.text("count")?,
            on: p.optional_on()?,
        }),
        "notice" => Node::Notice(Notice {
            text: p.label("text")?,
            heading: p.text("heading")?,
            kind: p.choice("kind", NOTICE_KINDS)?.unwrap_or(NoticeKind::Error),
        }),
        "empty" => {
            let text = p.text("text")?;
            let kind = p.choice("kind", EMPTY_KINDS)?.unwrap_or(EmptyKind::Empty);
            let label = p.string("button")?;
            let button = match (label, p.optional_on()?) {
                (Some(label), Some(on)) if !label.trim().is_empty() => Some((label, on)),
                (Some(_), Some(_)) => return Err(Error::new(&p.at("button"), Problem::Empty)),
                (None, None) => None,
                (None, Some(_)) => return Err(Error::new(&p.at("button"), Problem::Missing)),
                (Some(_), None) => return Err(Error::new(&p.at("action"), Problem::Missing)),
            };
            Node::Empty(Empty { text, kind, button })
        }
        "loading" => Node::Loading(Loading {
            text: p.string("text")?.unwrap_or_else(|| "Loading".to_string()),
        }),
        "separator" => Node::Separator,
        "progress" => {
            let label = p.label("label")?;
            let max = p.number("max")?.unwrap_or(100.0);
            if max <= 0.0 {
                return Err(Error::new(
                    &p.at("max"),
                    Problem::OutOfRange {
                        min: f64::MIN_POSITIVE,
                        max: f64::MAX,
                    },
                ));
            }
            let value = p.required_number("value")?;
            Node::Progress(Progress {
                label,
                value,
                max,
                text: p.text("text")?,
            })
        }
        "stat" => Node::Stat(Stat {
            label: p.label("label")?,
            value: p.label("value")?,
            hint: p.text("hint")?,
        }),
        "chart" => Node::Chart(Chart {
            label: p.label("label")?,
            kind: p.choice("kind", CHART_KINDS)?.unwrap_or(ChartKind::Bar),
            summary: p.text("summary")?,
            points: p.items("points", "a point", |q| {
                Ok(Point {
                    label: q.label("label")?,
                    value: q.required_number("value")?,
                    shown: q.text("shown")?,
                })
            })?,
        }),
        "facts" => Node::Facts(Facts {
            label: p.label("label")?,
            inline: p.flag("inline")?,
            items: p.items("items", "a fact", |q| {
                Ok((q.label("term")?, q.text("value")?))
            })?,
        }),
        "table" => {
            let label = p.label("label")?;
            let columns = p.items("columns", "a column", |q| {
                Ok(Column {
                    title: q.label("title")?,
                    end: q.flag("end")?,
                })
            })?;
            let rows = p.rows("rows", columns.len())?;
            let action = p.action("action")?;
            let values = p.strings("values")?;
            if !values.is_empty() && values.len() != rows.len() {
                return Err(Error::new(
                    &p.at("values"),
                    Problem::RowLength {
                        expected: rows.len(),
                    },
                ));
            }
            Node::Table(Table {
                label,
                columns,
                rows,
                action,
                values,
            })
        }
        "list" => Node::List(List {
            label: p.label("label")?,
            items: p.items("items", "a list item", |q| {
                Ok(ListItem {
                    title: q.label("title")?,
                    subtitle: q.text("subtitle")?,
                    trailing: q.text("trailing")?,
                    initials: q.text("initials")?,
                    value: q.text("value")?,
                })
            })?,
            empty: p.text("empty")?,
            action: p.action("action")?,
        }),
        "tabs" => {
            let label = p.label("label")?;
            let items = p.items("items", "a tab", |q| {
                Ok(Tab {
                    label: q.label("label")?,
                    value: q.text("value")?,
                    count: q.text("count")?,
                })
            })?;
            let selected = p.text("selected")?;
            if !selected.is_empty() && !items.iter().any(|t| t.value == selected) {
                let allowed = items.iter().map(|t| t.value.clone()).collect();
                return Err(Error::new(
                    &p.at("selected"),
                    Problem::BadChoice {
                        value: selected,
                        allowed,
                    },
                ));
            }
            Node::Tabs(Tabs {
                label,
                items,
                selected,
                action: p.required_action("action")?,
            })
        }
        "text-field" => Node::TextField(TextField {
            field: p.field(true, true)?,
            kind: p.choice("kind", TEXT_KINDS)?.unwrap_or(TextKind::Text),
            value: p.text("value")?,
            placeholder: p.text("placeholder")?,
            unit: p.text("unit")?,
        }),
        "text-area" => Node::TextArea(TextArea {
            field: p.field(true, true)?,
            value: p.text("value")?,
            placeholder: p.text("placeholder")?,
            mono: p.flag("mono")?,
        }),
        "checkbox" | "switch" => {
            let toggle = Toggle {
                field: p.field(true, false)?,
                checked: p.flag("checked")?,
            };
            if kind == "checkbox" {
                Node::Checkbox(toggle)
            } else {
                Node::Switch(toggle)
            }
        }
        "select" => {
            let field = p.field(true, true)?;
            let options = p.choices()?;
            let selected = p.chosen(&options)?;
            Node::Select(Select {
                field,
                options,
                selected,
            })
        }
        "segmented" => {
            let field = p.field(false, false)?;
            let options = p.choices()?;
            if options.is_empty() {
                return Err(Error::new(&p.at("options"), Problem::Missing));
            }
            let selected = p.chosen(&options)?.unwrap_or(0);
            Node::Segmented(Segmented {
                field,
                options,
                selected,
            })
        }
        "checklist" => {
            let field = p.field(false, false)?;
            let mut checked = Vec::new();
            let options = p.items("options", "an option", |q| {
                let choice = Choice {
                    value: q.text("value")?,
                    label: q.label("label")?,
                };
                checked.push(q.flag("checked")?);
                Ok(choice)
            })?;
            Node::Checklist(Checklist {
                field,
                options,
                checked,
            })
        }
        "date-field" => Node::DateField(DateField {
            field: p.field(true, true)?,
            value: p.date("value")?,
        }),
        _ => unreachable!("every kind in KINDS is handled"),
    };
    let path = p.path.clone();
    p.finish()?;
    if let Some(field) = node.field()
        && let Some(names) = form.as_mut()
    {
        let Some(name) = &field.name else {
            return Err(Error::new(&path, Problem::NeedsName));
        };
        if names.contains(name) {
            return Err(Error::new(
                &pointer(&path, "name"),
                Problem::DuplicateName(name.clone()),
            ));
        }
        names.push(name.clone());
    }
    Ok(node)
}

/// Reads the props of one node or list item, remembering which keys it
/// asked for so `finish` can reject the rest.
struct Props<'a> {
    path: String,
    map: &'a Map<String, Value>,
    allowed: Vec<&'static str>,
}

impl<'a> Props<'a> {
    fn new(path: String, map: &'a Map<String, Value>) -> Props<'a> {
        Props {
            path,
            map,
            allowed: Vec::new(),
        }
    }

    fn at(&self, key: &str) -> String {
        pointer(&self.path, key)
    }

    fn get(&mut self, key: &'static str) -> Option<&'a Value> {
        self.allowed.push(key);
        self.map.get(key).filter(|v| !v.is_null())
    }

    fn wrong(&self, key: &str, expected: &'static str) -> Error {
        Error::new(&self.at(key), Problem::WrongType { expected })
    }

    fn string(&mut self, key: &'static str) -> Result<Option<String>> {
        match self.get(key) {
            None => Ok(None),
            Some(Value::String(s)) => Ok(Some(s.clone())),
            Some(_) => Err(self.wrong(key, "a string")),
        }
    }

    fn text(&mut self, key: &'static str) -> Result<String> {
        Ok(self.string(key)?.unwrap_or_default())
    }

    /// A required, non-empty string.
    fn label(&mut self, key: &'static str) -> Result<String> {
        match self.string(key)? {
            None => Err(Error::new(&self.at(key), Problem::Missing)),
            Some(s) if s.trim().is_empty() => Err(Error::new(&self.at(key), Problem::Empty)),
            Some(s) => Ok(s),
        }
    }

    fn flag(&mut self, key: &'static str) -> Result<bool> {
        match self.get(key) {
            None => Ok(false),
            Some(Value::Bool(b)) => Ok(*b),
            Some(_) => Err(self.wrong(key, "true or false")),
        }
    }

    fn number(&mut self, key: &'static str) -> Result<Option<f64>> {
        match self.get(key) {
            None => Ok(None),
            Some(v) => v
                .as_f64()
                .filter(|n| n.is_finite())
                .map(Some)
                .ok_or_else(|| self.wrong(key, "a number")),
        }
    }

    fn required_number(&mut self, key: &'static str) -> Result<f64> {
        self.number(key)?
            .ok_or_else(|| Error::new(&self.at(key), Problem::Missing))
    }

    fn int(&mut self, key: &'static str, min: i32, max: i32) -> Result<Option<i32>> {
        let Some(v) = self.get(key) else {
            return Ok(None);
        };
        let n = v
            .as_i64()
            .ok_or_else(|| self.wrong(key, "a whole number"))?;
        match i32::try_from(n) {
            Ok(n) if (min..=max).contains(&n) => Ok(Some(n)),
            _ => Err(Error::new(
                &self.at(key),
                Problem::OutOfRange {
                    min: min.into(),
                    max: max.into(),
                },
            )),
        }
    }

    fn choice<T: Copy>(&mut self, key: &'static str, table: &[(&str, T)]) -> Result<Option<T>> {
        let Some(name) = self.string(key)? else {
            return Ok(None);
        };
        match table.iter().find(|(n, _)| *n == name) {
            Some((_, value)) => Ok(Some(*value)),
            None => Err(Error::new(
                &self.at(key),
                Problem::BadChoice {
                    value: name,
                    allowed: table.iter().map(|(n, _)| n.to_string()).collect(),
                },
            )),
        }
    }

    fn action(&mut self, key: &'static str) -> Result<Option<String>> {
        let Some(action) = self.string(key)? else {
            return Ok(None);
        };
        let valid = (1..=64).contains(&action.len())
            && action
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"-_.:".contains(&b));
        if valid {
            Ok(Some(action))
        } else {
            Err(Error::new(&self.at(key), Problem::BadAction))
        }
    }

    fn required_action(&mut self, key: &'static str) -> Result<String> {
        self.action(key)?
            .ok_or_else(|| Error::new(&self.at(key), Problem::Missing))
    }

    fn on(&mut self) -> Result<On> {
        Ok(On {
            action: self.required_action("action")?,
            value: self.text("value")?,
        })
    }

    fn optional_on(&mut self) -> Result<Option<On>> {
        let action = self.action("action")?;
        let value = self.text("value")?;
        Ok(action.map(|action| On { action, value }))
    }

    fn array(&mut self, key: &'static str) -> Result<&'a [Value]> {
        match self.get(key) {
            None => Ok(&[]),
            Some(Value::Array(items)) if items.len() > MAX_ITEMS => Err(Error::new(
                &self.at(key),
                Problem::TooManyItems { max: MAX_ITEMS },
            )),
            Some(Value::Array(items)) => Ok(items),
            Some(_) => Err(self.wrong(key, "a list")),
        }
    }

    /// A list of objects, each read by `read` and checked for unknown props.
    fn items<T>(
        &mut self,
        key: &'static str,
        what: &'static str,
        mut read: impl FnMut(&mut Props<'a>) -> Result<T>,
    ) -> Result<Vec<T>> {
        let base = self.at(key);
        self.array(key)?
            .iter()
            .enumerate()
            .map(|(i, item)| {
                let path = pointer(&base, &i.to_string());
                let Some(map) = item.as_object() else {
                    return Err(Error::new(&path, Problem::WrongType { expected: what }));
                };
                let mut props = Props::new(path, map);
                let value = read(&mut props)?;
                props.finish()?;
                Ok(value)
            })
            .collect()
    }

    fn strings(&mut self, key: &'static str) -> Result<Vec<String>> {
        let base = self.at(key);
        self.array(key)?
            .iter()
            .enumerate()
            .map(|(i, v)| match v {
                Value::String(s) => Ok(s.clone()),
                _ => Err(Error::new(
                    &pointer(&base, &i.to_string()),
                    Problem::WrongType {
                        expected: "a string",
                    },
                )),
            })
            .collect()
    }

    fn rows(&mut self, key: &'static str, columns: usize) -> Result<Vec<Vec<String>>> {
        let base = self.at(key);
        self.array(key)?
            .iter()
            .enumerate()
            .map(|(i, row)| {
                let path = pointer(&base, &i.to_string());
                let cells = row.as_array().ok_or_else(|| {
                    Error::new(
                        &path,
                        Problem::WrongType {
                            expected: "a list of cells",
                        },
                    )
                })?;
                if cells.len() != columns {
                    return Err(Error::new(&path, Problem::RowLength { expected: columns }));
                }
                cells
                    .iter()
                    .enumerate()
                    .map(|(j, cell)| {
                        cell.as_str().map(str::to_string).ok_or_else(|| {
                            Error::new(
                                &pointer(&path, &j.to_string()),
                                Problem::WrongType {
                                    expected: "a string",
                                },
                            )
                        })
                    })
                    .collect()
            })
            .collect()
    }

    fn choices(&mut self) -> Result<Vec<Choice>> {
        self.items("options", "an option", |q| {
            Ok(Choice {
                value: q.text("value")?,
                label: q.label("label")?,
            })
        })
    }

    /// The index of the option whose value is the `value` prop.
    fn chosen(&mut self, options: &[Choice]) -> Result<Option<usize>> {
        let Some(value) = self.string("value")? else {
            return Ok(None);
        };
        match options.iter().position(|o| o.value == value) {
            Some(i) => Ok(Some(i)),
            None => Err(Error::new(
                &self.at("value"),
                Problem::BadChoice {
                    value,
                    allowed: options.iter().map(|o| o.value.clone()).collect(),
                },
            )),
        }
    }

    fn date(&mut self, key: &'static str) -> Result<Option<(i32, i32, i32)>> {
        let Some(text) = self.string(key)? else {
            return Ok(None);
        };
        parse_date(&text)
            .map(Some)
            .ok_or_else(|| Error::new(&self.at(key), Problem::BadDate))
    }

    fn field(&mut self, hint: bool, required: bool) -> Result<Field> {
        let mut field = Field {
            name: self.string("name")?,
            label: self.label("label")?,
            error: self.text("error")?,
            disabled: self.flag("disabled")?,
            action: self.action("action")?,
            ..Field::default()
        };
        if hint {
            field.hint = self.text("hint")?;
        }
        if required {
            field.required = self.flag("required")?;
        }
        if field.name.as_ref().is_some_and(|n| n.is_empty()) {
            return Err(Error::new(&self.at("name"), Problem::Empty));
        }
        Ok(field)
    }

    fn children(
        &mut self,
        depth: usize,
        count: &mut usize,
        form: &mut FormNames,
    ) -> Result<Vec<Node>> {
        let base = self.at("children");
        self.array("children")?
            .iter()
            .enumerate()
            .map(|(i, child)| {
                node(
                    child,
                    pointer(&base, &i.to_string()),
                    depth + 1,
                    count,
                    form,
                )
            })
            .collect()
    }

    fn finish(self) -> Result<()> {
        let unknown = self
            .map
            .keys()
            .filter(|k| !self.allowed.contains(&k.as_str()))
            .min();
        match unknown {
            None => Ok(()),
            Some(prop) => {
                let mut allowed = self.allowed;
                allowed.sort_unstable();
                allowed.dedup();
                Err(Error::new(
                    &pointer(&self.path, prop),
                    Problem::UnknownProp {
                        prop: prop.clone(),
                        allowed,
                    },
                ))
            }
        }
    }
}

/// "YYYY-MM-DD" as a real calendar day.
pub(crate) fn parse_date(text: &str) -> Option<(i32, i32, i32)> {
    let mut parts = text.split('-');
    let (y, m, d) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || y.len() != 4 || m.len() != 2 || d.len() != 2 {
        return None;
    }
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !(digits(y) && digits(m) && digits(d)) {
        return None;
    }
    let (y, m, d): (i32, i32, i32) = (y.parse().ok()?, m.parse().ok()?, d.parse().ok()?);
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return None,
    };
    (y >= 1 && (1..=days).contains(&d)).then_some((y, m, d))
}

const BUTTON_VARIANTS: &[(&str, ButtonVariant)] = &[
    ("default", ButtonVariant::Default),
    ("primary", ButtonVariant::Primary),
    ("quiet", ButtonVariant::Quiet),
    ("danger", ButtonVariant::Danger),
    ("link", ButtonVariant::Link),
];

const SIZES: &[(&str, ControlSize)] = &[
    ("small", ControlSize::Small),
    ("medium", ControlSize::Medium),
    ("large", ControlSize::Large),
];

const COLLAPSES: &[(&str, Collapse)] = &[
    ("compact", Collapse::Compact),
    ("medium", Collapse::Medium),
    ("never", Collapse::Never),
];

const ICONS: &[(&str, IconName)] = &[
    ("none", IconName::None),
    ("check", IconName::Check),
    ("minus", IconName::Minus),
    ("plus", IconName::Plus),
    ("x", IconName::X),
    ("chevron-left", IconName::ChevronLeft),
    ("chevron-right", IconName::ChevronRight),
    ("chevron-down", IconName::ChevronDown),
    ("chevron-up", IconName::ChevronUp),
    ("search", IconName::Search),
    ("calendar", IconName::Calendar),
    ("clock", IconName::Clock),
    ("more", IconName::More),
    ("eye", IconName::Eye),
    ("eye-off", IconName::EyeOff),
    ("image", IconName::Image),
    ("trash", IconName::Trash),
    ("dot", IconName::Dot),
    ("arrow-left", IconName::ArrowLeft),
    ("arrow-right", IconName::ArrowRight),
    ("file", IconName::File),
    ("folder", IconName::Folder),
    ("inbox", IconName::Inbox),
    ("home", IconName::Home),
    ("hash", IconName::Hash),
    ("menu", IconName::Menu),
];

const TEXT_KINDS: &[(&str, TextKind)] = &[
    ("text", TextKind::Text),
    ("email", TextKind::Email),
    ("url", TextKind::Url),
    ("password", TextKind::Password),
    ("number", TextKind::Number),
];

const TEXT_TONES: &[(&str, TextTone)] = &[
    ("normal", TextTone::Normal),
    ("muted", TextTone::Muted),
    ("danger", TextTone::Danger),
    ("ok", TextTone::Ok),
];

const TEXT_STYLES: &[(&str, TextStyle)] = &[
    ("body", TextStyle::Body),
    ("lede", TextStyle::Lede),
    ("mono", TextStyle::Mono),
    ("pre", TextStyle::Pre),
    ("hint", TextStyle::Hint),
    ("eyebrow", TextStyle::Eyebrow),
];

const BADGE_TONES: &[(&str, BadgeTone)] = &[
    ("neutral", BadgeTone::Neutral),
    ("success", BadgeTone::Success),
    ("warning", BadgeTone::Warning),
    ("error", BadgeTone::Error),
];

// `project` needs a colour and `add` is the app's own chip; neither is
// offered to extensions.
const CHIP_KINDS: &[(&str, ChipKind)] = &[
    ("plain", ChipKind::Plain),
    ("tag", ChipKind::Tag),
    ("quiet", ChipKind::Quiet),
];

const LINK_KINDS: &[(&str, LinkKind)] = &[
    ("note", LinkKind::Note),
    ("record", LinkKind::Record),
    ("url", LinkKind::Url),
];

const NOTICE_KINDS: &[(&str, NoticeKind)] = &[
    ("ok", NoticeKind::Ok),
    ("warning", NoticeKind::Warning),
    ("error", NoticeKind::Error),
];

const EMPTY_KINDS: &[(&str, EmptyKind)] = &[
    ("empty", EmptyKind::Empty),
    ("loading", EmptyKind::Loading),
    ("error", EmptyKind::Error),
    ("deleted", EmptyKind::Deleted),
];

const CHART_KINDS: &[(&str, ChartKind)] = &[
    ("bar", ChartKind::Bar),
    ("line", ChartKind::Line),
    ("spark", ChartKind::Spark),
];
