//! A workflow's steps, run one after another in one run: a tool with the
//! arguments its owner saved, or an AI step with instructions. A later step
//! may use an earlier one's output by writing `{{step N}}` in an argument or
//! in its instructions. The server runs them now; a device or a runner can
//! run the same sequence from here.
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MAX_STEPS: usize = 8;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Step {
    Tool {
        tool: String,
        #[serde(default = "empty_object")]
        arguments: Value,
    },
    Ai {
        instructions: String,
    },
}

fn empty_object() -> Value {
    Value::Object(Default::default())
}

impl Step {
    pub fn is_ai(&self) -> bool {
        matches!(self, Step::Ai { .. })
    }
}

/// The steps a write sends, checked for shape: what each tool takes is
/// checked by the server, which knows the tools.
pub fn parse(sent: &Value) -> Result<Vec<Step>, Vec<String>> {
    let Value::Array(items) = sent else {
        return Err(vec!["Steps must be a list".to_string()]);
    };
    let mut errors: Vec<String> = Vec::new();
    let mut add = |message: String| {
        if !errors.contains(&message) {
            errors.push(message);
        }
    };
    if items.is_empty() {
        add("A workflow needs at least one step".to_string());
    }
    if items.len() > MAX_STEPS {
        add(format!("A workflow can have at most {MAX_STEPS} steps"));
    }
    let mut steps = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let number = index + 1;
        let Ok(step) = serde_json::from_value::<Step>(item.clone()) else {
            add(format!(
                "Step {number} must be a tool with arguments or an AI step with instructions"
            ));
            continue;
        };
        let (blank, texts) = match &step {
            Step::Tool { tool, arguments } => {
                if !arguments.is_object() {
                    add(format!("Step {number}'s arguments must be an object"));
                }
                (tool.trim().is_empty(), strings(arguments))
            }
            Step::Ai { instructions } => {
                (instructions.trim().is_empty(), vec![instructions.as_str()])
            }
        };
        if blank {
            add(format!("Step {number} is empty"));
        }
        if texts
            .iter()
            .flat_map(|text| references(text))
            .any(|used| used == 0 || used >= number)
        {
            add(format!(
                "Step {number} can only use the output of an earlier step"
            ));
        }
        steps.push(step);
    }
    if errors.is_empty() {
        Ok(steps)
    } else {
        Err(errors)
    }
}

/// Whether any step asks a model, so the run needs AI turned on and a
/// provider. Tool steps alone run with AI off.
pub fn needs_model(steps: &[Step]) -> bool {
    steps.iter().any(Step::is_ai)
}

/// Whether a tool step's arguments use the output of an earlier step after
/// an AI step, so what the model wrote, and any outside input it read, can
/// reach the tool's arguments.
pub fn model_output_reaches_tool(steps: &[Step]) -> bool {
    let mut after_ai = false;
    for step in steps {
        match step {
            Step::Ai { .. } => after_ai = true,
            Step::Tool { arguments, .. } => {
                if after_ai
                    && strings(arguments)
                        .iter()
                        .any(|text| !references(text).is_empty())
                {
                    return true;
                }
            }
        }
    }
    false
}

/// The step numbers `text` refers to with `{{step N}}`, counted from 1.
pub fn references(text: &str) -> Vec<usize> {
    tokens(text).into_iter().map(|(_, _, n)| n).collect()
}

/// `text` with each `{{step N}}` replaced by that step's output. A number
/// with no output yet is left as written.
pub fn fill_text(text: &str, outputs: &[String]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    for (start, end, number) in tokens(text) {
        out.push_str(&text[from..start]);
        match number.checked_sub(1).and_then(|i| outputs.get(i)) {
            Some(output) => out.push_str(output),
            None => out.push_str(&text[start..end]),
        }
        from = end;
    }
    out.push_str(&text[from..]);
    out
}

/// `arguments` with `{{step N}}` filled in every string, at any depth.
pub fn fill(arguments: &Value, outputs: &[String]) -> Value {
    match arguments {
        Value::String(text) => Value::String(fill_text(text, outputs)),
        Value::Array(items) => Value::Array(items.iter().map(|v| fill(v, outputs)).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), fill(v, outputs)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// A run's reply: each step's output under its number.
pub fn reply(outputs: &[String]) -> String {
    if outputs.len() == 1 {
        return outputs[0].clone();
    }
    outputs
        .iter()
        .enumerate()
        .map(|(i, output)| format!("Step {}: {}", i + 1, output.trim()))
        .collect::<Vec<_>>()
        .join("\n")
}

fn strings(value: &Value) -> Vec<&str> {
    match value {
        Value::String(text) => vec![text.as_str()],
        Value::Array(items) => items.iter().flat_map(strings).collect(),
        Value::Object(map) => map.values().flat_map(strings).collect(),
        _ => Vec::new(),
    }
}

/// Each `{{step N}}` in `text`, spaces inside the braces allowed: its byte
/// range and N.
fn tokens(text: &str) -> Vec<(usize, usize, usize)> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(open) = text[at..].find("{{").map(|i| at + i) {
        let Some(close) = text[open..].find("}}").map(|i| open + i) else {
            break;
        };
        let inner = text[open + 2..close].trim();
        let number = inner
            .strip_prefix("step")
            .map(str::trim_start)
            .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|n| n.parse::<usize>().ok());
        match number {
            Some(number) => {
                found.push((open, close + 2, number));
                at = close + 2;
            }
            None => at = open + 2,
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn model_output_reaches_a_tool_only_through_a_reference_after_an_ai_step() {
        let read = |steps: Value| parse(&steps).unwrap();
        let ai = json!({ "kind": "ai", "instructions": "Pick a title" });
        let uses = json!({ "kind": "tool", "tool": "tasks_create", "arguments": { "title": "{{step 1}}" } });
        let plain =
            json!({ "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Fixed" } });
        assert!(model_output_reaches_tool(&read(json!([ai, uses]))));
        assert!(!model_output_reaches_tool(&read(json!([ai, plain]))));
        let tool_first = json!({ "kind": "tool", "tool": "tasks_list", "arguments": {} });
        let uses_tool = json!({ "kind": "tool", "tool": "tasks_create", "arguments": { "notes": ["{{ step 1 }}"] } });
        assert!(!model_output_reaches_tool(&read(json!([
            tool_first, uses_tool
        ]))));
        assert!(model_output_reaches_tool(&read(
            json!([tool_first, ai, { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "{{step 1}}" } }])
        )));
    }

    #[test]
    fn a_later_step_gets_an_earlier_output_in_text_and_nested_arguments() {
        let outputs = vec!["Done: created Plan".to_string(), "Three lines".to_string()];
        assert_eq!(
            fill_text("Summary: {{step 2}} after {{ step 1 }}", &outputs),
            "Summary: Three lines after Done: created Plan"
        );
        assert_eq!(
            fill(
                &json!({ "title": "{{step 1}}", "tags": ["{{step2}}", 3], "n": 1 }),
                &outputs
            ),
            json!({ "title": "Done: created Plan", "tags": ["Three lines", 3], "n": 1 })
        );
        // No output yet, other braces and a bare word are left as written.
        assert_eq!(
            fill_text("{{step 3}} {{name}} {{step}} {{", &outputs),
            "{{step 3}} {{name}} {{step}} {{"
        );
    }

    #[test]
    fn steps_are_refused_by_shape_with_their_number() {
        let errors = |sent: Value| parse(&sent).unwrap_err();
        assert_eq!(errors(json!({})), ["Steps must be a list"]);
        assert_eq!(errors(json!([])), ["A workflow needs at least one step"]);
        let nine: Vec<Value> = (0..9)
            .map(|_| json!({ "kind": "ai", "instructions": "x" }))
            .collect();
        assert_eq!(errors(json!(nine)), ["A workflow can have at most 8 steps"]);
        assert_eq!(
            errors(json!([{ "kind": "ai", "instructions": " " }, { "kind": "web" }])),
            [
                "Step 1 is empty",
                "Step 2 must be a tool with arguments or an AI step with instructions"
            ]
        );
        assert_eq!(
            errors(json!([{ "kind": "tool", "tool": "tasks_create", "arguments": [] }])),
            ["Step 1's arguments must be an object"]
        );
        for used in ["{{step 2}}", "{{step 0}}", "{{step 3}}"] {
            assert_eq!(
                errors(json!([
                    { "kind": "ai", "instructions": "Read." },
                    { "kind": "tool", "tool": "notes_append", "arguments": { "text": used } },
                ])),
                ["Step 2 can only use the output of an earlier step"],
                "{used}"
            );
        }
    }

    #[test]
    fn tool_steps_alone_need_no_model() {
        let steps = parse(&json!([
            { "kind": "tool", "tool": "tasks_create" },
            { "kind": "tool", "tool": "notes_append", "arguments": { "text": "{{step 1}}" } },
        ]))
        .unwrap();
        assert_eq!(
            steps[0],
            Step::Tool {
                tool: "tasks_create".into(),
                arguments: json!({})
            }
        );
        assert!(!needs_model(&steps));
        let mut with_ai = steps.clone();
        with_ai.push(Step::Ai {
            instructions: "Sum up {{step 2}}".into(),
        });
        assert!(needs_model(&with_ai));
    }

    #[test]
    fn a_reply_numbers_steps_only_when_there_are_several() {
        assert_eq!(reply(&["Done.".into()]), "Done.");
        assert_eq!(
            reply(&["Done: a.".into(), " Waiting for you: b. ".into()]),
            "Step 1: Done: a.\nStep 2: Waiting for you: b."
        );
    }
}
