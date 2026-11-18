//! Mistake checks for `POST /ai/suggestions` with `checks: true`: words in a
//! note paragraph the user's model is confident are wrong, each with what is
//! right and the words to put in their place. The app only ever offers them;
//! nothing is changed without the person.
use serde_json::{Value, json};

use super::providers::Stored as Provider;
use super::suggestions::{Paragraph, locate, structured, tagged};
use crate::params;

const CHECK_TOKENS: u32 = 2_048;
const MAX_PER_PARAGRAPH: usize = 3;
const MAX_MESSAGE: usize = 200;
const MAX_FIX: usize = 200;

/// One mistake, its span in UTF-16 code units of the paragraph.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Check {
    pub start: usize,
    pub end: usize,
    pub quote: String,
    pub message: String,
    pub fix: String,
}

impl Check {
    pub fn json(&self, paragraph: &str) -> Value {
        json!({
            "paragraph_id": paragraph,
            "span": [self.start, self.end],
            "quote": self.quote,
            "message": self.message,
            "fix": self.fix,
        })
    }
}

const CHECK_SYSTEM: &str = "You read paragraphs from a person's own notes, often \
lecture or study notes, and point out statements that are wrong.

Flag only a mistake of fact you are confident about: a wrong definition, number, \
formula, date, name of a concept, or code that would not do what the note says it \
does. Most paragraphs have none; answer with an empty list then.

The notes are messy. Typos, shorthand, fragments, missing punctuation, odd casing \
and informal wording are not mistakes. Never flag spelling, grammar or style. \
Never flag plans, opinions, questions, or facts about the person or their life \
that you cannot know. A statement the context marks as wrong on purpose (a \
misconception being noted, a quiz answer marked wrong) is not a mistake.

For each mistake:
- paragraph: the paragraph's id.
- quote: the shortest exact run of words from the paragraph that is wrong, copied \
as written, typos included. Never quote the context lines.
- message: one short sentence saying what is right, in plain words, without \
\"you\" and without hedging.
- fix: the words to put in place of the quote so the paragraph is right, matching \
the note's own style; empty when no short replacement fits.
At most three per paragraph.";

fn schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["checks"],
        "properties": {
            "checks": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["paragraph", "quote", "message", "fix"],
                    "properties": {
                        "paragraph": { "type": "string" },
                        "quote": { "type": "string" },
                        "message": { "type": "string" },
                        "fix": { "type": "string" },
                    },
                },
            },
        },
    })
}

/// The checks for each of `paragraphs`, in their order.
pub(super) fn check(
    provider: &Provider,
    paragraphs: &[Paragraph],
    about: Option<&str>,
) -> Result<Vec<Vec<Check>>, String> {
    let mut out = vec![Vec::new(); paragraphs.len()];
    let asked: Vec<usize> = (0..paragraphs.len())
        .filter(|&i| !params::blank(&paragraphs[i].text))
        .collect();
    if asked.is_empty() {
        return Ok(out);
    }
    let mut prompt = String::new();
    if let Some(about) = about {
        prompt.push_str(about);
        prompt.push_str("\n\n");
    }
    for &i in &asked {
        prompt.push_str(&tagged(i, &paragraphs[i]));
        prompt.push_str("\n\n");
    }
    let answer = structured(
        provider,
        CHECK_SYSTEM,
        prompt.trim_end().to_string(),
        "point_out_mistakes",
        schema(),
        CHECK_TOKENS,
        false,
    )?;
    for raw in answer
        .get("checks")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
    {
        let Some(i) = raw
            .get("paragraph")
            .map(params::to_s)
            .and_then(|id| id.trim().parse::<usize>().ok())
            .and_then(|n| n.checked_sub(1))
            .filter(|i| asked.contains(i))
        else {
            continue;
        };
        if out[i].len() >= MAX_PER_PARAGRAPH {
            continue;
        }
        if let Some(found) = validate(raw, &paragraphs[i].text)
            && !out[i]
                .iter()
                .any(|c| c.start < found.end && found.start < c.end)
        {
            out[i].push(found);
        }
    }
    Ok(out)
}

/// A check as the model gave it: `None` when its quote is not in the text,
/// it says nothing, or its fix is the quote itself.
fn validate(raw: &Value, text: &str) -> Option<Check> {
    let field = |name: &str| {
        raw.get(name)
            .map(params::to_s)
            .map(|s| params::strip(&s).to_string())
            .unwrap_or_default()
    };
    let quote = field("quote");
    let message = field("message");
    let fix = field("fix");
    if message.is_empty() || message.chars().count() > MAX_MESSAGE || fix.chars().count() > MAX_FIX
    {
        return None;
    }
    let (start, end) = locate(text, &quote)?;
    let written: String =
        String::from_utf16_lossy(&text.encode_utf16().collect::<Vec<_>>()[start..end]);
    if fix == written {
        return None;
    }
    Some(Check {
        start,
        end,
        quote: written,
        message,
        fix,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(quote: &str, message: &str, fix: &str) -> Value {
        json!({ "paragraph": "1", "quote": quote, "message": message, "fix": fix })
    }

    #[test]
    fn checks_point_at_the_words_as_written() {
        let text = "In C, arrays start at index 1 and strings end in a '\\0'.";
        let c = validate(
            &raw(
                "start at index 1",
                "C arrays start at index 0.",
                "start at index 0",
            ),
            text,
        )
        .unwrap();
        assert_eq!(c.quote, "start at index 1");
        assert_eq!((c.start, c.end), (13, 29));
        // A quote with the note's own typo still lands on its words.
        let typo = "arrays strat at index 1 in C";
        let c = validate(
            &raw(
                "arrays start at index 1",
                "C arrays start at index 0.",
                "arrays start at index 0",
            ),
            typo,
        )
        .unwrap();
        assert_eq!(c.quote, "arrays strat at index 1");
    }

    #[test]
    fn checks_that_say_nothing_or_change_nothing_are_dropped() {
        let text = "Mitochondria make ATP.";
        assert!(validate(&raw("make ATP", "", "make ATP"), text).is_none());
        assert!(validate(&raw("make ATP", "They do.", "make ATP"), text).is_none());
        assert!(validate(&raw("make glucose", "They make ATP.", "make ATP"), text).is_none());
        assert!(validate(&raw("make ATP", &"x".repeat(MAX_MESSAGE + 1), ""), text).is_none());
    }
}
