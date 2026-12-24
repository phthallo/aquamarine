//! Action items in meeting notes: unchecked checklist lines such as
//! `- [ ] Ana: send the slides, by Friday`.
use std::sync::LazyLock;

use chrono::NaiveDate;
use regex::Regex;

use crate::dates::{self, DateOrder};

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
}
