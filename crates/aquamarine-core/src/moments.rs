//! The moments at which the app asks by itself: a date that comes up, someone
//! or something gone quiet, a new month or year. Fixed rules, so no model is
//! needed. The server runs them (`routes/asks/look.rs`), and where it can't
//! read everything the app does, as WebAssembly
//! (`clients/app/src/device_moments.ts`).
//!
//! [`find`] answers every moment of the day, also those that were asked about
//! before: who calls it holds their keys against what was. A key has the ids of
//! records, a year or a day, and never a name.
use std::collections::{HashMap, HashSet};

use chrono::{Datelike, Days, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How many days ahead a date is asked about, and how long after its start a
/// term still is.
const LEAD: i64 = 7;
const EXAM_LEAD: i64 = 10;
/// The days without contact with someone close, when they have no interval, and
/// without work on a goal or a project.
const CLOSE_DAYS: i64 = 60;
const GOAL_DAYS: i64 = 21;
const PROJECT_DAYS: i64 = 28;
/// How long a card without a date waits.
const WAITS: u64 = 6;
const YEAR_UNTIL: u32 = 14;
const MONTH_UNTIL: u32 = 3;
/// A month with this many dated tasks is planned.
const PLANNED: usize = 3;
const ANSWERS: usize = 3;
const NAME_CHARS: usize = 60;

/// An extension's record.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Rec {
    pub id: String,
    pub data: Value,
    /// The day it was made.
    pub made: Option<NaiveDate>,
}

impl Rec {
    fn text(&self, key: &str) -> &str {
        self.data[key].as_str().unwrap_or_default().trim()
    }

    fn day(&self, key: &str) -> Option<NaiveDate> {
        self.text(key).parse().ok()
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub project_id: Option<String>,
    pub tags: Vec<String>,
    pub refs: Vec<String>,
    /// The day it is due or planned for.
    pub on: Option<NaiveDate>,
    pub open: bool,
    /// The day it was last changed, done or worked on.
    pub touched: Option<NaiveDate>,
}

/// One occurrence of an event, on the days it has in the member's zone.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Event {
    pub id: String,
    pub title: String,
    pub first: Option<NaiveDate>,
    /// Its last day.
    pub last: Option<NaiveDate>,
    /// Its start and end on the clock, in minutes; none for all day.
    pub from: Option<u32>,
    pub to: Option<u32>,
    pub location: bool,
    /// `weekly`, `yearly` or another word when it repeats.
    pub repeats: Option<String>,
    /// The first day of a repeating event.
    pub since: Option<NaiveDate>,
    pub refs: Vec<String>,
    pub extension: Option<String>,
    /// The name of the feed it is from.
    pub feed: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub made: Option<NaiveDate>,
}

/// What is known. A list is empty where the extension is not there or its
/// records can't be read.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Facts {
    pub today: NaiveDate,
    /// "January 8" and not "8 January".
    pub month_first: bool,
    pub twelve_hour: bool,
    pub goals_on: bool,
    pub study_on: bool,
    /// Whether the member has used the app enough to be asked about a period.
    pub settled: bool,
    pub people: Vec<Rec>,
    pub interactions: Vec<Rec>,
    pub goals: Vec<Rec>,
    /// The goals that the Goal keeper asks about itself.
    pub kept_goals: Vec<String>,
    pub courses: Vec<Rec>,
    pub assessments: Vec<Rec>,
    pub terms: Vec<Rec>,
    pub subscriptions: Vec<Rec>,
    pub projects: Vec<Project>,
    pub tasks: Vec<Task>,
    pub events: Vec<Event>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Dates,
    People,
    Periods,
}

/// Something that an answer makes. In a reply's, `title` is empty: it is what
/// the member typed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Make {
    Task {
        title: String,
        due_on: Option<NaiveDate>,
        /// `HH:MM` on that day; none for only the day.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        time: Option<String>,
        project_id: Option<String>,
        tag: Option<String>,
        refs: Vec<String>,
    },
    Event {
        title: String,
        day: NaiveDate,
        /// `HH:MM`; none for all day.
        time: Option<String>,
        minutes: u32,
        refs: Vec<String>,
    },
    Goal {
        title: String,
    },
    Note {
        title: String,
    },
    Course {
        title: String,
        term: String,
    },
    Term {
        title: String,
        starts: NaiveDate,
        ends: NaiveDate,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Answer {
    pub label: String,
    /// Where the app has it from, under a tick.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Whether its tick is on.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub on: bool,
    pub make: Vec<Make>,
    /// What the app says once it is made. Empty under a tick.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub done: String,
}

/// What a card shows and does.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Card {
    pub title: String,
    /// The project, person or extension it belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    pub why: String,
    /// The reason in the list of cards.
    pub row: String,
    /// The day it is about, by which the cards are ordered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on: Option<NaiveDate>,
    /// The icon: `people`, `study`, `goal` or `date`.
    pub mark: String,
    pub answers: Vec<Answer>,
    /// Whether the answers are ticks, taken together.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ticks: bool,
    pub reply: Make,
    /// Whether a model worded it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ai: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Moment {
    pub key: String,
    pub kind: Kind,
    /// The last day it is asked on.
    pub until: NaiveDate,
    /// Not asked once the moment with this key was answered or dismissed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    /// What this person is called. A note that names them and is [`touchy`]
    /// means that they are not asked about.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub names: Vec<String>,
    /// What a notification says, for a birthday on its day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tell: Option<String>,
    pub card: Card,
}

/// The moments of the day, the nearest date first, and those without one last.
pub fn find(facts: &Facts) -> Vec<Moment> {
    let day = Day::new(facts);
    let mut found: Vec<(i64, bool, Moment)> = Vec::new();
    day.birthdays(&mut found);
    day.terms(&mut found);
    day.exams(&mut found);
    day.trips(&mut found);
    day.renewals(&mut found);
    day.holidays(&mut found);
    day.quiet_people(&mut found);
    day.quiet_work(&mut found);
    day.periods(&mut found);
    found.sort_by(|a, b| (a.0, !a.1, &a.2.key).cmp(&(b.0, !b.1, &b.2.key)));
    found.into_iter().map(|(_, _, moment)| moment).collect()
}

/// Where a moment without a date stands among the others: after them.
const UNDATED: i64 = 1_000;

struct Day<'a> {
    facts: &'a Facts,
    today: NaiveDate,
    /// The last contact with each person, and its record.
    talked: HashMap<&'a str, (NaiveDate, &'a str)>,
    /// How many people have a first name.
    called: HashMap<String, usize>,
    /// The titles of tasks and events that touch death or conflict.
    sad: Vec<&'a str>,
}

type Found = Vec<(i64, bool, Moment)>;

impl<'a> Day<'a> {
    fn new(facts: &'a Facts) -> Self {
        let mut talked: HashMap<&str, (NaiveDate, &str)> = HashMap::new();
        for i in &facts.interactions {
            let Some(date) = i.day("date").filter(|d| *d <= facts.today) else {
                continue;
            };
            for id in i.data["person_ids"].as_array().into_iter().flatten() {
                let Some(id) = id.as_str() else { continue };
                let last = talked.entry(id).or_insert((date, &i.id));
                *last = (*last).max((date, &i.id));
            }
        }
        let mut called = HashMap::new();
        for p in &facts.people {
            *called.entry(first_word(p.text("name"))).or_insert(0) += 1;
        }
        let tasks = facts.tasks.iter().map(|t| t.title.as_str());
        let events = facts.events.iter().map(|e| e.title.as_str());
        Self {
            facts,
            today: facts.today,
            talked,
            called,
            sad: tasks.chain(events).filter(|t| touchy(t)).collect(),
        }
    }

    fn away(&self, date: NaiveDate) -> i64 {
        (date - self.today).num_days()
    }

    /// "8 January", with the year when it is far from today.
    fn date(&self, date: NaiveDate) -> String {
        let text = if self.facts.month_first {
            date.format("%B %-d")
        } else {
            date.format("%-d %B")
        };
        match self.away(date).abs() > 330 {
            true => format!("{text} {}", date.year()),
            false => text.to_string(),
        }
    }

    /// "Friday 8 January".
    fn full(&self, date: NaiveDate) -> String {
        format!("{} {}", date.format("%A"), self.date(date))
    }

    fn row(&self, date: NaiveDate) -> String {
        match self.away(date) {
            0 => "Today".into(),
            1 => "Tomorrow".into(),
            _ => self.full(date),
        }
    }

    /// "today" or "on Friday".
    fn on(&self, date: NaiveDate) -> String {
        match self.away(date) {
            0 => "today".into(),
            _ => format!("on {}", date.format("%A")),
        }
    }

    fn clock(&self, minutes: u32) -> String {
        let (h, m) = (minutes / 60, minutes % 60);
        if !self.facts.twelve_hour {
            return format!("{h:02}:{m:02}");
        }
        let half = if h < 12 { "am" } else { "pm" };
        format!("{}:{m:02} {half}", (h + 11) % 12 + 1)
    }

    fn task(&self, label: String, title: String, due: NaiveDate, r: Option<String>) -> Answer {
        let done = format!("Added the task “{title}” for {}", self.full(due));
        Answer {
            label,
            detail: None,
            on: false,
            make: vec![Make::Task {
                title,
                due_on: Some(due),
                time: None,
                project_id: None,
                tag: None,
                refs: r.into_iter().collect(),
            }],
            done,
        }
    }

    /// A task that can be done before `day` too.
    fn due(&self, mut answer: Answer, day: NaiveDate) -> Answer {
        if let [Make::Task { title, .. }] = answer.make.as_slice() {
            answer.done = format!("Added the task “{title}”, due {}", self.full(day));
        }
        answer
    }

    /// An event of `minutes` on `day`, at the first of `times` that is free.
    fn event(
        &self,
        verb: &str,
        title: &str,
        day: NaiveDate,
        (times, minutes): (&[u32], u32),
        r: Option<String>,
    ) -> Option<Answer> {
        let busy = |at: u32| {
            self.facts.events.iter().any(|e| {
                e.first == Some(day)
                    && e.from
                        .zip(e.to)
                        .is_some_and(|(from, to)| from < at + minutes && to > at)
            })
        };
        let at = *times.iter().find(|at| !busy(**at))?;
        let clock = self.clock(at);
        Some(Answer {
            label: format!("{verb} {} at {clock}", self.on(day)),
            detail: None,
            on: false,
            make: vec![Make::Event {
                title: title.into(),
                day,
                time: Some(format!("{:02}:{:02}", at / 60, at % 60)),
                minutes,
                refs: r.into_iter().collect(),
            }],
            done: format!("Added the event “{title}” on {} at {clock}", self.full(day)),
        })
    }

    /// The Saturday or Sunday on `from`, or else the next Saturday.
    fn weekend(from: NaiveDate) -> NaiveDate {
        if from.weekday() == Weekday::Sun {
            return from;
        }
        let ahead = 5 - i64::from(from.weekday().num_days_from_monday());
        later(from, ahead)
    }

    /// What the app calls `person`: their nickname or first name, unless
    /// somebody else has it too.
    fn name(&self, person: &Rec) -> String {
        let nickname = person.text("nickname");
        if !nickname.is_empty() {
            return cut(nickname);
        }
        let name = person.text("name");
        let first = name.split_whitespace().next().unwrap_or(name);
        match self.called.get(&first_word(name)) {
            Some(1) => cut(first),
            _ => cut(name),
        }
    }

    /// Whether something in the next days is with or about `person`: also a
    /// task that was done lately. Their birthday in the calendar is no plan.
    fn planned(&self, person: &Rec, until: NaiveDate) -> bool {
        let link = format!("people/{}", person.id);
        let about = |refs: &[String], title: &str| {
            refs.iter().any(|r| *r == link || *r == person.id) || names_in(title, person)
        };
        let events = self.facts.events.iter().any(|e| {
            let birthday = e.repeats.as_deref() == Some("yearly") || e.feed.is_some();
            !birthday
                && e.first.is_some_and(|day| day >= self.today && day <= until)
                && about(&e.refs, &e.title)
        });
        events
            || self.facts.tasks.iter().any(|t| {
                let due = t.on.is_none_or(|day| day <= until);
                let lately = t.touched.is_some_and(|day| self.away(day) >= -14);
                about(&t.refs, &t.title) && if t.open { due } else { lately }
            })
    }

    /// Those who may be asked about: nobody archived, and nobody whose own
    /// record, or a task or event with their name, touches death or conflict.
    fn askable(&self) -> impl Iterator<Item = &'a Rec> {
        self.facts.people.iter().filter(|p| {
            !p.text("name").is_empty()
                && p.data["archived"] != Value::Bool(true)
                && !touchy_value(&p.data)
                && !self.sad.iter().any(|t| names_any(t, &names_of(p)))
                && !self
                    .facts
                    .interactions
                    .iter()
                    .any(|i| mentions_id(&i.data["person_ids"], &p.id) && touchy_value(&i.data))
        })
    }

    fn close(person: &Rec) -> bool {
        !person.data["close"].is_null()
    }

    fn last_talked(&self, person: &Rec) -> Option<String> {
        let (day, _) = self.talked.get(person.id.as_str())?;
        Some(format!("You last talked on {}.", self.date(*day)))
    }

    fn birthdays(&self, found: &mut Found) {
        for p in self.askable() {
            let Some(day) = next(p.text("birthday"), self.today) else {
                continue;
            };
            let away = self.away(day);
            if away > LEAD || self.planned(p, later(day, LEAD)) {
                continue;
            }
            let name = self.name(p);
            let link = || Some(format!("people/{}", p.id));
            let meet = format!("Meet {name}");
            let meet = self.event("Meet", &meet, Self::weekend(day), (&[660, 900], 90), link());
            let call = self.task(
                format!("Call {}", self.on(day)),
                format!("Call {name}"),
                day,
                link(),
            );
            let gift = later(day, -2);
            let gift = (gift >= self.today).then(|| {
                let label = match self.away(gift) {
                    0 => "Buy a gift today".into(),
                    _ => format!("Buy a gift by {}", gift.format("%A")),
                };
                let title = format!("Buy a gift for {name}");
                self.due(self.task(label, title, gift, link()), gift)
            });
            let mut why = match away {
                0 => format!("{name}’s birthday is today."),
                _ => format!("{name}’s birthday is on {}.", self.full(day)),
            };
            if let Some(last) = self.last_talked(p) {
                why = format!("{why} {last}");
            }
            let week = format!("birthday:{}:{}", p.id, day.year());
            let today = away == 0;
            found.push((
                away,
                Self::close(p),
                Moment {
                    key: match today {
                        true => format!("birthday_day:{}:{}", p.id, day.year()),
                        false => week.clone(),
                    },
                    kind: Kind::Dates,
                    until: if today { day } else { later(day, -1) },
                    after: today.then_some(week),
                    names: names_of(p),
                    tell: today.then(|| format!("{name}’s birthday is today")),
                    card: Card {
                        title: match today {
                            true => format!("Do something for {name}’s birthday today?"),
                            false => format!("Plan something for {name}’s birthday?"),
                        },
                        place: Some(p.text("name").into()),
                        why,
                        row: self.row(day),
                        on: Some(day),
                        mark: "people".into(),
                        answers: if today {
                            std::iter::once(call).chain(meet).collect()
                        } else {
                            meet.into_iter().chain([call]).chain(gift).collect()
                        },
                        ticks: false,
                        reply: reply(day, link()),
                        ai: false,
                    },
                },
            ));
        }
    }

    /// The terms with a start: those of Study, and those that the calendar
    /// names while Study has none for that time.
    fn terms(&self, found: &mut Found) {
        if !self.facts.study_on {
            return;
        }
        let mut terms: Vec<(String, String, NaiveDate, Option<NaiveDate>, bool)> = Vec::new();
        for t in &self.facts.terms {
            let Some(starts) = t.day("starts") else {
                continue;
            };
            let name = t.text("name").to_string();
            terms.push((format!("term:{}", t.id), name, starts, t.day("ends"), false));
        }
        for e in &self.facts.events {
            let (Some(name), Some(first)) = (term_name(&e.title), e.first) else {
                continue;
            };
            let near = |t: &(String, String, NaiveDate, Option<NaiveDate>, bool)| {
                (t.2 - first).num_days().abs() <= 14 || same(&t.1, &name)
            };
            if e.extension.is_some() || e.repeats.is_some() || terms.iter().any(near) {
                continue;
            }
            let ends = e.last.filter(|last| (*last - first).num_days() > 14);
            terms.push((format!("term:{}", e.id), name, first, ends, true));
        }
        for (key, name, starts, ends, new) in terms {
            let away = self.away(starts);
            let has = |c: &Rec| same(c.text("term"), &name);
            if away.abs() > LEAD || name.is_empty() || self.facts.courses.iter().any(has) {
                continue;
            }
            let said = spoken(&name);
            let starting = if away < 0 { "started" } else { "starts" };
            let when = match away {
                0 => "today".into(),
                _ => format!("on {}", self.full(starts)),
            };
            let dates = ends.filter(|_| new).map(|ends| Make::Term {
                title: name.clone(),
                starts,
                ends,
            });
            let answers = self
                .classes(starts)
                .into_iter()
                .map(|(title, days)| Answer {
                    detail: Some(format!("In your calendar on {days}")),
                    on: true,
                    make: std::iter::once(Make::Course {
                        title: title.clone(),
                        term: name.clone(),
                    })
                    .chain(dates.clone())
                    .collect(),
                    label: title,
                    done: String::new(),
                })
                .collect();
            found.push((
                away.abs(),
                true,
                Moment {
                    key,
                    kind: Kind::Dates,
                    until: later(starts, LEAD),
                    after: None,
                    names: Vec::new(),
                    tell: None,
                    card: Card {
                        title: format!("Which courses are you taking in {said}?"),
                        place: Some("Study".into()),
                        why: format!("{} {starting} {when}.", capital(&said)),
                        row: match away {
                            0 => "Starts today".into(),
                            1 => "Starts tomorrow".into(),
                            _ => format!("{} on {}", capital(starting), starts.format("%A")),
                        },
                        on: Some(starts),
                        mark: "study".into(),
                        answers,
                        ticks: true,
                        reply: Make::Course {
                            title: String::new(),
                            term: name,
                        },
                        ai: false,
                    },
                },
            ));
        }
    }

    /// The weekly events that begin with the term, which a habit that goes on
    /// all year doesn't, with the days they are on.
    fn classes(&self, starts: NaiveDate) -> Vec<(String, String)> {
        let mut classes: Vec<(String, Vec<Weekday>)> = Vec::new();
        for e in &self.facts.events {
            let begins = |day: NaiveDate| (-7..=14).contains(&(day - starts).num_days());
            let (Some(first), Some(since)) = (e.first, e.since) else {
                continue;
            };
            let known = |c: &Rec| same(c.text("name"), &e.title) || same(c.text("code"), &e.title);
            if e.repeats.as_deref() != Some("weekly")
                || e.from.is_none()
                || e.extension.is_some()
                || e.title.trim().is_empty()
                || !begins(since)
                || self.facts.courses.iter().any(known)
            {
                continue;
            }
            let title = cut(e.title.trim());
            let day = first.weekday();
            match classes.iter_mut().find(|(t, _)| same(t, &title)) {
                Some((_, days)) if days.contains(&day) => {}
                Some((_, days)) => days.push(day),
                None => classes.push((title, vec![day])),
            }
        }
        classes.truncate(ANSWERS);
        classes
            .into_iter()
            .map(|(title, mut days)| {
                days.sort_by_key(Weekday::num_days_from_monday);
                let days: Vec<String> = days.iter().map(|d| plural(*d)).collect();
                (title, and(&days))
            })
            .collect()
    }

    fn exams(&self, found: &mut Found) {
        for a in &self.facts.assessments {
            let course = self
                .facts
                .courses
                .iter()
                .find(|c| c.id == a.text("course_id"));
            let (Some(day), Some(course)) = (a.day("due"), course) else {
                continue;
            };
            let done = !a.data["score"].is_null() || a.data["done"] == Value::Bool(true);
            let sessions = a.data["session_ids"].as_array();
            let link = format!("study/{}", a.id);
            let own = a.text("task_id");
            let linked = |t: &Task| t.id != own && t.refs.contains(&link);
            if a.text("kind") != "exam"
                || done
                || sessions.is_some_and(|s| !s.is_empty())
                || self.facts.tasks.iter().any(linked)
            {
                continue;
            }
            let place = course.text("name").to_string();
            self.exam(found, &a.id, a.text("title"), day, Some(place), Some(link));
        }
        for e in &self.facts.events {
            let Some(day) = e.first else { continue };
            if e.extension.is_none()
                && e.repeats.is_none()
                && has_word(&e.title, &["exam", "exams", "midterm", "midterms"])
            {
                self.exam(found, &e.id, &e.title, day, None, None);
            }
        }
    }

    fn exam(
        &self,
        found: &mut Found,
        id: &str,
        title: &str,
        day: NaiveDate,
        place: Option<String>,
        link: Option<String>,
    ) {
        let away = self.away(day);
        let title = cut(title.trim());
        if !(1..=EXAM_LEAD).contains(&away) || title.is_empty() || self.about(&title) {
            return;
        }
        // The days before it, spread evenly.
        let count = away.min(ANSWERS as i64);
        let mut days: Vec<NaiveDate> = (1..=count)
            .map(|n| later(self.today, (n * (away - 1) + count - 1) / count))
            .collect();
        days.dedup();
        let answers = days
            .into_iter()
            .map(|d| {
                // A weekday alone would be read as the next one.
                let label = match self.away(d) > 6 {
                    true => format!("Study on {}", self.full(d)),
                    false => format!("Study {}", self.on(d)),
                };
                self.task(label, format!("Study for {title}"), d, link.clone())
            })
            .collect();
        found.push((
            away,
            true,
            Moment {
                key: format!("exam:{id}"),
                kind: Kind::Dates,
                until: later(day, -1),
                after: None,
                names: Vec::new(),
                tell: None,
                card: Card {
                    title: format!("When will you study for “{title}”?"),
                    place,
                    why: format!("It is on {}.", self.full(day)),
                    row: self.row(day),
                    on: Some(day),
                    mark: "study".into(),
                    answers,
                    ticks: false,
                    reply: reply(later(day, -1), link),
                    ai: false,
                },
            },
        ));
    }

    /// Whether a task has `title` in its own.
    fn about(&self, title: &str) -> bool {
        let title = title.to_lowercase();
        let named = |t: &Task| t.title.to_lowercase().contains(&title);
        self.facts.tasks.iter().any(named)
    }

    fn trips(&self, found: &mut Found) {
        let mut days: HashSet<NaiveDate> = HashSet::new();
        let mut events: Vec<&Event> = self.facts.events.iter().collect();
        events.sort_by_key(|e| e.first);
        for e in events {
            let (Some(day), Some(last)) = (e.first, e.last) else {
                continue;
            };
            let away = self.away(day);
            let title = cut(e.title.trim());
            let named = has_word(&title, &["trip", "flight", "vacation", "travel"]);
            let place = e.from.is_none() && last > day && e.location;
            let pack = |t: &Task| t.open && has_word(&t.title, &["pack", "packing"]);
            if !(1..=LEAD).contains(&away)
                || !(named || place)
                || e.extension.is_some()
                || e.repeats.is_some()
                || e.feed.as_deref().is_some_and(holidays)
                || self.about(&title)
                || self.facts.tasks.iter().any(pack)
                // A flight on the first days of a trip is the same one.
                || days.iter().any(|d| (day - *d).num_days().abs() <= 3)
            {
                continue;
            }
            days.insert(day);
            let before = later(day, -1);
            let list = format!("List for {title}");
            let answers = vec![
                self.task(
                    format!("Pack {}", self.on(before)),
                    format!("Pack for {title}"),
                    before,
                    None,
                ),
                Answer {
                    label: "Make a list".into(),
                    detail: None,
                    on: false,
                    done: format!("Added the note “{list}”"),
                    make: vec![Make::Note { title: list }],
                },
            ];
            found.push((
                away,
                false,
                Moment {
                    key: format!("trip:{}", e.id),
                    kind: Kind::Dates,
                    until: before,
                    after: None,
                    names: Vec::new(),
                    tell: None,
                    card: Card {
                        title: format!("What do you need for “{title}”?"),
                        place: None,
                        why: format!("It starts on {}.", self.full(day)),
                        row: self.row(day),
                        on: Some(day),
                        mark: "date".into(),
                        answers,
                        ticks: false,
                        reply: reply(before, None),
                        ai: false,
                    },
                },
            ));
        }
    }

    /// Subscriptions that renew twice a year or less, without the reminder that
    /// Subscriptions makes, and what the calendar says is to renew.
    fn renewals(&self, found: &mut Found) {
        for s in &self.facts.subscriptions {
            let rare = match &s.data["cycle"] {
                Value::String(cycle) => cycle == "yearly",
                cycle => match (cycle["every"].as_u64(), cycle["unit"].as_str()) {
                    (Some(_), Some("year")) => true,
                    (Some(every), Some("month")) => every >= 6,
                    (Some(every), Some("week")) => every >= 26,
                    _ => false,
                },
            };
            let reminds =
                !s.text("reminder_task_id").is_empty() || s.data["remind_days"].as_i64() == Some(0);
            let Some(day) = s.day("next_renewal") else {
                continue;
            };
            if !rare || reminds || s.data["active"] == Value::Bool(false) {
                continue;
            }
            let name = cut(s.text("name"));
            let price = match s.data["amount"].as_f64().filter(|a| *a > 0.0) {
                Some(amount) => format!(" for {amount} {}", s.text("currency")),
                None => String::new(),
            };
            let why = format!("It renews on {}{price}.", self.full(day));
            let key = format!("renewal:{}:{}", s.id, day.year());
            let link = format!("subscriptions/{}", s.id);
            self.renewal(
                found,
                key,
                (&name, "Cancel"),
                day,
                why,
                Some("Subscriptions"),
                Some(link),
            );
        }
        for e in &self.facts.events {
            let Some(day) = e.first else { continue };
            let words = ["renew", "renews", "renewal", "expires", "expiry"];
            if e.extension.is_none()
                && e.repeats.as_deref() != Some("weekly")
                && has_word(&e.title, &words)
            {
                let title = cut(e.title.trim());
                let why = format!("It is on {}.", self.full(day));
                let key = format!("renewal:{}:{}", e.id, day.year());
                self.renewal(found, key, (&title, "Do"), day, why, None, None);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn renewal(
        &self,
        found: &mut Found,
        key: String,
        (name, verb): (&str, &str),
        day: NaiveDate,
        why: String,
        place: Option<&str>,
        link: Option<String>,
    ) {
        let away = self.away(day);
        if !(1..=LEAD).contains(&away) || name.is_empty() || self.about(name) {
            return;
        }
        let by = later(day, -2).max(self.today);
        let label = match self.away(by) {
            0 => format!("{verb} it today"),
            _ => format!("{verb} it by {}", by.format("%A")),
        };
        let title = match verb {
            "Cancel" => format!("Cancel {name}"),
            _ => name.to_string(),
        };
        found.push((
            away,
            false,
            Moment {
                key,
                kind: Kind::Dates,
                until: later(day, -1),
                after: None,
                names: Vec::new(),
                tell: None,
                card: Card {
                    title: match verb {
                        "Cancel" => format!("Keep “{name}”?"),
                        _ => format!("When will you do “{name}”?"),
                    },
                    place: place.map(str::to_string),
                    why,
                    row: self.row(day),
                    on: Some(day),
                    mark: "date".into(),
                    answers: vec![self.due(self.task(label, title, by, link.clone()), by)],
                    ticks: false,
                    reply: reply(later(day, -1), link),
                    ai: false,
                },
            },
        ));
    }

    /// Only days that the member's own calendar, or a feed they added, calls a
    /// holiday.
    fn holidays(&self, found: &mut Found) {
        let holiday = |e: &Event| {
            e.from.is_none()
                && e.extension.is_none()
                && match &e.feed {
                    Some(feed) => holidays(feed),
                    None => has_word(&e.title, &["holiday"]),
                }
        };
        let mut days = HashSet::new();
        for e in self.facts.events.iter().filter(|e| holiday(e)) {
            let Some(day) = e.first else { continue };
            let away = self.away(day);
            let title = cut(e.title.trim());
            let plan = |o: &Event| {
                let there = o.first.zip(o.last);
                there.is_some_and(|(first, last)| first <= day && day <= last)
                    && !holiday(o)
                    && o.repeats.is_none()
                    && o.feed.is_none()
            };
            if !(1..=LEAD).contains(&away)
                || title.is_empty()
                || touchy(&title)
                || self.facts.events.iter().any(plan)
                || self.about(&title)
                || !days.insert(day)
            {
                continue;
            }
            found.push((
                away,
                false,
                Moment {
                    key: format!("holiday:{day}"),
                    kind: Kind::Dates,
                    until: later(day, -1),
                    after: None,
                    names: Vec::new(),
                    tell: None,
                    card: Card {
                        title: format!("Plan something for “{title}”?"),
                        place: None,
                        why: format!("It is on {}.", self.full(day)),
                        row: self.row(day),
                        on: Some(day),
                        mark: "date".into(),
                        answers: vec![Answer {
                            label: "Keep the day free".into(),
                            detail: None,
                            on: false,
                            make: vec![Make::Event {
                                title: "Day off".into(),
                                day,
                                time: None,
                                minutes: 0,
                                refs: Vec::new(),
                            }],
                            done: format!("Added the event “Day off” on {}", self.full(day)),
                        }],
                        ticks: false,
                        reply: reply(day, None),
                        ai: false,
                    },
                },
            ));
        }
    }

    fn quiet_people(&self, found: &mut Found) {
        for p in self.askable() {
            let every = p.data["stay_in_touch_days"].as_i64().filter(|d| *d > 0);
            // Without a talk that was logged, there is no telling how long.
            let Some((last, of)) = self.talked.get(p.id.as_str()) else {
                continue;
            };
            let birthday = next(p.text("birthday"), self.today);
            if !(Self::close(p) || every.is_some())
                || -self.away(*last) < every.unwrap_or(CLOSE_DAYS)
                || birthday.is_some_and(|day| self.away(day) <= 2 * LEAD)
                || self.planned(p, later(self.today, 30))
            {
                continue;
            }
            let name = self.name(p);
            let link = || Some(format!("people/{}", p.id));
            let day = Self::weekend(later(self.today, 1));
            let meet = format!("Meet {name}");
            let answers = [
                Some(self.task(
                    "Call today".into(),
                    format!("Call {name}"),
                    self.today,
                    link(),
                )),
                self.event("Meet", &meet, day, (&[660, 900], 90), link()),
            ];
            found.push((
                UNDATED,
                Self::close(p),
                Moment {
                    key: format!("quiet:{}:{of}", p.id),
                    kind: Kind::People,
                    until: self.waits(),
                    after: None,
                    names: names_of(p),
                    tell: None,
                    card: Card {
                        title: format!("Get in touch with {name}?"),
                        place: Some(p.text("name").into()),
                        why: format!("You last talked on {}.", self.date(*last)),
                        row: format!("Last talked on {}", self.date(*last)),
                        on: None,
                        mark: "people".into(),
                        answers: answers.into_iter().flatten().collect(),
                        ticks: false,
                        reply: reply(day, link()),
                        ai: false,
                    },
                },
            ));
        }
    }

    fn waits(&self) -> NaiveDate {
        self.today + Days::new(WAITS)
    }

    fn quiet_work(&self, found: &mut Found) {
        let mut asked: HashSet<&str> = HashSet::new();
        for g in &self.facts.goals {
            let project = g.text("project").strip_prefix("aquamarine/project-");
            let tag = Some(g.text("tag").to_lowercase()).filter(|t| !t.is_empty());
            let counts = |t: &&Task| match (project, &tag) {
                (Some(id), _) => t.project_id.as_deref() == Some(id),
                (None, Some(tag)) => t.tags.iter().any(|n| n.to_lowercase() == *tag),
                (None, None) => false,
            };
            if !g.text("status").is_empty() || g.text("title").is_empty() {
                continue;
            }
            asked.extend(project);
            // Without tasks to go by, there is no telling whether it is quiet.
            if self.facts.kept_goals.contains(&g.id) || project.is_none() && tag.is_none() {
                continue;
            }
            let tasks: Vec<&Task> = self.facts.tasks.iter().filter(counts).collect();
            let make = Make::Task {
                title: String::new(),
                due_on: None,
                time: None,
                project_id: project.map(str::to_string),
                tag: tag.clone().filter(|_| project.is_none()),
                refs: Vec::new(),
            };
            let about = (g.id.as_str(), g.text("title"), g.made, GOAL_DAYS);
            self.quiet(found, about, &tasks, make, "goal");
        }
        for p in &self.facts.projects {
            let of = |t: &&Task| t.project_id.as_deref() == Some(&p.id);
            let tasks: Vec<&Task> = self.facts.tasks.iter().filter(of).collect();
            if asked.contains(p.id.as_str()) || !tasks.iter().any(|t| t.open) {
                continue;
            }
            let make = Make::Task {
                title: String::new(),
                due_on: None,
                time: None,
                project_id: Some(p.id.clone()),
                tag: None,
                refs: Vec::new(),
            };
            let about = (p.id.as_str(), p.name.as_str(), p.made, PROJECT_DAYS);
            self.quiet(found, about, &tasks, make, "project");
        }
    }

    fn quiet(
        &self,
        found: &mut Found,
        (id, title, made, days): (&str, &str, Option<NaiveDate>, i64),
        tasks: &[&Task],
        make: Make,
        mark: &str,
    ) {
        let last = tasks.iter().filter_map(|t| t.touched).chain(made).max();
        let Some(last) = last.filter(|last| -self.away(*last) >= days) else {
            return;
        };
        let title = cut(title);
        let ahead = |t: &&Task| t.open && t.on.is_some_and(|day| day >= self.today);
        let named = |e: &Event| {
            let title = title.to_lowercase();
            e.title.to_lowercase().contains(&title) && e.first.is_some_and(|d| d >= self.today)
        };
        if tasks.iter().any(ahead) || self.facts.events.iter().any(named) || touchy(&title) {
            return;
        }
        let day = Self::weekend(later(self.today, 1));
        let work = format!("Work on {title}");
        let mut days = vec![day, later(day, 1)];
        days.retain(|d| d.weekday().num_days_from_monday() > 4);
        let answers = days
            .into_iter()
            .filter_map(|d| self.event("Work on it", &work, d, (&[600, 840], 60), None))
            .collect();
        let since = self.date(last);
        found.push((
            UNDATED,
            false,
            Moment {
                key: format!("quiet:{id}:{last}"),
                kind: Kind::People,
                until: self.waits(),
                after: None,
                names: Vec::new(),
                tell: None,
                card: Card {
                    title: format!("Go on with “{title}”?"),
                    place: (mark == "goal").then(|| "Goals".into()),
                    why: format!("Nothing was done for it since {since}."),
                    row: format!("Quiet since {since}"),
                    on: None,
                    mark: mark.into(),
                    answers,
                    ticks: false,
                    reply: make,
                    ai: false,
                },
            },
        ));
    }

    fn periods(&self, found: &mut Found) {
        let (year, month) = (self.today.year(), self.today.month());
        if !self.facts.settled {
            return;
        }
        let new_year = month == 1 && self.facts.goals_on;
        let first = later(self.today, 1 - i64::from(self.today.day()));
        let card = |title: String, why: String, row: &str, place: Option<&str>, reply| Card {
            title,
            place: place.map(str::to_string),
            why,
            row: row.into(),
            on: None,
            mark: if place.is_some() { "goal" } else { "date" }.into(),
            answers: Vec::new(),
            ticks: false,
            reply,
            ai: false,
        };
        let moment = |key, until, card| {
            (
                UNDATED + 1,
                true,
                Moment {
                    key,
                    kind: Kind::Periods,
                    until,
                    after: None,
                    names: Vec::new(),
                    tell: None,
                    card,
                },
            )
        };
        if new_year {
            let lately = |g: &Rec| g.made.is_some_and(|day| day >= later(first, -14));
            if self.today.day() <= YEAR_UNTIL && !self.facts.goals.iter().any(lately) {
                found.push(moment(
                    format!("year:{year}"),
                    later(first, i64::from(YEAR_UNTIL) - 1),
                    card(
                        format!("What do you want to do more of in {year}?"),
                        format!("{year} started on {}.", self.full(first)),
                        "New year",
                        Some("Goals"),
                        Make::Goal {
                            title: String::new(),
                        },
                    ),
                ));
            }
            return;
        }
        let end = later(first, 32);
        let end = later(end, -i64::from(end.day()));
        let dated = |t: &&Task| t.open && t.on.is_some_and(|day| day >= self.today && day <= end);
        if self.today.day() <= MONTH_UNTIL
            && self.facts.tasks.iter().filter(dated).count() < PLANNED
        {
            let name = first.format("%B");
            found.push(moment(
                format!("month:{year}-{month:02}"),
                later(first, i64::from(MONTH_UNTIL) - 1),
                card(
                    format!("What do you want to do in {name}?"),
                    format!("{name} started on {}.", first.format("%A")),
                    "New month",
                    None,
                    reply(end, None),
                ),
            ));
        }
    }
}

fn reply(due: NaiveDate, link: Option<String>) -> Make {
    Make::Task {
        title: String::new(),
        due_on: Some(due),
        time: None,
        project_id: None,
        tag: None,
        refs: link.into_iter().collect(),
    }
}

fn later(day: NaiveDate, by: i64) -> NaiveDate {
    let days = Days::new(by.unsigned_abs());
    let moved = match by < 0 {
        true => day.checked_sub_days(days),
        false => day.checked_add_days(days),
    };
    moved.unwrap_or(day)
}

/// The day a birthday, `YYYY-MM-DD` or `--MM-DD`, comes next: today or later.
/// 29 February is 1 March in a year without one, as in People.
pub fn next(birthday: &str, today: NaiveDate) -> Option<NaiveDate> {
    let day = birthday.strip_prefix("--").or_else(|| birthday.get(5..))?;
    let (month, day) = day.split_once('-')?;
    let (month, day): (u32, u32) = (month.parse().ok()?, day.parse().ok()?);
    // A leap year, to refuse a day that no year has.
    NaiveDate::from_ymd_opt(2000, month, day)?;
    let of = |year| {
        NaiveDate::from_ymd_opt(year, month, day).or_else(|| NaiveDate::from_ymd_opt(year, 3, 1))
    };
    of(today.year())
        .filter(|date| *date >= today)
        .or_else(|| of(today.year() + 1))
}

fn cut(text: &str) -> String {
    if text.chars().count() <= NAME_CHARS {
        return text.to_string();
    }
    let kept: String = text.chars().take(NAME_CHARS - 1).collect();
    format!("{}…", kept.trim_end())
}

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

fn capital(text: &str) -> String {
    let mut chars = text.chars();
    let first = chars.next().map(|c| c.to_uppercase().to_string());
    first.unwrap_or_default() + chars.as_str()
}

fn plural(day: Weekday) -> String {
    let name = match day {
        Weekday::Mon => "Monday",
        Weekday::Tue => "Tuesday",
        Weekday::Wed => "Wednesday",
        Weekday::Thu => "Thursday",
        Weekday::Fri => "Friday",
        Weekday::Sat => "Saturday",
        Weekday::Sun => "Sunday",
    };
    format!("{name}s")
}

fn and(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [most @ .., last] => format!("{} and {last}", most.join(", ")),
    }
}

fn words(text: &str) -> impl Iterator<Item = String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect::<Vec<_>>()
        .into_iter()
}

fn has_word(text: &str, wanted: &[&str]) -> bool {
    words(text).any(|w| wanted.contains(&w.as_str()))
}

fn holidays(feed: &str) -> bool {
    has_word(feed, &["holiday", "holidays"])
}

fn first_word(name: &str) -> String {
    words(name).next().unwrap_or_default()
}

/// Whether `title` has the person's name as it is written, so that "Will" is no
/// "will".
fn names_in(title: &str, person: &Rec) -> bool {
    let name = person.text("name");
    let first = name.split_whitespace().next().unwrap_or(name);
    let joins = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() && u32::from(c) < 0x2E80);
    [name, first, person.text("nickname")]
        .into_iter()
        .filter(|n| n.chars().count() > 1)
        .any(|n| {
            title.match_indices(n).any(|(at, _)| {
                !joins(title[..at].chars().next_back())
                    && !joins(title[at + n.len()..].chars().next())
            })
        })
}

/// What a note can call a person.
fn names_of(person: &Rec) -> Vec<String> {
    let name = person.text("name");
    let mut names = vec![name.to_lowercase(), first_word(name)];
    names.push(person.text("nickname").to_lowercase());
    for other in person.data["other_names"].as_array().into_iter().flatten() {
        names.extend(other.as_str().map(|n| n.trim().to_lowercase()));
    }
    let mut seen = HashSet::new();
    names.retain(|n| n.chars().count() > 1 && seen.insert(n.clone()));
    names
}

/// Whether `text` has one of `names`, in lower case, as a word of its own. In
/// a script that has no spaces between words it counts anywhere.
pub fn names_any(text: &str, names: &[String]) -> bool {
    let text = text.to_lowercase();
    let joins = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() && u32::from(c) < 0x2E80);
    names.iter().any(|name| {
        !name.is_empty()
            && text.match_indices(name.as_str()).any(|(at, _)| {
                !joins(text[..at].chars().next_back())
                    && !joins(text[at + name.len()..].chars().next())
            })
    })
}

fn mentions_id(ids: &Value, id: &str) -> bool {
    ids.as_array()
        .is_some_and(|ids| ids.iter().any(|i| i.as_str() == Some(id)))
}

fn touchy_value(value: &Value) -> bool {
    match value {
        Value::String(text) => touchy(text),
        Value::Array(items) => items.iter().any(touchy_value),
        Value::Object(map) => map.values().any(touchy_value),
        _ => false,
    }
}

/// How words about death and conflict start.
const TOUCHY: &str = "funeral burial buried cemeter deceas grief griev mourn suicid \
    obituar cremat widow miscarr divorc lawsuit custody quarrel argument estrang restraining abus \
    harass betray breakup overled begrafenis ruzie gestorben verstorben beerdigung scheidung streit \
    fallecid muert funér décéd dispute obsèques";
/// Those that count only whole, as longer ones start the same.
const TOUCHY_WORDS: &str = "died dead death dying die dies killed rip fight fights fought fighting \
    argued arguing hate hates ex conflict conflicts blocked tod tot mort dood";
/// Those of languages without spaces between words, and phrases, found anywhere.
const TOUCHY_PARTS: [&str; 23] = [
    "葬式",
    "葬儀",
    "お通夜",
    "死亡",
    "死去",
    "亡くな",
    "自殺",
    "離婚",
    "喧嘩",
    "絶縁",
    "去世",
    "葬礼",
    "离婚",
    "吵架",
    "passed away",
    "no longer with us",
    "broke up",
    "break up",
    "fell out with",
    "falling out",
    "not speaking",
    "not talking",
    "stopped talking",
];

/// Whether `text` touches death or conflict, by a list of words, mostly
/// English. A partial guard: a note that uses other words gets past it.
pub fn touchy(text: &str) -> bool {
    let low = text.to_lowercase();
    TOUCHY_PARTS.iter().any(|part| low.contains(part))
        || words(&low).any(|word| {
            TOUCHY_WORDS.split_whitespace().any(|w| w == word)
                || TOUCHY
                    .split_whitespace()
                    .any(|start| word.starts_with(start))
        })
}

const SEASONS: [&str; 5] = ["spring", "summer", "autumn", "fall", "winter"];
const TERMS: [&str; 4] = ["term", "semester", "trimester", "quarter"];

/// How a sentence has the name of a term: "the spring term", or "Semester 1
/// 2027" as it is.
fn spoken(name: &str) -> String {
    let first = first_word(name);
    let ends = words(name)
        .last()
        .is_some_and(|w| TERMS.contains(&w.as_str()));
    match ends && SEASONS.contains(&first.as_str()) {
        true => format!("the {}", name.to_lowercase()),
        false => cut(name),
    }
}

/// The term whose start an event is: "Spring term starts", "First day of
/// Semester 1", or an event with only its name. Not "Term paper" or "End of
/// term".
fn term_name(title: &str) -> Option<String> {
    let low = title.trim().to_lowercase();
    let mut kept = title.trim();
    for start in [
        "first day of the ",
        "first day of ",
        "start of the ",
        "start of ",
    ] {
        if low.starts_with(start) && title.is_char_boundary(title.len() - kept.len() + start.len())
        {
            kept = kept.get(start.len()..)?;
            break;
        }
    }
    for end in [" starts", " begins", " start"] {
        if kept.to_lowercase().ends_with(end) {
            kept = kept.get(..kept.len().checked_sub(end.len())?)?;
            break;
        }
    }
    let mut named = false;
    let fits = words(kept).all(|w| {
        let term = TERMS.contains(&w.as_str());
        named |= term;
        term || SEASONS.contains(&w.as_str()) || w.chars().all(|c| c.is_ascii_digit())
    });
    // "Term" alone names none.
    (named && fits && words(kept).count() > 1).then(|| capital(kept.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn rec(id: &str, data: Value) -> Rec {
        Rec {
            id: id.into(),
            data,
            made: None,
        }
    }

    fn at(today: &str) -> Facts {
        Facts {
            today: day(today),
            ..Facts::default()
        }
    }

    fn keys(facts: &Facts) -> Vec<String> {
        find(facts).into_iter().map(|m| m.key).collect()
    }

    fn maya() -> Rec {
        rec(
            "maya",
            json!({ "name": "Maya Torres", "birthday": "--01-08" }),
        )
    }

    #[test]
    fn a_birthday_is_asked_about_a_week_ahead_and_on_the_day() {
        let mut facts = at("2027-01-01");
        facts.people = vec![maya()];
        facts.interactions = vec![rec(
            "i",
            json!({ "person_ids": ["maya"], "date": "2026-10-17" }),
        )];
        let found = find(&facts);
        let [moment] = found.as_slice() else {
            panic!("{found:?}")
        };
        assert_eq!(moment.key, "birthday:maya:2027");
        assert_eq!(moment.card.title, "Plan something for Maya’s birthday?");
        assert_eq!(
            moment.card.why,
            "Maya’s birthday is on Friday 8 January. You last talked on 17 October."
        );
        let labels: Vec<&str> = moment.card.answers.iter().map(|a| &*a.label).collect();
        assert_eq!(
            labels,
            [
                "Meet on Saturday at 11:00",
                "Call on Friday",
                "Buy a gift by Wednesday"
            ]
        );
        assert_eq!(
            moment.card.answers[0].done,
            "Added the event “Meet Maya” on Saturday 9 January at 11:00"
        );
        facts.today = day("2026-12-31");
        assert!(keys(&facts).is_empty());
        facts.today = day("2027-01-08");
        let found = find(&facts);
        assert_eq!(found[0].key, "birthday_day:maya:2027");
        assert_eq!(found[0].after.as_deref(), Some("birthday:maya:2027"));
        assert!(found[0].tell.is_some());
    }

    #[test]
    fn a_leap_day_and_a_turn_of_the_year() {
        assert_eq!(next("--02-29", day("2027-02-01")), Some(day("2027-03-01")));
        assert_eq!(
            next("1992-02-29", day("2028-02-01")),
            Some(day("2028-02-29"))
        );
        assert_eq!(
            next("1990-01-02", day("2026-12-30")),
            Some(day("2027-01-02"))
        );
        assert_eq!(next("--02-30", day("2027-01-01")), None);
        assert_eq!(next("", day("2027-01-01")), None);
        let mut facts = at("2026-12-30");
        facts.people = vec![rec("ana", json!({ "name": "Ana", "birthday": "--01-02" }))];
        assert_eq!(keys(&facts), ["birthday:ana:2027"]);
    }

    #[test]
    fn a_plan_or_a_sad_note_means_no_card() {
        let mut facts = at("2027-01-01");
        let with = |change: &dyn Fn(&mut Facts)| {
            let mut facts = at("2027-01-01");
            facts.people = vec![maya()];
            change(&mut facts);
            keys(&facts)
        };
        let dinner = Event {
            title: "Dinner with Maya".into(),
            first: Some(day("2027-01-08")),
            last: Some(day("2027-01-08")),
            from: Some(1140),
            to: Some(1260),
            ..Event::default()
        };
        assert!(with(&|f| f.events = vec![dinner.clone()]).is_empty());
        assert!(
            with(&|f| f.tasks = vec![Task {
                title: "Gift for Maya".into(),
                open: true,
                ..Task::default()
            }])
            .is_empty()
        );
        assert_eq!(
            with(&|f| {
                f.people[0].data["name"] = json!("Will Ng");
                f.tasks = vec![Task {
                    title: "Find who will drive".into(),
                    open: true,
                    ..Task::default()
                }];
            })
            .len(),
            1
        );
        // The birthday that People puts in the calendar is no plan.
        let own = Event {
            title: "Maya Torres's birthday".into(),
            from: None,
            to: None,
            repeats: Some("yearly".into()),
            extension: Some("people".into()),
            ..dinner
        };
        assert_eq!(with(&|f| f.events = vec![own.clone()]).len(), 1);
        for (key, value) in [
            ("archived", json!(true)),
            ("notes", json!("Died in March")),
            (
                "close",
                json!({ "kind": "friend", "summary": "We fell out with each other" }),
            ),
        ] {
            assert!(with(&|f| f.people[0].data[key] = value.clone()).is_empty());
        }
        facts.people = (0..400)
            .map(|n| {
                rec(
                    &format!("p{n:03}"),
                    json!({ "name": format!("P{n} Q"), "birthday": format!("--{:02}-{:02}", n % 12 + 1, n % 28 + 1) }),
                )
            })
            .collect();
        let found = find(&facts);
        assert!(found.len() > 2 && found[0].card.row == "Today" || found[0].card.row == "Tomorrow");
    }

    fn term(starts: &str) -> Facts {
        let mut facts = at("2027-01-01");
        facts.study_on = true;
        facts.terms = vec![rec(
            "t",
            json!({ "name": "Spring term", "starts": starts, "ends": "2027-03-26" }),
        )];
        facts
    }

    #[test]
    fn a_term_is_asked_about_around_its_start() {
        for (starts, why) in [
            ("2027-01-04", "The spring term starts on Monday 4 January."),
            ("2027-01-01", "The spring term starts today."),
            (
                "2026-12-28",
                "The spring term started on Monday 28 December.",
            ),
        ] {
            let found = find(&term(starts));
            assert_eq!(found[0].card.why, why);
            assert_eq!(
                found[0].card.title,
                "Which courses are you taking in the spring term?"
            );
        }
        assert!(keys(&term("2026-12-24")).is_empty());
        assert!(keys(&term("2027-01-09")).is_empty());
        let mut facts = term("2027-01-04");
        facts.courses = vec![rec(
            "c",
            json!({ "name": "Biology", "term": "spring term " }),
        )];
        assert!(keys(&facts).is_empty());
    }

    #[test]
    fn a_term_offers_the_classes_that_begin_with_it() {
        let class = |title: &str, on: &str, since: &str| Event {
            id: title.into(),
            title: title.into(),
            first: Some(day(on)),
            last: Some(day(on)),
            from: Some(600),
            to: Some(660),
            repeats: Some("weekly".into()),
            since: Some(day(since)),
            ..Event::default()
        };
        let mut facts = term("2027-01-04");
        facts.events = vec![
            class("Marine ecology", "2027-01-05", "2027-01-05"),
            class("Marine ecology", "2027-01-07", "2027-01-07"),
            class("Pool", "2027-01-05", "2025-03-04"),
        ];
        let card = &find(&facts)[0].card;
        assert!(card.ticks);
        let answers: Vec<_> = card
            .answers
            .iter()
            .map(|a| (&*a.label, a.detail.as_deref().unwrap()))
            .collect();
        assert_eq!(
            answers,
            [(
                "Marine ecology",
                "In your calendar on Tuesdays and Thursdays"
            )]
        );
    }

    #[test]
    fn a_calendar_names_a_term_only_by_its_start() {
        for (title, name) in [
            ("Spring term starts", Some("Spring term")),
            ("First day of Semester 1 2027", Some("Semester 1 2027")),
            ("Fall semester", Some("Fall semester")),
            ("End of spring term", None),
            ("Term paper", None),
            ("Term", None),
            ("Été term starts", None),
        ] {
            assert_eq!(term_name(title).as_deref(), name, "{title}");
        }
    }

    #[test]
    fn someone_close_gone_quiet_is_asked_about() {
        let mut facts = at("2027-02-10");
        facts.people = vec![
            rec(
                "a",
                json!({ "name": "Ana Lima", "close": { "kind": "friend" } }),
            ),
            rec("b", json!({ "name": "Bo Chen", "stay_in_touch_days": 30 })),
            rec("c", json!({ "name": "Cy Dent" })),
            rec(
                "d",
                json!({ "name": "Di Eng", "close": { "kind": "aunt" } }),
            ),
        ];
        let talk = |id: &str, on: &str| {
            rec(
                &format!("talk-{id}"),
                json!({ "person_ids": [id], "date": on }),
            )
        };
        facts.interactions = vec![
            talk("a", "2026-12-20"),
            talk("b", "2027-01-05"),
            talk("c", "2025-01-01"),
        ];
        // Ana was 52 days ago, Cy isn't close, and nothing is known of Di.
        assert_eq!(keys(&facts), ["quiet:b:talk-b"]);
        facts.today = day("2027-02-25");
        assert_eq!(keys(&facts), ["quiet:a:talk-a", "quiet:b:talk-b"]);
    }

    #[test]
    fn a_goal_and_a_project_gone_quiet() {
        let mut facts = at("2027-02-10");
        facts.projects = vec![Project {
            id: "k".into(),
            name: "Kitchen redo".into(),
            made: Some(day("2026-10-01")),
        }];
        let task = Task {
            id: "t".into(),
            title: "Buy paint".into(),
            project_id: Some("k".into()),
            open: true,
            touched: Some(day("2027-01-02")),
            ..Task::default()
        };
        facts.tasks = vec![task.clone()];
        assert_eq!(keys(&facts), ["quiet:k:2027-01-02"]);
        facts.goals = vec![rec(
            "g",
            json!({ "title": "New kitchen", "project": "aquamarine/project-k" }),
        )];
        assert_eq!(keys(&facts), ["quiet:g:2027-01-02"]);
        facts.kept_goals = vec!["g".into()];
        assert!(keys(&facts).is_empty());
        facts.kept_goals.clear();
        facts.tasks[0].on = Some(day("2027-02-12"));
        assert!(keys(&facts).is_empty());
    }

    #[test]
    fn the_year_needs_goals_and_a_new_member_is_asked_nothing() {
        let mut facts = at("2027-01-01");
        facts.goals_on = true;
        assert!(keys(&facts).is_empty());
        facts.settled = true;
        assert_eq!(keys(&facts), ["year:2027"]);
        facts.today = day("2027-01-15");
        assert!(keys(&facts).is_empty());
        facts.goals_on = false;
        facts.today = day("2027-01-02");
        assert_eq!(keys(&facts), ["month:2027-01"]);
        facts.today = day("2027-02-04");
        assert!(keys(&facts).is_empty());
    }

    #[test]
    fn holidays_come_from_a_calendar_that_says_so() {
        let mut facts = at("2027-02-01");
        let waitangi = Event {
            id: "w".into(),
            title: "Waitangi Day".into(),
            first: Some(day("2027-02-06")),
            last: Some(day("2027-02-06")),
            ..Event::default()
        };
        facts.events = vec![waitangi.clone()];
        assert!(keys(&facts).is_empty());
        facts.events[0].feed = Some("Holidays in New Zealand".into());
        assert_eq!(keys(&facts), ["holiday:2027-02-06"]);
    }

    #[test]
    fn the_nearest_date_is_first() {
        let mut facts = term("2027-01-04");
        facts.goals_on = true;
        facts.settled = true;
        facts.people = vec![maya()];
        assert_eq!(keys(&facts), ["term:t", "birthday:maya:2027", "year:2027"]);
    }
}
