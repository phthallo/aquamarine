//! The name a person shows in Slack. Slack's thread answer gives the full
//! name and the id, so the display name is looked up by id.
use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

use regex::Regex;
use serde_json::{Value, json};
use sqlx::PgPool;

use super::servers;

const PROFILE: &str = "slack_read_user_profile";
const WAIT: Duration = Duration::from_secs(10);
/// The most characters of a display name, as in Slack.
const NAME_CHARS: usize = 80;
/// The most people looked up for one card, and at the same moment.
const PEOPLE: usize = 20;
const AT_ONCE: usize = 5;

/// Whether the member lets `server`, a connection to Slack, look up people.
pub(super) fn allowed(server: &servers::Stored) -> bool {
    server.only_reads(PROFILE) && server.allowed_tool(&json!(PROFILE))
}

/// Whether `id` is a person's. A bot's starts with `B` and has no profile.
pub(super) fn is_person(id: &str) -> bool {
    id.len() > 2
        && id.starts_with(['U', 'W'])
        && id
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

/// The display name of the person `id` in Slack, read now with the member's
/// connection `server` and not stored. `None` when they have set none, and
/// when it can't be told: the tool is off, Slack doesn't answer, or its
/// answer has another form. The caller then keeps the name it has.
pub(super) async fn display_name(
    pool: &PgPool,
    server: &servers::Stored,
    id: &str,
) -> Option<String> {
    if !allowed(server) || !is_person(id) {
        return None;
    }
    let called = servers::call_tool(pool, server, PROFILE, json!({ "user_id": id }));
    match tokio::time::timeout(WAIT, called).await {
        Ok(Ok(Ok((text, false)))) => in_profile(&text),
        _ => None,
    }
}

/// The display names of the people `ids`, each read once.
pub(super) async fn display_names(
    pool: &PgPool,
    server: &servers::Stored,
    ids: &[&str],
) -> HashMap<String, String> {
    let mut wanted: Vec<&str> = Vec::new();
    for id in ids.iter().filter(|id| is_person(id)) {
        if !wanted.contains(id) {
            wanted.push(id);
        }
    }
    wanted.truncate(PEOPLE);
    let mut names = HashMap::new();
    for some in wanted.chunks(AT_ONCE) {
        let mut asked = tokio::task::JoinSet::new();
        for id in some {
            let (pool, server, id) = (pool.clone(), server.clone(), id.to_string());
            asked.spawn(async move { (display_name(&pool, &server, &id).await, id) });
        }
        while let Some(answer) = asked.join_next().await {
            if let Ok((Some(name), id)) = answer {
                names.insert(id, name);
            }
        }
    }
    names
}

/// The display name in a profile, given as JSON or as a line of its own.
fn in_profile(text: &str) -> Option<String> {
    // The first one counts: a title or status after it can hold any words.
    static LINE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?im)^[ \t*_#-]*display[ _]?name[ \t*_]*:[ \t]*(?:\*\*[ \t]*)?(.*)$").unwrap()
    });
    if let Ok(answer @ (Value::Object(_) | Value::Array(_))) = serde_json::from_str::<Value>(text) {
        return in_json(&answer).or_else(|| {
            let text = answer.as_object()?.values().find_map(|value| {
                let text = value.as_str()?;
                LINE.is_match(text).then_some(text)
            })?;
            in_profile(text)
        });
    }
    readable(&LINE.captures(text)?[1])
}

fn in_json(value: &Value) -> Option<String> {
    match value {
        Value::Object(map) => match map.get("display_name").and_then(Value::as_str) {
            Some(name) => readable(name),
            None => map.values().find_map(in_json),
        },
        Value::Array(items) => items.iter().find_map(in_json),
        _ => None,
    }
}

/// `name` on one line, without characters that show nothing or turn the text
/// around it. `None` when nothing is left.
fn readable(name: &str) -> Option<String> {
    let name = name
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    let mut kept = String::new();
    for c in name.chars() {
        // It holds the parts of one emoji together.
        let joins = c == '\u{200D}' && kept.chars().last().is_some_and(|c| c > '\u{2000}');
        if joins || !aquamarine_core::untrusted::invisible(c) {
            kept.push(c);
        }
    }
    let words: Vec<&str> = kept.split_whitespace().collect();
    let name = servers::first(&words.join(" "), NAME_CHARS);
    // How a profile says that there is none.
    let none = [
        "",
        "-",
        "n/a",
        "none",
        "null",
        "(none)",
        "(not set)",
        "not set",
    ];
    (!none.contains(&name.to_lowercase().as_str())).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_display_name_is_read_from_each_form_and_shows_on_one_line() {
        let long = "x".repeat(90);
        for (profile, name) in [
            (
                "Real Name: Priya Shah\nDisplay Name: priyaprints\nTitle: Print",
                Some("priyaprints"),
            ),
            ("- **Display name:** priyaprints", Some("priyaprints")),
            ("Display Name:\nReal Name: Priya Shah", None),
            (
                "Display Name: priya\nStatus: hi\nDisplay Name: someone else",
                Some("priya"),
            ),
            (
                r#"{"profile":{"real_name":"P","display_name":"a &amp; b\n<b>c</b>"}}"#,
                Some("a & b <b>c</b>"),
            ),
            (r#"{"profile":{"real_name":"P","display_name":""}}"#, None),
            (
                r#"{"result":"Display Name: priyaprints"}"#,
                Some("priyaprints"),
            ),
            ("Display Name: 👩\u{200D}🚀", Some("👩\u{200D}🚀")),
            ("Display Name: \u{202E}anna", Some("anna")),
            ("The person was not found.", None),
            (&format!("Display Name: {long}"), Some(&long[..80])),
        ] {
            assert_eq!(in_profile(profile).as_deref(), name, "{profile}");
        }
    }
}
