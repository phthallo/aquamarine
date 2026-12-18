//! The form block of a note published as a form: one field per property
//! the publisher chose, labelled from the collection's schema. Plain HTML,
//! since published pages run no script.
use crate::browser::esc;
use crate::public_form::HONEYPOT_FIELD;
use crate::public_form::form::{Field, Input};
use crate::routes::home::{NoticeKind, notice as notice_line};

use super::booking::{field_error, input, textarea};

/// What the visitor sent last, by field key, shown again with what was
/// wrong with it.
#[derive(Default)]
pub(super) struct Answers {
    pub(super) values: serde_json::Map<String, serde_json::Value>,
    pub(super) errors: Vec<(String, String)>,
    /// A problem with the answers as a whole.
    pub(super) general: Option<String>,
}

impl Answers {
    fn value(&self, key: &str) -> String {
        self.values
            .get(key)
            .map(crate::params::to_s)
            .unwrap_or_default()
    }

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

/// The block: the form, or `notice` in its place.
pub(super) fn block(
    action: &str,
    csrf: &str,
    fields: &[Field],
    answers: &Answers,
    notice: Option<&Notice>,
) -> String {
    let said = |line: String| {
        format!("<section class=\"published-form\" aria-label=\"Form\">{line}</section>")
    };
    match notice {
        Some(Notice::Sent) => return said(notice_line(NoticeKind::Done, "Answers sent.")),
        Some(Notice::Closed) => {
            return said("<p role=\"status\">This form isn't taking answers right now.</p>".into());
        }
        None => {}
    }
    let mut out = String::new();
    for (n, field) in fields.iter().enumerate() {
        let id = format!("form-field-{n}");
        let name = format!("field[{}]", field.key);
        let label = if field.required {
            field.label.clone()
        } else {
            format!("{} (optional)", field.label)
        };
        let value = answers.value(&field.key);
        let error = answers.error(&field.key);
        let required = if field.required { " required" } else { "" };
        out.push_str(&match &field.input {
            Input::Text { long: true, max } => textarea(&id, &name, &label, &value, *max, error),
            Input::Text { long: false, max } => input(
                &id,
                &name,
                &label,
                "text",
                &value,
                &format!("maxlength=\"{max}\"{required}"),
                error,
            ),
            Input::Typed(kind) => input(&id, &name, &label, kind, &value, required.trim(), error),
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
                input(&id, &name, &label, "number", &value, &attrs, error)
            }
            Input::Check => {
                let checked = if matches!(answers.values.get(&field.key), Some(v) if !crate::params::to_s(v).is_empty())
                {
                    " checked"
                } else {
                    ""
                };
                format!(
                    "<div class=\"published-field published-check\"><label for=\"{id}\">\
                     <input id=\"{id}\" name=\"{name}\" type=\"checkbox\" value=\"1\"{checked}>{}</label></div>",
                    esc(&field.label)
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
                let error_id = format!("{id}-error");
                let invalid = if error.is_some() {
                    format!(" aria-invalid=\"true\" aria-describedby=\"{error_id}\"")
                } else {
                    String::new()
                };
                format!(
                    "<div class=\"published-field\"><label for=\"{id}\">{}</label>\
                     <select id=\"{id}\" name=\"{name}\"{required}{invalid}>{options}</select>{}</div>",
                    esc(&label),
                    field_error(error, &error_id)
                )
            }
        });
    }
    let general = field_error(answers.general.as_deref(), "form-error");
    format!(
        "<section class=\"published-form\" aria-label=\"Form\">\
         <form action=\"{action}\" accept-charset=\"UTF-8\" method=\"post\" novalidate>{csrf}{HONEYPOT_FIELD}\
         {out}{general}<button type=\"submit\">Send</button></form></section>",
        action = esc(action),
    )
}
