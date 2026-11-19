//! What `Page` reads out of a body (app/models/page.rb): wikilink titles,
//! record references, frontmatter properties and inline tags. These follow
//! the server's regular expressions, which differ from the client's Markdown
//! parser: a wikilink or reference inside code still counts here.
use std::sync::LazyLock;

use regex::Regex;

use super::yaml::{self, Yaml};
use crate::params::{blank, strip as ruby_strip};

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

/// `Page#wikilink_titles` for a body this server can read.
pub fn wikilink_titles(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    for caps in WIKILINK.captures_iter(body) {
        push_unique(&mut out, ruby_strip(&caps[1]).to_string());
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
pub fn inline_tag_names(body: &str) -> Vec<String> {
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
        push_unique(&mut out, text[from..to].to_string());
        i = end;
    }
    out
}

/// `\p{N}`: any numeric character.
fn is_number(c: char) -> bool {
    c.is_numeric()
}

/// What `Page#apply_frontmatter` sets from a changed body.
pub struct Parsed {
    pub link_titles: Vec<String>,
    pub category: Option<String>,
    pub note_date: Option<String>,
    pub aliases: Vec<String>,
    /// Tag names from the frontmatter and the text, before `Tag`
    /// normalises them.
    pub tag_names: Vec<String>,
}

pub fn parse(body: &str) -> Parsed {
    let props = properties(body).unwrap_or(Yaml::Map(Vec::new()));
    let presence = |v: Option<&Yaml>| {
        let s = v.map(Yaml::to_ruby_s).unwrap_or_default();
        (!blank(&s)).then_some(s)
    };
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
        note_date: presence(props.get("date")),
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
        let parsed = parse(
            "---\naliases: [Log, \" Log \"]\ntags: [travel, \"#trip\"]\ncategory: Planning\ndate: 2026-11-20\n---\n[[Trip#Day 1|the trip]] [[ Ideas ]] #friends",
        );
        assert_eq!(parsed.aliases, vec!["Log"]);
        assert_eq!(parsed.tag_names, vec!["travel", "trip", "friends"]);
        assert_eq!(parsed.category.as_deref(), Some("Planning"));
        assert_eq!(parsed.note_date.as_deref(), Some("2026-11-20"));
        assert_eq!(parsed.link_titles, vec!["Trip", "Ideas"]);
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
}
