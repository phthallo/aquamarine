//! The order of the notes that a search finds by its words and by meaning. It
//! was chosen by a trial with invented notes and questions: of 156 questions,
//! 138 had the right note in the first 10, and 95 by words alone.
use std::collections::HashSet;
use std::hash::Hash;

/// The most exact matches that come ahead of the first by meaning.
const EXACT: usize = 3;
/// The places filled before the best of words get theirs.
const BEFORE_WORDS: usize = 7;
const WORD_PLACES: usize = 3;

/// At most `limit` notes, each with whether meaning gave it its place. `exact`
/// are those of `words` that have the whole query; each list is best first.
/// `words` also follow all of `meaning`, which can lack notes.
pub fn order<T: Copy + Eq + Hash>(
    exact: &[T],
    meaning: &[T],
    words: &[T],
    limit: usize,
) -> Vec<(T, bool)> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |list: &[T], by_meaning: bool, most: usize, upto: usize| {
        let room = most.min(upto.min(limit).saturating_sub(found.len()));
        let new = list.iter().filter(|note| seen.insert(**note));
        found.extend(new.take(room).map(|note| (*note, by_meaning)));
    };
    add(exact, false, EXACT, limit);
    add(meaning, true, limit, BEFORE_WORDS);
    add(words, false, WORD_PLACES, limit);
    add(exact, false, limit, limit);
    add(meaning, true, limit, limit);
    add(words, false, limit, limit);
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_then_meaning_with_three_places_for_words() {
        let meaning: Vec<u32> = (1..=12).collect();
        let words = [30, 31, 2, 32, 33, 34, 35, 36];
        let ids = |exact: &[u32], meaning: &[u32], limit| -> Vec<u32> {
            let found = order(exact, meaning, &words, limit);
            found.into_iter().map(|(id, _)| id).collect()
        };
        assert_eq!(
            ids(&[30, 31, 32, 33], &meaning, 14),
            [30, 31, 32, 1, 2, 3, 4, 33, 34, 35, 5, 6, 7, 8]
        );
        // No exact match is lost to meaning.
        assert_eq!(
            ids(&[30, 31, 32, 33, 34, 35, 36], &meaning, 12),
            [30, 31, 32, 1, 2, 3, 4, 33, 34, 35, 36, 5]
        );
        assert_eq!(ids(&[], &meaning, 11), [1, 2, 3, 4, 5, 6, 7, 30, 31, 32, 8]);
        assert_eq!(ids(&[30], &meaning, 5), [30, 1, 2, 3, 4]);
        // Notes without vectors yet are still found.
        assert_eq!(ids(&[], &[2], 20), [2, 30, 31, 32, 33, 34, 35, 36]);
        assert_eq!(
            order(&[1], &[1, 2], &[1, 2, 3], 9),
            [(1, false), (2, true), (3, false)]
        );
    }
}
