//! The date phrase parser for clients/app/src/date_phrases.ts, the dates
//! a search names for clients/app/src/store.ts, the
//! repeat rules for clients/app/src/recurrence.ts, the crash report
//! scrub for clients/app/src/crash_report.ts, the section writes for
//! clients/app/src/note_log.ts and the free time for
//! clients/app/src/today_timeline.ts, and the intent readings for
//! clients/app/src/quick_parse.ts, and the parts of the memory note that go
//! with a request for clients/app/src/store/search.ts. Notes are parsed on the
//! device, so their text never goes to the server for this. Offsets in and
//! out are UTF-16 code units, as JavaScript strings count.
mod export;

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::api::crash;
use aquamarine_core::corrections;
use aquamarine_core::dates::{
    DateOrder, DatePhrase, daily_title_matches, day_patterns, filter_words, intent, phrases,
    run_line,
};
use aquamarine_core::estimate;
use aquamarine_core::ink;
use aquamarine_core::markdown::highlight;
use aquamarine_core::memory;
use aquamarine_core::moments;
use aquamarine_core::note_search;
use aquamarine_core::note_write::log;
use aquamarine_core::people;
use aquamarine_core::plan;
use aquamarine_core::provider_error::{self, Endpoint};
use aquamarine_core::record_links;
use aquamarine_core::recurrence::{Freq, Rule};
use aquamarine_core::task_words::{self, Words};
use aquamarine_core::untrusted;
use aquamarine_core::workflow_steps;
use chrono::{NaiveDate, Weekday};
use serde_json::{Value, json};
use wasm_bindgen::prelude::wasm_bindgen;

/// The moments to ask about (device_moments.ts), as a JSON array of
/// `moments::Moment`. `facts` is the JSON of `moments::Facts`.
#[wasm_bindgen]
pub fn moments_find(facts: &str) -> String {
    serde_json::from_str(facts)
        .map(|facts| json!(moments::find(&facts)).to_string())
        .unwrap_or_else(|_| "[]".into())
}

/// Whether `text` names one of `names`, a JSON array, and touches death or
/// conflict.
#[wasm_bindgen]
pub fn moments_sad(text: &str, names: &str) -> bool {
    let names: Vec<String> = serde_json::from_str(names).unwrap_or_default();
    moments::names_any(text, &names) && moments::touchy(text)
}

/// The phrases in `text` as a JSON array of `DatePhrase` (date_phrases.ts).
/// `today` is YYYY-MM-DD; `order` is "mdy", "dmy" or empty.
#[wasm_bindgen]
pub fn date_phrases(text: &str, today: &str, order: &str) -> String {
    let Ok(today) = NaiveDate::parse_from_str(today, "%Y-%m-%d") else {
        return "[]".into();
    };
    let units = Utf16Offsets::new(text);
    let found: Vec<Value> = phrases(text, today, DateOrder::of_format(order))
        .iter()
        .map(|p| to_json(p, &units))
        .collect();
    Value::Array(found).to_string()
}

/// The settings a line is read with (quick_parse.ts): `today` is
/// YYYY-MM-DD in the member's zone, `order` "mdy", "dmy" or empty, and
/// `projects` a JSON array of `{id, name, keyword}`.
fn intent_settings(today: &str, projects: &str) -> Option<(NaiveDate, Vec<intent::Project>)> {
    Some((
        day(today)?,
        serde_json::from_str(projects).unwrap_or_default(),
    ))
}

/// What `text` could be for, as the JSON array of readings the server's
/// `/parse` answers as `readings`. `on` is the day of the page the text was
/// typed on, or empty for today's.
#[wasm_bindgen]
pub fn intent_readings(text: &str, today: &str, order: &str, projects: &str, on: &str) -> String {
    let Some((today, projects)) = intent_settings(today, projects) else {
        return bad_day();
    };
    let s = intent::Settings {
        today,
        order: DateOrder::of_format(order),
        projects: &projects,
    };
    let readings = match day(on) {
        Some(on) => intent::readings_on(text, &s, on),
        None => intent::readings(text, &s),
    };
    json!(readings).to_string()
}

/// One line read as a task, or with `kind` "event" as an event's title
/// with the repeat it names as `repeat`: the fields of `/parse`, with
/// `scheduled_at` on the wall clock.
#[wasm_bindgen]
pub fn intent_line(text: &str, today: &str, order: &str, projects: &str, kind: &str) -> String {
    let Some((today, projects)) = intent_settings(today, projects) else {
        return bad_day();
    };
    let s = intent::Settings {
        today,
        order: DateOrder::of_format(order),
        projects: &projects,
    };
    if kind == "event" {
        let (fields, repeat) = intent::event_fields(text, &s);
        let mut out = json!(fields);
        out["repeat"] = json!(repeat);
        out.to_string()
    } else {
        json!(intent::task(text, &s)).to_string()
    }
}

/// `text` read as the filter of a list (filter_words.ts), as the JSON of
/// `source`, `filter` and `unread`, the places of the words that are in
/// neither. `names` is the JSON of `filter_words::Names`.
#[wasm_bindgen]
pub fn filter_words(text: &str, today: &str, order: &str, names: &str) -> String {
    let Some(today) = day(today) else {
        return bad_day();
    };
    let names = serde_json::from_str(names).unwrap_or_default();
    let read = filter_words::filter_words(text, today, DateOrder::of_format(order), &names);
    let units = Utf16Offsets::new(text);
    let unread: Vec<Value> = (read.unread.iter())
        .map(|run| json!({"from": units.at(run.start), "to": units.at(run.end)}))
        .collect();
    json!({"source": read.source, "filter": read.filter, "unread": unread}).to_string()
}

/// The workflows of `names`, a JSON array of strings, that `text` names, as
/// the JSON of `run_line::Named`.
#[wasm_bindgen]
pub fn workflows_named(text: &str, names: &str) -> String {
    let names: Vec<String> = serde_json::from_str(names).unwrap_or_default();
    json!(run_line::named(text, &names)).to_string()
}

/// The reading context of `note_write::log` for the note titled `title`:
/// `today` is YYYY-MM-DD and `order` is "mdy", "dmy" or empty.
fn log_context<'a>(today: &str, order: &str, title: &'a str) -> Option<log::Context<'a>> {
    Some(log::Context {
        today: day(today)?,
        month_first: DateOrder::of_format(order).map(|o| o == DateOrder::MonthDay),
        title,
    })
}

fn bad_day() -> String {
    json!({ "error": "today must be YYYY-MM-DD" }).to_string()
}

/// `notes_upsert` applied on the device (note_log.ts): `entries` is a
/// JSON array of strings. Answers `Upserted` as JSON.
#[wasm_bindgen]
pub fn note_upsert(
    body: &str,
    section: &str,
    entries: &str,
    today: &str,
    order: &str,
    title: &str,
) -> String {
    let Some(cx) = log_context(today, order, title) else {
        return bad_day();
    };
    let entries: Vec<String> = serde_json::from_str(entries).unwrap_or_default();
    json!(log::upsert(body, section, &entries, &cx)).to_string()
}

/// `notes_append` applied on the device (note_log.ts), as `Upserted`.
#[wasm_bindgen]
pub fn note_append(body: &str, text: &str, today: &str, order: &str, title: &str) -> String {
    let Some(cx) = log_context(today, order, title) else {
        return bad_day();
    };
    json!(log::append(body, text, &cx)).to_string()
}

/// The note with its repeated sections merged, as `Tidied`.
#[wasm_bindgen]
pub fn note_tidy(body: &str, today: &str, order: &str, title: &str) -> String {
    let Some(cx) = log_context(today, order, title) else {
        return bad_day();
    };
    json!(log::tidy(body, &cx)).to_string()
}

fn to_json(p: &DatePhrase, units: &Utf16Offsets) -> Value {
    let clock = |t: chrono::NaiveTime| t.format("%H:%M").to_string();
    let mut out = json!({
        "from": units.at(p.from),
        "to": units.at(p.to),
        "date": p.date.map(|d| d.format("%Y-%m-%d").to_string()),
        "time": p.time.map(clock),
        "day": p.day.map(|d| d.as_str()),
    });
    if let Some(end) = p.end {
        out["end"] = json!(clock(end));
    }
    if p.weekday_differs {
        out["weekday_differs"] = json!(true);
    }
    out
}

/// The rule `text` holds as a JSON `Rule` (recurrence.ts), or `null`.
#[wasm_bindgen]
pub fn recurrence_parse(text: &str) -> String {
    Rule::parse(text)
        .map_or(Value::Null, |r| rule_json(&r))
        .to_string()
}

// The functions below take a `Rule` (recurrence.ts) as its fields: `freq`,
// `interval`, `days` (0 for Monday), `until` (YYYY-MM-DD or empty) and
// `count` (0 for none). Reading JSON here instead would add serde_json's
// parser to the build.

/// The rule as RRULE text, or empty when it is no rule.
#[wasm_bindgen]
pub fn recurrence_format(
    freq: &str,
    interval: u32,
    days: &[u8],
    until: &str,
    count: u32,
) -> String {
    rule_of(freq, interval, days, until, count)
        .map(|r| r.to_string())
        .unwrap_or_default()
}

/// The rule in the words the server's titles use, or empty when it is none.
#[wasm_bindgen]
pub fn recurrence_words(freq: &str, interval: u32, days: &[u8], until: &str, count: u32) -> String {
    rule_of(freq, interval, days, until, count)
        .map(|r| r.describe())
        .unwrap_or_default()
}

/// The YYYY-MM-DD days a series from `first` meets on from `near` to
/// `last`, as a JSON array.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn recurrence_dates(
    freq: &str,
    interval: u32,
    days: &[u8],
    until: &str,
    count: u32,
    first: &str,
    near: &str,
    last: &str,
) -> String {
    let (Some(rule), Some(first), Some(near), Some(last)) = (
        rule_of(freq, interval, days, until, count),
        day(first),
        day(near),
        day(last),
    ) else {
        return "[]".into();
    };
    let found: Vec<Value> = rule
        .dates(first, near, last)
        .map(|d| json!(ymd(d)))
        .collect();
    Value::Array(found).to_string()
}

/// How many occurrences of a series from `first` start before `date`.
#[wasm_bindgen]
pub fn recurrence_count_before(
    freq: &str,
    interval: u32,
    days: &[u8],
    until: &str,
    count: u32,
    first: &str,
    date: &str,
) -> u32 {
    match (
        rule_of(freq, interval, days, until, count),
        day(first),
        day(date),
    ) {
        (Some(rule), Some(first), Some(date)) => {
            u32::try_from(rule.count_before(first, date)).unwrap_or(u32::MAX)
        }
        _ => 0,
    }
}

/// The rule cut short before `date`, as RRULE text.
#[wasm_bindgen]
pub fn recurrence_ended_before(
    freq: &str,
    interval: u32,
    days: &[u8],
    until: &str,
    count: u32,
    date: &str,
) -> String {
    match (rule_of(freq, interval, days, until, count), day(date)) {
        (Some(rule), Some(date)) => rule.ended_before(date).to_string(),
        _ => String::new(),
    }
}

/// The first day from `date` on that the rule meets on, YYYY-MM-DD.
#[wasm_bindgen]
pub fn recurrence_aligned_day(
    freq: &str,
    interval: u32,
    days: &[u8],
    until: &str,
    count: u32,
    date: &str,
) -> String {
    match (rule_of(freq, interval, days, until, count), day(date)) {
        (Some(rule), Some(d)) => ymd(rule.aligned_day(d)),
        _ => date.into(),
    }
}

/// The rule moved `by` days, as a JSON `Rule`.
#[wasm_bindgen]
pub fn recurrence_shifted(
    freq: &str,
    interval: u32,
    days: &[u8],
    until: &str,
    count: u32,
    by: i32,
) -> String {
    rule_of(freq, interval, days, until, count)
        .map_or(Value::Null, |r| rule_json(&r.shifted(by.into())))
        .to_string()
}

/// A crash report (crash_report.ts) cut down to what may be sent, by the
/// rules the server applies again: the scrubbed report as JSON, or
/// `{"error": why}` when it cannot be sent at all.
#[wasm_bindgen]
pub fn crash_scrub(report: &str) -> String {
    let scrubbed = serde_json::from_str::<crash::CrashReport>(report)
        .map_err(|e| e.to_string())
        .and_then(crash::scrub);
    match scrubbed {
        Ok(report) => serde_json::to_string(&report).unwrap_or_default(),
        Err(why) => json!({ "error": why }).to_string(),
    }
}

/// Which of `titles`, one per line, are daily notes on the date `query`
/// names however it is written (dates/search.rs), as their indexes.
/// `order` is "mdy", "dmy" or empty.
#[wasm_bindgen]
pub fn daily_notes_on(query: &str, order: &str, titles: &str) -> Vec<u32> {
    let patterns = day_patterns(query, DateOrder::of_format(order));
    if patterns.is_empty() {
        return Vec::new();
    }
    titles
        .split('\n')
        .zip(0..)
        .filter(|(title, _)| daily_title_matches(title, &patterns))
        .map(|(_, i)| i)
        .collect()
}

type Refusals = (String, Rc<Vec<corrections::Refused>>);
thread_local! {
    /// The lists of the last question, which the next one mostly has too.
    static REFUSALS: RefCell<[Refusals; 2]> = RefCell::default();
}

/// `corrections::refused` for suggest_subject.ts, all but the last as JSON:
/// the refusals of the note and those elsewhere, the suggestion, and the
/// texts of the note beside it. What can't be read was not refused.
#[wasm_bindgen]
pub fn correction_refused(rows: &str, elsewhere: &str, proposed: &str, others: &str) -> bool {
    let Ok(proposed) = serde_json::from_str(proposed) else {
        return false;
    };
    let others: Vec<String> = serde_json::from_str(others).unwrap_or_default();
    let read = |place: usize, text: &str| {
        REFUSALS.with_borrow_mut(|kept| {
            let (of, list) = &mut kept[place];
            if of != text {
                *list = Rc::new(serde_json::from_str(text).unwrap_or_default());
                *of = text.to_string();
            }
            list.clone()
        })
    };
    corrections::refused(&read(0, rows), &read(1, elsewhere), &proposed, &others)
}

/// `corrections::asks_for` for sealed_corrections.ts, with the proposal as JSON.
#[wasm_bindgen]
pub fn correction_asked(typed: &str, proposed: &str) -> bool {
    serde_json::from_str(proposed).is_ok_and(|p| corrections::asks_for(typed, &p))
}

/// `corrections::names_differ` for suggest_subject.ts.
#[wasm_bindgen]
pub fn names_differ(a: &str, b: &str) -> bool {
    corrections::names_differ(a, b)
}

/// The places in `open`, the titles of open tasks, one per line, of those that
/// could be the task or event `title` (near_open.ts). All are folded, as
/// `Words::of` needs them.
#[wasm_bindgen]
pub fn near_open(title: &str, open: &str) -> Vec<u32> {
    let words = Words::of(title);
    open.split('\n')
        .enumerate()
        .filter(|(_, open)| task_words::same(open, title) || words.surely_near(&Words::of(open)))
        .filter_map(|(i, _)| u32::try_from(i).ok())
        .collect()
}

/// What goes of the memory note `note` with a request of `words`
/// (store/search.ts), as `{ always, picked }`; `picked` is null for a note
/// that goes whole.
#[wasm_bindgen]
pub fn memory_pick(note: &str, words: &str) -> String {
    json!({ "always": memory::always(note), "picked": memory::picked(note, words, |_| false) })
        .to_string()
}

/// `note_search::other_forms` for word_forms.ts, as a JSON object.
#[wasm_bindgen]
pub fn other_forms(query: &str) -> String {
    json!(note_search::other_forms(query)).to_string()
}

/// `plan::free_gaps` for today_timeline.ts, in whole milliseconds: `busy`
/// is flat (start, end) pairs, and the answer flat (at, length) pairs.
#[wasm_bindgen]
pub fn plan_free_gaps(from: f64, until: f64, busy: &[f64], pad: f64, min_length: f64) -> Vec<f64> {
    let busy: Vec<(i64, i64)> = busy
        .chunks_exact(2)
        .map(|pair| (pair[0] as i64, pair[1] as i64))
        .collect();
    plan::free_gaps(
        from as i64,
        until as i64,
        &busy,
        pad as i64,
        min_length as i64,
    )
    .iter()
    .flat_map(|gap| [gap.at as f64, gap.length as f64])
    .collect()
}

/// `plan::estimate` over whole numbers in any one unit.
#[wasm_bindgen]
pub fn plan_estimate(fallback: f64, samples: &[f64]) -> f64 {
    let samples: Vec<i64> = samples.iter().map(|s| *s as i64).collect();
    plan::estimate(fallback as i64, &samples) as f64
}

/// The reader step's request body as JSON, for device_loop.ts: the same
/// bytes the server's loop and the runner send for outside text.
#[wasm_bindgen]
pub fn reader_body(
    kind: &str,
    model: &str,
    source: &str,
    text: &str,
    asked: Option<String>,
) -> String {
    untrusted::reader_body(kind, model, source, text, asked.as_deref()).to_string()
}

/// The reader's answer as the notes the run with tools is given, or
/// nothing when it holds none.
#[wasm_bindgen]
pub fn reader_notes(answer: &str, source: &str) -> Option<String> {
    untrusted::reader_notes(answer, source)
}

/// A provider's error answer as JSON, for device_loop.ts: `message` for the
/// run's error, its `cause`, and `kind` and `request_id` for the log.
#[wasm_bindgen]
pub fn provider_error(
    name: &str,
    model: &str,
    anthropic: bool,
    status: u16,
    body: &str,
    request_id: Option<String>,
) -> String {
    let to = Endpoint {
        name,
        model,
        anthropic,
    };
    let error = provider_error::read(&to, status, body, None, request_id.as_deref());
    json!({
        "message": error.message,
        "cause": error.cause,
        "kind": error.kind,
        "request_id": error.request_id,
    })
    .to_string()
}

/// What the run with tools is given when the reader gave no notes.
#[wasm_bindgen]
pub fn reader_failed() -> String {
    untrusted::READER_FAILED.into()
}

/// `outputs`, a JSON array of texts; an unreadable one counts as none.
fn outputs_of(outputs: &str) -> Vec<String> {
    serde_json::from_str(outputs).unwrap_or_default()
}

/// A tool step's `arguments` (JSON) with `{{step N}}` filled from `outputs`
/// (a JSON array of texts), as JSON, for device_loop.ts: the arguments the
/// server checks the step's call against.
#[wasm_bindgen]
pub fn steps_fill(arguments: &str, outputs: &str) -> String {
    let arguments: Value = serde_json::from_str(arguments).unwrap_or_else(|_| json!({}));
    workflow_steps::fill(&arguments, &outputs_of(outputs)).to_string()
}

/// What an AI step's model is told, as the server and the runner tell it.
#[wasm_bindgen]
pub fn steps_ai_text(preamble: &str, instructions: &str, outputs: &str, prompt: &str) -> String {
    workflow_steps::ai_text(preamble, instructions, &outputs_of(outputs), prompt)
}

/// A finished run's reply from its steps' `outputs`.
#[wasm_bindgen]
pub fn steps_reply(outputs: &str) -> String {
    workflow_steps::reply(&outputs_of(outputs))
}

/// A run's error when the step after `outputs` stopped with `message`.
#[wasm_bindgen]
pub fn steps_stopped(outputs: &str, message: &str) -> String {
    workflow_steps::stopped(&outputs_of(outputs), message)
}

/// A run's `error` in at most `limit` characters, with its cause whole.
#[wasm_bindgen]
pub fn steps_shorten(error: &str, limit: usize) -> String {
    workflow_steps::shorten(error, limit)
}

/// `ink::anchor` for ink/layout.ts, as JSON.
#[wasm_bindgen]
pub fn ink_anchor(text: &str, start: u32, end: u32) -> String {
    serde_json::to_string(&ink::anchor(text, start as usize, end as usize)).unwrap_or_default()
}

/// `ink::reanchor`: [start, end, exact as 0 or 1], or nothing when the
/// anchor is not JSON or cannot be placed.
#[wasm_bindgen]
pub fn ink_reanchor(text: &str, anchor: &str) -> Vec<u32> {
    serde_json::from_str(anchor)
        .ok()
        .and_then(|a| ink::reanchor(text, &a))
        .map_or_else(Vec::new, |p| {
            vec![p.start as u32, p.end as u32, u32::from(p.exact)]
        })
}

/// Rows of x, y and pressure (negative for none); a row whose x is NaN ends
/// a stroke.
fn ink_rows(flat: &[f64]) -> Vec<Vec<ink::Point>> {
    let mut strokes = vec![Vec::new()];
    for r in flat.chunks_exact(3) {
        if r[0].is_nan() {
            strokes.push(Vec::new());
        } else if let Some(stroke) = strokes.last_mut() {
            stroke.push(ink::Point {
                x: r[0],
                y: r[1],
                pressure: (r[2] >= 0.0).then_some(r[2]),
            });
        }
    }
    strokes.retain(|s| !s.is_empty());
    strokes
}

/// `ink::to_text` and `ink::encode` for pixel strokes over `boxes` (rows of
/// left, right, top, em, line). JSON `{strokes, first, last}`: the encoded
/// strokes, counted from `first`, and the first and last character of
/// `boxes` they use, which is the range to anchor.
#[wasm_bindgen]
pub fn ink_encode(points: &[f64], boxes: &[f64], pin: bool) -> String {
    let mut text = ink::to_text(&ink_rows(points), &ink::CharBox::rows(boxes), pin);
    let chars = text.iter().flatten().map(|p| p.char);
    let (Some(first), Some(last)) = (chars.clone().min(), chars.max()) else {
        return String::new();
    };
    for p in text.iter_mut().flatten() {
        p.char -= first;
    }
    json!({ "strokes": ink::encode(&text), "first": first, "last": last }).to_string()
}

/// `ink::place`: rows of x, y and pressure (negative for none), a NaN row
/// between segments; nothing when `strokes` is not what `ink_encode` wrote.
#[wasm_bindgen]
pub fn ink_place(strokes: &str, boxes: &[f64], drawn_len: u32) -> Vec<f64> {
    let Some(text) = ink::decode(strokes) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for segment in ink::place(&text, &ink::CharBox::rows(boxes), drawn_len as usize) {
        if !out.is_empty() {
            out.extend([f64::NAN, f64::NAN, f64::NAN]);
        }
        for p in segment {
            out.extend([p.x, p.y, p.pressure.unwrap_or(-1.0)]);
        }
    }
    out
}

fn box_scale(stretch: bool) -> ink::BoxScale {
    if stretch {
        ink::BoxScale::Box
    } else {
        ink::BoxScale::Em
    }
}

/// `ink::to_box` and `ink::encode` for pixel strokes from a box's corner
/// (rows as for `ink_encode`); `stretch` keeps them as shares of the box,
/// otherwise in em. Empty when no point is left.
#[wasm_bindgen]
pub fn ink_encode_box(points: &[f64], width: f64, height: f64, em: f64, stretch: bool) -> String {
    let kept = ink::to_box(&ink_rows(points), width, height, em, box_scale(stretch));
    if kept.is_empty() {
        return String::new();
    }
    ink::encode(&kept)
}

/// `ink::place_box`: the factor the group was shrunk by, then rows as for
/// `ink_place`; nothing when `strokes` is not what `ink_encode_box` wrote.
#[wasm_bindgen]
pub fn ink_place_box(
    strokes: &str,
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    em: f64,
    stretch: bool,
) -> Vec<f64> {
    let Some(kept) = ink::decode(strokes) else {
        return Vec::new();
    };
    let (segments, fit) = ink::place_box(&kept, left, top, width, height, em, box_scale(stretch));
    let mut out = vec![fit];
    for (i, segment) in segments.into_iter().enumerate() {
        if i > 0 {
            out.extend([f64::NAN, f64::NAN, f64::NAN]);
        }
        for p in segment {
            out.extend([p.x, p.y, p.pressure.unwrap_or(-1.0)]);
        }
    }
    out
}

/// `estimate::task_estimate` for task_meta.ts. `titles` are the done
/// tasks' titles, one per line, newest first; for each, the minutes the
/// person said it took, the minutes of focus on it, from its scheduled
/// start to done, and its length, in whole minutes, NaN where it has none.
/// 0 when there is no estimate.
#[wasm_bindgen]
pub fn task_estimate(
    title: &str,
    titles: &str,
    actual: &[f64],
    focus: &[f64],
    elapsed: &[f64],
    lengths: &[f64],
) -> f64 {
    let some = |v: f64| (!v.is_nan()).then_some(v as i64);
    let done = titles
        .split('\n')
        .zip(actual.iter().zip(focus).zip(elapsed).zip(lengths))
        .filter_map(|(title, (((a, f), e), l))| {
            let minutes =
                estimate::actual_minutes(some(*a), some(*f).unwrap_or(0), some(*e), some(*l))?;
            Some((title, minutes))
        });
    estimate::task_estimate(title, done).unwrap_or(0) as f64
}

/// `estimate::bias` for task_meta.ts, with the done tasks as for
/// [`task_estimate`] plus each one's project id (one per line, empty for
/// none) and the length the person set (`estimated`, NaN for none).
/// Answers `[ratio, count, scope]`, scope 0 similar titles, 1 the project,
/// 2 all tasks; empty when there is nothing to say.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn task_bias(
    title: &str,
    project: &str,
    titles: &str,
    projects: &str,
    actual: &[f64],
    focus: &[f64],
    elapsed: &[f64],
    lengths: &[f64],
    estimated: &[f64],
) -> Vec<f64> {
    let some = |v: f64| (!v.is_nan()).then_some(v as i64);
    let done = titles
        .split('\n')
        .zip(projects.split('\n'))
        .zip(
            actual
                .iter()
                .zip(focus)
                .zip(elapsed)
                .zip(lengths)
                .zip(estimated),
        )
        .filter_map(|((title, project), ((((a, f), e), l), set))| {
            let actual =
                estimate::actual_minutes(some(*a), some(*f).unwrap_or(0), some(*e), some(*l))?;
            Some(estimate::Sample {
                title,
                project: (!project.is_empty()).then_some(project),
                estimated: some(*set)?,
                actual,
            })
        });
    let project = (!project.is_empty()).then_some(project);
    match estimate::bias(title, project, done) {
        Some(b) => {
            let scope = match b.scope {
                estimate::Scope::Similar => 0.0,
                estimate::Scope::Project => 1.0,
                estimate::Scope::All => 2.0,
            };
            vec![b.ratio, b.count as f64, scope]
        }
        None => vec![],
    }
}

/// JSON that a function takes; input it can't read finds nothing.
macro_rules! parsed {
    ($json:expr) => {
        serde_json::from_str($json).unwrap_or_default()
    };
}

/// `people::mentions`: `people` is a JSON array of `{id, names}`. Answers a
/// JSON array of ids.
#[wasm_bindgen]
pub fn people_mentions(line: &str, people: &str) -> String {
    let people: Vec<people::Person> = parsed!(people);
    json!(people::mentions(line, &people)).to_string()
}

/// The coloured runs of a fenced code block (markdown/highlight.rs) for
/// code_highlight.ts, flat as (from, to, kind) triples.
#[wasm_bindgen]
pub fn code_tokens(lang: &str, code: &str) -> Vec<u32> {
    let tokens = highlight::code_tokens(lang, code);
    if tokens.is_empty() {
        return Vec::new();
    }
    let units = Utf16Offsets::new(code);
    let unit = |byte: usize| u32::try_from(units.at(byte)).unwrap_or(u32::MAX);
    tokens
        .into_iter()
        .flat_map(|(r, kind)| [unit(r.start), unit(r.end), kind.index()])
        .collect()
}

/// `record_links::links`: the links the record `from` holds, from its
/// collection's `schema` and its `data` (JSON), as a JSON array of `Link`.
#[wasm_bindgen]
pub fn record_links(from: &str, schema: &str, data: &str) -> String {
    let read = |text: &str| serde_json::from_str::<Value>(text).unwrap_or_default();
    json!(record_links::links(from, &read(schema), &read(data))).to_string()
}

/// `record_links::found`: the `links` (a JSON array of `Link`) whose target
/// is in `targets`, a JSON object of each record found, by reference, with
/// its collection or null.
#[wasm_bindgen]
pub fn record_links_found(links: &str, targets: &str) -> String {
    json!(record_links::found(
        serde_json::from_str(links).unwrap_or_default(),
        &serde_json::from_str(targets).unwrap_or_default(),
    ))
    .to_string()
}

fn day(text: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(text, "%Y-%m-%d").ok()
}

fn ymd(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

/// `{freq, interval, days, until?, count?}`: days 0 for Monday, until
/// YYYY-MM-DD. An absent end is left out rather than null.
fn rule_json(rule: &Rule) -> Value {
    let mut out = json!({
        "freq": rule.freq.as_str(),
        "interval": rule.interval,
        "days": rule.days.iter().map(Weekday::num_days_from_monday).collect::<Vec<_>>(),
    });
    if let Some(until) = rule.until {
        out["until"] = json!(ymd(until));
    }
    if let Some(count) = rule.count {
        out["count"] = json!(count);
    }
    out
}

fn rule_of(freq: &str, interval: u32, days: &[u8], until: &str, count: u32) -> Option<Rule> {
    let mut days = days
        .iter()
        .map(|d| Weekday::try_from(*d).ok())
        .collect::<Option<Vec<_>>>()?;
    days.sort_by_key(Weekday::num_days_from_monday);
    days.dedup();
    Some(Rule {
        freq: Freq::parse(freq)?,
        interval,
        days,
        until: day(until),
        count: Some(count).filter(|n| *n > 0),
    })
}

/// UTF-16 offsets of a string's byte offsets.
struct Utf16Offsets {
    /// (byte offset, UTF-16 offset) at each character that is not ASCII.
    marks: Vec<(usize, usize)>,
}

impl Utf16Offsets {
    fn new(text: &str) -> Self {
        let mut marks = Vec::new();
        let mut shift = 0;
        for (at, ch) in text.char_indices() {
            if !ch.is_ascii() {
                shift += ch.len_utf8() - ch.len_utf16();
                marks.push((at + ch.len_utf8(), at + ch.len_utf8() - shift));
            }
        }
        Self { marks }
    }

    fn at(&self, byte: usize) -> usize {
        match self.marks.partition_point(|&(at, _)| at <= byte) {
            0 => byte,
            i => {
                let (at, unit) = self.marks[i - 1];
                unit + (byte - at)
            }
        }
    }
}
