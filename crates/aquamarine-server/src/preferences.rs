//! Preferences as `Account::Preferences#preference` reads them: the stored
//! value or the default, cast by kind. Look, layout, click, report email
//! and notification keys are each member's own and live in `memberships.preferences`; the
//! rest belong to the workspace and live in `accounts.preferences`.
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{ai_hours, time};

/// The stored preferences of workspace `account`, which must exist.
pub(crate) async fn of_account(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<Value, sqlx::Error> {
    sqlx::query_scalar("SELECT preferences FROM accounts WHERE id = $1")
        .bind(account)
        .fetch_one(conn)
        .await
}

/// The preferences of member `user` of workspace `account`: the workspace's
/// with their own.
pub(crate) async fn of_member(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Value, sqlx::Error> {
    let workspace = of_account(conn, account).await?;
    Ok(merge(&workspace, &own(conn, account, user).await?))
}

/// The keys member `user` of workspace `account` stored for themselves;
/// null when they are no member.
pub(crate) async fn own(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Value, sqlx::Error> {
    let member: Option<Value> = sqlx::query_scalar(
        "SELECT preferences FROM memberships WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_optional(conn)
    .await?;
    Ok(member.unwrap_or(Value::Null))
}

/// The keys each member sets for themselves.
const MEMBER_KEYS: &[&str] = &[
    "theme",
    "accent",
    "font",
    "density",
    "text_size",
    "panels",
    "tabs",
    "start_page",
    "task_view",
    "custom_css",
    "custom_css_in_extensions",
    "double_click_new_tab",
    "double_click_ms",
    "task_filter",
    "layout",
    "today_dashboard",
    "theme_tokens",
    "theme_style",
    "themes",
    "journal_swept_on",
    "daily_report_email",
    "weekly_report_email",
    "sidebar",
    "extensions",
    "extension_state",
    "workflow_fallback",
    "ask_model",
    "task_owner",
    "ai_after_outside_send",
    "ai_after_sealed_send",
    "quiet_hours",
    "quiet_start",
    "quiet_end",
    "digest",
    "digest_at",
    "event_reminder",
    "saved_views",
    "shortcuts",
    "idle_minutes",
    "workflow_token_cap",
    "workflow_daily_runs",
    "background_paused",
    "interruption_budget",
    "ai_price_input",
    "ai_price_output",
    "suggest_tiers",
    "suggest_off_offered",
    "trust_after",
    "focus_floor_hours",
    "ask_task_actuals",
    "asks_dates",
    "asks_people",
    "asks_periods",
    "questions_about_me",
    "memory_tidy",
    "note_conflicts",
    "fact_look",
    ai_hours::START,
    ai_hours::END,
];

pub(crate) fn member_key(key: &str) -> bool {
    MEMBER_KEYS.contains(&key)
}

/// One stored hash: the workspace's keys from `workspace` and the member's
/// keys from `member`.
pub(crate) fn merge(workspace: &Value, member: &Value) -> Value {
    let mut merged = Map::new();
    for (source, take) in [(workspace, false), (member, true)] {
        if let Value::Object(map) = source {
            merged.extend(
                map.iter()
                    .filter(|(key, _)| member_key(key) == take)
                    .map(|(key, value)| (key.clone(), value.clone())),
            );
        }
    }
    Value::Object(merged)
}

/// [`merge`] undone: the workspace's part, then the member's.
pub(crate) fn split(merged: &Value) -> (Value, Value) {
    let (mut workspace, mut member) = (Map::new(), Map::new());
    if let Value::Object(map) = merged {
        for (key, value) in map {
            let part = if member_key(key) {
                &mut member
            } else {
                &mut workspace
            };
            part.insert(key.clone(), value.clone());
        }
    }
    (Value::Object(workspace), Value::Object(member))
}

const BOOLEANS: &[&str] = &[
    "daily_report_email",
    "weekly_report_email",
    "double_click_new_tab",
    "custom_css_in_extensions",
    "quiet_hours",
    "digest",
    "background_paused",
    "ask_task_actuals",
    "asks_dates",
    "asks_people",
    "asks_periods",
    "questions_about_me",
    "memory_tidy",
    "note_conflicts",
    "fact_look",
];
const INTEGERS: &[&str] = &[
    "focus_minutes",
    "default_task_minutes",
    "sync_interval_minutes",
    "double_click_ms",
    "idle_minutes",
    "workflow_token_cap",
    "workflow_daily_runs",
    "interruption_budget",
    "trust_after",
    "focus_floor_hours",
];
const LISTS: &[&str] = &["work_days"];
/// Hash preferences; only the task filter has a fixed set of keys.
const HASHES: &[(&str, Option<&[&str]>)] = &[
    (
        "task_filter",
        Some(&[
            "status",
            "tag",
            "project_id",
            "when",
            "from",
            "to",
            "by",
            "priority",
            "text",
            "made_by",
        ]),
    ),
    ("layout", None),
    ("today_dashboard", None),
    ("theme_tokens", None),
    ("themes", None),
    ("sidebar", None),
    ("extensions", None),
    ("extension_state", None),
    ("workflow_fallback", None),
    ("saved_views", None),
    ("shortcuts", None),
    ("suggest_tiers", Some(SUGGEST_KINDS)),
    // When the app last offered to turn a kind off. "check" is "Point out
    // mistakes".
    (
        "suggest_off_offered",
        Some(&["link", "task", "event", "note", "person", "file", "check"]),
    ),
];

const SEND_RULES: &[&str] = &["ask", "allow", "block"];

/// The suggestion kinds `suggest_tiers` keeps a tier for, and the tiers.
const SUGGEST_KINDS: &[&str] = &["link", "task", "event", "note", "person", "file"];
pub(crate) const TIERS: &[&str] = &["off", "suggest", "ask", "auto"];

fn default_tiers() -> Value {
    json!({
        "link": "suggest",
        "task": "auto",
        "event": "suggest",
        "note": "suggest",
        "person": "suggest",
        "file": "auto",
    })
}
const JOURNAL_SWEEP: &[&str] = &["off", "17:00", "18:00", "19:00", "20:00", "21:00", "22:00"];

/// How long before an event starts its reminder comes, in minutes.
pub(crate) const EVENT_REMINDER: &[&str] = &["off", "0", "5", "10", "15", "30", "60"];

/// `Account::Preferences::DEFAULTS`, in its order.
fn defaults() -> [(&'static str, Value); 71] {
    [
        ("theme", json!("system")),
        ("accent", json!("orange")),
        ("font", json!("sans")),
        ("density", json!("comfortable")),
        ("text_size", json!("default")),
        ("panels", json!("rounded")),
        ("tabs", json!("text")),
        ("start_page", json!("today")),
        ("task_view", json!("list")),
        ("timezone", json!("UTC")),
        ("week_start", json!("monday")),
        ("time_format", json!("24h")),
        ("date_format", json!("day_month")),
        // How the editor and the AI write links to notes: "[[Note]]", or
        // "[text](Note.md)" for "markdown".
        ("link_style", json!("wikilink")),
        ("work_start", json!("09:00")),
        ("work_end", json!("17:00")),
        (
            "work_days",
            json!(["monday", "tuesday", "wednesday", "thursday", "friday"]),
        ),
        ("focus_minutes", json!(25)),
        ("default_task_minutes", json!(30)),
        ("daily_report_email", json!(false)),
        ("weekly_report_email", json!(false)),
        ("sync_interval_minutes", json!(15)),
        ("double_click_new_tab", json!(false)),
        ("double_click_ms", json!(225)),
        ("custom_css", json!("")),
        ("custom_css_in_extensions", json!(false)),
        ("task_filter", json!({})),
        ("layout", json!({})),
        ("today_dashboard", json!({})),
        ("theme_tokens", json!({})),
        ("theme_style", json!("")),
        ("themes", json!({})),
        // The sidebar's link order, hidden and shown links, and width.
        ("sidebar", json!({})),
        // The extensions the member enabled, by id, with the scopes and
        // source approved; each device turns them on once it has the code.
        // Null until a device first writes it, so a device can tell a list
        // that never synced from one where everything was turned off.
        ("extensions", Value::Null),
        // The hour the capture chat starts listing tasks the day's journal
        // mentions, and the last entry it listed them for.
        ("journal_sweep", json!("18:00")),
        ("journal_swept_on", json!("")),
        // Each extension's small state for the member, by extension id,
        // synced across their devices: what it saved with `state.set`, and
        // what the member answered to its rows in Today's tray.
        ("extension_state", json!({})),
        // "Run workflows while my devices are off", by
        // "<extension_id>|<collection>": false when off, missing when on.
        ("workflow_fallback", json!({})),
        // The member's model that answers on the Search page, by id;
        // blank means their chosen one.
        ("ask_model", json!("")),
        // Whose tasks Lists shows in a shared workspace: the member's own
        // and unassigned ones, or everyone's.
        ("task_owner", json!("mine")),
        // What an agent run may send out after it read text from outside
        // the workspace, and after it read encrypted notes.
        ("ai_after_outside_send", json!("ask")),
        ("ai_after_sealed_send", json!("block")),
        // Notifications that come between `quiet_start` and `quiet_end`
        // wait for the end, in the workspace's zone.
        ("quiet_hours", json!(false)),
        ("quiet_start", json!("22:00")),
        ("quiet_end", json!("07:00")),
        // Notifications that are not urgent wait for one digest a day at
        // `digest_at`.
        ("digest", json!(false)),
        ("digest_at", json!("08:00")),
        ("event_reminder", json!("10")),
        // The member's saved views by id: each one's name, source, kind
        // and settings (`clients/app/src/views/generic/saved.ts`).
        ("saved_views", json!({})),
        // The keys the member chose, by shortcut; "" is off
        // (`clients/app/src/shortcuts.ts`).
        ("shortcuts", json!({})),
        // How long without use of any device before the member counts as
        // away (`presence.rs`).
        ("idle_minutes", json!(120)),
        // The most tokens the member's workflows may use in a calendar
        // month on their own AI key; 0 is no limit. Tool-only workflows
        // use none and keep running.
        ("workflow_token_cap", json!(0)),
        // The most runs a day the member's workflows that use AI may start
        // without being asked; 0 is no limit.
        ("workflow_daily_runs", json!(0)),
        // While true, nothing starts the member's workflows but the member
        // (`routes/workflows.rs`, `begin`).
        ("background_paused", json!(false)),
        // How many times a day agents and workflows may interrupt the
        // member with a system notification (`routes/notifications.rs`).
        ("interruption_budget", json!(3)),
        // What the member's provider charges for a million input and output
        // tokens, as a decimal, for the estimated cost on each run. Blank
        // shows tokens only.
        ("ai_price_input", json!("")),
        ("ai_price_output", json!("")),
        // Per suggestion kind: off, suggest, ask (kept in Needs you when
        // left unanswered) or auto. A kind not stored keeps its default.
        ("suggest_tiers", default_tiers()),
        ("suggest_off_offered", json!({})),
        // After this many accepts of a kind in a row, "Do this without
        // asking" is offered once; 0 never offers it.
        ("trust_after", json!(10)),
        // The hours of Focus blocks a week Week defender keeps on the
        // member's calendar; 0 is off.
        ("focus_floor_hours", json!(6)),
        // Today asks how long a finished task took when focus time does not
        // say.
        ("ask_task_actuals", json!(true)),
        // Whether Needs you asks by itself about dates that come up, about people,
        // goals and projects gone quiet, and about a new month or year.
        ("asks_dates", json!(true)),
        ("asks_people", json!(true)),
        ("asks_periods", json!(true)),
        // Whether the AI asks about the member, at most once a day.
        ("questions_about_me", json!(true)),
        // Whether the AI proposes tidy-ups of the member's "Memory" note.
        ("memory_tidy", json!(false)),
        // Whether the AI proposes changes to lines that a newer note
        // contradicts.
        ("note_conflicts", json!(false)),
        // Whether the AI looks for facts in lines that the rules read nothing
        // from.
        ("fact_look", json!(false)),
        // Between these AI schedules nothing (`ai_hours.rs`); off while one
        // is empty.
        (ai_hours::START, json!("")),
        (ai_hours::END, json!("")),
    ]
}

/// How a request may send a preference: a scalar, a list of scalars, or a
/// hash.
#[derive(Clone, Copy)]
pub(crate) enum Shape {
    Scalar,
    List,
    Hash,
}

/// Every preference name with its shape, in `DEFAULTS` order.
pub(crate) fn shapes() -> impl Iterator<Item = (&'static str, Shape)> {
    defaults().into_iter().map(|(key, _)| {
        let shape = if LISTS.contains(&key) {
            Shape::List
        } else if HASHES.iter().any(|(name, _)| *name == key) {
            Shape::Hash
        } else {
            Shape::Scalar
        };
        (key, shape)
    })
}

/// Every preference, stored or default, keyed by name.
pub fn all(stored: &Value) -> Map<String, Value> {
    defaults()
        .into_iter()
        .map(|(key, default)| {
            let value = stored.get(key).cloned().unwrap_or(default);
            (key.to_string(), cast(key, value))
        })
        .collect()
}

/// One preference, stored or default.
pub fn get(stored: &Value, key: &str) -> Value {
    all(stored).remove(key).unwrap_or(Value::Null)
}

/// Whether `date` falls on one of the "Work days".
pub fn work_day(stored: &Value, date: chrono::NaiveDate) -> bool {
    let name = date.format("%A").to_string().to_lowercase();
    get(stored, "work_days")
        .as_array()
        .is_some_and(|days| days.iter().any(|d| d.as_str() == Some(name.as_str())))
}

fn cast(key: &str, value: Value) -> Value {
    if BOOLEANS.contains(&key) {
        Value::Bool(boolean(&value))
    } else if INTEGERS.contains(&key) {
        json!(integer(&value))
    } else if LISTS.contains(&key) {
        let items = match value {
            Value::Null => vec![],
            Value::Array(items) => items,
            other => vec![other],
        };
        Value::Array(
            items
                .iter()
                .map(text)
                .filter(|s| !s.trim().is_empty())
                .map(Value::String)
                .collect(),
        )
    } else if let Some((_, keys)) = HASHES.iter().find(|(name, _)| *name == key) {
        let map = match value {
            Value::Object(map) => map,
            Value::Null if key == "extensions" => return Value::Null,
            _ if key == "suggest_tiers" => return default_tiers(),
            _ => return json!({}),
        };
        let mut out = match (key, default_tiers()) {
            ("suggest_tiers", Value::Object(defaults)) => defaults,
            _ => Map::new(),
        };
        match keys {
            None => Value::Object(map),
            Some(keys) => {
                out.extend(
                    map.into_iter()
                        .filter(|(k, _)| keys.contains(&k.as_str()))
                        .map(|(k, v)| (k, Value::String(text(&v).chars().take(200).collect()))),
                );
                Value::Object(out)
            }
        }
    } else {
        Value::String(text(&value))
    }
}

/// `write_preference`: stores the value cast as reading casts it.
pub(crate) fn write(stored: &mut Value, key: &str, value: Value) {
    if !stored.is_object() {
        *stored = json!({});
    }
    if let Value::Object(map) = stored {
        map.insert(key.to_string(), cast(key, value));
    }
}

/// Whether a task filter has the key `key`.
pub(crate) fn filters_tasks(key: &str) -> bool {
    let keys = HASHES.iter().find(|(name, _)| *name == "task_filter");
    keys.is_some_and(|(_, keys)| keys.is_some_and(|keys| keys.contains(&key)))
}

/// In a saved view: a number that is new each time the view is changed by its
/// name ([`change_views`]) or by the assistant. An app that sends the whole
/// map copies it as it is, so the map tells which views its sender has seen.
pub(crate) const VIEW_REV: &str = "rev";

pub(crate) fn view_rev() -> i64 {
    time::now().and_utc().timestamp_micros()
}

/// The saved views `stored` with each view that `changes` names changed: the
/// settings given are set, null takes one away, and null for a view deletes
/// it. A change of a view that is gone, which has no `source`, does nothing.
pub(crate) fn change_views(stored: Value, changes: &Map<String, Value>) -> Value {
    let mut views = match stored {
        Value::Object(views) => views,
        _ => Map::new(),
    };
    for (id, change) in changes {
        let Value::Object(settings) = change else {
            if change.is_null() {
                views.remove(id);
            }
            continue;
        };
        let mut view = match views.get(id) {
            Some(Value::Object(view)) => view.clone(),
            _ if settings.get("source").is_some_and(Value::is_object) => Map::new(),
            _ => continue,
        };
        for (key, value) in settings {
            if value.is_null() {
                view.remove(key);
            } else {
                view.insert(key.clone(), value.clone());
            }
        }
        view.insert(VIEW_REV.into(), json!(view_rev()));
        views.insert(id.clone(), Value::Object(view));
    }
    Value::Object(views)
}

/// Whether saving the whole map `sent` would lose a view, or a change of one,
/// that its sender has not seen. An app from before [`change_views`] sends the
/// map, from its own copy.
pub(crate) fn loses_views(stored: &Value, sent: &Value) -> bool {
    let mut views = stored.as_object().into_iter().flatten();
    views.any(|(id, view)| view[VIEW_REV].is_number() && sent[id][VIEW_REV] != view[VIEW_REV])
}

/// `Account::Preferences`' validations, in order, as full messages.
pub(crate) fn errors(stored: &Value) -> Vec<String> {
    let prefs = all(stored);
    let text = |key: &str| prefs.get(key).map(text).unwrap_or_default();
    let int = |key: &str| prefs.get(key).map(integer).unwrap_or_default();
    let mut errors = Vec::new();
    let mut add = |key: &str, message: &str| {
        errors.push(format!("{} {message}", humanize(key)));
    };
    let inclusions: [(&str, &[&str]); 18] = [
        ("event_reminder", EVENT_REMINDER),
        ("task_owner", &["mine", "everyone"]),
        ("ai_after_outside_send", SEND_RULES),
        ("ai_after_sealed_send", SEND_RULES),
        ("theme", &["system", "light", "dark"]),
        (
            "accent",
            &[
                "orange", "blue", "teal", "green", "amber", "rose", "violet", "gray",
            ],
        ),
        ("font", &["sans", "serif", "mono"]),
        ("density", &["comfortable", "compact"]),
        ("text_size", &["default", "large", "larger"]),
        ("panels", &["flush", "rounded"]),
        ("tabs", &["text", "tiles"]),
        (
            "start_page",
            &["today", "tasks", "calendar", "pages", "routines"],
        ),
        (
            "task_view",
            &[
                "list", "kanban", "grid", "planner", "skyline", "stream", "workload", "matrix",
                "calendar",
            ],
        ),
        ("week_start", &["monday", "sunday"]),
        ("time_format", &["24h", "12h"]),
        (
            "date_format",
            &["day_month", "month_day", "dmy", "mdy", "iso"],
        ),
        ("link_style", &["wikilink", "markdown"]),
        ("journal_sweep", JOURNAL_SWEEP),
    ];
    for (key, allowed) in inclusions {
        if !allowed.contains(&text(key).as_str()) {
            add(key, "is not included in the list");
        }
    }
    if !crate::zones::valid(&text("timezone")) {
        add("timezone", "is not included in the list");
    }
    let clock = regex::Regex::new(r"^[0-9]{2}:[0-9]{2}$").expect("a valid pattern");
    for key in [
        "work_start",
        "work_end",
        "quiet_start",
        "quiet_end",
        "digest_at",
    ] {
        if !clock.is_match(&text(key)) {
            add(key, "is invalid");
        }
    }
    let off = [ai_hours::START, ai_hours::END].map(|key| (key, text(key)));
    for (key, at) in &off {
        if !at.is_empty() && ai_hours::clock(at).is_none() {
            add(key, "is invalid");
        }
    }
    let swept = text("journal_swept_on");
    let entry = swept.split_once(' ').is_some_and(|(day, anchor)| {
        chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_ok()
            && crate::routes::tasks::valid_anchor(anchor)
    });
    if !swept.is_empty() && !entry {
        add("journal_swept_on", "is invalid");
    }
    for (key, min, max) in [
        ("focus_minutes", 5, 240),
        ("default_task_minutes", 5, 240),
        ("sync_interval_minutes", 5, 120),
        ("double_click_ms", 150, 800),
        ("idle_minutes", 10, 720),
        ("workflow_token_cap", 0, 1_000_000_000),
        ("workflow_daily_runs", 0, 1000),
        ("interruption_budget", 0, 20),
        ("trust_after", 0, 100),
        ("focus_floor_hours", 0, 40),
    ] {
        if !(min..=max).contains(&int(key)) {
            add(key, &format!("must be in {min}..{max}"));
        }
    }
    for key in ["ai_price_input", "ai_price_output"] {
        let price = text(key);
        let valid = price.is_empty()
            || price
                .parse::<f64>()
                .is_ok_and(|p| p.is_finite() && (0.0..=10_000.0).contains(&p));
        if !valid {
            add(key, "is invalid");
        }
    }
    let tiers = prefs.get("suggest_tiers").and_then(Value::as_object);
    if tiers.is_some_and(|map| {
        map.values()
            .any(|v| !TIERS.contains(&self::text(v).as_str()))
    }) {
        add("suggest_tiers", "is not included in the list");
    }
    if text("custom_css").chars().count() > 20_000 {
        add("custom_css", "is too long (maximum is 20000 characters)");
    }
    let style = regex::Regex::new(r"^[a-z0-9-]{0,40}$").expect("a valid pattern");
    if !style.is_match(&text("theme_style")) {
        add("theme_style", "is invalid");
    }
    let asks = text("ask_model");
    if !asks.is_empty() && uuid::Uuid::parse_str(&asks).is_err() {
        add("ask_model", "is invalid");
    }
    for (key, max) in [
        ("layout", 50_000),
        ("today_dashboard", 20_000),
        ("theme_tokens", 5_000),
        ("themes", 200_000),
        ("sidebar", 10_000),
        ("extensions", 20_000),
        ("extension_state", 40_000),
        ("workflow_fallback", 2_000),
        ("saved_views", 60_000),
        ("shortcuts", 10_000),
    ] {
        if prefs.get(key).map_or(0, json_bytes) > max {
            add(key, "is too large");
        }
    }
    if !off[0].1.is_empty() && off[0].1 == off[1].1 {
        errors.push("Choose two different times".into());
    }
    errors
}

/// `to_json.bytesize`: ActiveSupport escapes `<`, `>`, `&`, U+2028 and
/// U+2029 as `\uXXXX`, which serde_json writes as they are.
fn json_bytes(value: &Value) -> usize {
    let json = value.to_string();
    let escaped: usize = json
        .chars()
        .map(|c| match c {
            '<' | '>' | '&' => 5,
            '\u{2028}' | '\u{2029}' => 3,
            _ => 0,
        })
        .sum();
    json.len() + escaped
}

/// `human_attribute_name`.
fn humanize(key: &str) -> String {
    let words = key.replace('_', " ");
    let mut chars = words.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

/// `ActiveModel::Type::Boolean#cast`, with nil as false.
pub(crate) fn boolean(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !matches!(
            s.as_str(),
            "" | "0" | "f" | "F" | "false" | "FALSE" | "off" | "OFF"
        ),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// Ruby's `to_i`: a string's leading integer, a number truncated.
pub(crate) fn integer(value: &Value) -> i64 {
    match value {
        Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.trunc() as i64))
            .unwrap_or(0),
        Value::String(s) => {
            let s = s.trim_start();
            let (sign, digits) = match s.as_bytes().first() {
                Some(b'-') => (-1, &s[1..]),
                Some(b'+') => (1, &s[1..]),
                _ => (1, s),
            };
            let end = digits
                .find(|c: char| !c.is_ascii_digit())
                .unwrap_or(digits.len());
            digits[..end].parse::<i64>().map_or(0, |n| sign * n)
        }
        _ => 0,
    }
}

/// Ruby's `to_s` for the scalars JSON holds.
pub(crate) fn text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_member_gets_no_report_emails_and_no_double_click_wait() {
        let prefs = all(&json!({}));
        for key in [
            "daily_report_email",
            "weekly_report_email",
            "double_click_new_tab",
        ] {
            assert_eq!(prefs[key], false, "{key}");
        }
    }

    #[test]
    fn stored_values_are_cast_like_rails_and_missing_ones_default() {
        let stored = json!({
            "theme": "dark",
            "focus_minutes": "40 minutes",
            "default_task_minutes": 7.9,
            "weekly_report_email": "0",
            "daily_report_email": "yes",
            "work_days": ["monday", "", null, 3],
            "task_filter": { "status": "open", "text": "x".repeat(250), "colour": "red",
                "when": "this_week", "by": "due" },
            "layout": { "panes": [["today"]] },
            "custom_css": null
        });
        let prefs = all(&stored);
        assert_eq!(prefs.len(), 71);
        assert_eq!(prefs["saved_views"], json!({}));
        assert_eq!(prefs["ai_after_sealed_send"], "block");
        assert_eq!(prefs["link_style"], "wikilink");
        assert_eq!(prefs["task_owner"], "mine");
        assert_eq!(prefs["theme"], "dark");
        assert_eq!(prefs["accent"], "orange");
        assert_eq!(prefs["focus_minutes"], 40);
        assert_eq!(prefs["default_task_minutes"], 7);
        assert_eq!(prefs["weekly_report_email"], false);
        assert_eq!(prefs["daily_report_email"], true);
        assert_eq!(prefs["work_days"], json!(["monday", "3"]));
        assert_eq!(prefs["task_filter"]["status"], "open");
        assert_eq!(prefs["task_filter"]["text"].as_str().unwrap().len(), 200);
        assert!(prefs["task_filter"].get("colour").is_none());
        assert_eq!(prefs["task_filter"]["when"], "this_week");
        assert_eq!(prefs["task_filter"]["by"], "due");
        assert_eq!(prefs["layout"], json!({ "panes": [["today"]] }));
        assert_eq!(prefs["custom_css"], "");
        assert_eq!(get(&json!({}), "timezone"), "UTC");
    }

    #[test]
    fn suggestion_tiers_keep_the_defaults_for_kinds_not_stored() {
        let tiers = get(
            &json!({ "suggest_tiers": { "link": "ask", "colour": "auto" } }),
            "suggest_tiers",
        );
        assert_eq!(
            tiers,
            json!({ "link": "ask", "task": "auto", "event": "suggest",
                    "note": "suggest", "person": "suggest", "file": "auto" })
        );
        assert_eq!(
            get(&json!({ "suggest_tiers": "auto" }), "suggest_tiers"),
            get(&json!({}), "suggest_tiers")
        );
        assert_eq!(
            errors(&json!({ "suggest_tiers": { "task": "always" } })),
            ["Suggest tiers is not included in the list"]
        );
        assert!(
            errors(&json!({ "suggest_tiers": { "task": "ask" }, "trust_after": 0 })).is_empty()
        );
        assert_eq!(
            errors(&json!({ "trust_after": 101 })),
            ["Trust after must be in 0..100"]
        );
    }
}
