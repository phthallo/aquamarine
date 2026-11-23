//! The messages a server wrote to `CONTRACT_MAIL_DIR` instead of sending
//! them: Rails' `:file` delivery and the Rust server's `AQUAMARINE_MAIL_DIR`
//! both append each message to a file named after its recipient. Cases
//! compare parts of a message and never print it, since a sign-in message
//! carries a code.
use std::path::PathBuf;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

/// One decoded message.
pub struct Mail {
    pub subject: String,
    pub to: String,
    pub text: String,
    pub html: String,
}

/// Drops the messages kept for `address`, so [`to`] reads the next one.
pub fn forget(address: &str) {
    if let Ok(dir) = std::env::var("CONTRACT_MAIL_DIR") {
        let _ = std::fs::remove_file(PathBuf::from(dir).join(address));
    }
}

/// The one message sent to `address`, waiting up to 15 seconds for the
/// server's job to write it.
pub fn to(address: &str) -> Result<Mail, String> {
    let dir = std::env::var("CONTRACT_MAIL_DIR")
        .map_err(|_| "CONTRACT_MAIL_DIR is not set".to_string())?;
    let path = PathBuf::from(dir).join(address);
    let started = Instant::now();
    loop {
        if let Ok(bytes) = std::fs::read(&path)
            && bytes.ends_with(b"\r\n\r\n")
        {
            let raw = String::from_utf8_lossy(&bytes).replace("\r\n", "\n");
            return parse(raw.trim_end());
        }
        if started.elapsed() > Duration::from_secs(15) {
            return Err("no message arrived within 15 seconds".into());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn parse(raw: &str) -> Result<Mail, String> {
    let (headers, body) = split(raw);
    let header = |name: &str| find(&headers, name).unwrap_or_default();
    let mut mail = Mail {
        subject: decode_words(&header("subject")),
        to: header("to"),
        text: String::new(),
        html: String::new(),
    };
    let boundary =
        param(&header("content-type"), "boundary").ok_or("the message is not multipart")?;
    for part in body.split(&format!("--{boundary}")).skip(1) {
        if part.starts_with("--") {
            break;
        }
        let (part_headers, part_body) = split(part.trim_start_matches('\n'));
        let kind = find(&part_headers, "content-type").unwrap_or_default();
        let encoding = find(&part_headers, "content-transfer-encoding")
            .unwrap_or_default()
            .to_lowercase();
        let decoded = match encoding.as_str() {
            "quoted-printable" => quoted_printable(part_body),
            "base64" => {
                let joined: String = part_body.split_whitespace().collect();
                let bytes = STANDARD
                    .decode(joined)
                    .map_err(|_| "a part's base64 does not decode")?;
                String::from_utf8_lossy(&bytes).into_owned()
            }
            _ => part_body.to_string(),
        };
        if kind.starts_with("text/plain") {
            mail.text = decoded;
        } else if kind.starts_with("text/html") {
            mail.html = decoded;
        }
    }
    Ok(mail)
}

/// Unfolded headers (lowercase name, value) and the body.
fn split(raw: &str) -> (Vec<(String, String)>, &str) {
    let (head, body) = raw.split_once("\n\n").unwrap_or((raw, ""));
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in head.lines() {
        if line.starts_with([' ', '\t']) {
            if let Some(last) = headers.last_mut() {
                last.1.push(' ');
                last.1.push_str(line.trim());
            }
        } else if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_lowercase(), value.trim().to_string()));
        }
    }
    (headers, body)
}

fn find(headers: &[(String, String)], name: &str) -> Option<String> {
    headers
        .iter()
        .find(|(n, _)| n == name)
        .map(|(_, v)| v.clone())
}

fn param(value: &str, name: &str) -> Option<String> {
    value.split(';').find_map(|piece| {
        let (key, val) = piece.trim().split_once('=')?;
        (key.trim().eq_ignore_ascii_case(name)).then(|| val.trim().trim_matches('"').to_string())
    })
}

fn quoted_printable(text: &str) -> String {
    let mut bytes = Vec::new();
    let mut lines = text.split('\n').peekable();
    while let Some(line) = lines.next() {
        let soft = line.ends_with('=');
        let line = if soft { &line[..line.len() - 1] } else { line };
        let raw = line.as_bytes();
        let mut i = 0;
        while i < raw.len() {
            if raw[i] == b'='
                && i + 2 < raw.len()
                && let Some(byte) = std::str::from_utf8(&raw[i + 1..i + 3])
                    .ok()
                    .and_then(|hex| u8::from_str_radix(hex, 16).ok())
            {
                bytes.push(byte);
                i += 3;
            } else {
                bytes.push(raw[i]);
                i += 1;
            }
        }
        if !soft && lines.peek().is_some() {
            bytes.push(b'\n');
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// RFC 2047 encoded words, as a long or non-ASCII subject arrives.
fn decode_words(value: &str) -> String {
    let mut out = String::new();
    let mut previous_word = false;
    for token in value.split(' ') {
        let word = token
            .strip_prefix("=?")
            .and_then(|t| t.strip_suffix("?="))
            .and_then(|t| {
                let mut parts = t.splitn(3, '?');
                let _charset = parts.next()?;
                let encoding = parts.next()?.to_ascii_uppercase();
                let text = parts.next()?;
                match encoding.as_str() {
                    "B" => STANDARD
                        .decode(text)
                        .ok()
                        .map(|b| String::from_utf8_lossy(&b).into_owned()),
                    "Q" => Some(quoted_printable(&text.replace('_', " "))),
                    _ => None,
                }
            });
        match word {
            Some(word) => {
                if !out.is_empty() && !previous_word {
                    out.push(' ');
                }
                out.push_str(&word);
                previous_word = true;
            }
            None => {
                if !out.is_empty() {
                    out.push(' ');
                }
                out.push_str(token);
                previous_word = false;
            }
        }
    }
    out
}
