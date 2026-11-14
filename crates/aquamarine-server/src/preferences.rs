//! A workspace's preferences as `Account::Preferences#preference` reads
//! them from the `accounts.preferences` column: the stored value or the
//! default, cast by kind.
use serde_json::{Map, Value, json};

const BOOLEANS: &[&str] = &[
    "inbox_zero_required",
    "daily_report_email",
    "weekly_report_email",
    "routine_reminders",
    "routine_halfway_cue",
    "ai_enabled",
    "double_click_new_tab",
    "custom_css_in_extensions",
];
const INTEGERS: &[&str] = &[
    "focus_minutes",
    "break_minutes",
    "default_task_minutes",
    "sync_interval_minutes",
    "double_click_ms",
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
            "from",
            "to",
            "priority",
            "text",
        ]),
    ),
    ("layout", None),
    ("today_dashboard", None),
    ("theme_tokens", None),
    ("themes", None),
];

/// `Account::Preferences::DEFAULTS`, in its order.
fn defaults() -> [(&'static str, Value); 35] {
    [
        ("theme", json!("system")),
        ("accent", json!("blue")),
        ("font", json!("sans")),
        ("density", json!("comfortable")),
        ("panels", json!("flush")),
        ("start_page", json!("today")),
        ("task_view", json!("list")),
        ("timezone", json!("UTC")),
        ("week_start", json!("monday")),
        ("time_format", json!("24h")),
        ("date_format", json!("day_month")),
        ("work_start", json!("09:00")),
        ("work_end", json!("17:00")),
        (
            "work_days",
            json!(["monday", "tuesday", "wednesday", "thursday", "friday"]),
        ),
        ("focus_minutes", json!(25)),
        ("break_minutes", json!(5)),
        ("default_task_minutes", json!(30)),
        ("inbox_zero_required", json!(false)),
        ("daily_report_email", json!(false)),
        ("weekly_report_email", json!(true)),
        ("routine_reminders", json!(true)),
        ("routine_halfway_cue", json!(true)),
        ("sync_interval_minutes", json!(15)),
        ("double_click_new_tab", json!(true)),
        ("double_click_ms", json!(225)),
        ("custom_css", json!("")),
        ("custom_css_in_extensions", json!(false)),
        ("ai_enabled", json!(false)),
        ("ai_model", json!("claude-opus-5-5")),
        ("task_filter", json!({})),
        ("layout", json!({})),
        ("today_dashboard", json!({})),
        ("theme_tokens", json!({})),
        ("theme_style", json!("")),
        ("themes", json!({})),
    ]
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
        let Value::Object(map) = value else {
            return json!({});
        };
        match keys {
            None => Value::Object(map),
            Some(keys) => Value::Object(
                map.into_iter()
                    .filter(|(k, _)| keys.contains(&k.as_str()))
                    .map(|(k, v)| (k, Value::String(text(&v).chars().take(200).collect())))
                    .collect(),
            ),
        }
    } else {
        Value::String(text(&value))
    }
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
    fn stored_values_are_cast_like_rails_and_missing_ones_default() {
        let stored = json!({
            "theme": "dark",
            "focus_minutes": "40 minutes",
            "break_minutes": 7.9,
            "weekly_report_email": "0",
            "routine_reminders": "yes",
            "work_days": ["monday", "", null, 3],
            "task_filter": { "status": "open", "text": "x".repeat(250), "colour": "red" },
            "layout": { "panes": [["today"]] },
            "custom_css": null
        });
        let prefs = all(&stored);
        assert_eq!(prefs.len(), 35);
        assert_eq!(prefs["theme"], "dark");
        assert_eq!(prefs["accent"], "blue");
        assert_eq!(prefs["focus_minutes"], 40);
        assert_eq!(prefs["break_minutes"], 7);
        assert_eq!(prefs["weekly_report_email"], false);
        assert_eq!(prefs["routine_reminders"], true);
        assert_eq!(prefs["work_days"], json!(["monday", "3"]));
        assert_eq!(prefs["task_filter"]["status"], "open");
        assert_eq!(prefs["task_filter"]["text"].as_str().unwrap().len(), 200);
        assert!(prefs["task_filter"].get("colour").is_none());
        assert_eq!(prefs["layout"], json!({ "panes": [["today"]] }));
        assert_eq!(prefs["custom_css"], "");
        assert_eq!(get(&json!({}), "timezone"), "UTC");
    }
}
