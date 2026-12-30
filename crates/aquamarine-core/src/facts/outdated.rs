//! Which facts a newer one may have made untrue: after a move, the gym from
//! before it. No rule can tell that one is, so nothing is ended by this.
use chrono::{Datelike, NaiveDate};

use super::one_line;

/// The relations that a change of each can upset.
const RELATED: [(&str, &[&str]); 3] = [
    (
        "lives_in",
        &[
            "goes_to",
            "commutes_by",
            "habit_on",
            "works_at",
            "studies_at",
        ],
    ),
    ("works_at", &["job", "commutes_by", "habit_on"]),
    ("studies_at", &["commutes_by", "habit_on"]),
];

/// Whether a change of `relation` can upset another relation at all.
pub fn upsets(relation: &str) -> bool {
    RELATED.iter().any(|(of, _)| *of == relation)
}

/// A fact about one subject, as a line states it.
#[derive(Clone, Copy)]
pub struct Dated<'a> {
    pub relation: &'a str,
    pub key: &'a str,
    pub value: &'a str,
    pub starts_on: Option<NaiveDate>,
    pub said_on: NaiveDate,
    /// It has a last day, or a member said that it is over.
    pub ends: bool,
    pub quote: &'a str,
}

impl Dated<'_> {
    /// Since when it holds, as far as the line tells.
    pub fn since(&self) -> NaiveDate {
        self.starts_on.unwrap_or(self.said_on)
    }

    fn same(&self, other: &Self) -> bool {
        (self.relation, self.key) == (other.relation, other.key)
    }

    /// Whether the line says that it began some weeks, months or years ago,
    /// without a day.
    fn long_ago(&self) -> bool {
        let low = self.quote.to_lowercase();
        let words: Vec<&str> = low.split(|c: char| !c.is_alphanumeric()).collect();
        let span = |word: &str| {
            [
                "weeks", "month", "months", "year", "years", "spring", "summer", "autumn", "fall",
                "winter",
            ]
            .contains(&word)
        };
        self.starts_on.is_none()
            && words.windows(2).any(|two| {
                span(two[0]) && two[1] == "ago"
                    || ["last", "this"].contains(&two[0]) && span(two[1])
            })
    }

    /// Whether one value only adds words to the other: "Sydney, Australia".
    fn alike(&self, other: &Self) -> bool {
        let longer = |one: &str, other: &str| {
            let rest = one.strip_prefix(other);
            rest.is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
        };
        self.relation == other.relation
            && (longer(self.key, other.key) || longer(other.key, self.key))
    }

    /// The words for what happened, where the line says that something did.
    fn change(&self) -> Option<&'static str> {
        let words: Vec<&str> = self
            .quote
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .collect();
        let has = |word: &str| words.contains(&word);
        let studies = words.windows(2).any(|two| two == ["started", "studying"]);
        let starts = words.iter().filter(|word| **word == "started").count();
        match self.relation {
            "lives_in" if has("moved") || has("relocated") => Some("moved to"),
            "works_at" if starts > usize::from(studies) => Some("started at"),
            "works_at" if words.windows(2).any(|two| two == ["got", "a"]) => Some("got a job at"),
            "studies_at" if studies => Some("started studying at"),
            _ => None,
        }
    }

    /// What it states, as a sentence to the member: about them, or about the
    /// person `name`.
    pub fn sentence(&self, name: Option<&str>, today: NaiveDate) -> String {
        let who = name.map_or("You".to_string(), one_line);
        let now = match (self.relation, name) {
            ("lives_in", None) => "live in",
            ("lives_in", Some(_)) => "lives in",
            ("works_at", None) => "work at",
            ("works_at", Some(_)) => "works at",
            (_, None) => "study at",
            (_, Some(_)) => "studies at",
        };
        let change = self.change();
        let what = format!("{who} {} {}", change.unwrap_or(now), self.value);
        match self.starts_on.filter(|_| change.is_some()) {
            Some(day) => format!("{what} {}.", self.when(day, today)),
            None => {
                let said = written(self.said_on, "%-d %B", today);
                format!("{what}, says your note from {said}.")
            }
        }
    }

    /// The start `day` as exactly as the line has it: "in 2024" starts on
    /// 1 January.
    fn when(&self, day: NaiveDate, today: NaiveDate) -> String {
        // Another statement of the line can have a date too, and "Jane Street"
        // has none.
        let (low, value) = (self.quote.to_lowercase(), self.value.to_lowercase());
        let mut parts = low.split(" and ").flat_map(|part| part.split(". "));
        let part = parts.find(|part| part.contains(&value)).unwrap_or(&low);
        let low = part.replacen(&value, "", 1);
        let words: Vec<&str> = low.split(|c: char| !c.is_alphanumeric()).collect();
        let has = |word: &str| words.contains(&word);
        let month = day.format("%b").to_string().to_lowercase();
        let first = day.day() == 1 && !low.contains(&day.to_string());
        if first && words.iter().any(|word| word.starts_with(&month)) {
            if !has("1") && !has("1st") && !has("01") {
                return format!("in {}", written(day, "%B", today));
            }
        } else if first && day.month() == 1 && has(&day.year().to_string()) {
            return format!("in {}", day.year());
        }
        format!("on {}", written(day, "%-d %B", today))
    }

    /// Such as "lives in Hobart".
    pub fn words(&self) -> String {
        format!("{} {}", self.relation.replace('_', " "), self.value)
    }
}

/// `day` in the form `as_`, with its year if that isn't this one.
fn written(day: NaiveDate, as_: &str, today: NaiveDate) -> String {
    let year = if day.year() == today.year() {
        ""
    } else {
        " %Y"
    };
    day.format(&format!("{as_}{year}")).to_string()
}

/// The one of `facts`, all about one subject, that may have made the one at
/// `at` untrue: what changed last after that was last written and, where it has
/// a start, after it started, by the first line that says so. `fine` are those
/// that are known to leave it as it is.
pub fn outdated_by(facts: &[Dated], at: usize, fine: impl Fn(usize) -> bool) -> Option<usize> {
    let old = &facts[at];
    let said = facts.iter().filter(|fact| fact.same(old));
    let said = said.map(|fact| fact.said_on).max()?;
    let upsets = |fact: &Dated| {
        let related = RELATED.iter().find(|(of, _)| *of == fact.relation);
        related.is_some_and(|(_, related)| related.contains(&old.relation))
    };
    // "I live in Hobart" is news only after another place, and if it wasn't
    // written before.
    let news = |fact: &Dated| {
        let another = |other: &Dated| {
            other.relation == fact.relation && !other.alike(fact) && other.since() < fact.since()
        };
        // Nor is "I moved to Hobart" without a day, when that was home already.
        let before = facts.iter().filter(|other| {
            other.relation == fact.relation && !other.ends && other.since() < fact.since()
        });
        let last = before.max_by_key(|other| other.since());
        let known = fact.starts_on.is_none() && last.is_some_and(|last| last.alike(fact));
        fact.change().is_some() && !known
            || facts.iter().any(another)
                && !facts
                    .iter()
                    .any(|other| other.alike(fact) && other.said_on <= said)
    };
    let newer = |fact: &Dated| {
        fact.since() > said && old.starts_on.is_none_or(|start| fact.since() > start)
    };
    let order = |n: &usize| (facts[*n].since(), facts[*n].said_on);
    // A change before one that leaves the fact as it is no longer counts.
    let settled: Vec<usize> = (0..facts.len())
        .filter(|n| upsets(&facts[*n]) && newer(&facts[*n]) && fine(*n))
        .collect();
    let replaced = |n: usize| {
        let mut later = settled.iter().filter(|later| order(later) >= order(&n));
        later.any(|later| facts[*later].relation == facts[n].relation)
    };
    let found: Vec<usize> = (0..facts.len())
        .filter(|n| {
            let fact = &facts[*n];
            !fact.ends
                && !fact.long_ago()
                && upsets(fact)
                && newer(fact)
                && news(fact)
                && !replaced(*n)
        })
        .collect();
    let last = found.iter().copied().max_by_key(order)?;
    let same = found.into_iter().filter(|n| facts[*n].same(&facts[last]));
    same.min_by_key(order)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facts::{Fact, Reader};
    use crate::identity::Merges;
    use crate::memory;

    /// Lines of ordinary notes with the days they were written, the relation
    /// that is looked at, and what is said of it.
    type Case<'a> = (&'a [(&'a str, &'a str)], &'a str, Option<&'a str>);

    #[test]
    fn a_change_makes_the_older_facts_it_can_upset_doubtful() {
        let gym = ("2026-05-04", "My gym is the one in Newtown");
        let moved = ("2026-12-20", "I moved to Hobart on 20 December");
        let hobart = Some("You moved to Hobart on 20 December.");
        let cases: [Case; 22] = [
            (&[gym, moved], "goes_to", hobart),
            (
                &[gym, ("2026-12-20", "I moved to Hobart")],
                "goes_to",
                Some("You moved to Hobart, says your note from 20 December."),
            ),
            // Written after the move, also where the move was written later.
            (
                &[("2026-12-22", "My gym is the one in Newtown"), moved],
                "goes_to",
                None,
            ),
            (
                &[
                    ("2026-12-22", "My gym is the one in Newtown"),
                    ("2026-12-24", "I moved to Hobart on 20 December"),
                ],
                "goes_to",
                None,
            ),
            (
                &[gym, moved, ("2026-12-22", "My gym is the one in Newtown")],
                "goes_to",
                None,
            ),
            // A first "I live in" is no news, one after another place is.
            (&[gym, ("2026-12-20", "I live in Hobart")], "goes_to", None),
            (
                &[
                    ("2026-04-01", "I live in Sydney"),
                    gym,
                    ("2026-12-20", "I live in Hobart"),
                ],
                "goes_to",
                Some("You live in Hobart, says your note from 20 December."),
            ),
            (
                &[
                    ("2026-03-01", "I live in Hobart"),
                    ("2026-04-01", "I live in Sydney"),
                    gym,
                    ("2026-12-20", "I live in Hobart"),
                ],
                "goes_to",
                None,
            ),
            // The first line about the new home has its date, and the last
            // home counts.
            (
                &[gym, moved, ("2026-12-28", "I live in Hobart")],
                "goes_to",
                hobart,
            ),
            (
                &[
                    gym,
                    ("2026-06-01", "I moved to Perth in June"),
                    ("2026-12-20", "I moved to Hobart in 2026"),
                ],
                "goes_to",
                Some("You moved to Perth in June."),
            ),
            (
                &[gym, ("2026-06-01", "I moved to Perth on 1 June"), moved],
                "goes_to",
                hobart,
            ),
            // A trip has an end.
            (
                &[
                    ("2026-04-01", "I live in Sydney"),
                    gym,
                    ("2026-12-20", "I live in Hobart until 3 January"),
                ],
                "goes_to",
                None,
            ),
            (
                &[("2026-05-04", "I work at Acme"), moved],
                "works_at",
                hobart,
            ),
            (
                &[("2026-05-04", "I go to work by train"), moved],
                "commutes_by",
                hobart,
            ),
            (
                &[("2026-05-04", "I study at Leeds University"), moved],
                "studies_at",
                hobart,
            ),
            (
                &[
                    ("2026-05-04", "I play tennis on Tuesdays"),
                    (
                        "2026-12-20",
                        "I started studying at Leeds University on 1 December",
                    ),
                ],
                "habit_on",
                Some("You started studying at Leeds University on 1 December."),
            ),
            (
                &[
                    ("2025-05-04", "I work as a cook"),
                    ("2026-12-20", "I started at Acme on 3 November 2025"),
                ],
                "job",
                Some("You started at Acme on 3 November 2025."),
            ),
            (
                &[
                    ("2026-05-04", "I go to work by train"),
                    ("2026-12-20", "I got a new job at Acme today"),
                ],
                "commutes_by",
                Some("You got a job at Acme on 20 December."),
            ),
            // Not related.
            (&[("2026-05-04", "I work as a cook"), moved], "job", None),
            (
                &[("2026-05-04", "My birthday is on 3 March"), moved],
                "birthday",
                None,
            ),
            (
                &[gym, ("2026-12-20", "I started at Acme on 1 December")],
                "goes_to",
                None,
            ),
            // It began after the move.
            (
                &[
                    ("2026-12-24", "I joined the Bayside gym on 22 December"),
                    moved,
                ],
                "goes_to",
                None,
            ),
        ];
        let merges = Merges::default();
        let reader = Reader::new(&[], &[], &merges);
        let today: NaiveDate = "2026-12-30".parse().unwrap();
        for (written, relation, expected) in cases {
            let mut stated: Vec<(Fact, NaiveDate, &str)> = Vec::new();
            for (on, line) in written {
                let (lines, on) = (memory::said(line), on.parse().unwrap());
                let facts = reader.read("Week", &lines, 0, on, None);
                assert!(!facts.is_empty(), "{line}");
                stated.extend(facts.into_iter().map(|fact| (fact, on, *line)));
            }
            let facts: Vec<Dated> = stated
                .iter()
                .map(|(fact, said_on, quote)| Dated {
                    relation: fact.relation,
                    key: &fact.key,
                    value: &fact.value,
                    starts_on: fact.starts_on,
                    said_on: *said_on,
                    ends: fact.ends_on.is_some(),
                    quote,
                })
                .collect();
            let at = facts.iter().position(|fact| fact.relation == relation);
            let by = outdated_by(&facts, at.unwrap(), |_| false);
            let says = by.map(|by| facts[by].sentence(None, today));
            assert_eq!(says.as_deref(), expected, "{relation} of {written:?}");
            if let Some(by) = by {
                let fine = |n: usize| facts[n].same(&facts[by]);
                let next = outdated_by(&facts, at.unwrap(), fine);
                assert_ne!(next, Some(by), "{written:?}");
            }
        }
    }
}
