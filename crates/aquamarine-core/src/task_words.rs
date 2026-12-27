//! Which titles could be of one task, by the words they share: for the server
//! before a run makes a task (`routes/ai/near_tasks.rs`), and for the app
//! before it makes one itself (clients/app/src/near_open.ts).
use std::collections::{BTreeSet, HashSet};
use std::sync::LazyLock;

/// Words that say nothing of which task it is.
static STOP: LazyLock<HashSet<&str>> = LazyLock::new(|| {
    "a an the to for of and or in on at with my your our his her their this that \
     it is be am are was me you we us by from about into up out off need needs must should have \
     has want some any someone somebody stuff thing things something new task tasks todo please remember today \
     tomorrow tonight next week weekend month day morning afternoon evening monday tuesday \
     wednesday thursday friday saturday sunday mon tue wed thu fri sat sun"
        .split_whitespace()
        .collect()
});
/// Verbs that many tasks start with. They count only when a title has no
/// other word: "Call the bank" is not near "Call mum".
static COMMON: LazyLock<HashSet<&str>> = LazyLock::new(|| {
    "do get go make call ring phone text email mail message buy send write ask \
     check see meet take bring find start finish add talk"
        .split_whitespace()
        .collect()
});

/// The words of a title that say which task it is.
pub struct Words {
    /// Each with whether it is a [`COMMON`] one.
    words: BTreeSet<(String, bool)>,
    /// The words with a number in them.
    numbers: BTreeSet<String>,
}

impl Words {
    /// `folded`: the title in lower case and without accents. The caller does
    /// that, as the tables for it would make the app's WebAssembly a tenth larger.
    pub fn of(folded: &str) -> Self {
        let split = folded.split(|c: char| !c.is_alphanumeric());
        let (numbers, words): (Vec<&str>, Vec<&str>) = split
            .filter(|word| !word.is_empty())
            .partition(|word| word.chars().any(|c| c.is_numeric()));
        let words = words
            .into_iter()
            .filter(|word| word.len() > 1 && !STOP.contains(word))
            .map(|word| {
                let stem = stem(word);
                let common = COMMON.contains(word) || COMMON.contains(stem.as_str());
                (stem, common)
            });
        Self {
            words: words.collect(),
            numbers: numbers.into_iter().map(str::to_owned).collect(),
        }
    }

    /// Whether an open task with the title `open` could be the new one with
    /// this title. Titles whose numbers differ are of different tasks.
    pub fn near(&self, open: &Self) -> bool {
        let number =
            !self.numbers.is_empty() && !open.numbers.is_empty() && self.numbers != open.numbers;
        let only_common = self.words.iter().all(|(_, common)| *common);
        !number
            && self.words.iter().any(|(word, common)| {
                (!common || only_common) && open.words.iter().any(|(other, _)| other == word)
            })
    }
}

/// Whether two titles are the same up to case and outer spaces.
pub fn same(one: &str, other: &str) -> bool {
    one.trim().to_lowercase() == other.trim().to_lowercase()
}

/// The word without the ending of an English plural or verb form, so that
/// "washing" and "wash" are one. Not always a word itself.
pub fn stem(word: &str) -> String {
    let cut = |end: &str, left: usize| {
        let stem = word.strip_suffix(end)?;
        (stem.chars().count() >= left).then_some(stem)
    };
    let stem = match cut("ies", 2) {
        Some(stem) => format!("{stem}y"),
        None if word.ends_with("ss") => word.to_string(),
        None => ["ing", "ed", "es", "s"]
            .iter()
            .find_map(|end| cut(end, 3))
            .unwrap_or(word)
            .to_string(),
    };
    let stem = match stem.strip_suffix('e') {
        Some(short) if short.chars().count() >= 3 => short.to_string(),
        _ => stem,
    };
    // "planned" and "plan", "call" and "calls".
    let mut last = stem.chars().rev();
    match (last.next(), last.next()) {
        (Some(a), Some(b)) if a == b && stem.chars().count() > 3 => {
            stem[..stem.len() - a.len_utf8()].to_string()
        }
        _ => stem,
    }
}
