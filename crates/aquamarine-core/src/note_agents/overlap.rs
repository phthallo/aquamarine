//! Shingle overlap for G17, the merge finder: how much of one note's text
//! is inside another's, by runs of five words. No embeddings.
use std::collections::HashSet;

use super::words;

const SHINGLE: usize = 5;

/// The five-word runs of `text`, lower case, in order. Comparing many
/// notes, read each note's once and compare the sets.
pub fn shingles(text: &str) -> Vec<String> {
    let words: Vec<String> = words(text)
        .into_iter()
        .map(|(_, w)| w.to_lowercase())
        .collect();
    words.windows(SHINGLE).map(|w| w.join(" ")).collect()
}

/// The share, from 0 to 1, of `a`'s five-word runs that `b` also has. A
/// text shorter than five words shares nothing.
pub fn shingle_overlap(a: &str, b: &str) -> f64 {
    let a = shingles(a);
    if a.is_empty() {
        return 0.0;
    }
    let b: HashSet<String> = shingles(b).into_iter().collect();
    let shared = a.iter().filter(|s| b.contains(*s)).count();
    shared as f64 / a.len() as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_note_inside_another_overlaps_wholly_and_case_and_marks_do_not_count() {
        let inner = "Book the Town Hall for the spring hackathon in March.";
        let outer =
            "Plans:\n- book the town hall, for the Spring Hackathon in march\n- order pizza";
        assert_eq!(shingle_overlap(inner, outer), 1.0);
        assert!(shingle_overlap(outer, inner) < 1.0);
        assert_eq!(shingle_overlap("too short", outer), 0.0);
        assert_eq!(
            shingle_overlap(inner, "nothing alike at all here today"),
            0.0
        );
    }
}
