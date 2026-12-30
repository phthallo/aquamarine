//! G16, the link gardener: plain-text mentions of other notes' titles and
//! aliases, and of people and projects by name, as edits that turn the first
//! mention of each into a link.
use std::collections::{HashMap, HashSet};
use std::ops::Range;

use serde::{Deserialize, Serialize};

use super::{LineKind, lines, occurrences, overlaps, protected, whole_word, words};
use crate::markdown::{escaped, note_link, note_path_title};
use crate::typo;

/// A note, person or project a mention may link to.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Target {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    /// The folders it sits in, top first, for a Markdown link's path.
    #[serde(default)]
    pub folders: Vec<String>,
    /// For a person or a project, its address: `people/<id>` or
    /// `aquamarine/project-<id>`.
    #[serde(default)]
    pub record: Option<String>,
}

impl Target {
    /// The link the editor writes for a person or a project over `words`
    /// (`referenceMarkdown` in the client): a person's name after an "@".
    fn reference(&self, words: &str) -> Option<String> {
        let to = self.record.as_ref()?;
        let at = if to.starts_with("people/") { "@" } else { "" };
        let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
        Some(format!("[{at}{}](aquamarine:{to})", escaped(&words)))
    }

    /// Whether a person or project may be linked by `name`. One word may be
    /// a first name or an everyday word ("Maya", "Home"), so a person's needs
    /// two, and a project's a digit or a capital inside ("BIO214", "iPhone").
    fn clear(&self, name: &str) -> bool {
        let Some(to) = &self.record else {
            return true;
        };
        name.split_whitespace().nth(1).is_some()
            || !to.starts_with("people/")
                && (name.chars().any(|c| c.is_ascii_digit())
                    || name.chars().any(char::is_lowercase)
                        && name.chars().skip(1).any(char::is_uppercase))
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct LinkOptions {
    /// The note's own title: it never links to itself.
    pub own_title: String,
    /// Write `[text](Folder/Title.md)` in place of `[[Title]]`.
    pub markdown: bool,
    /// The most edits to give back.
    pub limit: usize,
    /// Ids of targets not to link: one the member unlinked or ignored, or
    /// one a suggestion already waits for.
    pub skip: Vec<String>,
}

/// One line with one mention made a link.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LinkEdit {
    /// The line as the note has it now.
    pub line: String,
    /// The line with the link.
    pub text: String,
    pub target: String,
    pub title: String,
    /// The words of the mention as written.
    pub found: String,
    /// The title or alias as written, case and all, and no other note goes
    /// by it: saved without asking. Otherwise the edit is a suggestion.
    pub exact: bool,
}

/// Shorter names than this match too many words to link.
const MIN_NAME: usize = 3;
/// A name this long or longer may be a letter off.
const MIN_TYPO_NAME: usize = 5;

struct Name<'t> {
    target: &'t Target,
    text: String,
    lower: String,
    words: usize,
    /// Another note's title or alias reads the same, case aside.
    shared: bool,
}

/// Edits for the first plain-text mention of each target in `body`, one
/// per line, in the order of the note. A target the note already links to
/// is left out, as is the note's own title, and a person or project by a
/// name that something else here has too.
pub fn link_mentions(body: &str, targets: &[Target], options: &LinkOptions) -> Vec<LinkEdit> {
    let linked = linked_titles(body);
    let skip: HashSet<&str> = options.skip.iter().map(String::as_str).collect();
    let own = options.own_title.trim().to_lowercase();
    let mut counts: HashMap<String, usize> = HashMap::new();
    // How many notes, people and projects go by a name.
    let mut owners: HashMap<String, usize> = HashMap::new();
    for target in targets {
        for name in names_of(target).filter(|_| target.record.is_none()) {
            *counts.entry(name.to_lowercase()).or_default() += 1;
        }
        let own: HashSet<String> = names_of(target).map(str::to_lowercase).collect();
        for name in own {
            *owners.entry(name).or_default() += 1;
        }
    }
    let mut names: Vec<Name> = targets
        .iter()
        .filter(|t| !skip.contains(t.id.as_str()))
        .filter(|t| match &t.record {
            Some(to) => !body.contains(&format!("](aquamarine:{to})")),
            None => {
                let title = t.title.trim().to_lowercase();
                title != own && !linked.contains(&title)
            }
        })
        .flat_map(|target| {
            let (counts, owners) = (&counts, &owners);
            let clear = move |name: &&str| {
                target.record.is_none()
                    || target.clear(name) && owners.get(&name.to_lowercase()) == Some(&1)
            };
            names_of(target).filter(clear).map(move |text| {
                let lower = text.to_lowercase();
                Name {
                    target,
                    words: words(text).len(),
                    shared: counts.get(&lower).copied().unwrap_or(0) > 1,
                    text: text.to_string(),
                    lower,
                }
            })
        })
        .collect();
    // Longer names first, so "Venue options" wins over "Venue".
    names.sort_by(|a, b| b.text.len().cmp(&a.text.len()).then(a.text.cmp(&b.text)));

    let mut done: HashSet<&str> = HashSet::new();
    let mut out = Vec::new();
    for (line, kind) in lines(body) {
        if out.len() >= options.limit {
            break;
        }
        if kind != LineKind::Text || occurrences(body, line) > 1 {
            continue;
        }
        let kept = protected(line);
        let tokens = words(line);
        let found = names
            .iter()
            .filter(|n| !done.contains(n.target.id.as_str()))
            .find_map(|name| {
                mention(line, &tokens, name, &kept).map(|(range, exact)| (name, range, exact))
            });
        let Some((name, range, exact)) = found else {
            continue;
        };
        done.insert(name.target.id.as_str());
        let written = &line[range.clone()];
        let title = name.target.title.as_str();
        let link =
            if let Some(reference) = name.target.reference(if exact { written } else { title }) {
                reference
            } else if options.markdown {
                let folders: Vec<&str> = name.target.folders.iter().map(String::as_str).collect();
                note_link(written, &folders, &name.target.title)
            } else if written == name.target.title {
                format!("[[{}]]", name.target.title)
            } else {
                // A mention is words only, so it needs no escaping.
                format!("[[{}|{written}]]", name.target.title)
            };
        out.push(LinkEdit {
            line: line.to_string(),
            text: format!("{}{link}{}", &line[..range.start], &line[range.end..]),
            target: name.target.id.clone(),
            title: name.target.title.clone(),
            found: written.to_string(),
            exact,
        });
    }
    out
}

fn names_of(target: &Target) -> impl Iterator<Item = &str> {
    std::iter::once(target.title.as_str())
        .chain(target.aliases.iter().map(String::as_str))
        .map(str::trim)
        .filter(|n| n.chars().count() >= MIN_NAME && n.chars().any(char::is_alphabetic))
}

/// Where `name` is mentioned in `line` outside `kept`, and whether exactly.
/// `tokens` are the words of `line`.
fn mention(
    line: &str,
    tokens: &[(Range<usize>, &str)],
    name: &Name,
    kept: &[Range<usize>],
) -> Option<(Range<usize>, bool)> {
    let clear = |r: &Range<usize>| {
        whole_word(line, r)
            && !overlaps(r, kept)
            && (name.target.record.is_none() || !joined(line, r))
    };
    if !name.shared
        && let Some(range) = line
            .match_indices(name.text.as_str())
            .map(|(at, s)| at..at + s.len())
            .find(|r| clear(r))
    {
        return Some((range, true));
    }
    if name.words == 0 || tokens.len() < name.words {
        return None;
    }
    let first = name.lower.chars().next();
    for window in tokens.windows(name.words) {
        // `close` never takes another first letter, and most words have one.
        let letter = window[0].1.chars().next();
        if letter.and_then(|c| c.to_lowercase().next()) != first {
            continue;
        }
        let range = window[0].0.start..window[name.words - 1].0.end;
        if !clear(&range) {
            continue;
        }
        let written = &line[range.clone()];
        if close(written, name) {
            return Some((range, false));
        }
    }
    None
}

/// Whether `range` in `line` is part of a longer name, address or path:
/// "Priya Shah-Jones", "BIO214.pdf".
fn joined(line: &str, range: &Range<usize>) -> bool {
    let joins = |c: char| "-\u{2010}\u{2011}_.:+&@/\\".contains(c);
    let next_to = |near: Option<char>, beyond: Option<char>| {
        near.is_some_and(joins) && beyond.is_some_and(char::is_alphanumeric)
    };
    let mut before = line[..range.start].chars().rev();
    let mut after = line[range.end..].chars();
    let near = before.next();
    near.is_some_and(|c| "@/\\".contains(c))
        || next_to(near, before.next())
        || next_to(after.next(), after.next())
}

/// Whether `written` reads as `name` with a different case, a plural, or a
/// typo. A one-word name needs a capital: "notes" is not the note "Notes".
fn close(written: &str, name: &Name) -> bool {
    let lower = written.to_lowercase();
    // The words between must match the name's spacing.
    if lower.split_whitespace().count() != name.words {
        return false;
    }
    if name.words == 1 && !written.starts_with(char::is_uppercase) {
        return false;
    }
    if lower == name.lower {
        return true;
    }
    let plural = [
        format!("{}s", name.lower),
        format!("{}es", name.lower),
        name.lower
            .strip_suffix("es")
            .unwrap_or_default()
            .to_string(),
        name.lower.strip_suffix('s').unwrap_or_default().to_string(),
    ];
    if plural.iter().any(|p| !p.is_empty() && *p == lower) {
        return true;
    }
    name.lower.chars().count() >= MIN_TYPO_NAME
        && lower.chars().next() == name.lower.chars().next()
        && typo::distance(&lower, &name.lower, 1) == 1
}

/// Lowercased titles the body links to already, as wikilinks or as
/// Markdown links to a note's file.
fn linked_titles(body: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut rest = body;
    while let Some(at) = rest.find("[[") {
        rest = &rest[at + 2..];
        let end = rest.find("]]").unwrap_or(rest.len());
        let inner = &rest[..end];
        let title = inner.split(['|', '#']).next().unwrap_or_default();
        out.insert(title.trim().to_lowercase());
        rest = &rest[end..];
    }
    let mut rest = body;
    while let Some(at) = rest.find("](") {
        rest = &rest[at + 2..];
        let end = rest.find(')').unwrap_or(rest.len());
        if let Some(title) = note_path_title(&rest[..end]) {
            out.insert(title.to_lowercase());
        }
        rest = &rest[end..];
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(id: &str, title: &str) -> Target {
        Target {
            id: id.into(),
            title: title.into(),
            ..Target::default()
        }
    }

    fn run(body: &str, targets: &[Target]) -> Vec<(String, bool)> {
        let options = LinkOptions {
            own_title: "Spring hackathon".into(),
            limit: 10,
            ..LinkOptions::default()
        };
        link_mentions(body, targets, &options)
            .into_iter()
            .map(|e| (e.text, e.exact))
            .collect()
    }

    #[test]
    fn mentions_as_people_write_them() {
        let targets = [
            target("v", "Venue options"),
            target("p", "Priya Shah"),
            target("b", "Budget"),
            target("c", "Catering"),
        ];
        // (line, the line with its link, exact)
        let cases: &[(&str, &str, bool)] = &[
            (
                "See Venue options first.",
                "See [[Venue options]] first.",
                true,
            ),
            (
                "see venue options first",
                "see [[Venue options|venue options]] first",
                false,
            ),
            (
                "Two Venue option left",
                "Two [[Venue options|Venue option]] left",
                false,
            ),
            (
                "check venu options",
                "check [[Venue options|venu options]]",
                false,
            ),
            ("Ask Priya Shah", "Ask [[Priya Shah]]", true),
            (
                "ask priya shah tmrw",
                "ask [[Priya Shah|priya shah]] tmrw",
                false,
            ),
            ("ask Priya Shha", "ask [[Priya Shah|Priya Shha]]", false),
            ("The Budget is tight", "The [[Budget]] is tight", true),
            ("Budgets are tight", "[[Budget|Budgets]] are tight", false),
            ("Caterng booked", "[[Catering|Caterng]] booked", false),
        ];
        for (line, want, exact) in cases {
            assert_eq!(run(line, &targets), [(want.to_string(), *exact)], "{line}");
        }
    }

    #[test]
    fn leaves_words_that_only_look_like_a_title() {
        let targets = [
            target("b", "Budget"),
            target("c", "Catering"),
            target("n", "Notes"),
            target("v", "Venue options"),
        ];
        for line in [
            "the budget is tight",
            "catering is booked",
            "my notes",
            "Budgetary review",
            "Menu options",
        ] {
            assert!(run(line, &targets).is_empty(), "{line}");
        }
    }

    #[test]
    fn never_inside_code_quotes_headings_links_or_frontmatter() {
        let targets = [target("v", "Venue options")];
        for body in [
            "`Venue options`",
            "> Venue options",
            "## Venue options",
            "```\nVenue options\n```",
            "---\ntitle: Venue options\n---\nbody",
            "[[Venue options]] and Venue options",
            "[Venue options](Venue%20options.md) and Venue options",
            "https://x.y/Venue-options",
            "#Venue options",
        ] {
            assert!(run(body, &targets).is_empty(), "{body}");
        }
    }

    #[test]
    fn links_the_first_mention_once_and_skips_repeated_lines() {
        let targets = [target("v", "Venue options")];
        let body = "Venue options A\nVenue options B";
        assert_eq!(run(body, &targets), [("[[Venue options]] A".into(), true)]);
        let twice = "Venue options\nVenue options\nThen Venue options";
        assert_eq!(
            run(twice, &targets),
            [("Then [[Venue options]]".into(), true)]
        );
    }

    #[test]
    fn two_notes_with_one_title_are_ambiguous() {
        let targets = [target("a", "Plans"), target("b", "plans")];
        let found = run("Plans for May", &targets);
        assert_eq!(found, [("[[Plans]] for May".into(), false)]);
    }

    #[test]
    fn its_own_title_skipped_and_the_limit_hold() {
        let targets = [
            target("s", "Spring hackathon"),
            target("v", "Venue options"),
        ];
        assert!(run("Spring hackathon", &targets).is_empty());
        let options = LinkOptions {
            limit: 1,
            ..LinkOptions::default()
        };
        let body = "Venue options\nSpring hackathon";
        assert_eq!(link_mentions(body, &targets, &options).len(), 1);
        let skipped = LinkOptions {
            limit: 5,
            skip: vec!["v".into()],
            ..LinkOptions::default()
        };
        assert!(link_mentions("Venue options", &targets[1..], &skipped).is_empty());
    }

    #[test]
    fn aliases_link_to_their_note_and_markdown_links_carry_the_path() {
        let mut t = target("p", "Priya Shah");
        t.aliases = vec!["PS".into(), "Pri".into()];
        t.folders = vec!["People".into()];
        assert_eq!(
            run("Call Pri", &[t.clone()]),
            [("Call [[Priya Shah|Pri]]".into(), true)]
        );
        let options = LinkOptions {
            markdown: true,
            limit: 5,
            ..LinkOptions::default()
        };
        let edits = link_mentions("Call Priya Shah", &[t], &options);
        assert_eq!(edits[0].text, "Call [Priya Shah](People/Priya%20Shah.md)");
    }

    #[test]
    fn people_and_projects_link_only_by_a_name_that_is_surely_theirs() {
        let record = |id: &str, title: &str, to: &str| Target {
            record: Some(format!("{to}{id}")),
            ..target(id, title)
        };
        let mut priya = record("p", "Priya Shah", "people/");
        priya.aliases = vec!["Pri".into(), "Captain Shah".into()];
        let targets = [
            priya,
            record("m", "Maya", "people/"),
            record("a", "Sam Ito", "people/"),
            record("b", "Sam Ito", "people/"),
            record("l", "Lee Moss", "people/"),
            target("n", "Lee Moss"),
            record("g", "Garden plan", "aquamarine/project-"),
            record("h", "Home", "aquamarine/project-"),
            record("c", "BIO214", "aquamarine/project-"),
        ];
        let person = "[@Priya Shah](aquamarine:people/p)";
        let cases: &[(&str, Option<(String, bool)>)] = &[
            ("Ask Priya Shah", Some((format!("Ask {person}"), true))),
            ("ask priya shah", Some((format!("ask {person}"), false))),
            (
                "Ask Captain Shah",
                Some(("Ask [@Captain Shah](aquamarine:people/p)".into(), true)),
            ),
            (
                "Read for BIO214",
                Some((
                    "Read for [BIO214](aquamarine:aquamarine/project-c)".into(),
                    true,
                )),
            ),
            (
                "The Garden plan",
                Some((
                    "The [Garden plan](aquamarine:aquamarine/project-g)".into(),
                    true,
                )),
            ),
            // The note keeps its link; the person of that name gets none.
            ("Ask Lee Moss", Some(("Ask [[Lee Moss]]".into(), true))),
            ("Ask Priya, Pri or Maya", None),
            ("Ask Sam Ito", None),
            ("Home by six", None),
            ("`Priya Shah`", None),
            ("## Priya Shah", None),
            ("---\nwho: Priya Shah\n---", None),
            ("[Priya Shah](https://x.y)", None),
        ];
        for (line, want) in cases {
            assert_eq!(run(line, &targets).first(), want.as_ref(), "{line}");
        }
        let linked = format!("{person}\nAsk Priya Shah");
        assert!(run(&linked, &targets).is_empty());
    }
}
