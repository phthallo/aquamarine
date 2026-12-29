//! Which of the facts about one subject hold today, by what their lines say.
//! Lines that say the same are one fact.
use std::cmp::Reverse;
use std::collections::BTreeMap;

use chrono::NaiveDate;

/// The relations of which only one value can hold at a time.
const ONLY_ONE: [&str; 5] = ["lives_in", "birthday", "led_by", "due_on", "status"];

/// The relations that a newer fact can upset, such as the gym of someone who
/// moved. What isn't in here is never marked.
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

/// What one line says.
pub struct Said<'a> {
    pub relation: &'a str,
    pub value: &'a str,
    /// The same for values that say the same.
    pub key: String,
    pub starts_on: Option<NaiveDate>,
    pub ends_on: Option<NaiveDate>,
    pub said_on: NaiveDate,
    /// `starts_on` is only the day of the note that has the line.
    pub noted: bool,
    pub sure: bool,
    pub is_change: bool,
}

impl Said<'_> {
    /// The day from which it holds, as far as the line tells.
    fn began(&self) -> NaiveDate {
        self.starts_on.unwrap_or(self.said_on)
    }

    /// The last day on which it was so.
    fn seen(&self) -> NaiveDate {
        let noted = self.starts_on.filter(|_| self.noted);
        noted.unwrap_or(self.said_on)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum When {
    Now,
    Coming,
    Before,
}

/// One fact, from all lines that say it.
#[derive(Clone, Debug)]
pub struct Held {
    /// The newest of its lines, among those given.
    pub at: usize,
    pub when: When,
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub sure: bool,
    /// It may no longer hold.
    pub doubt: Option<Doubt>,
    lines: Vec<usize>,
}

/// A newer fact that can have upset another one.
#[derive(Clone, Debug)]
pub struct Doubt {
    pub since: NaiveDate,
    /// As words: "lives in Hobart".
    pub because: String,
}

/// The facts that the lines of `said`, the oldest first, say about one subject:
/// those that hold `today`, those to come and those that held before, each the
/// newest first. A line without a date neither ends another fact nor is ended.
pub fn held(said: &[Said], today: NaiveDate) -> Vec<Held> {
    let mut relations: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (at, one) in said.iter().enumerate() {
        relations.entry(one.relation).or_default().push(at);
    }
    let mut found = Vec::new();
    for (relation, rows) in relations {
        let (coming, rows): (Vec<usize>, Vec<usize>) = rows
            .into_iter()
            .partition(|at| said[*at].starts_on.is_some_and(|start| start > today));
        found.extend(
            by_value(said, coming)
                .into_iter()
                .map(|rows| one(said, &rows, When::Coming)),
        );
        if ONLY_ONE.contains(&relation) {
            // What may be about someone else ends nothing that is sure.
            let (sure, unsure): (Vec<usize>, Vec<usize>) =
                rows.into_iter().partition(|at| said[*at].sure);
            let sure = only_one(said, sure, today);
            let mut other = beside(said, by_value(said, unsure), today);
            other.retain(|one| !sure.iter().any(|is| said[is.at].key == said[one.at].key));
            found.extend(sure.into_iter().chain(other));
            continue;
        }
        for mut rows in by_value(said, rows) {
            if rows.iter().any(|at| said[*at].sure) {
                rows.retain(|at| said[*at].sure);
            }
            let ended = ended(said, &rows, today);
            // Someone who is back isn't told as having been away.
            if ended.is_none() || relation != "away" {
                let when = ended.map_or(When::Now, |_| When::Before);
                let mut fact = one(said, &rows, when);
                // One that is over and began again has no end by now.
                fact.to = ended.or(fact.to.filter(|to| *to >= today));
                found.push(fact);
            }
        }
    }
    doubt(said, &mut found);
    found.sort_by_key(|fact| {
        let one = &said[fact.at];
        let last = match fact.when {
            When::Before => fact.to.unwrap_or(one.said_on),
            _ => one.said_on,
        };
        (fact.when, Reverse(last), Reverse(fact.at))
    });
    found
}

/// Marks what was last said before something it depends on changed.
fn doubt(said: &[Said], facts: &mut [Held]) {
    let changes: Vec<(&str, Doubt)> = facts
        .iter()
        .filter_map(|fact| Some((said[fact.at].relation, change(said, fact)?)))
        .collect();
    for fact in facts {
        if fact.when != When::Now || !fact.sure {
            continue;
        }
        let relation = said[fact.at].relation;
        let seen = fact.lines.iter().map(|at| said[*at].seen()).max();
        let upsets = |of: &str| {
            let mut upset = RELATED.iter().filter(|(by, _)| *by == of);
            upset.any(|(_, upset)| upset.contains(&relation))
        };
        let newer = changes
            .iter()
            .filter(|(of, change)| upsets(of) && seen.is_some_and(|seen| seen < change.since));
        fact.doubt = newer
            .max_by_key(|(_, change)| change.since)
            .map(|(_, change)| change.clone());
    }
}

/// When `fact` became so, if it is a change: its words say that, or an earlier
/// line has another value. Something with an end, such as a trip, is none.
fn change(said: &[Said], fact: &Held) -> Option<Doubt> {
    if fact.when != When::Now || !fact.sure || fact.to.is_some() {
        return None;
    }
    let one = &said[fact.at];
    let own = || {
        let own = fact.lines.iter().map(|at| &said[*at]);
        own.filter(|own| own.sure)
    };
    let last = own().map(Said::began).max()?;
    // A stay with an end was no home that they moved from.
    let lasted = |other: &&Said| other.ends_on.is_none() || other.is_change;
    let others = said
        .iter()
        .filter(|other| other.relation == one.relation && other.key != one.key && other.sure)
        .filter(lasted);
    let before = others.map(Said::began).filter(|began| *began < last).max();
    let since = own()
        .filter(|own| match before {
            Some(before) => own.began() > before,
            None => own.is_change,
        })
        .map(Said::began)
        .min()?;
    Some(Doubt {
        since,
        because: format!("{} {}", one.relation.replace('_', " "), one.value),
    })
}

/// `rows` by the value they have, in the order they come in.
fn by_value(said: &[Said], rows: Vec<usize>) -> Vec<Vec<usize>> {
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for at in rows {
        let same = |other: &usize| {
            let (a, b) = (&said[at], &said[*other]);
            // Each time away is one of its own.
            let period = |one: &Said| (one.relation == "away").then_some(one.ends_on);
            a.key == b.key && period(a) == period(b)
        };
        match groups.iter_mut().find(|group| same(&group[0])) {
            Some(group) => group.push(at),
            None => groups.push(vec![at]),
        }
    }
    groups
}

/// The day before today on which what `rows` say ended, unless one of them
/// says it again later.
fn ended(said: &[Said], rows: &[usize], today: NaiveDate) -> Option<NaiveDate> {
    let end = rows.iter().filter_map(|at| said[*at].ends_on).max()?;
    let again = |at: &usize| {
        let one = &said[*at];
        one.ends_on.is_none() && one.starts_on.unwrap_or(one.said_on) > end
    };
    (end < today && !rows.iter().any(again)).then_some(end)
}

fn one(said: &[Said], rows: &[usize], when: When) -> Held {
    let of = || rows.iter().map(|at| &said[*at]);
    let own = of().filter(|one| !one.noted);
    Held {
        at: rows[rows.len() - 1],
        when,
        from: own.filter_map(|one| one.starts_on).min(),
        to: of().filter_map(|one| one.ends_on).max(),
        sure: of().any(|one| one.sure),
        doubt: None,
        lines: rows.to_vec(),
    }
}

/// The facts of a relation of which one holds at a time: of the values with a
/// date, the last to start, until its own end. A stay with an end, such as
/// "until Friday", is beside them and ends none.
fn only_one(said: &[Said], rows: Vec<usize>, today: NaiveDate) -> Vec<Held> {
    let (mut dated, undated): (Vec<usize>, Vec<usize>) = rows
        .into_iter()
        .partition(|at| said[*at].starts_on.is_some());
    dated.sort_by_key(|at| (said[*at].starts_on, *at));
    // The values in turn, each with the lines that say it.
    let mut turns: Vec<Vec<usize>> = Vec::new();
    let mut stays: Vec<usize> = Vec::new();
    for at in dated {
        match turns.last_mut() {
            Some(turn) if said[turn[0]].key == said[at].key => turn.push(at),
            _ if said[at].ends_on.is_some() => stays.push(at),
            _ => turns.push(vec![at]),
        }
    }
    let starts: Vec<Option<NaiveDate>> = turns.iter().map(|turn| said[turn[0]].starts_on).collect();
    let mut found = Vec::new();
    let mut groups = by_value(said, undated);
    for (nth, mut turn) in turns.into_iter().enumerate() {
        let next = starts.get(nth + 1).copied().flatten();
        let end = ended(said, &turn, today);
        if next.is_none() && end.is_none() {
            let same = |group: &Vec<usize>| said[group[0]].key == said[turn[0]].key;
            if let Some(same) = groups.iter().position(same) {
                turn.extend(groups.remove(same));
                turn.sort_unstable();
            }
            let mut fact = one(said, &turn, When::Now);
            fact.to = fact.to.filter(|to| *to >= today);
            found.push(fact);
            continue;
        }
        turn.sort_unstable();
        let mut fact = one(said, &turn, When::Before);
        fact.to = fact.to.into_iter().chain(next).min();
        found.push(fact);
    }
    groups.extend(by_value(said, stays));
    found.extend(beside(said, groups, today));
    found
}

/// The facts of `groups` that end no other and are ended by none.
fn beside(said: &[Said], groups: Vec<Vec<usize>>, today: NaiveDate) -> Vec<Held> {
    let fact = |group: Vec<usize>| {
        let end = ended(said, &group, today);
        let mut fact = one(said, &group, end.map_or(When::Now, |_| When::Before));
        fact.to = end.or(fact.to.filter(|to| *to >= today));
        fact
    };
    groups.into_iter().map(fact).collect()
}
