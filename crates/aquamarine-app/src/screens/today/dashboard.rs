//! The arrangement of Today's cards, saved as the `today_dashboard`
//! preference: `{"cards": [{"kind": "summary", "wide": true}, ...]}`, as
//! `clients/app/src/today_dashboard.ts` keeps it. A widget card for a
//! record also holds `page_id`, `task_id` or `routine_id`.

use serde_json::{Map, Value, json};

pub(super) const PREFERENCE: &str = "today_dashboard";

/// The record a widget shows, picked when the card is added.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Needs {
    Page,
    Task,
    Routine,
}

impl Needs {
    pub(super) fn field(self) -> &'static str {
        match self {
            Needs::Page => "page_id",
            Needs::Task => "task_id",
            Needs::Routine => "routine_id",
        }
    }
}

pub(super) struct Kind {
    pub kind: &'static str,
    pub name: &'static str,
    pub needs: Option<Needs>,
}

const fn kind(kind: &'static str, name: &'static str, needs: Option<Needs>) -> Kind {
    Kind { kind, name, needs }
}

/// Today's own cards, then the pane widgets that make sense here, in the
/// order "Add card" lists them. The table of contents, links and screen
/// widgets follow the open note, so they are left out.
pub(super) const KINDS: [Kind; 15] = [
    kind("summary", "Task summary", None),
    kind("next", "Next up", None),
    kind("schedule", "Schedule", None),
    kind("due", "Due today", None),
    kind("overdue", "Overdue", None),
    kind("routines", "Routines", None),
    kind("week", "This week", None),
    kind("calendar", "Calendar", None),
    kind("tasks", "Task list", None),
    kind("note", "Note", Some(Needs::Page)),
    kind("task", "Task", Some(Needs::Task)),
    kind("routine", "Routine", Some(Needs::Routine)),
    kind("counts", "Counts", None),
    kind("recent", "Recent pages", None),
    kind("tags", "Tags", None),
];

const EXCLUDED: [&str; 3] = ["toc", "links", "screen"];

pub(super) fn find(kind: &str) -> Option<&'static Kind> {
    KINDS.iter().find(|k| k.kind == kind)
}

pub(super) fn default_cards() -> Vec<Value> {
    vec![
        json!({ "kind": "summary", "wide": true }),
        json!({ "kind": "next", "wide": true }),
        json!({ "kind": "schedule", "wide": false }),
        json!({ "kind": "due", "wide": false }),
        json!({ "kind": "overdue", "wide": false }),
        json!({ "kind": "routines", "wide": false }),
        json!({ "kind": "week", "wide": true }),
    ]
}

/// The saved cards; a missing or malformed preference gives the default
/// set. Fields this client does not know are kept.
pub(super) fn read(preferences: Option<&Map<String, Value>>) -> Vec<Value> {
    let Some(cards) = preferences
        .and_then(|p| p.get(PREFERENCE))
        .and_then(|d| d.get("cards"))
        .and_then(Value::as_array)
    else {
        return default_cards();
    };
    cards
        .iter()
        .filter(|c| {
            c.get("kind")
                .and_then(Value::as_str)
                .is_some_and(|k| !EXCLUDED.contains(&k))
        })
        .map(|c| {
            let mut c = c.clone();
            let wide = c.get("wide") == Some(&Value::Bool(true));
            c["wide"] = Value::Bool(wide);
            c
        })
        .collect()
}

pub(super) fn preference(cards: Vec<Value>) -> Map<String, Value> {
    let mut map = Map::new();
    map.insert(PREFERENCE.into(), json!({ "cards": cards }));
    map
}

pub(super) fn kind_of(card: &Value) -> &str {
    card.get("kind").and_then(Value::as_str).unwrap_or("")
}

pub(super) fn wide(card: &Value) -> bool {
    card.get("wide") == Some(&Value::Bool(true))
}

pub(super) fn record(card: &Value, needs: Needs) -> &str {
    card.get(needs.field())
        .and_then(Value::as_str)
        .unwrap_or("")
}

/// Moves card `from` to the place `to` counts in the list before the move:
/// `to` past `from` lands after the card at `to - 1`.
pub(super) fn move_card(cards: &mut Vec<Value>, from: usize, to: usize) {
    if from >= cards.len() {
        return;
    }
    let card = cards.remove(from);
    let to = if to > from { to - 1 } else { to };
    cards.insert(to.min(cards.len()), card);
}

/// Adds the week card at the end when there is none.
pub(super) fn with_week(cards: &mut Vec<Value>) -> bool {
    if cards.iter().any(|c| kind_of(c) == "week") {
        return false;
    }
    cards.push(json!({ "kind": "week", "wide": true }));
    true
}
