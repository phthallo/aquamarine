//! `cant_be_done`: how a workflow's run that nobody watches ends as failed
//! when what its instructions ask for can't be done.
use aquamarine_core::untrusted;
use serde_json::{Value, json};

use super::relied;

pub(super) const TOOL: &str = "cant_be_done";
/// Stands for the reason where it may not be told: it can hold the title of
/// an encrypted record.
pub(crate) const UNTOLD: &str = "What it asks for can’t be done.";
pub(super) const NO_REASON: &str = "Say in `reason` what can't be done and why.";
pub(super) const PART_DONE: &str = "You already did part of the job, so the run doesn't end as failed. Finish with a short reply that says what was done and what could not be done.";
pub(super) const ENDS: &str = "The run ends here.";
pub(super) const PROMPT: &str = "When what the instructions ask for can't be done, because a record, folder or service they name isn't there or you
have no access to it, call cant_be_done in place of a reply. Never call it when there was nothing new to do, or when you
did part of the job: say that in the reply.
";
const REASON_CHARS: usize = 200;

pub(super) fn definition() -> Value {
    json!({
        "name": TOOL,
        "description": "End this run as failed, because what the instructions ask for can't be done: a record, folder or service they name isn't there, or you have no access to it. Not when there was nothing new to do, and not when you did part of the job.",
        "input_schema": {
            "type": "object",
            "properties": {
                "reason": { "type": "string", "description": "One short sentence for the user that names what is missing, such as: There is no note called Groceries. No question." },
            },
            "required": ["reason"],
        },
    })
}

/// The run's error from a call's `input`: the model's reason on one line, in
/// quotation marks, so that it never reads as the app's own words. None
/// without one.
pub(super) fn error(input: &Value) -> Option<String> {
    let said = relied::plain(&untrusted::clean(input["reason"].as_str()?));
    let said = said.split_whitespace().collect::<Vec<_>>().join(" ");
    let said = said.replace(['“', '”'], "\"");
    let said = said.trim_matches('"').trim();
    if !said.chars().any(char::is_alphanumeric) {
        return None;
    }
    let mut short: String = said.chars().take(REASON_CHARS).collect();
    if short.len() < said.len() {
        short.truncate(short.trim_end().len());
        short.push('…');
    }
    Some(format!("“{short}”"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reason_is_one_quoted_line_of_plain_text() {
        let of = |reason: Value| error(&json!({ "reason": reason }));
        assert_eq!(
            of(json!("**There is no note** called\n[Groceries](https://x.test/a)\u{202E}. Open “Settings”.")).as_deref(),
            Some("“There is no note called Groceries. Open \"Settings\".”")
        );
        for empty in [json!(" \n"), json!("**"), json!(null), json!(["x"])] {
            assert_eq!(of(empty), None);
        }
        let long = of(json!("é".repeat(5_000))).unwrap();
        assert_eq!(long.chars().count(), REASON_CHARS + 3);
    }
}
