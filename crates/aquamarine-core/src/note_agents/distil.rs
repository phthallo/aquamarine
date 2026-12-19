//! G19, the distiller: lines in daily notes that link or tag a topic note,
//! as entries for that note's "From daily notes" section, each linking back
//! to its day.
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use super::{LineKind, lines};
use crate::markdown::note_path_title;

#[derive(Clone, Debug, Deserialize)]
pub struct Daily {
    pub title: String,
    /// YYYY-MM-DD.
    pub date: String,
    pub body: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Topic {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub aliases: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Distilled {
    pub topic: String,
    pub title: String,
    /// Markdown list items, oldest day first.
    pub entries: Vec<String>,
}

/// The heading the entries go under.
pub const SECTION: &str = "From daily notes";
/// The most entries one topic gets from one pass.
const MAX_ENTRIES: usize = 20;
/// Fewer words than this, once the link is taken out, say nothing alone.
const MIN_WORDS: usize = 2;

fn tag_of(title: &str) -> String {
    title
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
}

/// Each topic with the daily lines that name it, as entries.
pub fn distil(daily: &[Daily], topics: &[Topic]) -> Vec<Distilled> {
    let mut days: Vec<(&Daily, NaiveDate)> = daily
        .iter()
        .filter_map(|d| Some((d, NaiveDate::parse_from_str(&d.date, "%Y-%m-%d").ok()?)))
        .collect();
    days.sort_by_key(|(_, date)| *date);
    let mut out: Vec<Distilled> = Vec::new();
    for topic in topics {
        let names: Vec<String> = std::iter::once(&topic.title)
            .chain(&topic.aliases)
            .map(|n| n.trim().to_lowercase())
            .filter(|n| !n.is_empty())
            .collect();
        let tag = tag_of(&topic.title);
        let mut entries = Vec::new();
        for (day, date) in &days {
            for (line, kind) in lines(&day.body) {
                if kind != LineKind::Text || entries.len() >= MAX_ENTRIES {
                    continue;
                }
                let Some(text) = naming(line, &names, &tag) else {
                    continue;
                };
                let label = date.format("%-d %b");
                entries.push(format!("- {text} ([[{}|{label}]])", day.title));
            }
        }
        if !entries.is_empty() {
            out.push(Distilled {
                topic: topic.id.clone(),
                title: topic.title.clone(),
                entries,
            });
        }
    }
    out
}

/// `line` without its list marker, with every link or tag to the topic
/// made plain words, when it has one.
fn naming(line: &str, names: &[String], tag: &str) -> Option<String> {
    let mut found = false;
    let mut out = String::new();
    // Without the marker first, so a "[ ]" checkbox is not read as a link.
    let mut rest = without_marker(line);
    while !rest.is_empty() {
        if let Some(inner) = rest.strip_prefix("[[")
            && let Some(end) = inner.find("]]")
        {
            let link = &inner[..end];
            let mut parts = link.splitn(2, '|');
            let target = parts.next().unwrap_or_default();
            let target = target.split('#').next().unwrap_or_default().trim();
            if names.contains(&target.to_lowercase()) {
                found = true;
                out.push_str(parts.next().unwrap_or(target));
            } else {
                out.push_str(&rest[..end + 4]);
            }
            rest = &inner[end + 2..];
            continue;
        }
        if rest.starts_with('[')
            && let Some(mid) = rest.find("](")
            && let Some(close) = rest[mid..].find(')')
        {
            let href = &rest[mid + 2..mid + close];
            if note_path_title(href).is_some_and(|t| names.contains(&t.to_lowercase())) {
                found = true;
                out.push_str(&rest[1..mid]);
            } else {
                out.push_str(&rest[..mid + close + 1]);
            }
            rest = &rest[mid + close + 1..];
            continue;
        }
        if let Some(after) = rest.strip_prefix('#')
            && !out.ends_with(char::is_alphanumeric)
        {
            let len = after
                .find(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_' || c == '/'))
                .unwrap_or(after.len());
            if len > 0 && after[..len].to_lowercase() == tag {
                found = true;
                rest = &after[len..];
                continue;
            }
        }
        let c = rest.chars().next().unwrap_or(' ');
        out.push(c);
        rest = &rest[c.len_utf8()..];
    }
    if !found {
        return None;
    }
    let text = out.split_whitespace().collect::<Vec<_>>().join(" ");
    (text.split_whitespace().count() >= MIN_WORDS).then_some(text)
}

fn without_marker(line: &str) -> &str {
    let t = line.trim_start();
    let digits = t.bytes().take_while(u8::is_ascii_digit).count();
    let rest = if digits > 0 {
        t[digits..].strip_prefix(['.', ')'])
    } else {
        t.strip_prefix(['-', '*', '+'])
    };
    let Some(rest) = rest.filter(|r| r.starts_with([' ', '\t'])) else {
        return t;
    };
    let rest = rest.trim_start();
    ["[ ] ", "[x] ", "[X] "]
        .iter()
        .find_map(|b| rest.strip_prefix(b))
        .unwrap_or(rest)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn daily(date: &str, body: &str) -> Daily {
        Daily {
            title: date.into(),
            date: date.into(),
            body: body.into(),
        }
    }

    fn topic(id: &str, title: &str) -> Topic {
        Topic {
            id: id.into(),
            title: title.into(),
            ..Topic::default()
        }
    }

    #[test]
    fn lines_that_link_or_tag_a_topic_link_back_to_their_day() {
        let days = [
            daily(
                "2026-12-10",
                "# Thu\n- Called Priya about [[Spring hackathon]] venue\n- lunch\n> [[Spring hackathon]] quote",
            ),
            daily(
                "2026-12-08",
                "Sponsors keen on #spring-hackathon prizes\n- [ ] book [the hall](Events/Spring%20hackathon.md) soon\n```\n[[Spring hackathon]]\n```",
            ),
        ];
        let found = distil(
            &days,
            &[topic("s", "Spring hackathon"), topic("x", "Other")],
        );
        assert_eq!(
            found,
            [Distilled {
                topic: "s".into(),
                title: "Spring hackathon".into(),
                entries: vec![
                    "- Sponsors keen on prizes ([[2026-12-08|8 Dec]])".into(),
                    "- book the hall soon ([[2026-12-08|8 Dec]])".into(),
                    "- Called Priya about Spring hackathon venue ([[2026-12-10|10 Dec]])".into(),
                ],
            }]
        );
    }

    #[test]
    fn link_case_aliases_and_bare_links() {
        let mut t = topic("s", "Spring hackathon");
        t.aliases = vec!["Hackathon".into()];
        let days = [daily(
            "2026-12-10",
            "[[spring hackathon|the hack]] went well\n[[Hackathon]]\n[[Hackathon#Venue]] booked at last\n[[Other]] stuff",
        )];
        let found = distil(&days, &[t]);
        assert_eq!(
            found[0].entries,
            [
                "- the hack went well ([[2026-12-10|10 Dec]])",
                "- Hackathon booked at last ([[2026-12-10|10 Dec]])",
            ]
        );
    }
}
