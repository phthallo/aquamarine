//! The JSON the server puts in the web app's page, in
//! `<script type="application/json" id="boot">` (docs/server-routes.md).

use serde::Deserialize;
use serde_json::Value;

use crate::ToastKind;

/// No `Debug`: it holds the session token.
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Boot {
    /// Scheme and host, no path.
    pub server: String,
    pub token: String,
    /// The workspace the page was opened for.
    pub account: Option<String>,
    /// Messages from the request that redirected here, such as an OAuth
    /// callback's "Slack connected.".
    #[serde(deserialize_with = "flash")]
    pub flash: Vec<Flash>,
}

#[derive(Debug, PartialEq)]
pub struct Flash {
    pub kind: ToastKind,
    pub message: String,
}

impl Boot {
    /// Empty when `text` is not a boot JSON, so the gate asks for a server.
    pub fn parse(text: &str) -> Boot {
        serde_json::from_str(text).unwrap_or_default()
    }
}

/// Skips entries it cannot read instead of failing, so a malformed flash
/// never costs the page its session.
fn flash<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Flash>, D::Error> {
    #[derive(Deserialize)]
    struct Raw {
        kind: String,
        message: String,
    }
    let Value::Array(entries) = Value::deserialize(d)? else {
        return Ok(Vec::new());
    };
    Ok(entries
        .into_iter()
        .filter_map(|entry| serde_json::from_value::<Raw>(entry).ok())
        .filter_map(|raw| {
            let kind = match raw.kind.as_str() {
                "notice" => ToastKind::Info,
                "alert" => ToastKind::Error,
                _ => return None,
            };
            Some(Flash {
                kind,
                message: raw.message,
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flash(kind: ToastKind, message: &str) -> Flash {
        Flash {
            kind,
            message: message.to_string(),
        }
    }

    #[test]
    fn reads_flash_as_toasts_and_keeps_the_session_when_flash_is_malformed() {
        let cases = [
            (
                r#""flash":[{"kind":"notice","message":"Slack connected."},{"kind":"alert","message":"Slack declined the connection."}]"#,
                vec![
                    flash(ToastKind::Info, "Slack connected."),
                    flash(ToastKind::Error, "Slack declined the connection."),
                ],
            ),
            (
                r#""flash":[{"kind":"warning","message":"Unknown kind."},{"kind":"alert"},"text",{"kind":"notice","message":"Kept."}]"#,
                vec![flash(ToastKind::Info, "Kept.")],
            ),
            (
                r#""flash":{"kind":"notice","message":"Not a list."}"#,
                vec![],
            ),
            (r#""other":1"#, vec![]),
        ];
        for (extra, expected) in cases {
            let text =
                format!(r#"{{"server":"https://aq.example","token":"t0k","account":"7",{extra}}}"#);
            let boot = Boot::parse(&text);
            assert_eq!(boot.token, "t0k", "{extra}");
            assert_eq!(boot.account.as_deref(), Some("7"), "{extra}");
            assert_eq!(boot.flash, expected, "{extra}");
        }
    }
}
