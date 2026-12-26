//! Action items in meeting notes: unchecked checklist lines such as
//! `- [ ] Ana: send the slides, by Friday`. And where in a note the words
//! are that a decision or a task is suggested from.
use std::sync::LazyLock;

use chrono::NaiveDate;
use regex::Regex;

use crate::dates::{self, DateOrder};
use crate::markdown::scan;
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

/// The open action items of `markdown`, in order. A line that already holds
/// a task link is left out: it was made into a task before.
pub fn action_items(markdown: &str, today: NaiveDate, order: Option<DateOrder>) -> Vec<ActionItem> {
    markdown
        .lines()
        .filter_map(|line| ITEM.captures(line))
        .map(|c| c[1].to_string())
        .filter(|text| !text.contains(TASK_LINK) && !text.eq_ignore_ascii_case(PLACEHOLDER))
        .filter_map(|text| item(&text, today, order))
        .collect()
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
    /// On an open action item, which `action_items` reads.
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
/// punctuation.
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
        .find(|(start, end)| same_line(&lines[*start..*end].join(" "), entry))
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

/// Whether two quotes of one note are of the same words: a second reading of
/// a sentence may take a little more or less of it at either end, so what
/// both have is over half of the longer one.
pub fn same_words(a: &str, b: &str) -> bool {
    let [a, b] = [a, b].map(|text| {
        text.split_whitespace()
            .map(|word| {
                word.trim_matches(|c: char| !c.is_alphanumeric())
                    .to_lowercase()
            })
            .filter(|word| !word.is_empty())
            .collect::<Vec<_>>()
    });
    // `a` from its word `skip` on runs beside the start of `b`.
    let meets = |a: &[String], b: &[String]| {
        (0..a.len()).any(|skip| {
            let both = b.len().min(a.len() - skip);
            both * 2 > a.len().max(b.len()) && a[skip..skip + both] == b[..both]
        })
    };
    meets(&a, &b) || meets(&b, &a)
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
        let items = action_items(line, day(TODAY), None);
        assert!(items.len() <= 1, "{items:?}");
        items
            .into_iter()
            .next()
            .map(|i| (i.owner, i.what, i.due_on))
    }

    /// Owner, words and due date, as written in a case.
    type Wanted<'a> = Option<(Option<&'a str>, &'a str, Option<&'a str>)>;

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

    #[test]
    fn keeps_the_owner_in_the_title_when_asked() {
        let items = action_items(
            "- [ ] Note: the venue changed\n- [ ] Plain one",
            day(TODAY),
            None,
        );
        let titles: Vec<String> = items.iter().map(ActionItem::title_with_owner).collect();
        assert_eq!(titles, ["Note: the venue changed", "Plain one"]);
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
    fn a_decision_is_listed_only_in_the_same_words() {
        let body = "## Decisions\n\n- Tickets cost 5 euros for every adult.\n* [ ] Ana runs\n  the desk\n1. Doors open at nine\n3. Mai: Hall B\n\nWe meet weekly\n\n### Food\n\n- Lunch is free\n\n## Notes\n\n- We take Hall C\n";
        for (entry, wanted) in [
            ("- tickets  cost 5 euros for every ADULT", true),
            ("Ana runs the desk!", true),
            ("Doors open at nine", true),
            ("3. Mai: Hall B", true),
            ("We meet weekly.", true),
            ("Lunch is free", true),
            ("Tickets cost 8 euros for every adult", false),
            ("Tickets don't cost 5 euros for every adult", false),
            ("Lee runs the desk", false),
            ("4. Mai: Hall B", false),
            ("Doors open", false),
            ("We take Hall C", false),
        ] {
            let found = listed(body, "Decisions", entry, &cx());
            assert_eq!(found.is_some(), wanted, "{entry}");
        }
    }

    #[test]
    fn knows_a_meeting_note_and_two_quotes_of_one_sentence() {
        for (body, wanted) in [
            ("---\nx: 1\n---\n# Meeting 2027-03-10\n", true),
            ("Hi\n\n## meetings\n", true),
            ("# Planning\n\n## Meeting\n", false),
            ("Meeting", false),
        ] {
            assert_eq!(headed_meeting(body, &cx()), wanted, "{body:?}");
        }
        for (a, b, wanted) in [
            ("We take Hall B.", "we take  Hall B", true),
            ("take Hall B", "We take\nHall B.", true),
            ("Sam pays for Hall B", "pays for Hall B today.", true),
            ("Hall B", "We take Hall B.", false),
            (
                "Hall B",
                "We pay the deposit for Hall B before June.",
                false,
            ),
            ("Tickets cost 5 euros", "Tickets cost 15 euros", false),
            ("We take Hall B.", "We take Hall C.", false),
            ("", "We take Hall B.", false),
        ] {
            assert_eq!(same_words(a, b), wanted, "{a:?} {b:?}");
        }
    }
}
