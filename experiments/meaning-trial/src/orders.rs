//! The file with one line for each question, and the orders of the plan's
//! section 1 made from that file alone.
use std::collections::BTreeSet;
use std::fmt::Write;

use crate::exact::EXACT;

/// How many record ids of each way the file has.
pub const FIRST: usize = 20;
/// Where the best of words get their places: after this many records.
const BEFORE_WORDS: usize = 7;
const WORD_PLACES: usize = 3;

/// What one way of meaning (by section or by paragraph) said to a question.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Meaning {
    /// The place and closeness of the right record.
    pub place: Option<usize>,
    pub score: Option<f64>,
    /// The closeness of the best record, right or not.
    pub best: f64,
    pub ms: f64,
    pub first: Vec<String>,
    /// Merged with words by rank, from the whole lists.
    pub by_rank: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Row {
    /// "choose" or "report" for the first run's questions, "new" for the 30.
    pub part: String,
    pub kind: String,
    pub ask: String,
    pub right: Vec<String>,
    pub words_place: Option<usize>,
    pub words_score: Option<f64>,
    pub words_ms: f64,
    /// Whether the first record of words has every word of the question.
    pub words_all: bool,
    pub words: Vec<String>,
    pub exact: Vec<String>,
    /// The time to make the question's vector.
    pub vector_ms: f64,
    pub section: Meaning,
    pub paragraph: Option<Meaning>,
}

const MEANING: [&str; 6] = [
    "place",
    "score",
    "best_score",
    "ms",
    "first_20",
    "by_rank_first_20",
];
const COLUMNS: [&str; 12] = [
    "part",
    "kind",
    "question",
    "has_answer",
    "right",
    "words_place",
    "words_score",
    "words_ms",
    "words_all",
    "words_first_20",
    "exact",
    "vector_ms",
];

fn or_none(value: Option<impl ToString>) -> String {
    value.map_or("-".into(), |v| v.to_string())
}

fn ids(list: &[String]) -> String {
    if list.is_empty() {
        "-".into()
    } else {
        list.join(",")
    }
}

fn yes(is: bool) -> String {
    if is { "yes" } else { "no" }.into()
}

pub fn write(rows: &[Row]) -> String {
    let mut names: Vec<String> = COLUMNS.map(String::from).into();
    for unit in ["section", "paragraph"] {
        names.extend(MEANING.map(|name| format!("{unit}_{name}")));
    }
    let mut out = names.join("\t") + "\n";
    for row in rows {
        let mut cells = vec![
            row.part.clone(),
            row.kind.clone(),
            row.ask.clone(),
            yes(!row.right.is_empty()),
            ids(&row.right),
            or_none(row.words_place),
            or_none(row.words_score),
            row.words_ms.to_string(),
            yes(row.words_all),
            ids(&row.words),
            ids(&row.exact),
            row.vector_ms.to_string(),
        ];
        for meaning in [Some(&row.section), row.paragraph.as_ref()] {
            match meaning {
                None => cells.extend(MEANING.map(|_| "-".to_string())),
                Some(m) => cells.extend([
                    or_none(m.place),
                    or_none(m.score),
                    m.best.to_string(),
                    m.ms.to_string(),
                    ids(&m.first),
                    ids(&m.by_rank),
                ]),
            }
        }
        out += &(cells.join("\t") + "\n");
    }
    out
}

pub fn parse(text: &str) -> Vec<Row> {
    let some = |cell: &str| (cell != "-").then(|| cell.to_string());
    let ids = |cell: &str| -> Vec<String> {
        let list = some(cell).unwrap_or_default();
        let each = list.split(',').filter(|id| !id.is_empty());
        each.map(str::to_string).collect()
    };
    let number = |cell: &str| cell.parse::<f64>().expect("a number");
    let meaning = |cells: &[&str]| Meaning {
        place: some(cells[0]).map(|c| c.parse().expect("a place")),
        score: some(cells[1]).map(|c| number(&c)),
        best: number(cells[2]),
        ms: number(cells[3]),
        first: ids(cells[4]),
        by_rank: ids(cells[5]),
    };
    let lines = text.lines().skip(1);
    lines
        .map(|line| {
            let cells: Vec<&str> = line.split('\t').collect();
            assert_eq!(cells.len(), COLUMNS.len() + 2 * MEANING.len(), "{line}");
            Row {
                part: cells[0].into(),
                kind: cells[1].into(),
                ask: cells[2].into(),
                right: ids(cells[4]),
                words_place: some(cells[5]).map(|c| c.parse().expect("a place")),
                words_score: some(cells[6]).map(|c| number(&c)),
                words_ms: number(cells[7]),
                words_all: cells[8] == "yes",
                words: ids(cells[9]),
                exact: ids(cells[10]),
                vector_ms: number(cells[11]),
                section: meaning(&cells[12..18]),
                paragraph: (cells[20] != "-").then(|| meaning(&cells[18..24])),
            }
        })
        .collect()
}

pub fn read(file: &str) -> Vec<Row> {
    parse(&std::fs::read_to_string(file).unwrap_or_else(|e| panic!("{file}: {e}")))
}

/// The orders, the simplest first: of two that are as good, that one is chosen.
const ORDERS: [&str; 6] = [
    "words",
    "meaning",
    "by rank",
    "exact, then meaning",
    "words if all, else meaning",
    "exact, meaning, 3 places for words",
];

fn order(name: &str, row: &Row, meaning: &Meaning) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |list: &[String], most: usize, upto: usize| {
        let mut added = 0;
        for id in list {
            if added == most || out.len() == upto {
                break;
            }
            if !out.contains(id) {
                out.push(id.clone());
                added += 1;
            }
        }
    };
    match name {
        "words" => add(&row.words, FIRST, FIRST),
        "meaning" => add(&meaning.first, FIRST, FIRST),
        "by rank" => add(&meaning.by_rank, FIRST, FIRST),
        "exact, then meaning" => {
            add(&row.exact, EXACT, FIRST);
            add(&meaning.first, FIRST, FIRST);
        }
        "words if all, else meaning" if row.words_all => add(&row.words, FIRST, FIRST),
        "words if all, else meaning" => add(&meaning.first, FIRST, FIRST),
        "exact, meaning, 3 places for words" => {
            add(&row.exact, EXACT, FIRST);
            add(&meaning.first, FIRST, BEFORE_WORDS);
            add(&row.words, WORD_PLACES, FIRST);
            add(&meaning.first, FIRST, FIRST);
        }
        _ => unreachable!("{name}"),
    }
    out
}

/// How many of `rows` have a right record first, in 5 and in 10.
fn within(name: &str, rows: &[&Row], unit: fn(&Row) -> &Meaning) -> [usize; 3] {
    let place = |row: &&Row| {
        let order = order(name, row, unit(row));
        order.iter().position(|id| row.right.contains(id))
    };
    let places: Vec<usize> = rows.iter().filter_map(place).collect();
    [1, 5, 10].map(|most| places.iter().filter(|p| **p < most).count())
}

/// The cut-off below which a question counts as without an answer: as high as
/// it can be with under 2 in 100 of the others below it. With it how many are
/// below it of those without an answer, and of the others.
fn cut_off(rows: &[&Row], unit: fn(&Row) -> &Meaning) -> (f64, usize, usize) {
    let answered = rows.iter().filter(|row| !row.right.is_empty());
    let mut others: Vec<f64> = answered.map(|row| unit(row).best).collect();
    others.sort_by(f64::total_cmp);
    // The most that is under 2 in 100. The next one stays above the cut-off.
    let allowed = (others.len() * 2).saturating_sub(1) / 100;
    let cut = others.get(allowed).copied().unwrap_or(0.0);
    let (none, wrong) = below(rows, unit, cut);
    (cut, none, wrong)
}

fn below(rows: &[&Row], unit: fn(&Row) -> &Meaning, cut: f64) -> (usize, usize) {
    let under = rows.iter().filter(|row| unit(row).best < cut);
    let (none, others): (Vec<&Row>, Vec<&Row>) = under.partition(|row| row.right.is_empty());
    (none.len(), others.len())
}

/// Whether a cut-off is worth having: at least half, and under 2 in 100.
fn good(rows: &[&Row], (none, wrong): (usize, usize)) -> bool {
    let without = rows.iter().filter(|row| row.right.is_empty()).count();
    without > 0 && none * 2 >= without && wrong * 100 < (rows.len() - without) * 2
}

pub fn report(rows: &[Row]) -> String {
    let mut out = String::new();
    unit_report(&mut out, "section", rows, |row| &row.section);
    if rows.iter().all(|row| row.paragraph.is_some()) {
        unit_report(&mut out, "paragraph", rows, |row| {
            row.paragraph.as_ref().unwrap()
        });
    } else {
        out += "\nBy paragraph: not run (--paragraphs).\n";
    }
    out
}

fn unit_report(out: &mut String, name: &str, rows: &[Row], unit: fn(&Row) -> &Meaning) {
    let part = |part: &str| -> Vec<&Row> { rows.iter().filter(|r| r.part == part).collect() };
    let answered = |rows: &[&'_ Row]| -> Vec<Row> {
        let all = rows.iter().filter(|r| !r.right.is_empty());
        all.map(|r| (*r).clone()).collect()
    };
    let parts = ["choose", "report", "new"].map(part);
    let asked = [0, 1, 2].map(|n| answered(&parts[n]));
    let asked: Vec<Vec<&Row>> = asked.iter().map(|rows| rows.iter().collect()).collect();
    let _ = writeln!(
        out,
        "\n==== Meaning by {name}: right record first / in 5 / in 10\n\n{:<36}{:<18}{:<18}30 new",
        "", "chosen on", "other half"
    );
    let _ = writeln!(
        out,
        "{:<36}{:<18}{:<18}of {}",
        "questions with an answer",
        format!("of {}", asked[0].len()),
        format!("of {}", asked[1].len()),
        asked[2].len()
    );
    let mut best: Option<([usize; 3], &str)> = None;
    for order in ORDERS {
        let _ = write!(out, "{order:<36}");
        for (n, rows) in asked.iter().enumerate() {
            let [first, five, ten] = within(order, rows, unit);
            // The first 10 decide, then the first 5, then the first.
            if n == 0 && best.is_none_or(|(most, _)| [ten, five, first] > most) {
                best = Some(([ten, five, first], order));
            }
            let _ = write!(out, "{:<18}", format!("{first:>3} {five:>3} {ten:>3}"));
        }
        *out = out.trim_end().to_string() + "\n";
    }
    let chosen = best.expect("an order").1;
    let _ = writeln!(out, "Chosen on the first half: {chosen}");

    let _ = writeln!(out, "\nThe 30 new ones by kind, first / in 5 / in 10");
    let kinds: BTreeSet<&str> = asked[2].iter().map(|r| r.kind.as_str()).collect();
    for kind in kinds {
        let rows: Vec<&Row> = asked[2]
            .iter()
            .filter(|r| r.kind == kind)
            .copied()
            .collect();
        for order in ORDERS {
            let [first, five, ten] = within(order, &rows, unit);
            let _ = writeln!(
                out,
                "  {kind:<21}{order:<36}{first:>3} {five:>3} {ten:>3} of {}",
                rows.len()
            );
        }
    }

    let all: Vec<&Row> = rows.iter().collect();
    let without = |rows: &[&Row]| rows.iter().filter(|r| r.right.is_empty()).count();
    let said = |rows: &[&Row], (none, wrong): (usize, usize)| {
        let count = without(rows);
        format!(
            "{none} of {count} without an answer, {wrong} of {} others",
            rows.len() - count
        )
    };
    let _ = writeln!(out, "\nCut-off on closeness, by {name}");
    let (cut, none, wrong) = cut_off(&all, unit);
    if good(&all, (none, wrong)) {
        let _ = writeln!(out, "  {cut:.4} marks {}", said(&all, (none, wrong)));
        let (cut, none, wrong) = cut_off(&parts[0], unit);
        let _ = writeln!(
            out,
            "  Chosen on one half only: {cut:.4} marks {}",
            said(&parts[0], (none, wrong))
        );
        for (name, rows) in [("the other half", &parts[1]), ("the 30 new", &parts[2])] {
            let _ = writeln!(out, "    on {name}: {}", said(rows, below(rows, unit, cut)));
        }
    } else {
        let _ = writeln!(
            out,
            "  None marks half of the questions without an answer and under 2 in 100 of the others.\n  \
             The nearest, {cut:.4}, marks {}",
            said(&all, (none, wrong))
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(ids: &str) -> Vec<String> {
        ids.split(' ')
            .filter(|id| !id.is_empty())
            .map(str::to_string)
            .collect()
    }

    fn row() -> Row {
        Row {
            part: "choose".into(),
            kind: "words".into(),
            ask: "Who?".into(),
            right: list("w3"),
            words_place: Some(3),
            words_score: Some(0.5),
            words_ms: 1.25,
            words: list("w1 m1 w2 w3 w4"),
            exact: list("e1 m2"),
            vector_ms: 90.0,
            section: Meaning {
                best: 0.875,
                first: list("m1 m2 m3 m4 m5 m6 m7 m8 m9"),
                by_rank: list("m1 w1"),
                ..Meaning::default()
            },
            ..Row::default()
        }
    }

    #[test]
    fn a_file_reads_back_as_it_was_written() {
        let mut both = row();
        both.right.clear();
        both.words_place = None;
        both.paragraph = Some(both.section.clone());
        let rows = [row(), both];
        assert_eq!(parse(&write(&rows)), rows);
    }

    #[test]
    fn each_order_is_the_plans() {
        let mut row = row();
        let of = |name: &str, row: &Row| order(name, row, &row.section).join(" ");
        assert_eq!(
            of("exact, then meaning", &row),
            "e1 m2 m1 m3 m4 m5 m6 m7 m8 m9"
        );
        assert_eq!(
            of("exact, meaning, 3 places for words", &row),
            "e1 m2 m1 m3 m4 m5 m6 w1 w2 w3 m7 m8 m9"
        );
        assert!(of("words if all, else meaning", &row).starts_with("m1 m2"));
        row.words_all = true;
        assert!(of("words if all, else meaning", &row).starts_with("w1 m1"));
        assert_eq!(of("by rank", &row), "m1 w1");
    }

    #[test]
    fn a_cut_off_keeps_under_2_in_100_of_the_others() {
        let with = |right: &str, best: f64| Row {
            right: list(right),
            section: Meaning {
                best,
                ..Meaning::default()
            },
            ..Row::default()
        };
        // 100 with an answer from 0.80 up, 4 without.
        let mut rows: Vec<Row> = (0..100)
            .map(|n| with("a", 0.8 + f64::from(n) / 1e3))
            .collect();
        rows.extend([0.7, 0.75, 0.8005, 0.95].map(|best| with("", best)));
        let all: Vec<&Row> = rows.iter().collect();
        let (cut, none, wrong) = cut_off(&all, |r| &r.section);
        assert_eq!((cut, none, wrong), (0.801, 3, 1));
        assert!(good(&all, (none, wrong)));
        assert!(!good(&all, (1, 1)) && !good(&all, (3, 2)));
    }
}
