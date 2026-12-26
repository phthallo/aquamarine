//! A workflow's steps, run one after another in one run: a tool with the
//! arguments its owner saved, or an AI step with instructions. A later step
//! may use an earlier one's output by writing `{{step N}}` in an argument or
//! in its instructions. The server runs them now; a device or a runner can
//! run the same sequence from here.
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MAX_STEPS: usize = 8;

/// Why a run sent outside input may not run a tool step that uses what an
/// AI step wrote.
pub const INPUT_TO_TOOL: &str =
    "This workflow takes no input: a tool step uses what an AI step wrote.";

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

/// Whether `arguments` use the output of step `first`, counted from 1, or of
/// a later one.
pub fn uses_output_since(arguments: &Value, first: usize) -> bool {
    strings(arguments)
        .into_iter()
        .flat_map(references)
        .any(|step| step >= first)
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

/// The error of a run whose next step stopped with `message`, after the
/// outputs of the steps before it. The last line is the cause.
pub fn stopped(outputs: &[String], message: &str) -> String {
    let mut said: Vec<String> = outputs
        .iter()
        .enumerate()
        .map(|(i, output)| format!("Step {}: {}", i + 1, output.trim()))
        .collect();
    let message = message.split_whitespace().collect::<Vec<_>>().join(" ");
    said.push(format!("Step {} stopped: {message}", outputs.len() + 1));
    said.join("\n")
}

/// The cause in a run's `error`: the line that [`stopped`] ends with, or
/// else the first line. ../aquamarine-server/src/routes/working.rs and
/// clients/app/src/run_result.ts find the same line.
pub fn cause(error: &str) -> &str {
    stop_line(error).unwrap_or_else(|| error.trim().lines().next().unwrap_or_default().trim())
}

fn stop_line(error: &str) -> Option<&str> {
    let last = error.trim().lines().last()?;
    let (number, _) = last.strip_prefix("Step ")?.split_once(" stopped: ")?;
    (!number.is_empty() && number.bytes().all(|b| b.is_ascii_digit())).then_some(last)
}

/// A run's `error` in at most `limit` characters. The step outputs are cut
/// before the cause is.
pub fn shorten(error: &str, limit: usize) -> String {
    let error = error.trim();
    if error.chars().count() <= limit {
        return error.to_string();
    }
    let Some(cause) = stop_line(error) else {
        return error.chars().take(limit).collect();
    };
    let room = limit.saturating_sub(cause.chars().count() + 2);
    if room == 0 {
        return cause.chars().take(limit).collect();
    }
    let outputs: String = error.chars().take(room).collect();
    format!("{}…\n{cause}", outputs.trim_end())
}

/// What an AI step's model is told: an agent's `preamble`, the step's
/// instructions with the earlier outputs filled in, then `prompt`, what
/// started the run, when there is any.
pub fn ai_text(preamble: &str, instructions: &str, outputs: &[String], prompt: &str) -> String {
    let mut text = preamble.to_string();
    text.push_str(&fill_text(instructions, outputs));
    if !prompt.is_empty() {
        text.push_str("\n\n");
        text.push_str(prompt);
    }
    text
}

/// What is wrong with a device's call of the tool step `index` (from 0) of
/// `steps`, named `name` with `arguments`, given the `outputs` of the steps
/// before it, after the run applied the step `last` (none yet: `None`).
/// `outside_input`: the run was sent an outside client's input, which must
/// not reach a tool's arguments through an AI step's output.
pub fn call_problem(
    steps: &[Step],
    index: usize,
    name: &str,
    arguments: &Value,
    outputs: &[String],
    last: Option<usize>,
    outside_input: bool,
) -> Option<String> {
    let number = index + 1;
    let Some(Step::Tool {
        tool,
        arguments: stored,
    }) = steps.get(index)
    else {
        return Some(format!("Step {number} is not a tool step of this workflow"));
    };
    if last.is_some_and(|last| index <= last) {
        return Some(format!("Step {number} has already been run"));
    }
    if outside_input && model_output_reaches_tool(&steps[..=index]) {
        return Some(INPUT_TO_TOOL.to_string());
    }
    if outputs.len() != index {
        return Some(format!(
            "Step {number} needs the outputs of the {index} steps before it"
        ));
    }
    if tool != name {
        return Some(format!("Step {number} runs {tool}, not {name}"));
    }
    if &fill(stored, outputs) != arguments {
        return Some(format!(
            "Step {number}'s arguments are not the saved ones with the earlier outputs filled in"
        ));
    }
    None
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
    fn an_argument_at_any_depth_uses_an_output_since_a_step() {
        let arguments = json!({ "title": "{{step 1}}", "tags": ["x", { "name": "{{ step 3 }}" }] });
        assert!(uses_output_since(&arguments, 3));
        assert!(!uses_output_since(&arguments, 4));
        assert!(!uses_output_since(&json!({ "title": "Step 3" }), 1));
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
    fn an_ai_step_is_told_its_filled_instructions_between_preamble_and_prompt() {
        let outputs = vec!["Done: created Plan.".to_string()];
        assert_eq!(
            ai_text(
                "You are Ada.\n",
                "Sum up {{step 1}}",
                &outputs,
                "<changed/>"
            ),
            "You are Ada.\nSum up Done: created Plan.\n\n<changed/>"
        );
        assert_eq!(ai_text("", "Sum up", &outputs, ""), "Sum up");
    }

    #[test]
    fn a_stopped_run_lists_the_steps_before_the_one_that_stopped() {
        assert_eq!(stopped(&[], "No tool."), "Step 1 stopped: No tool.");
        assert_eq!(
            stopped(&["Done: a. ".into()], "Refused."),
            "Step 1: Done: a.\nStep 2 stopped: Refused."
        );
    }

    #[test]
    fn a_long_error_loses_step_outputs_before_its_cause() {
        let error = stopped(&["word".repeat(200)], "Bad date:\n  use YYYY-MM-DD.");
        assert_eq!(cause(&error), "Step 2 stopped: Bad date: use YYYY-MM-DD.");
        let short = shorten(&error, 100);
        assert_eq!(short.chars().count(), 100);
        assert!(short.starts_with("Step 1: wordword"), "{short}");
        assert_eq!(cause(&short), cause(&error));
        assert_eq!(shorten(&error, 13), "Step 2 stoppe");
        assert_eq!(shorten("Refused.", 100), "Refused.");
        assert_eq!(cause("Refused.\nAsk its owner."), "Refused.");
        assert_eq!(shorten("Refused.\nAsk its owner.", 12), "Refused.\nAsk");
    }

    #[test]
    fn a_device_tool_step_call_must_be_the_next_saved_step_filled_in() {
        let steps = parse(&json!([
            { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Plan" } },
            { "kind": "ai", "instructions": "Name it" },
            { "kind": "tool", "tool": "notes_append", "arguments": { "date": "today", "text": "{{step 1}} / {{step 2}}" } },
        ]))
        .unwrap();
        let outputs = vec!["Made it.".to_string(), "Plan B".to_string()];
        let filled = json!({ "date": "today", "text": "Made it. / Plan B" });
        let check = |index, name: &str, args: &Value, outputs: &[String], last, input| {
            call_problem(&steps, index, name, args, outputs, last, input)
        };
        assert_eq!(
            check(2, "notes_append", &filled, &outputs, Some(0), false),
            None
        );
        assert_eq!(
            check(
                0,
                "tasks_create",
                &json!({ "title": "Plan" }),
                &[],
                None,
                false
            ),
            None
        );
        let refused = [
            (
                check(1, "tasks_create", &json!({}), &outputs[..1], Some(0), false),
                "Step 2 is not a tool step of this workflow",
            ),
            (
                check(
                    0,
                    "tasks_create",
                    &json!({ "title": "Plan" }),
                    &[],
                    Some(0),
                    false,
                ),
                "Step 1 has already been run",
            ),
            (
                check(2, "tasks_create", &filled, &outputs, Some(0), false),
                "Step 3 runs notes_append, not tasks_create",
            ),
            (
                check(
                    2,
                    "notes_append",
                    &json!({ "date": "today", "text": "Other" }),
                    &outputs,
                    Some(0),
                    false,
                ),
                "Step 3's arguments are not the saved ones with the earlier outputs filled in",
            ),
            (
                check(2, "notes_append", &filled, &outputs[..1], Some(0), false),
                "Step 3 needs the outputs of the 2 steps before it",
            ),
            (
                check(2, "notes_append", &filled, &outputs, Some(0), true),
                "This workflow takes no input: a tool step uses what an AI step wrote.",
            ),
        ];
        for (got, want) in refused {
            assert_eq!(got.as_deref(), Some(want));
        }
        // Outside input is refused only where an AI step's output reaches it.
        assert_eq!(
            check(
                0,
                "tasks_create",
                &json!({ "title": "Plan" }),
                &[],
                None,
                true
            ),
            None
        );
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
