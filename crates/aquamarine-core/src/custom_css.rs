//! Reads the web client's custom CSS (the `custom_css` preference) for what
//! theme preferences can hold, since this app does not run CSS
//! (docs/rust-slint-rewrite.md, Themes). Variables and the font set on the
//! whole page carry over, per colour scheme; every other rule is reported
//! with the reason it did not. Values come back as written: the caller
//! checks them against what it can draw.

/// The variables the theme overrides hold, as `theme_tokens` keys.
pub const VARIABLES: [&str; 9] = [
    "bg",
    "surface",
    "surface-2",
    "line",
    "ink",
    "ink-2",
    "accent",
    "accent-ink",
    "radius",
];

/// The longest rule text a report keeps.
const SHOWN: usize = 160;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Schemes {
    pub light: bool,
    pub dark: bool,
}

pub const BOTH: Schemes = Schemes {
    light: true,
    dark: true,
};
pub const LIGHT: Schemes = Schemes {
    light: true,
    dark: false,
};
pub const DARK: Schemes = Schemes {
    light: false,
    dark: true,
};

impl Schemes {
    fn and(self, other: Schemes) -> Schemes {
        Schemes {
            light: self.light && other.light,
            dark: self.dark && other.dark,
        }
    }

    fn or(self, other: Schemes) -> Schemes {
        Schemes {
            light: self.light || other.light,
            dark: self.dark || other.dark,
        }
    }

    fn none(self) -> bool {
        !self.light && !self.dark
    }
}

/// `--key: value` set on the page for `schemes`. `text` is the rule it came
/// from, for the report when the value is refused.
#[derive(Clone, Debug, PartialEq)]
pub struct Override {
    pub key: String,
    pub value: String,
    pub schemes: Schemes,
    pub text: String,
}

/// A rule or declaration that did not carry over.
#[derive(Clone, Debug, PartialEq)]
pub struct Skipped {
    pub text: String,
    pub reason: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Mapped {
    /// In the order to apply them: those for both schemes first, as a
    /// scheme's own selector outranks `:root` in CSS.
    pub overrides: Vec<Override>,
    /// The font preference: "sans", "serif" or "mono".
    pub font: Option<&'static str>,
    pub skipped: Vec<Skipped>,
}

pub fn map(css: &str) -> Mapped {
    let css = without_comments(css);
    let mut mapped = Mapped::default();
    mapped.walk(&css, BOTH);
    mapped.overrides.sort_by_key(|o| o.schemes != BOTH);
    mapped
}

impl Mapped {
    fn skip(&mut self, text: String, reason: &str) {
        self.skipped.push(Skipped {
            text: shown(&text),
            reason: reason.to_string(),
        });
    }

    fn walk(&mut self, text: &str, schemes: Schemes) {
        for (prelude, body) in items(text) {
            let Some(body) = body else {
                let reason = if prelude.to_ascii_lowercase().starts_with("@import") {
                    "This app does not load other stylesheets"
                } else {
                    "Not a CSS rule"
                };
                self.skip(prelude.to_string(), reason);
                continue;
            };
            let rule = format!("{prelude} {{ {body} }}");
            if prelude.starts_with('@') {
                match media_schemes(prelude) {
                    Some(inner) => self.walk(body, schemes.and(inner)),
                    None => self.skip(rule, "Only colour scheme media queries carry over"),
                }
                continue;
            }
            match page_schemes(prelude).map(|s| s.and(schemes)) {
                None => self.skip(
                    rule,
                    "Restyles one part of the app; theme settings apply to the whole app",
                ),
                Some(s) if s.none() => self.skip(rule, "Never applies"),
                Some(s) => self.declarations(prelude, body, s),
            }
        }
    }

    fn declarations(&mut self, selector: &str, body: &str, schemes: Schemes) {
        for (declaration, nested) in items(body) {
            if let Some(nested) = nested {
                self.skip(
                    format!("{declaration} {{ {nested} }}"),
                    "Restyles one part of the app; theme settings apply to the whole app",
                );
                continue;
            }
            let text = format!("{selector} {{ {declaration} }}");
            let Some((name, value)) = declaration.split_once(':') else {
                self.skip(text, "Not a CSS declaration");
                continue;
            };
            let name = name.trim().to_ascii_lowercase();
            let value = value.trim();
            let value = match value.to_ascii_lowercase().rfind("!important") {
                Some(at) => value[..at].trim(),
                None => value,
            };
            if name == "--font" || name == "font-family" {
                self.font(text, value, schemes);
            } else if let Some(key) = name.strip_prefix("--") {
                if VARIABLES.contains(&key) {
                    self.overrides.push(Override {
                        key: key.to_string(),
                        value: value.to_string(),
                        schemes,
                        text: shown(&text),
                    });
                } else {
                    self.skip(text, "No theme setting for this variable");
                }
            } else {
                self.skip(text, "Only the theme variables and the font carry over");
            }
        }
    }

    /// The first generic family of the stack becomes the font preference.
    fn font(&mut self, text: String, stack: &str, schemes: Schemes) {
        if schemes != BOTH {
            self.skip(text, "The font is the same in light and dark");
            return;
        }
        let families: Vec<String> = split(stack, b',')
            .into_iter()
            .map(|f| f.trim().trim_matches(['"', '\'']).to_ascii_lowercase())
            .collect();
        let role = families.iter().find_map(|f| match f.as_str() {
            "sans-serif" | "system-ui" | "ui-sans-serif" => Some("sans"),
            "serif" | "ui-serif" => Some("serif"),
            "monospace" | "ui-monospace" => Some("mono"),
            _ => None,
        });
        let Some(role) = role else {
            self.skip(
                text,
                "Only a generic family carries over: serif, sans-serif or monospace",
            );
            return;
        };
        self.font = Some(role);
        if families.len() > 1 {
            let reason = format!("Named fonts do not carry over; the {role} font is used");
            self.skip(text, &reason);
        }
    }
}

/// The schemes a selector list applies to when every selector is the
/// whole page (`:root`, `html` or `body`), optionally with a
/// `[data-theme]`; `None` otherwise.
fn page_schemes(selectors: &str) -> Option<Schemes> {
    let mut out = Schemes {
        light: false,
        dark: false,
    };
    for selector in split(selectors, b',') {
        let s = selector.trim().to_ascii_lowercase();
        let rest = [":root", "html", "body"]
            .iter()
            .find_map(|p| s.strip_prefix(p))
            .unwrap_or(&s);
        if rest.is_empty() && rest.len() != s.len() {
            out = out.or(BOTH);
            continue;
        }
        let value = rest
            .strip_prefix("[data-theme")?
            .trim_start()
            .strip_prefix('=')?
            .strip_suffix(']')?
            .trim()
            .trim_matches(['"', '\'']);
        out = out.or(match value {
            "light" => LIGHT,
            "dark" => DARK,
            "system" => BOTH,
            _ => return None,
        });
    }
    Some(out)
}

/// `@media (prefers-color-scheme: light|dark)`.
fn media_schemes(prelude: &str) -> Option<Schemes> {
    let compact: String = prelude
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    match compact.as_str() {
        "@media(prefers-color-scheme:light)" => Some(LIGHT),
        "@media(prefers-color-scheme:dark)" => Some(DARK),
        _ => None,
    }
}

fn without_comments(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let mut rest = css;
    while let Some(start) = rest.find("/*") {
        out.push_str(&rest[..start]);
        rest = rest[start + 2..]
            .find("*/")
            .map_or("", |end| &rest[start + 2 + end + 2..]);
    }
    out.push_str(rest);
    out
}

/// Whitespace collapsed and long text cut.
fn shown(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= SHOWN {
        return text;
    }
    let cut: String = text.chars().take(SHOWN - 1).collect();
    format!("{cut}…")
}

/// The statements of `text`: a prelude with its `{ … }` body, or a
/// statement ended by `;` with none. Quotes and parentheses are skipped
/// over, so `url(data:…;…)` stays whole.
fn items(text: &str) -> Vec<(&str, Option<&str>)> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let (mut start, mut i, mut depth) = (0, 0, 0usize);
    let mut quote = None;
    while i < bytes.len() {
        let c = bytes[i];
        if let Some(q) = quote {
            if c == b'\\' {
                i += 1;
            } else if c == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        match c {
            b'"' | b'\'' => quote = Some(c),
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b';' if depth == 0 => {
                let statement = text[start..i].trim();
                if !statement.is_empty() {
                    out.push((statement, None));
                }
                start = i + 1;
            }
            b'{' => {
                let end = closing(bytes, i + 1);
                out.push((text[start..i].trim(), Some(text[i + 1..end].trim())));
                i = end;
                start = (end + 1).min(bytes.len());
            }
            b'}' => start = i + 1,
            _ => {}
        }
        i += 1;
    }
    let statement = text[start.min(text.len())..].trim();
    if !statement.is_empty() {
        out.push((statement, None));
    }
    out
}

/// The index of the `}` that closes a block opened just before `from`, or
/// the end of the text.
fn closing(bytes: &[u8], from: usize) -> usize {
    let (mut i, mut depth) = (from, 1usize);
    let mut quote = None;
    while i < bytes.len() {
        let c = bytes[i];
        if let Some(q) = quote {
            if c == b'\\' {
                i += 1;
            } else if c == q {
                quote = None;
            }
        } else {
            match c {
                b'"' | b'\'' => quote = Some(c),
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        return i;
                    }
                }
                _ => {}
            }
        }
        i += 1;
    }
    bytes.len()
}

/// `text` split at `separator` outside quotes, parentheses and brackets.
fn split(text: &str, separator: u8) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let (mut start, mut depth) = (0, 0usize);
    let mut quote = None;
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        if let Some(q) = quote {
            if c == b'\\' {
                i += 1;
            } else if c == q {
                quote = None;
            }
        } else if c == b'"' || c == b'\'' {
            quote = Some(c);
        } else if c == b'(' || c == b'[' {
            depth += 1;
        } else if c == b')' || c == b']' {
            depth = depth.saturating_sub(1);
        } else if c == separator && depth == 0 {
            out.push(&text[start..i]);
            start = i + 1;
        }
        i += 1;
    }
    out.push(&text[start.min(text.len())..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn overrides(css: &str) -> Vec<(String, String, Schemes)> {
        map(css)
            .overrides
            .into_iter()
            .map(|o| (o.key, o.value, o.schemes))
            .collect()
    }

    fn skipped(css: &str) -> Vec<(String, String)> {
        map(css)
            .skipped
            .into_iter()
            .map(|s| (s.text, s.reason))
            .collect()
    }

    fn o(key: &str, value: &str, schemes: Schemes) -> (String, String, Schemes) {
        (key.into(), value.into(), schemes)
    }

    #[test]
    fn page_variables_carry_to_the_schemes_their_selectors_and_media_name() {
        let css = r#"
/* my colours */
:root { --accent: #e11d48; --radius: 4px !important; }
[data-theme="dark"] { --bg: #0b0b0b; }
@media (prefers-color-scheme: light) { html { --surface: #fafafa; } }
:root, :root[data-theme=system] { --bg: #ffffff; }
"#;
        assert_eq!(
            overrides(css),
            [
                o("accent", "#e11d48", BOTH),
                o("radius", "4px", BOTH),
                o("bg", "#ffffff", BOTH),
                o("bg", "#0b0b0b", DARK),
                o("surface", "#fafafa", LIGHT),
            ]
        );
        assert_eq!(skipped(css), []);
    }

    #[test]
    fn the_first_generic_family_becomes_the_font() {
        let named = r#"body { font-family: "Inter", system-ui, sans-serif; }"#;
        assert_eq!(map(named).font, Some("sans"));
        assert_eq!(
            skipped(named),
            [(
                r#"body { font-family: "Inter", system-ui, sans-serif }"#.to_string(),
                "Named fonts do not carry over; the sans font is used".to_string()
            )]
        );
        assert_eq!(map(":root { --font: ui-monospace }").font, Some("mono"));
        assert_eq!(map("html { --font: Georgia, serif; }").font, Some("serif"));

        let unknown = map(":root { --font: Georgia; }");
        assert_eq!(unknown.font, None);
        assert_eq!(unknown.skipped.len(), 1);
        let dark_only = map("[data-theme=dark] { font-family: serif; }");
        assert_eq!(dark_only.font, None);
        assert_eq!(
            dark_only.skipped[0].reason,
            "The font is the same in light and dark"
        );
    }

    #[test]
    fn everything_else_is_reported_with_its_reason() {
        let css = r#"
@import url("https://fonts.example/x.css");
.sidebar { background: #000; }
:root { --font-mono: "Fira Code"; color: red; --bg: url(data:image/png;base64,AAA); }
@media (max-width: 600px) { :root { --radius: 0; } }
[data-theme="dark"] .card { box-shadow: none; }
@media (prefers-color-scheme: dark) { [data-theme="light"] { --ink: #000; } }
"#;
        let part = "Restyles one part of the app; theme settings apply to the whole app";
        let expected: Vec<(String, String)> = [
            (
                r#"@import url("https://fonts.example/x.css")"#,
                "This app does not load other stylesheets",
            ),
            (".sidebar { background: #000; }", part),
            (
                r#":root { --font-mono: "Fira Code" }"#,
                "No theme setting for this variable",
            ),
            (
                ":root { color: red }",
                "Only the theme variables and the font carry over",
            ),
            (
                "@media (max-width: 600px) { :root { --radius: 0; } }",
                "Only colour scheme media queries carry over",
            ),
            (r#"[data-theme="dark"] .card { box-shadow: none; }"#, part),
            (r#"[data-theme="light"] { --ink: #000; }"#, "Never applies"),
        ]
        .into_iter()
        .map(|(t, r)| (t.to_string(), r.to_string()))
        .collect();
        assert_eq!(skipped(css), expected);
        // The caller checks values, so this one arrives whole.
        assert_eq!(
            overrides(css),
            [o("bg", "url(data:image/png;base64,AAA)", BOTH)]
        );
    }
}
