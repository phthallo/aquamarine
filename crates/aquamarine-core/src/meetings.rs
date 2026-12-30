//! Action items in meeting notes: unchecked checklist lines such as
//! `- [ ] Ana: send the slides, by Friday`. And where in a note the words
//! are that a decision or a task is suggested from.
use std::collections::{BTreeSet, HashMap, HashSet};
use std::ops::Range;
use std::sync::LazyLock;

use chrono::NaiveDate;
use regex::Regex;

use crate::dates::{self, DateOrder};
use crate::markdown::{self, scan};
use crate::note_write::log::{self, Context, Section, SectionKey};

/// One action item. `owner` is the name before the first colon, when the
/// line starts with one; whether it is a member is for the caller to say.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActionItem {
    pub owner: Option<String>,
    /// The words after the owner, without the "by when" part.
    pub what: String,
    pub due_on: Option<NaiveDate>,
}

impl ActionItem {
    /// The task's title when `owner` turned out to be no one: the owner's
    /// name stays in front, as written.
    pub fn title_with_owner(&self) -> String {
        match &self.owner {
            Some(owner) => format!("{owner}: {}", self.what),
            None => self.what.clone(),
        }
    }
}

/// `- [ ] `, `* [ ] ` or `+ [ ] `, indented or not.
static ITEM: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*[-*+]\s+\[ \]\s+(.+?)\s*$").expect("a valid pattern"));
/// A name of one to four words before a colon. It starts with a letter, so
/// a time such as "10:30" is not a name.
static OWNER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(\p{L}[\p{L}\p{M}'.-]*(?: \p{L}[\p{L}\p{M}'.-]*){0,3}):\s+(.+)$")
        .expect("a valid pattern")
});
/// The last ", by …" or " by …" of the line.
static BY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:,\s*|\s+)by\s+([^,]+?)\.?$").expect("a valid pattern"));
/// A link the app writes for a task, `[title](aquamarine:aquamarine/task-<id>)`.
pub(crate) const TASK_LINK: &str = "](aquamarine:aquamarine/task-";
/// The example line meeting templates ship with.
const PLACEHOLDER: &str = "name: what, by when";

/// The words of each unchecked checklist line but the template's example.
fn open_lines(markdown: &str) -> impl Iterator<Item = &str> {
    markdown
        .lines()
        .filter_map(|line| ITEM.captures(line)?.get(1))
        .map(|words| words.as_str())
        .filter(|text| !text.eq_ignore_ascii_case(PLACEHOLDER))
}

/// A link the app wrote for a task, with its words and the task's id.
static LINKED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\[((?:\\.|[^\[\]\\])*)\]\(aquamarine:aquamarine/task-([\w-]+)\)")
        .expect("a valid pattern")
});
static ESCAPED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\\([[:punct:]])").expect("a valid pattern"));

/// Whether an open action item has its task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Made {
    /// It has none, so one is made for it.
    No,
    /// A task of the note has its title.
    Titled,
    /// Its line links the task with this id.
    Linked(String),
    /// An item before it has the same title and gets the task.
    Repeated,
}

/// An open action item with the task it stands for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenItem<M> {
    pub item: ActionItem,
    /// The member its owner names.
    pub member: Option<M>,
    /// The task's title: with the owner's name when that is no member's.
    pub title: String,
    pub made: Made,
}

/// The open action items of `markdown` in order, those made into tasks
/// before too. `member` finds the member a name is for, and `known` has the
/// titles, in lower case, of the note's tasks, open or done.
pub fn open_items<M>(
    markdown: &str,
    today: NaiveDate,
    order: Option<DateOrder>,
    member: impl Fn(&str) -> Option<M>,
    mut known: HashSet<String>,
) -> Vec<OpenItem<M>> {
    let mut before = HashSet::new();
    let mut out = Vec::new();
    for text in open_lines(markdown) {
        let link = LINKED.captures(text);
        let words = match &link {
            Some(link) => {
                let label = ESCAPED.replace_all(&link[1], "$1").into_owned();
                LINKED.replace(text, regex::NoExpand(&label)).into_owned()
            }
            None => text.to_string(),
        };
        let Some(item) = item(&words, today, order) else {
            continue;
        };
        let member = item.owner.as_deref().and_then(&member);
        let title = match member {
            Some(_) => item.what.clone(),
            None => item.title_with_owner(),
        };
        let key = title.to_lowercase();
        let made = if let Some(link) = link {
            Made::Linked(link[2].to_string())
        } else if before.contains(&key) {
            Made::Repeated
        } else if known.insert(key.clone()) {
            Made::No
        } else {
            Made::Titled
        };
        if made == Made::No {
            before.insert(key);
        }
        out.push(OpenItem {
            item,
            member,
            title,
            made,
        });
    }
    out
}

fn item(text: &str, today: NaiveDate, order: Option<DateOrder>) -> Option<ActionItem> {
    let (owner, rest) = match OWNER.captures(text) {
        Some(c) => (Some(c[1].to_string()), c[2].to_string()),
        None => (None, text.to_string()),
    };
    let (what, due_on) = match BY.captures(&rest) {
        Some(c) => {
            let due = dates::parse_line(&c[1], today, order, &[]).due_on;
            match due {
                Some(due) => (
                    rest[..c.get(0).map_or(rest.len(), |m| m.start())].to_string(),
                    Some(due),
                ),
                None => (rest.clone(), None),
            }
        }
        None => (rest.clone(), None),
    };
    let what = what.trim().trim_end_matches([',', ';']).trim().to_string();
    (!what.is_empty()).then_some(ActionItem {
        owner,
        what,
        due_on,
    })
}

/// The section "Prep before meetings" writes before the event. The person
/// may type in it during the meeting, so only the lines that a workflow is
/// known to have written there were not said at the meeting.
const PREP: &str = "prep";
/// The marks before a line's words: quotes, bullets, numbers, a checkbox.
static MARKS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:\s|>|[-*+](?:\s|$)|\d+[.)](?:\s|$)|\[[ xX]\](?:\s|$))*")
        .expect("a valid pattern")
});

fn is_text(key: &SectionKey, heading: &str) -> bool {
    matches!(key, SectionKey::Text(text) if text == heading)
}

/// A line without its marks.
fn unmarked(line: &str) -> &str {
    line[MARKS.find(line).map_or(0, |m| m.end())..].trim()
}

/// Whether line `at` is a heading in "Prep", or one of its lines that is in
/// `prepared`, the texts that workflows wrote in the note.
fn in_prep(lines: &[&str], sections: &[Section], prepared: &[String], at: usize) -> bool {
    sections
        .iter()
        .any(|s| is_text(&s.key, PREP) && (s.line..s.end).contains(&at))
        && (sections.iter().any(|s| s.line == at)
            || prepared
                .iter()
                .flat_map(|text| text.lines())
                .any(|line| unmarked(line) == unmarked(lines[at])))
}

/// The lines of the texts `prepared` that `body` still has, as [`in_prep`]
/// compares them: with other marks, such as a ticked box, one is the same.
pub fn prepared_lines<'a>(body: &str, prepared: &'a [String]) -> BTreeSet<&'a str> {
    let left: HashSet<&str> = body.lines().map(unmarked).collect();
    prepared
        .iter()
        .flat_map(|text| text.lines())
        .map(str::trim)
        .filter(|line| line.contains(char::is_alphanumeric) && left.contains(unmarked(line)))
        .collect()
}

/// Whether a meeting left words in `body`: any outside its frontmatter, its
/// headings, what was `prepared` in "Prep" and the empty items of a template.
pub fn written(body: &str, prepared: &[String], cx: &Context) -> bool {
    let body = &body[scan::frontmatter_len(body).unwrap_or(0)..];
    let lines: Vec<&str> = body.lines().collect();
    let sections = log::sections(&lines, cx);
    lines.iter().enumerate().any(|(at, line)| {
        let words = unmarked(line);
        words.chars().any(char::is_alphanumeric)
            && !words.eq_ignore_ascii_case(PLACEHOLDER)
            && !sections.iter().any(|section| section.line == at)
            && !in_prep(&lines, &sections, prepared, at)
    })
}

/// Where words of a note are.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Place {
    /// On an open action item, which `open_items` reads.
    pub action_item: bool,
    /// On a line that links a task.
    pub linked: bool,
    /// Only on lines that were prepared before the meeting.
    pub in_prep: bool,
    /// In the section `heading` of [`place`], or one below it.
    pub in_section: bool,
}

/// Where `words` first are in `body`; `None` when they aren't there.
/// `prepared`: the texts that workflows wrote in the note.
pub fn place(
    body: &str,
    words: &str,
    heading: &str,
    prepared: &[String],
    cx: &Context,
) -> Option<Place> {
    let start = body.find(words)?;
    let line_of = |at: usize| body[..at].matches('\n').count();
    let words_end = start + words.trim_end().len();
    let (first, last) = (line_of(start), line_of(words_end.max(start)));
    let lines: Vec<&str> = body.lines().collect();
    let on = lines.get(first..=last)?;
    let sections = log::sections(&lines, cx);
    let under = |key: &SectionKey| {
        sections
            .iter()
            .any(|s| s.key == *key && (s.line..s.end).contains(&first))
    };
    Some(Place {
        action_item: on
            .iter()
            .any(|line| ITEM.is_match(line) && !line.contains(TASK_LINK)),
        linked: on.iter().any(|line| line.contains(TASK_LINK)),
        in_prep: (first..=last)
            .filter(|at| !lines[*at].trim().is_empty())
            .all(|at| in_prep(&lines, &sections, prepared, at)),
        in_section: under(&log::section_key(heading, cx)),
    })
}

/// Whether the first heading of `body` starts with "Meeting", which makes a
/// note one of the Meetings extension's, as the tag `meeting` does.
pub fn headed_meeting(body: &str, cx: &Context) -> bool {
    let body = &body[scan::frontmatter_len(body).unwrap_or(0)..];
    let lines: Vec<&str> = body.lines().collect();
    log::sections(&lines, cx)
        .first()
        .is_some_and(|section| section.heading.to_lowercase().starts_with("meeting"))
}

/// The line of `body` that has the decision `entry` in the section `heading`
/// or one below it: the same words but for case, spacing, list marks and end
/// punctuation. `entry` is plain words, or words copied from a note with their
/// backslashes.
pub fn listed<'a>(body: &'a str, heading: &str, entry: &str, cx: &Context) -> Option<&'a str> {
    let lines: Vec<&str> = body.lines().collect();
    let sections = log::sections(&lines, cx);
    let key = log::section_key(heading, cx);
    sections
        .iter()
        .filter(|s| {
            sections
                .iter()
                .any(|over| over.key == key && (over.line..over.end).contains(&s.line))
        })
        .flat_map(|s| {
            let items = s.entries.iter().map(|e| (e.start, e.end));
            items.chain(s.paragraphs.iter().map(|(start, end, _)| (*start, *end)))
        })
        .find(|(start, end)| {
            let line = markdown::unescape(&lines[*start..*end].join(" "));
            same_line(&line, entry) || same_line(&line, &markdown::unescape(entry))
        })
        .map(|(start, _)| lines[start])
}

fn same_line(a: &str, b: &str) -> bool {
    let [(number_a, a), (number_b, b)] = [a, b].map(|text| {
        let words = unmarked(text);
        let marks = MARKS.find(text).map_or("", |m| m.as_str());
        let number: String = marks.chars().filter(char::is_ascii_digit).collect();
        let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
        let words = words.trim_end_matches(['.', ',', ';', ':', '!', '?', '…', ' ']);
        (number, words.to_lowercase())
    });
    // The number of a list item can be a day, as in "3. Mai".
    a == b && (number_a == number_b || number_a.is_empty() || number_b.is_empty())
}

/// Words, for comparing quotes: a letter of a script written without spaces
/// is one of its own.
static WORD: LazyLock<Regex> = LazyLock::new(|| {
    let apart = r"\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{Thai}\p{Lao}\p{Khmer}\p{Myanmar}";
    let letter = r"\p{Alphabetic}\p{M}\p{N}";
    Regex::new(&format!(
        r"[[{letter}]&&[{apart}]]|[[{letter}]--[{apart}]]+"
    ))
    .expect("a valid pattern")
});
/// The end of a sentence inside a line.
static STOP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"[.!?…]+["'”’»)\]*_]*\s+|[。！？｡]+[」』）”’]*"#).expect("a valid pattern")
});

/// The sentences of `text`. A heading, a list item, a table row and a
/// paragraph each start one.
fn sentences(text: &str) -> Vec<Range<usize>> {
    let mut cuts = vec![0, text.len()];
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let start = line.trim_start();
        let heading = start.starts_with('#');
        let marked = MARKS
            .find(line)
            .is_some_and(|m| !m.as_str().trim().is_empty());
        if start.is_empty() || heading || marked || start.starts_with('|') {
            cuts.push(at);
        }
        at += line.len();
        if heading {
            cuts.push(at);
        }
    }
    cuts.extend(STOP.find_iter(text).map(|stop| stop.end()));
    cuts.sort_unstable();
    cuts.windows(2)
        .map(|cut| cut[0]..cut[1])
        .filter(|sentence| WORD.is_match(unmarked(&text[sentence.clone()])))
        .collect()
}

fn overlap(a: &Range<usize>, b: &Range<usize>) -> bool {
    a.start.max(b.start) < a.end.min(b.end)
}

/// The sentences of `body` that `quote` is in, with the one before and the
/// one after: [`Text::same_quote`] finds the quote again by them once the
/// note has changed.
pub fn around<'a>(body: &'a str, quote: &str) -> Option<&'a str> {
    let quote = quote.trim();
    let start = body.find(quote)?;
    let all = sentences(body);
    let on = |s: &Range<usize>| overlap(s, &(start..start + quote.len()));
    let (first, last) = (all.iter().position(on)?, all.iter().rposition(on)?);
    Some(&body[all[first.saturating_sub(1)].start..all[(last + 1).min(all.len() - 1)].end])
}

/// A quote of a note, and what was [`around`] it when it was made.
#[derive(Clone, Copy)]
pub struct Quote<'a> {
    pub words: &'a str,
    pub around: &'a str,
}

/// A text in words, to look for quotes in.
pub struct Text {
    words: Vec<String>,
    /// Where each word is in the text.
    at: Vec<Range<usize>>,
    /// The words of each sentence.
    sentences: Vec<Range<usize>>,
}

/// The part of a quote that is in one sentence of a [`Text`].
struct Part {
    sentence: usize,
    words: Vec<String>,
    /// Its words in the text; `None` when the sentence was edited.
    at: Option<Range<usize>>,
}

impl Text {
    pub fn new(text: &str) -> Self {
        let (at, words) = WORD
            .find_iter(text)
            .map(|word| (word.range(), word.as_str().to_lowercase()))
            .unzip();
        let mut found = Self {
            words,
            at,
            sentences: Vec::new(),
        };
        found.sentences = sentences(text).iter().map(|s| found.within(s)).collect();
        found
    }

    /// The words that are at least partly in the bytes `range`.
    fn within(&self, range: &Range<usize>) -> Range<usize> {
        self.at.partition_point(|word| word.end <= range.start)
            ..self.at.partition_point(|word| word.start < range.end)
    }

    /// Whether two quotes share a word of this text. In a sentence edited
    /// since one of them was made, whether one runs on in the other.
    pub fn same_quote(&self, a: Quote, b: Quote) -> bool {
        let b = self.parts(b);
        self.parts(a).iter().any(|a| {
            b.iter().any(|b| {
                a.sentence == b.sentence
                    && match (&a.at, &b.at) {
                        (Some(a), Some(b)) => overlap(a, b),
                        _ => runs_on(&a.words, &b.words) || runs_on(&b.words, &a.words),
                    }
            })
        })
    }

    fn parts(&self, quote: Quote) -> Vec<Part> {
        let words = quote.words.trim();
        let Some(start) = quote.around.find(words) else {
            return Vec::new();
        };
        let from = Text::new(quote.around);
        let quoted = from.within(&(start..start + words.len()));
        let mut parts = Vec::new();
        for sentence in from.sentences.iter().filter(|s| overlap(s, &quoted)) {
            let part = quoted.start.max(sentence.start)..quoted.end.min(sentence.end);
            for found in self.find(&from, sentence) {
                let now = &self.sentences[found];
                let same = self.words[now.clone()] == from.words[sentence.clone()];
                parts.push(Part {
                    sentence: found,
                    words: from.words[part.clone()].to_vec(),
                    at: same.then(|| {
                        let start = now.start + part.start - sentence.start;
                        start..start + part.len()
                    }),
                });
            }
        }
        parts
    }

    /// The sentences here that are `sentence` of `from`: with the same
    /// words, else those with most of them and over half. Of several, those with
    /// most of the same words before and after.
    fn find(&self, from: &Text, sentence: &Range<usize>) -> Vec<usize> {
        let words = &from.words[sentence.clone()];
        let beside = |at: usize| {
            let here = &self.sentences[at];
            let before = from.words[..sentence.start].iter().rev();
            let after = from.words[sentence.end..].iter();
            let same = |(a, b): &(&String, &String)| a == b;
            before
                .zip(self.words[..here.start].iter().rev())
                .take_while(same)
                .count()
                + after.zip(&self.words[here.end..]).take_while(same).count()
        };
        let here = |at: &usize| &self.words[self.sentences[*at].clone()];
        let mut found: Vec<usize> = (0..self.sentences.len())
            .filter(|at| here(at) == words)
            .collect();
        if found.is_empty() {
            let alike = (0..self.sentences.len())
                .filter(|at| in_both(here(at), words) * 2 > here(at).len().max(words.len()));
            found = most(alike, |at| in_both(here(&at), words));
        }
        most(found, beside)
    }
}

/// Those of `all` with the highest `score`.
fn most(all: impl IntoIterator<Item = usize>, score: impl Fn(usize) -> usize) -> Vec<usize> {
    let mut best = None;
    let mut found = Vec::new();
    for at in all {
        let score = score(at);
        if best.is_none_or(|best| score > best) {
            best = Some(score);
            found.clear();
        }
        if best == Some(score) {
            found.push(at);
        }
    }
    found
}

/// How many words two sentences have in common, in any order.
fn in_both(a: &[String], b: &[String]) -> usize {
    let mut left: HashMap<&String, usize> = HashMap::new();
    for word in a {
        *left.entry(word).or_default() += 1;
    }
    b.iter()
        .filter(|word| match left.get_mut(word) {
            Some(count) if *count > 0 => {
                *count -= 1;
                true
            }
            _ => false,
        })
        .count()
}

/// Whether `a` from one of its words on runs beside the start of `b`, for
/// over half of the shorter one.
fn runs_on(a: &[String], b: &[String]) -> bool {
    (0..a.len()).any(|skip| {
        let both = b.len().min(a.len() - skip);
        both * 2 > a.len().min(b.len()) && a[skip..skip + both] == b[..both]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    // Wednesday.
    const TODAY: &str = "2027-03-10";

    fn one(line: &str) -> Option<(Option<String>, String, Option<NaiveDate>)> {
        let mut items = open_items(line, day(TODAY), None, |_| None::<()>, HashSet::new());
        items.retain(|i| i.made == Made::No);
        assert!(items.len() <= 1, "{items:?}");
        items
            .into_iter()
            .next()
            .map(|i| (i.item.owner, i.item.what, i.item.due_on))
    }

    /// Owner, words and due date, as written in a case.
    type Wanted<'a> = Option<(Option<&'a str>, &'a str, Option<&'a str>)>;

    #[test]
    fn an_item_with_a_task_is_told_by_its_link_or_its_title() {
        let note = "- [ ] Kim: [book the \\[big\\] room](aquamarine:aquamarine/task-7f), by 2027-03-12\n\
            - [ ] Kim: Send slides\n- [ ] Ana: order lunch\n- [ ] Ana: Order lunch\n";
        let known = HashSet::from(["send slides".to_string()]);
        let member = |name: &str| (name == "Kim").then_some(1);
        let found: Vec<_> = open_items(note, day(TODAY), None, member, known)
            .into_iter()
            .map(|i| (i.title, i.member, i.item.due_on, i.made))
            .collect();
        let row = |title: &str, member, due, made| (title.to_string(), member, due, made);
        assert_eq!(
            found,
            [
                row(
                    "book the [big] room",
                    Some(1),
                    Some(day("2027-03-12")),
                    Made::Linked("7f".into())
                ),
                row("Send slides", Some(1), None, Made::Titled),
                row("Ana: order lunch", None, None, Made::No),
                row("Ana: Order lunch", None, None, Made::Repeated),
            ]
        );
    }

    #[test]
    fn reads_the_owner_the_words_and_the_day_of_each_open_item() {
        let cases: &[(&str, Wanted)] = &[
            (
                "- [ ] Ana: send the slides, by Friday",
                Some((Some("Ana"), "send the slides", Some("2027-03-12"))),
            ),
            (
                "* [ ] Ana Ruiz: book the room by tomorrow.",
                Some((Some("Ana Ruiz"), "book the room", Some("2027-03-11"))),
            ),
            (
                "    + [ ] Sam: draft the budget, by 2027-04-01",
                Some((Some("Sam"), "draft the budget", Some("2027-04-01"))),
            ),
            (
                "- [ ] Write up the notes",
                Some((None, "Write up the notes", None)),
            ),
            (
                "- [ ] Note: the venue changed",
                Some((Some("Note"), "the venue changed", None)),
            ),
            (
                "- [ ] 10:30: call the printer",
                Some((None, "10:30: call the printer", None)),
            ),
            (
                "- [ ] Lee: stand by the door",
                Some((Some("Lee"), "stand by the door", None)),
            ),
            (
                "- [ ] Lee: pick up the keys, by next Monday",
                Some((Some("Lee"), "pick up the keys", Some("2027-03-15"))),
            ),
            ("- [x] Ana: send the slides", None),
            ("- [X] Ana: send the slides", None),
            ("- Ana: send the slides", None),
            (
                "- [ ] [Send the slides](aquamarine:aquamarine/task-123)",
                None,
            ),
            ("- [ ] Name: what, by when", None),
            ("- [ ] ", None),
            ("Ana: send the slides", None),
        ];
        for (line, wanted) in cases {
            let wanted = wanted.map(|(owner, what, due)| {
                (owner.map(str::to_string), what.to_string(), due.map(day))
            });
            assert_eq!(one(line), wanted, "{line}");
        }
    }

    fn cx() -> Context<'static> {
        Context {
            today: day(TODAY),
            month_first: None,
            title: "Planning",
        }
    }

    #[test]
    fn a_note_with_only_a_template_or_prep_has_nothing_written() {
        let template = "---\ntags: [meeting]\n---\n# Meeting 2027-03-10\n\n## Who came\n\n- \n\n## Decisions\n\n-\n\n## Actions\n\n- [ ] \n- [ ] Name: what, by when\n";
        let prep = "## Prep\n\nLast time: the venue.\n\n### Open\n\n- the budget\n\n";
        let prepared = [prep.to_string()];
        for (body, wanted) in [
            (String::new(), false),
            (" \n\n".into(), false),
            (template.into(), false),
            (format!("{template}\n{prep}"), false),
            (format!("{prep}## Notes\n\n1. "), false),
            (format!("{prep}## Notes\n\n- We take Hall B.\n"), true),
            (template.replace("came\n\n- ", "came\n\n- Ana"), true),
            ("We take Hall B.".into(), true),
            (format!("{prep}We take Hall B.\n"), true),
            (prep.replace("budget\n", "budget\n- the permit\n"), true),
            (prep.replace("budget", "budget: 500 euros"), true),
            (prep.replace("## Prep", "## Notes"), true),
        ] {
            assert_eq!(written(&body, &prepared, &cx()), wanted, "{body:?}");
        }
        assert!(written(prep, &[], &cx()), "typed by the person");
    }

    #[test]
    fn finds_where_the_words_of_a_note_are() {
        let body = "# Planning\n\n## Prep\n\n- Open: the venue.\n\nLee pays the deposit.\n\n## Notes\n\nWe take Hall B. Sam is\nstuck on the permit.\n\n- [ ] Ana: send the slides\n- [ ] [Order lunch](aquamarine:aquamarine/task-1) today\n- [x] Ana: write the agenda\n\n## Decisions:\n\n- Doors open at nine.\n\n### Money\n\n- Tickets are free.\n";
        let on = |f: fn(&mut Place)| {
            let mut place = Place::default();
            f(&mut place);
            Some(place)
        };
        let prepared = ["Open: the venue.".to_string()];
        for (words, wanted) in [
            ("We take Hall B.", on(|_| {})),
            ("Lee pays the deposit.", on(|_| {})),
            ("the venue.\n\nLee pays", on(|_| {})),
            ("Sam is\nstuck on the permit.", on(|_| {})),
            ("the venue", on(|p| p.in_prep = true)),
            ("send the slides", on(|p| p.action_item = true)),
            ("today", on(|p| p.linked = true)),
            ("write the agenda", on(|_| {})),
            ("Doors open at nine.\n", on(|p| p.in_section = true)),
            ("Tickets are free.", on(|p| p.in_section = true)),
            ("We take Hall C.", None),
        ] {
            let found = place(body, words, "Decisions", &prepared, &cx());
            assert_eq!(found, wanted, "{words}");
        }
    }

    #[test]
    fn a_prepared_line_is_the_same_with_other_marks() {
        let prepared = [
            "## Prep\n\n- [ ] Bring the slides\n1. Ask Ana\n- Open: the budget\n- [ ] Call Sam\n"
                .to_string(),
        ];
        let body = "## Prep\n\n- [x] Bring the slides\n* Ask Ana\n- Open: the budget for May\n";
        assert_eq!(
            Vec::from_iter(prepared_lines(body, &prepared)),
            ["## Prep", "- [ ] Bring the slides", "1. Ask Ana"]
        );
    }

    #[test]
    fn a_decision_is_listed_only_in_the_same_words() {
        let body = "## Decisions\n\n- Tickets cost 5 euros for every adult.\n* [ ] Ana runs\n  the desk\n1. Doors open at nine\n3. Mai: Hall B\n- 10\\. Mai: Probe\n- \\*\\*Hall B\\*\\* has C:\\\\plans\n\nWe meet weekly\n\n### Food\n\n- Lunch is free\n\n## Notes\n\n- We take Hall C\n";
        for (entry, wanted) in [
            ("- tickets  cost 5 euros for every ADULT", true),
            ("Ana runs the desk!", true),
            ("Doors open at nine", true),
            ("3. Mai: Hall B", true),
            ("10. Mai: Probe", true),
            (r"10\. Mai: Probe", true),
            (r"**Hall B** has C:\plans", true),
            ("We meet weekly.", true),
            ("Lunch is free", true),
            ("Tickets cost 8 euros for every adult", false),
            ("Tickets don't cost 5 euros for every adult", false),
            ("Lee runs the desk", false),
            ("4. Mai: Hall B", false),
            ("12. Mai: Probe", false),
            ("Doors open", false),
            ("We take Hall C", false),
        ] {
            let found = listed(body, "Decisions", entry, &cx());
            assert_eq!(found.is_some(), wanted, "{entry}");
        }
    }

    #[test]
    fn knows_a_meeting_note() {
        for (body, wanted) in [
            ("---\nx: 1\n---\n# Meeting 2027-03-10\n", true),
            ("Hi\n\n## meetings\n", true),
            ("# Planning\n\n## Meeting\n", false),
            ("Meeting", false),
        ] {
            assert_eq!(headed_meeting(body, &cx()), wanted, "{body:?}");
        }
    }

    /// Whether `old`, quoted from `before`, and `new`, quoted from `after`,
    /// are the same quote for the note as it is `after`.
    fn same(before: &str, old: &str, after: &str, new: &str) -> bool {
        let [old, new] = [(before, old), (after, new)].map(|(body, words)| Quote {
            words,
            around: around(body, words).expect("the note has the quote"),
        });
        let text = Text::new(after);
        let found = text.same_quote(old, new);
        assert_eq!(text.same_quote(new, old), found, "the other way round");
        found
    }

    #[test]
    fn two_quotes_of_one_note_are_the_same_where_they_overlap() {
        let long =
            "We take Hall B because it is closer to the station and costs less than Hall C does.";
        let note = format!("# Planning\n\nSam opens.\n{long} Ana takes notes.\n");
        let list = "- We take Hall B, Sam books the bus—Lee pays\n- [ ] Sam asks\n  for a quote\n";
        let japanese = "会場はホールBに決めました。予算は承認されました。\n";
        for (body, a, b, wanted) in [
            (&note[..], "We take Hall B", long, true),
            (&note, "We take Hall B", "take Hall B because", true),
            (&note, "We take Hall B", "costs less than Hall C", false),
            (&note, long, "Ana takes notes.", false),
            (&note, "Hall C does. Ana takes", "Ana takes notes.", true),
            (list, "We take Hall B", "Sam books the bus", false),
            (list, "Sam books the bus", "Lee pays", false),
            (list, "Sam asks\n  for a quote", "for a quote", true),
            (
                japanese,
                "会場はホールBに決めました。",
                "場はホールBに決めました",
                true,
            ),
            (japanese, "会場はホールBに決めました", "会場はホール", true),
            (japanese, "会場は", "ホールBに決めました", false),
            (
                japanese,
                "会場はホールBに決めました。",
                "予算は承認されました。",
                false,
            ),
        ] {
            assert_eq!(same(body, a, body, b), wanted, "{a:?} {b:?}");
        }
    }

    #[test]
    fn finds_an_earlier_quote_in_an_edited_note() {
        let fair = "We take Hall B for the fair in May.";
        let once = "## Budget\n\nApproved.\n";
        let twice = "## Budget\n\nApproved.\n\n## Venue\n\nApproved.\n";
        for (before, old, after, new, wanted) in [
            // Another part of the note, or the marks and the case.
            (
                fair,
                "We take Hall B",
                "Hi.\n\n- We take **Hall B** for the fair in may\n",
                "Hall B** for the fair",
                true,
            ),
            // The same sentence with other words outside the quotes.
            (
                fair,
                fair,
                "We take Hall B for the fair in June.",
                "We take Hall B",
                true,
            ),
            (
                fair,
                "We take Hall B",
                "We take Hall B for the big fair in June.",
                "We take Hall B for the big fair",
                true,
            ),
            (
                "会場はホールBに決めましたので予約します。",
                "会場はホールBに決めました",
                "会場はホールBに決めましたので来週予約します。",
                "会場はホールBに決めましたので",
                true,
            ),
            // Other words in the quote say something new.
            (
                fair,
                fair,
                "We take Hall C for the fair in May.",
                "We take Hall C for the fair in May.",
                false,
            ),
            (
                fair,
                fair,
                "We don't take Hall B for the fair in May.",
                "We don't take Hall B for the fair in May.",
                false,
            ),
            // So does another sentence with the words of a short quote.
            (
                "Lee likes Hall B",
                "Hall B",
                "We pay the deposit for Hall B before June.",
                "We pay the deposit for Hall B before June.",
                false,
            ),
            (
                "The budget is approved.",
                "approved",
                "The budget of 500 is approved. The venue is approved.",
                "The venue is approved.",
                false,
            ),
            (
                "The budget is approved.",
                "approved",
                "The budget of 500 is approved. The venue is approved.",
                "500 is approved.",
                true,
            ),
            (
                once,
                "Approved.",
                "The venue is approved.",
                "venue is approved.",
                false,
            ),
            // One of several places with the same words.
            (once, "Approved.", twice, "Venue\n\nApproved.", false),
            (once, "Approved.", twice, "Budget\n\nApproved.", true),
            // Nothing tells the places apart any more.
            (
                once,
                "Approved.",
                "Rent: 5.\n\nApproved.\n\nFood: 6.\n\nApproved.\n",
                "Food: 6.\n\nApproved.",
                true,
            ),
        ] {
            assert_eq!(
                same(before, old, after, new),
                wanted,
                "{old:?} {new:?} in {after:?}"
            );
        }
    }
}
