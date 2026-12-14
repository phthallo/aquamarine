//! Crash reports: the shape the app sends to `POST /diagnostics/crash_reports`
//! and the scrub both sides run. The app scrubs before it queues a report,
//! so the person reads exactly what will be sent; the server scrubs again
//! before it stores one. A report carries no person, workspace, record id,
//! note text, title, tag or file path.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CrashReport {
    /// Made on the device, so the person can quote it.
    pub id: String,
    /// `TypeError`, `ApiError`, `panic` and so on.
    pub error_name: String,
    /// Only for the engine's own errors and Rust panics with a fixed text.
    #[serde(default)]
    pub message: Option<String>,
    /// Only for `ApiError`: the HTTP status.
    #[serde(default)]
    pub status: Option<u16>,
    #[serde(default)]
    pub frames: Vec<CrashFrame>,
    /// The route name, never a path with ids.
    pub screen: String,
    #[serde(default)]
    pub breadcrumbs: Vec<Breadcrumb>,
    pub app_version: String,
    pub app_commit: String,
    pub platform: String,
    /// Family and major version only.
    pub os: String,
    #[serde(default)]
    pub browser: Option<String>,
    pub pages_sealed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CrashFrame {
    pub function: String,
    /// A bundle file's name, a source path inside a crate, or `extension`.
    pub file: String,
    pub line: u32,
    pub column: u32,
}

/// A request that failed shortly before the crash.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Breadcrumb {
    pub method: String,
    pub path: String,
    pub status: u16,
    pub ms: u32,
}

/// The engine's own error types: their messages are written by the
/// JavaScript engine, not by the app or an extension.
const ENGINE_ERRORS: &[&str] = &[
    "TypeError",
    "RangeError",
    "ReferenceError",
    "SyntaxError",
    "EvalError",
    "URIError",
];
const PLATFORMS: &[&str] = &["web", "desktop", "android", "other"];
const METHODS: &[&str] = &["GET", "POST", "PATCH", "PUT", "DELETE"];
pub const MESSAGE_CHARS: usize = 160;
const MAX_FRAMES: usize = 8;
const MAX_BREADCRUMBS: usize = 10;

/// The report with every field cut down to what may be sent, or why it
/// cannot be sent at all.
pub fn scrub(report: CrashReport) -> Result<CrashReport, String> {
    if !uuid_like(&report.id) {
        return Err("id must be a UUID".into());
    }
    let error_name = report.error_name.trim();
    if error_name.is_empty()
        || error_name.len() > 40
        || !error_name.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return Err("error_name must be a short word".into());
    }
    let engine = ENGINE_ERRORS.contains(&error_name) || error_name == "panic";
    let message = report
        .message
        .filter(|_| engine)
        .map(|m| scrub_text(&m))
        .filter(|m| !m.is_empty());
    let status = report
        .status
        .filter(|s| error_name == "ApiError" && *s <= 599);
    let frames = report
        .frames
        .into_iter()
        .take(MAX_FRAMES)
        .map(|f| CrashFrame {
            function: keep(&f.function, 60, |c| {
                c.is_ascii_alphanumeric() || "_$.<>:".contains(c)
            })
            .unwrap_or_else(|| "?".into()),
            file: scrub_file(&f.file),
            line: f.line,
            column: f.column,
        })
        .collect();
    let screen = keep(&report.screen, 40, |c| {
        c.is_ascii_lowercase() || c.is_ascii_digit() || "/_-".contains(c)
    })
    .unwrap_or_else(|| "other".into());
    let breadcrumbs = report
        .breadcrumbs
        .into_iter()
        .filter(|b| METHODS.contains(&b.method.as_str()))
        .take(MAX_BREADCRUMBS)
        .map(|b| Breadcrumb {
            path: scrub_path(&b.path),
            status: b.status.min(599),
            ..b
        })
        .collect();
    let app_version = keep(&report.app_version, 40, |c| {
        c.is_ascii_alphanumeric() || ".+-".contains(c)
    })
    .ok_or("app_version is not a version")?;
    let app_commit = keep(&report.app_commit, 40, |c| c.is_ascii_hexdigit())
        .or_else(|| (report.app_commit == "dev").then(|| "dev".into()))
        .ok_or("app_commit is not a commit")?;
    let platform = if PLATFORMS.contains(&report.platform.as_str()) {
        report.platform
    } else {
        "other".into()
    };
    let short = |s: &str| keep(s, 40, |c| c.is_ascii_alphanumeric() || " ._-".contains(c));
    Ok(CrashReport {
        id: report.id.to_ascii_lowercase(),
        error_name: error_name.to_string(),
        message,
        status,
        frames,
        screen,
        breadcrumbs,
        app_version,
        app_commit,
        platform,
        os: short(&report.os).unwrap_or_else(|| "other".into()),
        browser: report.browser.as_deref().and_then(short),
        pages_sealed: report.pages_sealed,
    })
}

/// Groups reports of the same failure: the error and its first frame.
pub fn fingerprint(report: &CrashReport) -> String {
    let mut hash = Sha256::new();
    hash.update(report.error_name.as_bytes());
    if let Some(f) = report.frames.first() {
        hash.update(format!("|{}|{}|{}", f.function, f.file, f.line).as_bytes());
    }
    hash.finalize()
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// `s` trimmed, if non-empty, at most `max` characters and made only of
/// characters `ok` accepts.
fn keep(s: &str, max: usize, ok: impl Fn(char) -> bool) -> Option<String> {
    let s = s.trim();
    (!s.is_empty() && s.chars().count() <= max && s.chars().all(ok)).then(|| s.to_string())
}

fn uuid_like(s: &str) -> bool {
    s.len() == 36
        && s.char_indices().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

/// Where a closing quote for `open` may be.
fn closing(open: char) -> Option<char> {
    match open {
        '"' => Some('"'),
        '\'' => Some('\''),
        '`' => Some('`'),
        '“' => Some('”'),
        '‘' => Some('’'),
        '«' => Some('»'),
        _ => None,
    }
}

/// An error message with every quoted part, address, URL, id, long number
/// and token-like run taken out, on one line, at most [`MESSAGE_CHARS`]
/// characters. Quoted parts go because engines quote the input they choke
/// on (`Unexpected token 'm', "my note" is not valid JSON`). An apostrophe
/// inside a word, as in "can't", does not open a quote.
pub fn scrub_text(text: &str) -> String {
    let mut unquoted = String::new();
    let mut chars = text.chars().peekable();
    let mut previous: Option<char> = None;
    while let Some(c) = chars.next() {
        let opens = closing(c).is_some()
            && !(matches!(c, '\'' | '’') && previous.is_some_and(char::is_alphanumeric));
        if opens {
            let close = closing(c).unwrap_or(c);
            for next in chars.by_ref() {
                if next == close {
                    break;
                }
            }
            unquoted.push('…');
            previous = Some('…');
        } else {
            unquoted.push(c);
            previous = Some(c);
        }
    }
    let words: Vec<String> = unquoted.split_whitespace().map(scrub_word).collect();
    let line = words.join(" ");
    line.chars().take(MESSAGE_CHARS).collect()
}

fn scrub_word(word: &str) -> String {
    let core = word.trim_matches(|c: char| !c.is_alphanumeric());
    let lower = word.to_ascii_lowercase();
    if word.contains('@') {
        "[email]".into()
    } else if lower.contains("://") || lower.starts_with("www.") || lower.starts_with("blob:") {
        "[url]".into()
    } else if uuid_like(core) {
        word.replace(core, ":id")
    } else if core.len() >= 6 && core.chars().all(|c| c.is_ascii_digit()) {
        word.replace(core, "#")
    } else if word.chars().filter(|c| c.is_ascii_alphanumeric()).count() >= 24
        && !word.contains(' ')
    {
        "[redacted]".into()
    } else if word.contains('/') || word.contains('\\') {
        "[path]".into()
    } else {
        word.to_string()
    }
}

/// How many leading path segments may stay as written (`api`, `v1` and the
/// resource). Later ones can be names the person chose, such as a tag.
const PATH_WORDS: usize = 3;

/// A request path as a template: no origin, query or fragment. Ids become
/// `:id`; past the resource, any other segment becomes `…`.
pub fn scrub_path(path: &str) -> String {
    let path = path.split(['?', '#']).next().unwrap_or("");
    let path = match path.find("://") {
        Some(i) => path[i + 3..].find('/').map_or("", |j| &path[i + 3 + j..]),
        None => path,
    };
    let segments: Vec<&str> = path
        .split('/')
        .enumerate()
        .map(|(i, s)| {
            if s.is_empty() {
                ""
            } else if uuid_like(s) || s.chars().all(|c| c.is_ascii_digit()) {
                ":id"
            } else if i > PATH_WORDS {
                "…"
            } else if s.len() > 30
                || !s
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c))
            {
                ":x"
            } else {
                s
            }
        })
        .collect();
    let joined = segments.join("/");
    let joined: String = joined.chars().take(120).collect();
    if joined.is_empty() {
        "/".into()
    } else {
        joined
    }
}

/// A frame's file: a bundle file name or a path inside a crate, never a
/// path on someone's machine. Extension code is only `extension`.
pub fn scrub_file(file: &str) -> String {
    let file = file.split(['?', '#']).next().unwrap_or("").trim();
    let lower = file.to_ascii_lowercase();
    if lower.starts_with("blob:") || lower.contains("extension") {
        return "extension".into();
    }
    let ok = !file.is_empty()
        && file.len() <= 100
        && !file.starts_with('/')
        && !file.contains("..")
        && !file.contains("://")
        && file
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._/-".contains(c));
    if ok { file.to_string() } else { "?".into() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn report() -> CrashReport {
        CrashReport {
            id: "3f2a6c1e-0b7d-4e8a-9c3f-1a2b3c4d5e6f".into(),
            error_name: "TypeError".into(),
            message: Some("Cannot read properties of undefined (reading 'title')".into()),
            status: None,
            frames: vec![CrashFrame {
                function: "renderNote".into(),
                file: "index-3fa2.js".into(),
                line: 1,
                column: 20431,
            }],
            screen: "notes".into(),
            breadcrumbs: vec![],
            app_version: "0.9.1".into(),
            app_commit: "40851b2f".into(),
            platform: "desktop".into(),
            os: "Linux".into(),
            browser: None,
            pages_sealed: true,
        }
    }

    /// The cases the app and the server must agree on, kept as data so a
    /// new leak can be added as one line.
    #[test]
    fn shared_cases() {
        let cases: Value =
            serde_json::from_str(include_str!("crash_scrub_cases.json")).expect("cases are JSON");
        for case in cases.as_array().expect("a list") {
            let input = case["in"].as_str().unwrap_or_default();
            let want = case["out"].as_str().unwrap_or_default();
            let got = match case["kind"].as_str() {
                Some("text") => scrub_text(input),
                Some("path") => scrub_path(input),
                Some("file") => scrub_file(input),
                other => panic!("unknown kind {other:?}"),
            };
            assert_eq!(got, want, "{} {input:?}", case["kind"]);
        }
    }

    #[test]
    fn only_engine_errors_and_panics_keep_a_message() {
        let mut r = report();
        r.error_name = "Error".into();
        r.message = Some("Couldn't save Dinner with Sam".into());
        assert_eq!(scrub(r).map(|r| r.message), Ok(None));
        let mut r = report();
        r.error_name = "ApiError".into();
        r.message = Some("Title Dinner with Sam is taken".into());
        r.status = Some(422);
        let r = scrub(r).expect("valid");
        assert_eq!((r.message, r.status), (None, Some(422)));
        let r = scrub(report()).expect("valid");
        assert_eq!(
            r.message.as_deref(),
            Some("Cannot read properties of undefined (reading …)")
        );
    }

    #[test]
    fn status_is_kept_only_for_api_errors() {
        let mut r = report();
        r.status = Some(500);
        assert_eq!(scrub(r).map(|r| r.status), Ok(None));
    }

    #[test]
    fn bad_ids_and_names_are_refused() {
        let mut r = report();
        r.id = "my note".into();
        assert!(scrub(r).is_err());
        let mut r = report();
        r.error_name = "Type Error: my note".into();
        assert!(scrub(r).is_err());
    }

    #[test]
    fn fields_outside_the_lists_are_replaced() {
        let mut r = report();
        r.screen = "notes/3f2a6c1e-0b7d-4e8a-9c3f-1a2b3c4d5e6f".into();
        r.platform = "linux".into();
        r.os = "Linux 6.17.1-300.fc43.x86_64 (my-laptop)".into();
        r.frames = (0..20)
            .map(|i| CrashFrame {
                function: "a b".into(),
                file: "/home/sam/notes/Diary.md".into(),
                line: i,
                column: 0,
            })
            .collect();
        r.breadcrumbs = vec![
            Breadcrumb {
                method: "GET".into(),
                path:
                    "https://is.example/api/v1/pages/3f2a6c1e-0b7d-4e8a-9c3f-1a2b3c4d5e6f?q=diary"
                        .into(),
                status: 404,
                ms: 12,
            },
            Breadcrumb {
                method: "TRACE".into(),
                path: "/".into(),
                status: 0,
                ms: 0,
            },
        ];
        let r = scrub(r).expect("valid");
        assert_eq!(r.screen, "other");
        assert_eq!(r.platform, "other");
        assert_eq!(r.os, "other");
        assert_eq!(r.frames.len(), MAX_FRAMES);
        assert_eq!(
            (r.frames[0].function.as_str(), r.frames[0].file.as_str()),
            ("?", "?")
        );
        assert_eq!(r.breadcrumbs.len(), 1);
        assert_eq!(r.breadcrumbs[0].path, "/api/v1/pages/:id");
    }

    #[test]
    fn fingerprint_follows_the_error_and_first_frame() {
        let a = report();
        let mut b = report();
        b.id = "00000000-0000-4000-8000-000000000000".into();
        b.message = None;
        assert_eq!(fingerprint(&a), fingerprint(&b));
        b.frames[0].line = 2;
        assert_ne!(fingerprint(&a), fingerprint(&b));
        assert_eq!(fingerprint(&a).len(), 16);
    }

    #[test]
    fn unknown_fields_are_refused() {
        let json = r#"{"id":"3f2a6c1e-0b7d-4e8a-9c3f-1a2b3c4d5e6f","error_name":"TypeError",
            "screen":"notes","app_version":"1","app_commit":"dev","platform":"web","os":"Linux",
            "pages_sealed":false,"note":"Dinner with Sam"}"#;
        assert!(serde_json::from_str::<CrashReport>(json).is_err());
    }
}
