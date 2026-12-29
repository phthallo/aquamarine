//! The second run: every question by words and by meaning, into one file, and
//! then the orders made from that file.
use std::collections::HashMap;
use std::fmt::Write;
use std::io::Write as _;
use std::path::Path;
use std::time::Instant;

use crate::data::{self, Record};
use crate::exact::Asked;
use crate::orders::{self, FIRST, Meaning, Row};
use crate::{kb, middle, storage, ways};

/// How many numbers the model's vectors have.
const WIDTH: usize = 384;
/// About as long as the longest passage that is indexed.
const LONGEST: usize = 1_200;

#[derive(Clone, Copy, Default)]
pub struct Flags {
    paragraphs: bool,
    stand_in: bool,
}

impl Flags {
    pub fn read(args: &[&str]) -> Self {
        let mut flags = Self::default();
        for arg in args {
            match *arg {
                "--paragraphs" => flags.paragraphs = true,
                "--stand-in" => flags.stand_in = true,
                _ => stop(&format!("{arg} is not a flag: --paragraphs, --stand-in")),
            }
        }
        flags
    }
}

fn stop(why: &str) -> ! {
    eprintln!("NOT RUN: {why}");
    std::process::exit(1)
}

/// What makes the vectors.
enum Maker {
    #[cfg(feature = "model")]
    Model(Box<crate::model::Model>),
    /// Vectors from hashed words, to try everything else without the model.
    StandIn,
}

#[cfg(feature = "model")]
fn load() -> Maker {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("model");
    for name in ["model.onnx", "tokenizer.json"] {
        let file = folder.join(name);
        // A page or a pointer saved in place of the file is far smaller.
        match std::fs::metadata(&file) {
            Err(e) => stop(&format!("{}: {e}", file.display())),
            Ok(about) if about.len() < 1_000_000 => stop(&format!(
                "{} is under 1 MB: not the real file",
                file.display()
            )),
            Ok(_) => {}
        }
    }
    match crate::model::Model::load(&folder) {
        Ok(model) => Maker::Model(Box::new(model)),
        Err(e) => stop(&format!("the model doesn't load: {e}")),
    }
}

#[cfg(not(feature = "model"))]
fn load() -> Maker {
    stop("built without the model: add --features model, or --stand-in to try the rest")
}

impl Maker {
    fn new(flags: Flags) -> Self {
        if flags.stand_in {
            Self::StandIn
        } else {
            load()
        }
    }

    #[cfg_attr(not(feature = "model"), allow(unused_variables))]
    fn vector(&self, prefix: &str, text: &str) -> Vec<f32> {
        match self {
            #[cfg(feature = "model")]
            Self::Model(model) => match model.vector(prefix, text) {
                Ok(vector) => vector,
                Err(e) => stop(&format!("no vector for {text:?}: {e}")),
            },
            Self::StandIn => stand_in(text),
        }
    }

    /// Stops a run of minutes at its start when the vectors can't be right.
    fn check(&self) {
        let asked = self.vector("query: ", "Where is the garden hose?");
        let near = self.vector("passage: ", "The garden hose is in the shed.");
        let far = self.vector("passage: ", "Interest rates rose in autumn.");
        let length = storage::dot(&asked, &asked);
        if asked.len() != WIDTH || (length - 1.0).abs() > 0.01 {
            stop(&format!(
                "vectors of {} numbers, length {length}",
                asked.len()
            ));
        }
        let (near, far) = (storage::dot(&asked, &near), storage::dot(&asked, &far));
        eprintln!("check: a right passage is {near:.3} close, another {far:.3}");
        if near <= far {
            stop("the wrong passage is as close as the right one: is it the right model?");
        }
    }
}

fn stand_in(text: &str) -> Vec<f32> {
    let mut vector = vec![0.0_f32; WIDTH];
    for word in text.split(|c: char| !c.is_alphanumeric()) {
        if word.is_empty() {
            continue;
        }
        let word = word.to_lowercase();
        // FNV-1a, which is the same on every machine.
        let hash = word.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
        });
        let sign = if hash >> 63 == 0 { 1.0 } else { -1.0 };
        vector[(hash % WIDTH as u64) as usize] += sign;
    }
    let length = storage::dot(&vector, &vector).sqrt().max(f32::EPSILON);
    vector.into_iter().map(|v| v / length).collect()
}

/// What the plan's container would need: a process that has only the model.
/// It runs as a process of its own, as the notes and vectors of the trial
/// would count too.
pub fn memory(flags: Flags) {
    let start = kb("self", "VmRSS:");
    let from = Instant::now();
    let maker = Maker::new(flags);
    let loaded = from.elapsed().as_secs_f64();
    let mb = |field: &str| kb("self", field) / 1024.0;
    if start == 0.0 {
        println!("Memory: not measured, this system has no /proc.");
        return;
    }
    println!("Memory of a process with only the model:");
    println!(
        "  at the peak while loading ({loaded:.1} s): {:.0} MB",
        mb("VmHWM:")
    );
    println!("  at rest after loading: {:.0} MB", mb("VmRSS:"));
    let longest = "The boiler man came and found nothing wrong. ".repeat(LONGEST / 45);
    for (name, prefix, text) in [
        (
            "one question",
            "query: ",
            "Which nuts are dangerous for my daughter?",
        ),
        (
            "one passage of 1,200 characters",
            "passage: ",
            longest.as_str(),
        ),
    ] {
        // Writing 5 there makes the peak start again from what is used now.
        let again = std::fs::write("/proc/self/clear_refs", "5").is_ok();
        let vector = maker.vector(prefix, text);
        assert_eq!(vector.len(), WIDTH);
        let note = if again { "" } else { " (with the loading)" };
        println!(
            "  at the peak for {name}{note}: {:.0} MB, then at rest {:.0} MB",
            mb("VmHWM:"),
            mb("VmRSS:")
        );
    }
}

/// Runs `memory` before this process loads anything.
fn measured(flags: Flags) -> String {
    let mut command = std::process::Command::new(std::env::current_exe().expect("this program"));
    command.arg("memory");
    if flags.stand_in {
        command.arg("--stand-in");
    }
    match command.stderr(std::process::Stdio::inherit()).output() {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => stop("the process that measures memory failed"),
    }
}

/// The vectors of every passage, and the record each is of. `made` keeps
/// them by text: a section of one paragraph is that paragraph.
fn index(
    maker: &Maker,
    records: &[Record],
    by_section: bool,
    made: &mut HashMap<String, Vec<f32>>,
) -> (Vec<Vec<f32>>, Vec<usize>) {
    let unit = if by_section { "sections" } else { "paragraphs" };
    let (mut texts, mut of) = (Vec::new(), Vec::new());
    for (n, record) in records.iter().enumerate() {
        for passage in ways::passages(record, by_section) {
            texts.push(passage);
            of.push(n);
        }
    }
    let todo = |made: &HashMap<String, Vec<f32>>, texts: &[String]| -> usize {
        let new = texts.iter().filter(|text| !made.contains_key(*text));
        new.map(String::len).sum()
    };
    let all = todo(made, &texts);
    let from = Instant::now();
    let (mut done, mut told) = (0, Instant::now());
    let mut vectors = Vec::new();
    for (n, text) in texts.iter().enumerate() {
        if !made.contains_key(text) {
            made.insert(text.clone(), maker.vector("passage: ", text));
            done += text.len();
        }
        vectors.push(made[text].clone());
        if told.elapsed().as_secs() >= 5 {
            told = Instant::now();
            let left = from.elapsed().as_secs_f64() * (all.saturating_sub(done)) as f64
                / done.max(1) as f64;
            eprintln!(
                "{unit}: {} of {}, about {left:.0} s left",
                n + 1,
                texts.len()
            );
        }
    }
    eprintln!(
        "{unit}: {} in {:.0} s",
        texts.len(),
        from.elapsed().as_secs_f64()
    );
    (vectors, of)
}

fn ms(from: Instant) -> f64 {
    (from.elapsed().as_secs_f64() * 1e6).round() / 1e3
}

fn by_meaning(
    asked: &[f32],
    (vectors, of): &(Vec<Vec<f32>>, Vec<usize>),
    right: &[usize],
    words: &[usize],
    ids: impl Fn(&[usize]) -> Vec<String>,
) -> Meaning {
    let from = Instant::now();
    let scores: Vec<f32> = vectors.iter().map(|v| storage::dot(asked, v)).collect();
    let order = ways::by_best(&scores, of);
    let ms = ms(from);
    let place = order.iter().position(|(n, _)| right.contains(n));
    let order_ids: Vec<usize> = order.iter().map(|(n, _)| *n).collect();
    Meaning {
        place: place.map(|p| p + 1),
        score: place.map(|p| f64::from(order[p].1)),
        best: f64::from(order[0].1),
        ms,
        first: ids(&order_ids),
        by_rank: ids(&ways::joined(&[words, &order_ids])),
    }
}

pub fn run(flags: Flags) {
    let start = Instant::now();
    let name = if flags.stand_in { "stand-in" } else { "second" };
    let mut report = String::new();
    if flags.stand_in {
        report +=
            "STAND-IN: vectors from hashed words. Nothing here says anything about meaning.\n\n";
    }
    eprintln!("measuring memory");
    report += &measured(flags);
    let from = Instant::now();
    let maker = Maker::new(flags);
    let _ = writeln!(report, "\nLoaded in {:.1} s", from.elapsed().as_secs_f64());
    #[cfg(feature = "model")]
    if !flags.stand_in {
        for file in ["model.onnx", "tokenizer.json"] {
            let path = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("model")
                .join(file);
            match crate::model::checksum(&path) {
                Ok(sum) => _ = writeln!(report, "{file}: {sum}"),
                Err(e) => stop(&e.to_string()),
            }
        }
    }
    maker.check();

    let (set, first) = data::second_run();
    let records = &set.records;
    let mut made = HashMap::new();
    let from = Instant::now();
    let sections = index(&maker, records, true, &mut made);
    let _ = writeln!(
        report,
        "{} records, {} sections in {:.0} s, one thread",
        records.len(),
        sections.0.len(),
        from.elapsed().as_secs_f64()
    );
    let from = Instant::now();
    let paragraphs = flags
        .paragraphs
        .then(|| index(&maker, records, false, &mut made));
    if let Some((vectors, _)) = &paragraphs {
        let _ = writeln!(
            report,
            "{} paragraphs in {:.0} s more, as some are a whole section",
            vectors.len(),
            from.elapsed().as_secs_f64()
        );
    }

    eprintln!("asking {} questions", set.questions.len());
    let ids = |order: &[usize]| -> Vec<String> {
        order
            .iter()
            .take(FIRST)
            .map(|n| records[*n].key.clone())
            .collect()
    };
    let mut rows = Vec::new();
    for (n, question) in set.questions.iter().enumerate() {
        let from = Instant::now();
        let (words, _) = ways::words(records, &question.ask);
        let words_ms = ms(from);
        let asked = Asked::new(&question.ask);
        let place = words.iter().position(|n| question.right.contains(n));
        let from = Instant::now();
        let vector = maker.vector("query: ", &question.ask);
        let vector_ms = ms(from);
        let meaning = |of| by_meaning(&vector, of, &question.right, &words, ids);
        rows.push(Row {
            part: match n {
                n if n >= first => "new",
                n if n % 2 == 0 => "choose",
                _ => "report",
            }
            .into(),
            kind: question.kind.clone(),
            ask: question.ask.clone(),
            right: ids(&question.right),
            words_place: place.map(|p| p + 1),
            words_score: place.map(|p| asked.share(&records[words[p]])),
            words_ms,
            words_all: words
                .first()
                .is_some_and(|n| asked.share(&records[*n]) >= 1.0),
            exact: ids(&asked.records(records, &words)),
            words: ids(&words),
            vector_ms,
            section: meaning(&sections),
            paragraph: paragraphs.as_ref().map(meaning),
        });
    }
    let time = |of: fn(&Row) -> f64| middle(rows.iter().map(of).collect());
    let _ = writeln!(
        report,
        "Middle of a question: words {:.1} ms, its vector {:.1} ms, comparing by section {:.1} ms",
        time(|r| r.words_ms),
        time(|r| r.vector_ms),
        time(|r| r.section.ms)
    );

    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("out");
    std::fs::create_dir_all(&folder)
        .unwrap_or_else(|e| stop(&format!("{}: {e}", folder.display())));
    let save = |file: &str, text: &str| {
        let path = folder.join(file);
        std::fs::write(&path, text).unwrap_or_else(|e| stop(&format!("{}: {e}", path.display())));
        path
    };
    let table = save(&format!("{name}.tsv"), &orders::write(&rows));
    // From the file, so that `orders` gives the same later without the model.
    report += &orders::report(&orders::read(&table.to_string_lossy()));
    let _ = writeln!(
        report,
        "\nThe whole run: {:.0} s",
        start.elapsed().as_secs_f64()
    );
    let text = save(&format!("{name}.txt"), &report);
    print!("{report}");
    let _ = std::io::stdout().flush();
    eprintln!("written: {} and {}", table.display(), text.display());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_second_run_has_its_notes_and_questions() {
        let (set, first) = data::second_run();
        assert_eq!((first, set.questions.len()), (156, 186));
        let new = &set.questions[first..];
        let of = |kind: &str| new.iter().filter(|q| q.kind == kind).count();
        assert_eq!(of("long"), 20);
        assert_eq!(of("new, no answer"), 6);
        assert_eq!(of("new, other language"), 4);
        for question in new {
            assert_eq!(question.right.is_empty(), question.kind == "new, no answer");
        }
        let long = set.records.iter().filter(|r| r.key.starts_with("long_"));
        let sections: Vec<usize> = long.map(|r| ways::passages(r, true).len()).collect();
        assert!(sections.len() >= 12 && sections.iter().all(|n| (5..=17).contains(n)));
    }

    #[test]
    fn the_stand_in_finds_shared_words() {
        Maker::StandIn.check();
        assert_eq!(stand_in("Oil, van"), stand_in("van oil"));
    }
}
