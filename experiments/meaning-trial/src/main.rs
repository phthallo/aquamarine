mod data;
mod exact;
#[cfg(feature = "model")]
mod model;
mod orders;
mod second;
mod storage;
mod ways;

use std::collections::BTreeMap;
use std::time::Instant;

use data::{Question, Set};

/// The most memory this process has had, in MB.
pub fn peak_mb() -> f64 {
    kb("self", "VmHWM:") / 1024.0
}

pub fn kb(process: &str, field: &str) -> f64 {
    let status = std::fs::read_to_string(format!("/proc/{process}/status")).unwrap_or_default();
    let line = status.lines().find_map(|line| line.strip_prefix(field));
    line.and_then(|line| line.split_whitespace().next()?.parse().ok())
        .unwrap_or(0.0)
}

pub fn middle(mut taken: Vec<f64>) -> f64 {
    taken.sort_by(f64::total_cmp);
    taken[taken.len() / 2]
}

/// How one way did: for each question, the place of the first right record,
/// and what tells whether there is an answer at all.
struct Way {
    name: String,
    places: Vec<Option<usize>>,
    found: Vec<usize>,
    /// The higher, the surer that there is no answer.
    doubt: Vec<f64>,
}

impl Way {
    fn new(name: &str) -> Self {
        Self {
            name: name.into(),
            places: Vec::new(),
            found: Vec::new(),
            doubt: Vec::new(),
        }
    }

    fn add(&mut self, question: &Question, order: &[usize], doubt: f64) {
        self.places
            .push(order.iter().position(|n| question.right.contains(n)));
        self.found.push(order.len());
        self.doubt.push(doubt);
    }
}

fn table(set: &Set, ways: &[Way]) {
    let mut kinds: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (n, question) in set
        .questions
        .iter()
        .enumerate()
        .filter(|(_, q)| !q.right.is_empty())
    {
        kinds.entry(&question.kind).or_default().push(n);
        kinds.entry("~ all with an answer").or_default().push(n);
    }
    for way in ways {
        println!("\n{}: first / in 5 / in 10 of", way.name);
        for (kind, of) in &kinds {
            let within = |most: usize| {
                of.iter()
                    .filter(|n| way.places[**n].is_some_and(|p| p < most))
                    .count()
            };
            println!(
                "  {kind:<22} {:>3} {:>3} {:>3} of {}",
                within(1),
                within(5),
                within(10),
                of.len()
            );
        }
        let none: Vec<usize> = (0..set.questions.len())
            .filter(|n| set.questions[*n].right.is_empty())
            .collect();
        let empty = none.iter().filter(|n| way.found[**n] == 0).count();
        println!(
            "  nothing found for {empty} of {} without an answer",
            none.len()
        );
        for limit in [0.2, 0.34, 0.5, 0.67, 1.0] {
            let doubted = |n: &usize| way.doubt[*n] >= limit;
            let right = none.iter().filter(|n| doubted(n)).count();
            let all = set.questions.len() - none.len();
            let wrong = (0..set.questions.len())
                .filter(|n| !set.questions[*n].right.is_empty() && doubted(n))
                .count();
            println!(
                "  doubt from {limit}: {right} of {} without an answer, and {wrong} of {all} that have one",
                none.len()
            );
        }
    }
}

fn losses(set: &Set, ways: &[Way]) {
    for way in ways {
        println!("\n{} doesn't have first:", way.name);
        for (question, place) in set.questions.iter().zip(&way.places) {
            if !question.right.is_empty() && *place != Some(0) {
                let place = place.map_or("not found".into(), |p| format!("at {}", p + 1));
                println!("  {:<16} {}: {place}", question.kind, question.ask);
            }
        }
    }
}

fn run(name: &str, set: &Set) {
    println!(
        "\n==== {name}: {} records, {} questions",
        set.records.len(),
        set.questions.len()
    );
    let mut words = Way::new("words");
    let mut again = Way::new("words, sorted again");
    let mut taken = Vec::new();
    #[allow(unused_mut)]
    let mut orders = Vec::new();
    for question in &set.questions {
        let from = Instant::now();
        let (order, absent) = ways::words(&set.records, &question.ask);
        taken.push(from.elapsed().as_secs_f64() * 1e3);
        words.add(question, &order, absent);
        again.add(
            question,
            &ways::sorted_again(&set.records, &question.ask, &order),
            absent,
        );
        orders.push(order);
    }
    #[allow(unused_mut)]
    let mut ways = vec![words, again];
    println!(
        "word search: middle {:.1} ms for a question, one thread, peak {:.0} MB",
        middle(taken),
        peak_mb()
    );
    #[cfg(feature = "model")]
    ways.extend(with_model(set, &orders));
    table(set, &ways);
    losses(set, &ways);
}

#[cfg(feature = "model")]
fn with_model(set: &Set, orders: &[Vec<usize>]) -> Vec<Way> {
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("model");
    let from = Instant::now();
    let model = match model::Model::load(&folder) {
        Ok(model) => {
            println!("loaded in {:?}", from.elapsed());
            if let Ok(sum) = model::checksum(&folder.join("model.onnx")) {
                println!("model.onnx: {sum}");
            }
            model
        }
        Err(e) => {
            println!("NOT RUN: meaning, and both together: {e}");
            return Vec::new();
        }
    };
    let mut out = Vec::new();
    for by_section in [false, true] {
        let unit = if by_section { "sections" } else { "paragraphs" };
        let from = Instant::now();
        let (mut vectors, mut of) = (Vec::new(), Vec::new());
        for (n, record) in set.records.iter().enumerate() {
            for passage in ways::passages(record, by_section) {
                vectors.push(model.vector("passage: ", &passage).expect("a vector"));
                of.push(n);
            }
        }
        println!(
            "{unit}: {} vectors of {} records in {:?}, peak {:.0} MB",
            vectors.len(),
            set.records.len(),
            from.elapsed(),
            peak_mb()
        );
        let names = [
            "meaning",
            "meaning, sorted again",
            "both",
            "both, sorted again",
        ];
        let mut ways = names.map(|name| Way::new(&format!("{name} ({unit})")));
        let mut taken = Vec::new();
        for (question, words) in set.questions.iter().zip(orders) {
            let from = Instant::now();
            let asked = model.vector("query: ", &question.ask).expect("a vector");
            let scores: Vec<f32> = vectors.iter().map(|v| storage::dot(&asked, v)).collect();
            let best = ways::by_best(&scores, &of);
            taken.push(from.elapsed().as_secs_f64() * 1e3);
            let doubt = f64::from(1.0 - best[0].1);
            let meaning: Vec<usize> = best.into_iter().map(|(n, _)| n).collect();
            let both = ways::joined(&[words, &meaning]);
            for (way, order) in ways.iter_mut().step_by(2).zip([&meaning, &both]) {
                way.add(question, order, doubt);
            }
            for (way, order) in ways.iter_mut().skip(1).step_by(2).zip([&meaning, &both]) {
                way.add(
                    question,
                    &ways::sorted_again(&set.records, &question.ask, order),
                    doubt,
                );
            }
        }
        println!("{unit}: middle {:.1} ms for a question", middle(taken));
        out.extend(ways);
    }
    out
}

/// How many passages the notes of the trial have.
fn sizes() {
    let set = data::new_questions();
    for by_section in [false, true] {
        let count: usize = set
            .records
            .iter()
            .map(|r| ways::passages(r, by_section).len())
            .sum();
        println!(
            "{} records, by section {by_section}: {count} passages, {:.2} each",
            set.records.len(),
            count as f64 / set.records.len() as f64
        );
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["search"] => {
            run("present questions", &data::present_questions());
            run("new questions", &data::new_questions());
            sizes();
        }
        ["second", ref flags @ ..] => second::run(second::Flags::read(flags)),
        ["memory", ref flags @ ..] => second::memory(second::Flags::read(flags)),
        ["orders", file] => print!("{}", orders::report(&orders::read(file))),
        ["storage", "fill", count] => storage::fill(count.parse().expect("a number")),
        ["storage", way, count] => storage::measure(way, count.parse().expect("a number")),
        _ => eprintln!(
            "meaning-trial second [--paragraphs] [--stand-in] | memory [--stand-in] | orders FILE | search | storage fill COUNT | storage bytes|small|pgvector|hnsw COUNT"
        ),
    }
}
