//! The form block of a note published as a form: one field per property
//! the publisher chose, labelled from the collection's schema. Plain HTML,
//! since published pages run no script.
use crate::browser::esc;
use crate::public_form::HONEYPOT_FIELD;
use crate::public_form::form::{CHANGED, Field, Input, Sent, TICKED};
use crate::routes::home::{NoticeKind, notice as notice_line};

use super::booking::{Notes, field_error, input, textarea};

/// The block's id, where the page opens after Send. A heading's id never has
/// an underscore, so no heading can take it.
const ID: &str = "form_answers";

/// What the visitor sent last, shown again with what was wrong with it, by
/// field key.
#[derive(Default)]
pub(super) struct Answers {
    pub(super) sent: Sent,
    pub(super) errors: Vec<(String, String)>,
    /// A problem with the answers as a whole.
    pub(super) general: Option<String>,
}

impl Answers {
    fn error(&self, key: &str) -> Option<&str> {
        self.errors
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, message)| message.as_str())
    }
}

/// What the block says in place of the form.
pub(super) enum Notice {
    Sent,
    Closed,
}

/// `line` above the labels and values of the answers it is about.
fn unsent(line: &str, answers: &[(String, String)]) -> String {
    let rows: String = answers
        .iter()
        .map(|(label, value)| format!("<dt>{}</dt><dd>{}</dd>", esc(label), esc(value)))
        .collect();
    let rows = if rows.is_empty() {
        rows
    } else {
        format!("<dl>{rows}</dl>")
    };
    format!("<div class=\"published-form-unsent\"><p>{line}</p>{rows}</div>")
}

/// The block: the form, or `notice` in its place. `unshown` is what the
/// visitor sent for fields the form doesn't have.
pub(super) fn block(
    action: &str,
    csrf: &str,
    fields: &[Field],
    answers: &Answers,
    unshown: &[(String, String)],
    notice: Option<&Notice>,
) -> String {
    let said = |line: String| {
        format!(
            "<section class=\"published-form\" id=\"{ID}\" aria-label=\"Form\">{line}</section>"
        )
    };
    match notice {
        Some(Notice::Sent) => return said(notice_line(NoticeKind::Done, "Answers sent.")),
        Some(Notice::Closed) => {
            let kept = if unshown.is_empty() {
                String::new()
            } else {
                unsent("Your answers weren't sent:", unshown)
            };
            return said(format!(
                "<p role=\"status\">This form isn't taking answers right now.</p>{kept}"
            ));
        }
        None => {}
    }
    // A page opened without a Send answers nothing, so nothing has changed.
    let posted = answers.sent != Sent::default();
    let mut changed = false;
    let mut out = String::new();
    for (n, field) in fields.iter().enumerate() {
        let id = format!("form-field-{n}");
        let name = format!("field[{}]", field.key);
        let label = if field.required {
            field.label.clone()
        } else {
            format!("{} (optional)", field.label)
        };
        let value = if answers.sent.fits(field) {
            answers.sent.value(&field.key)
        } else {
            String::new()
        };
        let given = answers.sent.given(field);
        // The kinds below are the form's own, so the next Send can't tell
        // that a question changed: this answer has to say so.
        let now_changed = posted && answers.sent.changed(field);
        changed |= now_changed;
        let notes = Notes {
            error: answers.error(&field.key).or(now_changed.then_some(CHANGED)),
            given: given.as_deref(),
        };
        let required = if field.required { " required" } else { "" };
        out.push_str(&match &field.input {
            Input::Text { long: true, max } => textarea(&id, &name, &label, &value, *max, notes),
            Input::Text { long: false, max } => input(
                &id,
                &name,
                &label,
                "text",
                &value,
                &format!("maxlength=\"{max}\"{required}"),
                notes,
            ),
            Input::Typed(kind) => input(&id, &name, &label, kind, &value, required.trim(), notes),
            Input::Number { integer, min, max } => {
                let mut attrs = format!(
                    "inputmode=\"{}\" step=\"{}\"{required}",
                    if *integer { "numeric" } else { "decimal" },
                    if *integer { "1" } else { "any" }
                );
                if let Some(min) = min {
                    attrs.push_str(&format!(" min=\"{min}\""));
                }
                if let Some(max) = max {
                    attrs.push_str(&format!(" max=\"{max}\""));
                }
                input(&id, &name, &label, "number", &value, &attrs, notes)
            }
            Input::Check => {
                let checked = if value.is_empty() { "" } else { " checked" };
                format!(
                    "<div class=\"published-field published-check\"><label for=\"{id}\">\
                     <input id=\"{id}\" name=\"{name}\" type=\"checkbox\" value=\"{TICKED}\"{checked}{}>{}</label>{}</div>",
                    notes.attrs(&id),
                    esc(&field.label),
                    notes.html(&id)
                )
            }
            Input::Choice(choices) => {
                let mut options = String::from("<option value=\"\"></option>");
                for (choice, shown) in choices {
                    let selected = if *choice == value { " selected" } else { "" };
                    options.push_str(&format!(
                        "<option value=\"{}\"{selected}>{}</option>",
                        esc(choice),
                        esc(shown)
                    ));
                }
                format!(
                    "<div class=\"published-field\"><label for=\"{id}\">{}</label>\
                     <select id=\"{id}\" name=\"{name}\"{required}{}>{options}</select>{}</div>",
                    esc(&label),
                    notes.attrs(&id),
                    notes.html(&id)
                )
            }
        });
        let mut hidden = |name: &str, value: &str| {
            out.push_str(&format!(
                "<input type=\"hidden\" name=\"{name}[{}]\" value=\"{}\">",
                field.key,
                esc(value)
            ));
        };
        hidden("shown", field.input.kind());
        if let Some(labels) = field.input.labels() {
            hidden("labels", &labels);
        }
        if let Some(given) = &given {
            hidden("given", given);
        }
    }
    let notice = if !unshown.is_empty() {
        unsent(
            "Not sent yet. The form has changed and no longer asks for:",
            unshown,
        )
    } else if changed {
        unsent(
            "Not sent yet. The form has changed. Check the marked answers.",
            &[],
        )
    } else {
        String::new()
    };
    let general = field_error(answers.general.as_deref(), "form-error");
    said(format!(
        "<form action=\"{action}#{ID}\" accept-charset=\"UTF-8\" method=\"post\" novalidate>{csrf}{HONEYPOT_FIELD}\
         {notice}{general}{out}<button type=\"submit\">Send</button></form>",
        action = esc(action),
    ))
}
