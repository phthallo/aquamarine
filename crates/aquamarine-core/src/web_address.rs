//! Web addresses in text, and when two of them are one page: `keyOf` and
//! `addressesIn` in `clients/app/src/saved_address.ts`, which share the cases
//! in `web_address_cases.json`.
use url::Url;

/// A longer address is passed over: the limit of a saved page's.
const MAX_CHARS: usize = 2_000;

/// The form in which two addresses of one page are equal: the host in lower
/// case, without the scheme, a user name, the parameters that only track, the
/// fragment and a slash at the end. `None` for what is no web address.
pub fn key(address: &str) -> Option<String> {
    if address.chars().count() > MAX_CHARS {
        return None;
    }
    let url = Url::parse(address.trim()).ok()?;
    matches!(url.scheme(), "http" | "https").then(|| key_of(&url))
}

pub fn key_of(url: &Url) -> String {
    let tracks = |name: &str| {
        let name = name.to_ascii_lowercase();
        name.starts_with("utm_") || name == "fbclid" || name == "gclid"
    };
    let mut url = url.clone();
    if url.query_pairs().any(|(name, _)| tracks(&name)) {
        let kept: Vec<(String, String)> = url
            .query_pairs()
            .filter(|(name, _)| !tracks(name))
            .map(|(name, value)| (name.into_owned(), value.into_owned()))
            .collect();
        url.query_pairs_mut().clear().extend_pairs(kept);
    }
    let mut key = url.host_str().unwrap_or_default().to_string();
    if let Some(port) = url.port() {
        key.push_str(&format!(":{port}"));
    }
    let path = url.path();
    key.push_str(path.strip_suffix('/').unwrap_or(path));
    if let Some(query) = url.query().filter(|query| !query.is_empty()) {
        key.push_str(&format!("?{query}"));
    }
    if let Some(part) = hash_page(&url) {
        key.push_str(&format!("#{part}"));
    }
    key
}

/// Some sites have each page after `#/` or `#!`.
pub fn hash_page(url: &Url) -> Option<&str> {
    url.fragment().filter(|part| part.starts_with(['/', '!']))
}

/// The [`key`] of each address in Markdown or plain text, in order, once
/// each. One in code is an example, not a link.
pub fn keys_in(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    for line in text.lines() {
        if !line.contains("://") && !line.contains("```") && !line.contains("~~~") {
            continue;
        }
        let start = line.trim_start();
        let mark = start.chars().next().unwrap_or(' ');
        let run = start.chars().take_while(|c| *c == mark).count();
        let fences = matches!(mark, '`' | '~') && run >= 3;
        match fence {
            Some((open, long)) => {
                if fences && mark == open && run >= long && start[run..].trim().is_empty() {
                    fence = None;
                }
                continue;
            }
            // "```code```" on one line is no fence.
            None if fences && !(mark == '`' && start[run..].contains('`')) => {
                fence = Some((mark, run));
                continue;
            }
            None => {}
        }
        in_line(line, &mut found);
    }
    found
}

fn in_line(line: &str, found: &mut Vec<String>) {
    let mut at = 0;
    while let Some(c) = line[at..].chars().next() {
        if c == '`' {
            let run = line[at..].bytes().take_while(|b| *b == b'`').count();
            at += run;
            // A run that isn't closed by one as long is no code.
            at = closed(line, at, run).unwrap_or(at);
            continue;
        }
        let within = line[..at].ends_with(|c: char| c.is_ascii_alphanumeric());
        if !within && let Some(length) = address_at(&line[at..]) {
            if let Some(key) = key(&line[at..at + length]).filter(|key| !found.contains(key)) {
                found.push(key);
            }
            at += length;
            continue;
        }
        at += c.len_utf8();
    }
}

/// Where the code after a run of `long` backticks ends.
fn closed(line: &str, mut at: usize, long: usize) -> Option<usize> {
    while let Some(next) = line[at..].find('`') {
        at += next;
        let run = line[at..].bytes().take_while(|b| *b == b'`').count();
        at += run;
        if run == long {
            return Some(at);
        }
    }
    None
}

/// The length of the address that `text` starts with, without the bracket or
/// the punctuation behind it.
fn address_at(text: &str) -> Option<usize> {
    let scheme = ["https://", "http://"].into_iter().find(|scheme| {
        text.get(..scheme.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(scheme))
    })?;
    let mut open = [0_usize; 2];
    let mut end = text.len();
    for (at, c) in text.char_indices().skip(scheme.len()) {
        let stops = match c {
            '<' | '>' | '"' | '`' | '\\' | '|' => true,
            '(' | '[' => {
                open[usize::from(c == '[')] += 1;
                false
            }
            ')' | ']' => {
                let open = &mut open[usize::from(c == ']')];
                let stops = *open == 0;
                *open = open.saturating_sub(1);
                stops
            }
            _ => c.is_whitespace() || c.is_control(),
        };
        if stops {
            end = at;
            break;
        }
    }
    let address = text[..end].trim_end_matches([
        '.', ',', ';', ':', '!', '?', '\'', '*', '_', '~', '…', '’', '”',
    ]);
    (address.len() > scheme.len()).then_some(address.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn the_cases_it_shares_with_the_app() {
        let cases: Value = serde_json::from_str(include_str!("web_address_cases.json")).unwrap();
        for case in cases["keys"].as_array().unwrap() {
            let address = case[0].as_str().unwrap();
            assert_eq!(key(address).as_deref(), case[1].as_str(), "{address}");
        }
        for case in cases["texts"].as_array().unwrap() {
            let text = case[0].as_str().unwrap();
            assert_eq!(serde_json::json!(keys_in(text)), case[1], "{text}");
        }
    }

    #[test]
    fn a_very_long_address_is_passed_over() {
        let long = format!("https://tides.example/{}", "a".repeat(MAX_CHARS));
        let text = format!("{long} https://tides.example/moon");
        assert_eq!(keys_in(&text), ["tides.example/moon"]);
    }
}
