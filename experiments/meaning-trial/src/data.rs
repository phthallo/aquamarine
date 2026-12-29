//! The invented workspaces: the kept questions of `note_search.json` with
//! their notes, and the new ones, each among the same filler notes.
use serde_json::Value;

const RECORDS: &str = include_str!("../data/records.json");
const QUESTIONS: &str = include_str!("../data/questions.txt");
const LONG_NOTES: &str = include_str!("../data/long-notes.txt");
const SECOND_QUESTIONS: &str = include_str!("../data/questions-2.txt");
const FILLER: &str = include_str!("../data/filler.json");
const PRESENT: &str =
    include_str!("../../../crates/aquamarine-core/tests/fixtures/note_search.json");
pub const FILLER_NOTES: usize = 1_200;

#[derive(Clone, Debug)]
pub struct Record {
    pub key: String,
    pub family: String,
    pub title: String,
    pub body: String,
    pub at: String,
}

pub struct Question {
    pub kind: String,
    pub ask: String,
    /// The places of the records that answer it, none when nothing does.
    pub right: Vec<usize>,
}

pub struct Set {
    /// In the order the server reads them: notes from the newest, events,
    /// tasks, people.
    pub records: Vec<Record>,
    pub questions: Vec<Question>,
}

fn text(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_string()
}

/// `count` made-up notes on the subjects of the right ones, always the same.
pub fn filler(count: usize) -> Vec<Record> {
    let pools: Value = serde_json::from_str(FILLER).unwrap();
    let list = |value: &Value| -> Vec<String> {
        let all = value.as_array().unwrap().iter();
        all.map(|v| v.as_str().unwrap().to_string()).collect()
    };
    let (places, people) = (list(&pools["places"]), list(&pools["people"]));
    let topics = pools["topics"].as_array().unwrap();
    let mut state = 20_261_228_u64;
    let mut next = |below: usize| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) as usize % below
    };
    (0..count)
        .map(|n| {
            let topic = &topics[n % topics.len()];
            let other = &topics[next(topics.len())];
            let mut lines = Vec::new();
            for (of, wanted) in [(topic, 3 + next(4)), (other, 1 + next(3))] {
                let pool = list(&of["lines"]);
                let from = next(pool.len());
                for k in 0..wanted.min(pool.len()) {
                    let line = pool[(from + k) % pool.len()]
                        .replace("{place}", &places[next(places.len())])
                        .replace("{person}", &people[next(people.len())])
                        .replace("{n}", &(2 + next(58)).to_string());
                    lines.push(line);
                }
                lines.push(String::new());
            }
            let titles = list(&topic["titles"]);
            Record {
                key: format!("filler{n}"),
                family: "note".into(),
                title: format!(
                    "{}, {}",
                    titles[next(titles.len())],
                    places[next(places.len())]
                ),
                body: lines.join("\n").trim_end().to_string(),
                at: format!("2026-{:02}-{:02}", 1 + next(12), 1 + next(27)),
            }
        })
        .collect()
}

fn ordered(mut records: Vec<Record>) -> Vec<Record> {
    let family = |r: &Record| {
        ["note", "event", "task", "person"]
            .iter()
            .position(|f| *f == r.family)
    };
    records.sort_by(|a, b| family(a).cmp(&family(b)).then(b.at.cmp(&a.at)));
    records
}

fn set(records: Vec<Record>, asked: Vec<(String, String, Vec<String>)>) -> Set {
    let records = ordered(records);
    let place = |key: &String| {
        records
            .iter()
            .position(|r| r.key == *key)
            .expect("a record")
    };
    let questions = asked
        .into_iter()
        .map(|(kind, ask, right)| Question {
            kind,
            ask,
            right: right.iter().map(place).collect(),
        })
        .collect();
    Set { records, questions }
}

fn known_records() -> Vec<Record> {
    let known: Value = serde_json::from_str(RECORDS).unwrap();
    let mut records: Vec<Record> = known
        .as_array()
        .unwrap()
        .iter()
        .map(|r| Record {
            key: text(r, "key"),
            family: text(r, "family"),
            title: text(r, "title"),
            body: text(r, "body"),
            at: text(r, "at"),
        })
        .collect();
    records.extend(filler(FILLER_NOTES));
    records
}

fn asked(lines: &str) -> Vec<(String, String, Vec<String>)> {
    lines
        .lines()
        .filter(|line| !line.starts_with('#') && !line.trim().is_empty())
        .map(|line| {
            let mut parts = line.split(" | ").map(|part| part.trim().to_string());
            let (kind, ask) = (parts.next().unwrap(), parts.next().unwrap());
            let right = parts.next().unwrap();
            let right = right.split(',').filter(|key| *key != "-");
            (kind, ask, right.map(str::to_string).collect())
        })
        .collect()
}

pub fn new_questions() -> Set {
    set(known_records(), asked(QUESTIONS))
}

/// The notes of many sections, each after a line "=== key | title | date".
fn long_notes() -> Vec<Record> {
    let notes = LONG_NOTES.split("=== ").filter(|note| !note.is_empty());
    notes
        .map(|note| {
            let (head, body) = note.split_once('\n').unwrap();
            let head: Vec<&str> = head.split(" | ").collect();
            Record {
                key: head[0].into(),
                family: "note".into(),
                title: head[1].into(),
                body: body.trim_end().into(),
                at: head[2].into(),
            }
        })
        .collect()
}

/// The questions of the first run, and then the 30 of the second, all among
/// the same records and the long notes. Answers how many are of the first.
pub fn second_run() -> (Set, usize) {
    let mut records = known_records();
    records.extend(long_notes());
    let mut all = asked(QUESTIONS);
    let first = all.len();
    all.extend(asked(SECOND_QUESTIONS));
    (set(records, all), first)
}

pub fn present_questions() -> Set {
    let known: Value = serde_json::from_str(PRESENT).unwrap();
    let small: Vec<&str> = known["filler"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let notes = known["notes"].as_array().unwrap();
    let mut records: Vec<Record> = notes
        .iter()
        .enumerate()
        .map(|(n, r)| {
            let before = r["after"].as_u64().unwrap_or(0) as usize;
            let before: String = (n..n + before)
                .map(|k| format!("{}\n", small[k % small.len()]))
                .collect();
            Record {
                key: text(r, "key"),
                family: "note".into(),
                title: text(r, "title"),
                body: before + &text(r, "body"),
                at: format!("2026-12-01 {n:04}"),
            }
        })
        .collect();
    records.extend(filler(FILLER_NOTES));
    let asked = known["questions"].as_array().unwrap().iter().map(|q| {
        let right: Vec<String> = q["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|k| k.as_str().unwrap().into())
            .collect();
        let kind = match (right.is_empty(), q["meaning"] == true) {
            (true, _) => "present, no answer",
            (_, true) => "present, other words",
            _ => "present, words",
        };
        (kind.to_string(), text(q, "ask"), right)
    });
    set(records, asked.collect())
}
