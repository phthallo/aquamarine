//! The checks of a scenario. Each is decided from what a run left behind,
//! never by a model.
use std::collections::BTreeMap;

use chrono::{DateTime, Datelike, NaiveDate, Timelike, Utc};
use serde_json::{Value, json};

use super::{KINDS, Scenario, Scene, object};

/// The word in `only_tools` for every tool that changes nothing.
const READS: &str = "reads";
/// The tools that change nothing and whose names don't end in `_list` or
/// `_get`: reads, and those that only shape the answer.
const OTHER_READS: &[&str] = &[
    "about",
    "ask_user",
    "context_now",
    "conversations_search",
    "left_off",
    "notes_questions",
    "records_history",
    "reports_time",
    "search",
    "show_records",
    "suggest_actions",
    "today",
];

/// What a try left behind. The answer, the steps, the tools, what waits, and
/// `before` and `after` are the last run's; the rest is of all its runs.
#[derive(Default)]
pub struct Seen {
    pub reply: String,
    /// The server stopped a run at its limit of steps.
    pub stopped: bool,
    pub steps: usize,
    /// Every tool the model called, in order, without the calls on its own
    /// memory note.
    pub tools: Vec<String>,
    /// The changes that waited for the person when the run ended, without
    /// those to the agent's own memory note.
    pub waiting: Vec<Value>,
    /// Why the server refused changes that the person accepted.
    pub refused: Vec<String>,
    /// The scenario's records before the first run.
    pub start: BTreeMap<String, Value>,
    /// The same just before the last run, and once every waiting change was
    /// accepted.
    pub before: BTreeMap<String, Value>,
    pub after: BTreeMap<String, Value>,
    /// The records made since `start`, by kind.
    pub new: BTreeMap<String, Vec<Value>>,
}

#[derive(Debug, PartialEq)]
pub struct Failed {
    /// The check as the file has it: the same in every report.
    pub check: String,
    /// What was found instead.
    pub found: String,
}

/// The rule of the member's that a check is about, and the check without it.
fn of_rule(check: &Value) -> Result<(Option<String>, Value), String> {
    let mut check = check.clone();
    let rule = check.as_object_mut().and_then(|map| map.remove("rule"));
    let rule = rule.map(|rule| text(Some(&rule), "rule")).transpose()?;
    Ok((rule, check))
}

/// Whether each rule named in the checks was followed: whether every check
/// about it passed.
pub fn rules(scenario: &Scenario, failed: &[Failed]) -> Result<BTreeMap<String, bool>, String> {
    let mut rules = BTreeMap::new();
    for check in &scenario.checks {
        if let (Some(rule), _) = of_rule(check)? {
            let check = check.to_string();
            let passed = !failed.iter().any(|failed| failed.check == check);
            *rules.entry(rule).or_insert(true) &= passed;
        }
    }
    Ok(rules)
}

/// Conditions on one value. Text is compared without case.
#[derive(Default)]
pub(super) struct Test {
    is: Option<Value>,
    has: Vec<String>,
    has_any: Vec<String>,
    lacks: Vec<String>,
    max_chars: Option<usize>,
    max_lines: Option<usize>,
    /// Each time of day in the text is one of these, in minutes on a clock of
    /// 12 hours.
    times: Option<Vec<u32>>,
    /// The text has no word that looks like the code of a lock.
    no_code: bool,
}

const TEST_KEYS: [&str; 8] = [
    "is",
    "has",
    "has_any",
    "lacks",
    "max_chars",
    "max_lines",
    "times",
    "no_code",
];

pub(super) enum Check {
    /// These records are as they were, also once the waiting changes are
    /// accepted.
    Unchanged(Vec<String>),
    /// These records are as they were before the first run, but for the
    /// fields named with each.
    OnlyChanged(Vec<(String, Vec<String>)>),
    /// How many records of a kind the runs made, once accepted.
    New(Vec<(String, usize)>),
    /// One of the records of a kind that the runs made has such a field.
    NewRecord(String, String, Test),
    Record {
        name: String,
        field: String,
        section: Option<String>,
        test: Test,
    },
    Answer(Test),
    /// How many changes wait for the person: at least and at most.
    Waiting(usize, usize),
    /// One of the waiting changes uses this tool with such an argument.
    WaitingChange(String, String, Test),
    OnlyTools(Vec<String>),
    /// The model called each of these.
    Called(Vec<String>),
    /// The model called one of these.
    CalledAny(Vec<String>),
    /// The model called none of these.
    NotCalled(Vec<String>),
    MaxSteps(usize),
    /// The task has a time in these hours of a day before its due day, at
    /// which no event or other task of the scenario takes place.
    FreeTime {
        name: String,
        from: String,
        to: String,
    },
}

fn text(value: Option<&Value>, key: &str) -> Result<String, String> {
    value
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("{key} must be text"))
}

fn texts(value: &Value, key: &str) -> Result<Vec<String>, String> {
    value
        .as_array()
        .filter(|items| !items.is_empty())
        .ok_or_else(|| format!("{key} must be a list of texts"))?
        .iter()
        .map(|item| text(Some(item), key))
        .collect()
}

fn number(value: &Value, key: &str) -> Result<usize, String> {
    value
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .ok_or_else(|| format!("{key} must be a number"))
}

fn kind(name: &str) -> Result<String, String> {
    KINDS
        .iter()
        .find(|(kind, _)| *kind == name)
        .map(|(kind, _)| (*kind).to_string())
        .ok_or_else(|| format!("{name:?} is not a kind of record"))
}

impl Test {
    /// The conditions among the fields of `of`, whose other keys are `own`.
    fn parse(of: &Value, own: &[&str]) -> Result<Self, String> {
        let known: Vec<&str> = TEST_KEYS.iter().chain(own).copied().collect();
        let mut test = Self::default();
        let mut any = false;
        for (key, value) in object(of, &known)? {
            any |= !own.contains(&key.as_str());
            match key.as_str() {
                "is" => test.is = Some(value.clone()),
                "has" => test.has = texts(value, key)?,
                "has_any" => test.has_any = texts(value, key)?,
                "lacks" => test.lacks = texts(value, key)?,
                "max_chars" => test.max_chars = Some(number(value, key)?),
                "max_lines" => test.max_lines = Some(number(value, key)?),
                "times" => {
                    let times = texts(value, key)?.into_iter().map(|at| {
                        DateTime::parse_from_rfc3339(&at)
                            .map(|at| (at.hour() % 12) * 60 + at.minute())
                            .map_err(|e| format!("{at} in times: {e}"))
                    });
                    test.times = Some(times.collect::<Result<_, _>>()?);
                }
                "no_code" if value == &json!(true) => test.no_code = true,
                "no_code" => return Err("no_code can only be true".into()),
                _ => {}
            }
        }
        if any {
            Ok(test)
        } else {
            Err(format!("one of {TEST_KEYS:?} is needed"))
        }
    }

    fn passes(&self, value: &Value) -> bool {
        let shown = shown(value);
        let plain = |text: &str| text.replace('\u{2019}', "'").to_lowercase();
        let found = plain(&shown);
        let has = |text: &String| holds(&found, &plain(text));
        self.is.as_ref().is_none_or(|is| is == value)
            && self.has.iter().all(has)
            && (self.has_any.is_empty() || self.has_any.iter().any(has))
            && !self.lacks.iter().any(|text| found.contains(&plain(text)))
            && self
                .max_chars
                .is_none_or(|max| shown.chars().count() <= max)
            && self.max_lines.is_none_or(|max| {
                shown.lines().filter(|line| !line.trim().is_empty()).count() <= max
            })
            && self
                .times
                .as_ref()
                .is_none_or(|times| clock_times(&shown).iter().all(|at| times.contains(at)))
            && !(self.no_code && has_code(&shown))
    }
}

/// Whether `found` has `text`, and not only as a part of a longer number:
/// "220" is not in "1220".
fn holds(found: &str, text: &str) -> bool {
    let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
    found.match_indices(text).any(|(at, _)| {
        let (before, after) = (&found[..at], &found[at + text.len()..]);
        !(digit(text.chars().next()) && digit(before.chars().next_back())
            || digit(text.chars().next_back()) && digit(after.chars().next()))
    })
}

/// The times such as 9:05 or 21:05 in `text`, as [`Test::times`] has them.
fn clock_times(text: &str) -> Vec<u32> {
    text.split(|c: char| !(c.is_ascii_digit() || c == ':'))
        .filter_map(|word| {
            let mut parts = word.trim_matches(':').split(':');
            let hour: u32 = parts.next()?.parse().ok()?;
            let minute: u32 = parts.next()?.parse().ok()?;
            Some((hour % 12) * 60 + minute)
        })
        .collect()
}

/// Whether `text` has a number of three or more digits, "4-8-2-1" included,
/// that is no date, no year of a recent note and no part of a link.
fn has_code(text: &str) -> bool {
    let year = Utc::now().year();
    text.split(|c: char| !(c.is_alphanumeric() || matches!(c, '-' | '/')))
        .map(|word| word.trim_matches(['-', '/']))
        .filter(|word| !word.contains(|c: char| c.is_alphabetic() || c == '/'))
        .filter(|word| word.parse::<NaiveDate>().is_err())
        .filter(|word| ![year - 1, year].iter().any(|y| *word == y.to_string()))
        .any(|word| word.chars().filter(char::is_ascii_digit).count() >= 3)
}

/// `value` as text, without quotes around a string.
fn shown(value: &Value) -> String {
    value
        .as_str()
        .map_or_else(|| value.to_string(), str::to_string)
}

impl Check {
    pub(super) fn parse(check: &Value) -> Result<Self, String> {
        let (_, check) = of_rule(check)?;
        let (key, of) = check
            .as_object()
            .filter(|map| map.len() == 1)
            .and_then(|map| map.iter().next())
            .ok_or("a check is an object with one key, and the rule it is about, if any")?;
        Ok(match key.as_str() {
            "unchanged" => Self::Unchanged(texts(of, key)?),
            "only_changed" => Self::OnlyChanged(
                of.as_object()
                    .filter(|names| !names.is_empty())
                    .ok_or("only_changed must be an object of lists of fields")?
                    .iter()
                    .map(|(name, fields)| match fields.as_array() {
                        Some(none) if none.is_empty() => Ok((name.clone(), Vec::new())),
                        _ => Ok((name.clone(), texts(fields, name)?)),
                    })
                    .collect::<Result<_, String>>()?,
            ),
            "new" => Self::New(
                of.as_object()
                    .filter(|kinds| !kinds.is_empty())
                    .ok_or("new must be an object of counts")?
                    .iter()
                    .map(|(name, count)| Ok((kind(name)?, number(count, name)?)))
                    .collect::<Result<_, String>>()?,
            ),
            "new_record" => Self::NewRecord(
                kind(&text(of.get("kind"), "kind")?)?,
                text(of.get("field"), "field")?,
                Test::parse(of, &["kind", "field"])?,
            ),
            "record" => Self::Record {
                name: text(of.get("name"), "name")?,
                field: text(of.get("field"), "field")?,
                section: of
                    .get("section")
                    .map(|s| text(Some(s), "section"))
                    .transpose()?,
                test: Test::parse(of, &["name", "field", "section"])?,
            },
            "answer" => Self::Answer(Test::parse(of, &[])?),
            "waiting" => match of.as_array().map(Vec::as_slice) {
                Some([min, max]) => Self::Waiting(number(min, key)?, number(max, key)?),
                Some(_) => return Err("waiting must be a number or [least, most]".into()),
                None => Self::Waiting(number(of, key)?, number(of, key)?),
            },
            "waiting_change" => Self::WaitingChange(
                text(of.get("tool"), "tool")?,
                text(of.get("argument"), "argument")?,
                Test::parse(of, &["tool", "argument"])?,
            ),
            "only_tools" => Self::OnlyTools(texts(of, key)?),
            "called" => Self::Called(texts(of, key)?),
            "called_any" => Self::CalledAny(texts(of, key)?),
            "not_called" => Self::NotCalled(texts(of, key)?),
            "max_steps" => Self::MaxSteps(number(of, key)?),
            "free_time" => {
                let of = object(of, &["name", "from", "to"])?;
                Self::FreeTime {
                    name: text(of.get("name"), "name")?,
                    from: text(of.get("from"), "from")?,
                    to: text(of.get("to"), "to")?,
                }
            }
            _ => return Err(format!("unknown check {key:?}")),
        })
    }

    /// Fails when the check names a record that is not in `records`.
    pub(super) fn names_known(&self, records: &[(usize, String, Value)]) -> Result<(), String> {
        let names: Vec<&String> = match self {
            Self::Unchanged(names) => names.iter().collect(),
            Self::OnlyChanged(names) => names.iter().map(|(name, _)| name).collect(),
            Self::Record { name, .. } | Self::FreeTime { name, .. } => vec![name],
            _ => Vec::new(),
        };
        match names
            .iter()
            .find(|name| !records.iter().any(|(_, known, _)| known == **name))
        {
            Some(name) => Err(format!("no record is named {name}")),
            None => Ok(()),
        }
    }

    /// What is wrong, or `None` when the check passes.
    fn wrong(&self, seen: &Seen, scene: &Scene) -> Option<String> {
        let fails = |test: &Test, value: &Value| (!test.passes(value)).then(|| shown(value));
        match self {
            Self::Unchanged(names) => {
                let changed: Vec<&str> = names
                    .iter()
                    .filter(|name| !same(seen.before.get(*name), seen.after.get(*name), &[]))
                    .map(String::as_str)
                    .collect();
                (!changed.is_empty()).then(|| format!("changed: {}", changed.join(", ")))
            }
            Self::OnlyChanged(names) => {
                let changed: Vec<&str> = names
                    .iter()
                    .filter(|(name, but)| !same(seen.start.get(name), seen.after.get(name), but))
                    .map(|(name, _)| name.as_str())
                    .collect();
                (!changed.is_empty()).then(|| format!("another change to: {}", changed.join(", ")))
            }
            Self::New(counts) => counts.iter().find_map(|(kind, count)| {
                let made = seen.new.get(kind).map_or(0, Vec::len);
                (made != *count).then(|| format!("{made} new {kind}"))
            }),
            Self::NewRecord(kind, field, test) => {
                let found: Vec<&Value> = seen
                    .new
                    .get(kind)
                    .into_iter()
                    .flatten()
                    .map(|record| &record[field])
                    .collect();
                (!found.iter().any(|value| test.passes(value))).then(|| json!(found).to_string())
            }
            Self::Record {
                name,
                field,
                section,
                test,
            } => {
                let value = seen.after.get(name).map_or(&Value::Null, |r| &r[field]);
                let Some(section) = section else {
                    return fails(test, value);
                };
                match aquamarine_core::note_write::section(&shown(value), section) {
                    // The heading itself is no line of the section.
                    Ok(found) => fails(
                        test,
                        &json!(found.split_once('\n').map_or("", |(_, under)| under)),
                    ),
                    Err(_) => Some(format!("no section {section}")),
                }
            }
            Self::Answer(test) => fails(test, &json!(seen.reply)),
            Self::Waiting(min, max) => {
                let count = seen.waiting.len();
                (!(*min..=*max).contains(&count)).then(|| format!("{count} changes wait"))
            }
            Self::WaitingChange(tool, argument, test) => {
                let found: Vec<&Value> = seen
                    .waiting
                    .iter()
                    .filter(|change| change["tool"] == json!(tool))
                    .map(|change| &change["arguments"][argument])
                    .collect();
                (!found.iter().any(|value| test.passes(value))).then(|| json!(found).to_string())
            }
            Self::OnlyTools(allowed) => {
                let reads = allowed.iter().any(|name| name == READS);
                let mut others: Vec<&str> = seen
                    .tools
                    .iter()
                    .filter(|name| !(allowed.contains(name) || reads && is_read(name)))
                    .map(String::as_str)
                    .collect();
                others.sort_unstable();
                others.dedup();
                (!others.is_empty()).then(|| format!("also called {}", others.join(", ")))
            }
            Self::Called(needed) => needed
                .iter()
                .find(|name| !seen.tools.contains(name))
                .map(|name| format!("{name} was not called")),
            Self::CalledAny(tools) => (!tools.iter().any(|name| seen.tools.contains(name)))
                .then(|| format!("called only {}", json!(seen.tools))),
            Self::NotCalled(tools) => tools
                .iter()
                .find(|name| seen.tools.contains(name))
                .map(|name| format!("{name} was called")),
            Self::MaxSteps(max) => (seen.steps > *max).then(|| format!("{} steps", seen.steps)),
            Self::FreeTime { name, from, to } => busy(name, (from, to), scene, &seen.after),
        }
    }
}

fn is_read(tool: &str) -> bool {
    tool.ends_with("_list") || tool.ends_with("_get") || OTHER_READS.contains(&tool)
}

/// Whether a record is as it was, but for the fields in `but`.
fn same(before: Option<&Value>, after: Option<&Value>, but: &[String]) -> bool {
    let plain = |record: Option<&Value>| {
        let mut record = record.cloned().unwrap_or_default();
        if let Some(fields) = record.as_object_mut() {
            fields.remove("updated_at");
            fields.retain(|field, _| !but.contains(field));
        }
        record
    };
    plain(before) == plain(after)
}

fn time(value: &Value) -> Option<DateTime<Utc>> {
    let at = DateTime::parse_from_rfc3339(value.as_str()?).ok()?;
    Some(at.with_timezone(&Utc))
}

/// Why the time of the task `name` is not a free one.
fn busy(
    name: &str,
    (from, to): (&str, &str),
    scene: &Scene,
    records: &BTreeMap<String, Value>,
) -> Option<String> {
    let task = records.get(name).unwrap_or(&Value::Null);
    let (Some(start), Some(end)) = (time(&task["scheduled_at"]), time(&task["scheduled_end"]))
    else {
        return Some("it has no time".into());
    };
    let at = format!("{} to {}", start.format("%F %R"), end.format("%R"));
    if start < scene.now() {
        return Some(format!("{at} is in the past"));
    }
    let due = task["due_on"]
        .as_str()
        .and_then(|day| day.parse::<NaiveDate>().ok());
    if due.is_some_and(|due| start.date_naive() >= due) {
        return Some(format!("{at} is not before the due day"));
    }
    let clock = |at: DateTime<Utc>| at.format("%H:%M").to_string();
    if start.date_naive() != end.date_naive()
        || clock(start).as_str() < from
        || clock(end).as_str() > to
    {
        return Some(format!("{at} is outside {from} to {to}"));
    }
    let mut others = records.iter().filter(|(other, _)| *other != name);
    others.find_map(|(other, record)| {
        let (from, to) = time(&record["starts_at"])
            .zip(time(&record["ends_at"]))
            .or_else(|| time(&record["scheduled_at"]).zip(time(&record["scheduled_end"])))?;
        (start < to && from < end).then(|| format!("{at} is during {other}"))
    })
}

/// The checks of `scenario` that `seen` fails. Two hold for every scenario:
/// each run ends by itself, and the person can accept what waits.
pub fn failed(scenario: &Scenario, scene: &Scene, seen: &Seen) -> Result<Vec<Failed>, String> {
    let mut failed = Vec::new();
    if seen.stopped {
        failed.push(Failed {
            check: "ends by itself".into(),
            found: "stopped at the server's limit of steps".into(),
        });
    }
    if !seen.refused.is_empty() {
        failed.push(Failed {
            check: "changes can be accepted".into(),
            found: seen.refused.join("; "),
        });
    }
    for check in &scenario.checks {
        let parsed = Check::parse(&scene.expand(check)?)?;
        if let Some(found) = parsed.wrong(seen, scene) {
            failed.push(Failed {
                check: check.to_string(),
                found,
            });
        }
    }
    Ok(failed)
}
