//! What an extension can show: a JSON tree of kit components, validated into
//! a `Node`, shown by an `ExtensionView` through `ExtensionHost`, and placed
//! in the app's menus, palette, toolbars, dialogs, settings and tiles through
//! `Slots`.
//!
//! Props name variants, tokens, labels and values only; an extension cannot
//! set a colour, size or font.

mod render;
mod schema;
mod slots;

pub use render::{Event, ExtensionHost};
pub use schema::{
    ActionBar, BackButton, Badge, BarAction, Button, Card, Chart, Checklist, Chip, Choice, Column,
    Columns, DateField, Empty, Error, Facts, Field, Form, Heading, INLINE, KINDS, Link, List,
    ListItem, Loading, Node, Notice, On, Point, Problem, Progress, Row, Section, Segmented, Select,
    Stack, Stat, Tab, Table, Tabs, Text, TextArea, TextField, Toggle,
};
pub use slots::{Contribution, Entry, Slot, SlotError, Slots};

/// The vocabulary's version. A new node, prop or choice bumps the minor
/// version; removing or changing one bumps the major version.
pub const VERSION: &str = "1.0.0";

/// How deep nodes nest, the root being depth 1. `ExtensionView` shows this
/// many levels.
pub const MAX_DEPTH: usize = 6;

/// Nodes in one tree.
pub const MAX_NODES: usize = 500;

/// Items in one list prop, such as a table's rows or a select's options.
pub const MAX_ITEMS: usize = 500;

pub const MAX_JSON_BYTES: usize = 1 << 20;
