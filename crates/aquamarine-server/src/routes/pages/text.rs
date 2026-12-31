//! What `Page` reads out of a body (app/models/page.rb): wikilink titles,
//! record references, frontmatter properties and inline tags. These follow
//! the server's regular expressions, which differ from the client's Markdown
//! parser: a wikilink or reference inside code still counts here.
use std::ops::Range;
use std::sync::LazyLock;

use chrono::NaiveDate;
use regex::Regex;

use super::yaml::{self, Yaml};
use crate::params::{blank, strip as ruby_strip};
use crate::tags;
use aquamarine_core::markdown::live_list;

/// `Page::WIKILINK`.
static WIKILINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]").unwrap());
/// `Page::RECORD_REF`; Ruby's `\w` is ASCII.
static RECORD_REF: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\]\(aquamarine:([a-z0-9][a-z0-9-]{1,63}/[A-Za-z0-9_-]{1,64})\)").unwrap()
});
/// `Page::FRONTMATTER`.
static FRONTMATTER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)\A---[ \t]*\n(.*?)\n---[ \t]*(?:\n|\z)").unwrap());
/// The code `Page#inline_tag_names` drops before looking for tags.
static CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)```.*?```|`[^`]*`").unwrap());

const RECORD_REFS_LIMIT: usize = 500;

fn push_unique(out: &mut Vec<String>, value: String) {
    if !out.contains(&value) {
        out.push(value);
    }
}

/// A Markdown link or image, `[text](address)` or
/// `[text](<address> "title")`.
static MARKDOWN_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"\[(?:[^\]\\\n]|\\.)*\]\( *(?:<([^<>\n]*)>|((?:[^\s()<]|\([^\s()]*\))(?:[^\s()]|\([^\s()]*\))*)) *(?:"[^"\n]*" *)?\)"#,
    )
    .unwrap()
});

/// `Page#wikilink_titles` for a body this server can read, with the note
/// each Markdown link to a `.md` file names (its file name, which
/// `refresh_links` also matches), in the order they are written.
pub fn wikilink_titles(body: &str) -> Vec<String> {
    let mut found: Vec<(usize, String)> = WIKILINK
        .captures_iter(body)
        .map(|caps| {
            (
                caps.get(0).map_or(0, |m| m.start()),
                ruby_strip(&caps[1]).to_string(),
            )
        })
        .collect();
    for caps in MARKDOWN_LINK.captures_iter(body) {
        let href = caps
            .get(1)
            .or_else(|| caps.get(2))
            .map_or("", |m| m.as_str());
        let title = aquamarine_core::markdown::note_path_title(href)
            .or_else(|| super::canvas::path_title(href));
        if let Some(title) = title {
            let title = ruby_strip(&title).to_string();
            if !title.is_empty() {
                found.push((caps.get(0).map_or(0, |m| m.start()), title));
            }
        }
    }
    found.sort_by_key(|(at, _)| *at);
    let mut out = Vec::new();
    for (_, title) in found {
        push_unique(&mut out, title);
    }
    out
}

/// `Page.record_refs_in`.
pub fn record_refs(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    for caps in RECORD_REF.captures_iter(body) {
        push_unique(&mut out, caps[1].to_string());
    }
    out.truncate(RECORD_REFS_LIMIT);
    out
}

/// `Page#properties`: the frontmatter as a mapping, or `None` when there is
/// none or it does not load as one.
pub fn properties(body: &str) -> Option<Yaml> {
    let caps = FRONTMATTER.captures(body)?;
    match yaml::load(&caps[1])? {
        map @ Yaml::Map(_) => Some(map),
        _ => None,
    }
}

/// `body.match?(Page::FRONTMATTER)`.
pub fn has_frontmatter(body: &str) -> bool {
    FRONTMATTER.is_match(body)
}

/// `body.sub(Page::FRONTMATTER, "")`.
pub fn without_frontmatter(body: &str) -> &str {
    FRONTMATTER.find(body).map_or(body, |m| &body[m.end()..])
}

/// `Page#inline_tag_names`: `#tag` outside code, after the frontmatter.
fn inline_tag_names(body: &str) -> Vec<String> {
    let after = match FRONTMATTER.find(body) {
        Some(m) => &body[m.end()..],
        None => body,
    };
    let text = CODE.replace_all(after, "");
    tags_in(&text)
}

/// `Page::TAG`:
/// `(?<![\w/&#])#(?=[\w/-]*[^\d\W])([\p{L}\p{N}_][\p{L}\p{N}_/-]*)`, with
/// Ruby's ASCII `\w`.
fn tags_in(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for span in tag_spans(text) {
        push_unique(&mut out, text[span].to_string());
    }
    out
}

/// Where each tag name in `text` is, without its `#`.
fn tag_spans(text: &str) -> Vec<Range<usize>> {
    let ascii_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let tag_char = |c: char| c.is_alphabetic() || is_number(c) || c == '_';
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let (_, c) = chars[i];
        let before_ok = i == 0 || {
            let p = chars[i - 1].1;
            !(ascii_word(p) || matches!(p, '/' | '&' | '#'))
        };
        if c != '#' || !before_ok {
            i += 1;
            continue;
        }
        let ahead_ok = chars[i + 1..]
            .iter()
            .map(|(_, c)| *c)
            .take_while(|c| ascii_word(*c) || matches!(c, '/' | '-'))
            .any(|c| c.is_ascii_alphabetic() || c == '_');
        let starts = chars.get(i + 1).is_some_and(|(_, c)| tag_char(*c));
        if !ahead_ok || !starts {
            i += 1;
            continue;
        }
        let mut end = i + 2;
        while end < chars.len() && (tag_char(chars[end].1) || matches!(chars[end].1, '/' | '-')) {
            end += 1;
        }
        let from = chars[i + 1].0;
        let to = chars.get(end).map_or(text.len(), |(at, _)| *at);
        out.push(from..to);
        i = end;
    }
    out
}

/// `text` with every inline `#old` outside code renamed to `#new`, or with
/// its `#` dropped when `new` is `None`. `old` is a stored, normalised tag
/// name. `None` when nothing matched.
pub fn retag_inline(text: &str, old: &str, new: Option<&str>) -> Option<String> {
    let mut plain = Vec::new();
    let mut at = 0;
    for code in CODE.find_iter(text) {
        plain.push(at..code.start());
        at = code.end();
    }
    plain.push(at..text.len());
    let mut out = String::with_capacity(text.len());
    let mut copied = 0;
    for part in plain {
        for span in tag_spans(&text[part.clone()]) {
            let name = part.start + span.start..part.start + span.end;
            if tags::normalize(&text[name.clone()]) != old {
                continue;
            }
            out.push_str(&text[copied..name.start - 1]);
            match new {
                Some(new) => {
                    out.push('#');
                    out.push_str(new);
                }
                None => out.push_str(&text[name.clone()]),
            }
            copied = name.end;
        }
    }
    if copied == 0 {
        return None;
    }
    out.push_str(&text[copied..]);
    Some(out)
}

/// A page body with tag `old` renamed to `new`, or removed when `new` is
/// `None`, in the frontmatter's `tags`/`tag` list and inline after it. The
/// "Tag:" lines of live lists are renamed too.
/// `None` when nothing matched.
pub fn retag_body(body: &str, old: &str, new: Option<&str>) -> Option<String> {
    let caps = FRONTMATTER.captures(body);
    let end = caps
        .as_ref()
        .map_or(0, |c| c.get(0).expect("the whole match").end());
    let head = caps.as_ref().and_then(|caps| {
        let yaml = caps.get(1).expect("the frontmatter group");
        let rewritten = retag_frontmatter(yaml.as_str(), old, new)?;
        Some(format!(
            "{}{rewritten}{}",
            &body[..yaml.start()],
            &body[yaml.end()..end]
        ))
    });
    let inline = retag_inline(&body[end..], old, new);
    let text = inline.as_deref().unwrap_or(&body[end..]);
    // A live list of a tag that is gone keeps its line, and says so.
    let listed =
        new.and_then(|new| live_list::retagged(text, |name| tags::normalize(name) == old, new));
    if head.is_none() && inline.is_none() && listed.is_none() {
        return None;
    }
    Some(format!(
        "{}{}",
        head.as_deref().unwrap_or(&body[..end]),
        listed.as_deref().unwrap_or(text)
    ))
}

/// The frontmatter's `tags:` or `tag:` entry rewritten, as a `[a, b]` list,
/// a comma-separated value or a block of `- a` lines.
fn retag_frontmatter(yaml: &str, old: &str, new: Option<&str>) -> Option<String> {
    let matches = |item: &str| {
        let name = item.trim().trim_matches(|c| c == '"' || c == '\'');
        tags::normalize(name.strip_prefix('#').unwrap_or(name)) == old
    };
    let rename = |item: &str| {
        let name = item.trim().trim_matches(|c| c == '"' || c == '\'');
        let name = name.strip_prefix('#').unwrap_or(name);
        item.replacen(name, new.unwrap_or_default(), 1)
    };
    let mut changed = false;
    let mut in_block = false;
    let mut lines = Vec::new();
    for line in yaml.split('\n') {
        let key = ["tags:", "tag:"].iter().find_map(|k| line.strip_prefix(k));
        if let Some(value) = key {
            let value = value.trim();
            in_block = value.is_empty();
            // A quoted value such as `"a, b"` is one comma-separated string.
            let quote = ['"', '\'']
                .into_iter()
                .find(|q| value.len() >= 2 && value.starts_with(*q) && value.ends_with(*q))
                .map_or("", |q| if q == '"' { "\"" } else { "'" });
            let (items, list) = match value.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
                Some(inner) => (inner, true),
                None => (&value[quote.len()..value.len() - quote.len()], false),
            };
            if in_block || !items.split(',').any(matches) {
                lines.push(line.to_string());
                continue;
            }
            changed = true;
            let kept: Vec<String> = items
                .split(',')
                .filter(|item| new.is_some() || !matches(item))
                .map(|item| {
                    if matches(item) {
                        rename(item)
                    } else {
                        item.to_string()
                    }
                })
                .map(|item| item.trim().to_string())
                .filter(|item| !item.is_empty())
                .collect();
            let name = &line[..line.find(':').expect("a key") + 1];
            lines.push(if list || kept.is_empty() {
                format!("{name} [{}]", kept.join(", "))
            } else {
                format!("{name} {quote}{}{quote}", kept.join(", "))
            });
            continue;
        }
        if in_block {
            if let Some(item) = line.trim_start().strip_prefix('-') {
                if matches(item) {
                    changed = true;
                    if new.is_some() {
                        lines.push(format!(
                            "{}{}",
                            &line[..line.len() - item.len()],
                            rename(item)
                        ));
                    }
                    continue;
                }
                lines.push(line.to_string());
                continue;
            }
            in_block = line.starts_with(' ') || line.trim().is_empty();
        }
        lines.push(line.to_string());
    }
    changed.then(|| lines.join("\n"))
}

/// `\p{N}`: any numeric character.
fn is_number(c: char) -> bool {
    c.is_numeric()
}

/// What `Page#apply_frontmatter` sets from a changed body.
pub struct Parsed {
    pub link_titles: Vec<String>,
    pub category: Option<String>,
    pub aliases: Vec<String>,
    /// Tag names from the frontmatter and the text, before `Tag`
    /// normalises them.
    pub tag_names: Vec<String>,
}

fn presence(value: Option<&Yaml>) -> Option<String> {
    value.map(Yaml::to_ruby_s).filter(|s| !blank(s))
}

/// The `date` a body's frontmatter gives.
pub fn note_date(body: &str) -> Option<String> {
    presence(properties(body)?.get("date"))
}

/// Whether a title is one date as `YYYY-MM-DD`, as a daily note's is.
pub fn is_day(title: &str) -> bool {
    NaiveDate::parse_from_str(title, "%Y-%m-%d").is_ok_and(|day| day.to_string() == title)
}

pub fn parse(body: &str) -> Parsed {
    let props = properties(body).unwrap_or(Yaml::Map(Vec::new()));
    let either = |a: &str, b: &str| {
        props
            .get(a)
            .filter(|v| v.truthy())
            .or_else(|| props.get(b))
            .cloned()
            .unwrap_or(Yaml::Null)
    };
    let mut aliases = Vec::new();
    for alias in ruby_array(either("aliases", "alias")) {
        let alias = ruby_strip(&alias.to_ruby_s()).to_string();
        if !blank(&alias) {
            push_unique(&mut aliases, alias);
        }
    }
    let listed: Vec<String> = match either("tags", "tag") {
        Yaml::Seq(items) => items.iter().map(Yaml::to_ruby_s).collect(),
        other => other.to_ruby_s().split(',').map(str::to_string).collect(),
    };
    let mut tag_names = Vec::new();
    let named = listed
        .iter()
        .map(|t| {
            let t = ruby_strip(t);
            t.strip_prefix('#').unwrap_or(t).to_string()
        })
        .chain(inline_tag_names(body));
    for name in named {
        if !blank(&name) {
            push_unique(&mut tag_names, name);
        }
    }
    Parsed {
        link_titles: wikilink_titles(body),
        category: presence(props.get("category")),
        aliases,
        tag_names,
    }
}

/// Ruby's `Array()`.
fn ruby_array(value: Yaml) -> Vec<Yaml> {
    match value {
        Yaml::Null => Vec::new(),
        Yaml::Seq(items) => items,
        Yaml::Map(pairs) => pairs
            .into_iter()
            .map(|(k, v)| Yaml::Seq(vec![k, v]))
            .collect(),
        other => vec![other],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Expected values are what the Rails model gives for the same body.
    #[test]
    fn tags_follow_the_obsidian_rules() {
        assert_eq!(
            inline_tag_names("#one a#two #3 #4x &#5 #día `#code` x/#no #a/b-c\n```\n#fenced\n```"),
            vec!["one", "4x", "día", "a/b-c"]
        );
    }

    #[test]
    fn frontmatter_and_body_feed_the_columns() {
        let body = "---\naliases: [Log, \" Log \"]\ntags: [travel, \"#trip\"]\ncategory: Planning\ndate: 2026-11-20\n---\n[[Trip#Day 1|the trip]] [[ Ideas ]] #friends";
        let parsed = parse(body);
        assert_eq!(parsed.aliases, vec!["Log"]);
        assert_eq!(parsed.tag_names, vec!["travel", "trip", "friends"]);
        assert_eq!(parsed.category.as_deref(), Some("Planning"));
        assert_eq!(note_date(body).as_deref(), Some("2026-11-20"));
        assert_eq!(parsed.link_titles, vec!["Trip", "Ideas"]);
    }

    #[test]
    fn markdown_links_to_note_files_are_links_too() {
        // (body, link titles in the order written)
        for (body, titles) in [
            (
                "[the plan](Trip%20plan.md) [[Ideas]]",
                vec!["Trip plan", "Ideas"],
            ),
            (
                "[[Ideas]] [x](Projects/Japan/Trip%20plan.md#Day)",
                vec!["Ideas", "Trip plan"],
            ),
            (
                "![embed](Trip.md) [a](<Trip plan.md> \"t\")",
                vec!["Trip", "Trip plan"],
            ),
            ("| [a\\|b](Trip.md) |", vec!["Trip"]),
            ("[a](Report%20(2).md)", vec!["Report (2)"]),
            ("[a](Report%20%282%29.md)", vec!["Report (2)"]),
            (
                "[a](https://x.org/Trip.md) [b](photo.png) [c](/Trip.md)",
                vec![],
            ),
            ("[Trip](Trip.md) [[Trip]]", vec!["Trip"]),
        ] {
            assert_eq!(wikilink_titles(body), titles, "{body}");
        }
    }

    #[test]
    fn record_refs_are_found_anywhere_in_the_body() {
        assert_eq!(
            record_refs(
                "[a](aquamarine:people/r1) `[b](aquamarine:people/r1)` [c](aquamarine:crm/x_2)"
            ),
            vec!["people/r1", "crm/x_2"]
        );
    }

    #[test]
    fn retagging_rewrites_frontmatter_and_inline_tags_outside_code() {
        let cases: &[(&str, Option<&str>, Option<&str>)] = &[
            (
                "#Old and #older, #old/sub",
                Some("new"),
                Some("#new and #older, #old/sub"),
            ),
            (
                "#old `#old`\n```\n#old\n```\nend #old",
                None,
                Some("old `#old`\n```\n#old\n```\nend old"),
            ),
            ("x#old &#old", Some("new"), None),
            (
                "---\ntags: [a, \"#Old\", b]\n---\n#old",
                Some("new"),
                Some("---\ntags: [a, \"#new\", b]\n---\n#new"),
            ),
            (
                "---\ntags: [a, old]\n---\nbody",
                None,
                Some("---\ntags: [a]\n---\nbody"),
            ),
            (
                "---\ntag: old, a\n---\n",
                Some("new"),
                Some("---\ntag: new, a\n---\n"),
            ),
            ("---\ntags: old\n---\n", None, Some("---\ntags: []\n---\n")),
            (
                "---\ntags: \"a, old\"\n---\n",
                None,
                Some("---\ntags: \"a\"\n---\n"),
            ),
            (
                "---\ntags:\n  - a\n  - '#old'\ntitle: old\n---\n",
                Some("new"),
                Some("---\ntags:\n  - a\n  - '#new'\ntitle: old\n---\n"),
            ),
            (
                "---\ntags:\n  - old\n  - a\n---\n",
                None,
                Some("---\ntags:\n  - a\n---\n"),
            ),
            ("---\naliases: [old]\n---\nno tag", None, None),
        ];
        for (body, new, expected) in cases {
            assert_eq!(
                retag_body(body, "old", *new).as_deref(),
                *expected,
                "{body:?}"
            );
        }
    }
}
