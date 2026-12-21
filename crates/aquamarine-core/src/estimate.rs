//! Task estimates: how long an open task is likely to take, read from the
//! done tasks like it. Autoplan (server `routes/tasks.rs`) uses one as the
//! length of a task that has none, and the task editor
//! (`clients/app/src/views/task_meta.ts`, through aquamarine-wasm) shows
//! the same number in its Duration field.

use crate::plan;
use crate::typo;

/// The most similar done tasks one estimate reads, newest first.
pub const MAX_SAMPLES: usize = 20;
/// The longest start-to-done time read as time spent on a task with no
/// length.
pub const MAX_ELAPSED_UNSIZED: i64 = 2 * 60;

/// Words too common to tell two tasks apart.
const COMMON: &[&str] = &[
    "a", "an", "and", "at", "for", "from", "in", "my", "of", "on", "or", "the", "to", "with",
];

/// How many minutes a done task took, from what was recorded: the minutes
/// the person gave, else the focus time on it, else the time from its
/// scheduled start to done when that is at most twice its length
/// ([`MAX_ELAPSED_UNSIZED`] with none); past that, the task waited rather
/// than took that long. The planned length alone is never read as time
/// taken.
pub fn actual_minutes(
    recorded: Option<i64>,
    focus: i64,
    started_to_done: Option<i64>,
    length: Option<i64>,
) -> Option<i64> {
    if let Some(minutes) = recorded.filter(|m| *m > 0) {
        return Some(minutes);
    }
    if focus > 0 {
        return Some(focus);
    }
    let cap = length
        .filter(|m| *m > 0)
        .map_or(MAX_ELAPSED_UNSIZED, |m| m * 2);
    started_to_done.filter(|m| (1..=cap).contains(m))
}

/// The words of a title that tell tasks apart: lower case, split at
/// anything not a letter or digit, without common words and numbers, and a
/// plural's final "s" dropped.
pub fn words(title: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for word in title
        .split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
    {
        if word.is_empty()
            || word.chars().all(|c| c.is_ascii_digit())
            || COMMON.contains(&word.as_str())
        {
            continue;
        }
        let word = match word.strip_suffix('s') {
            Some(stem) if stem.chars().count() >= 3 && !stem.ends_with('s') => stem.to_string(),
            _ => word,
        };
        if !found.contains(&word) {
            found.push(word);
        }
    }
    found
}

/// Whether two words are the same allowing for a typo: one edit in a word
/// of five letters or more.
fn same_word(a: &str, b: &str) -> bool {
    a == b || (a.chars().count() >= 5 && b.chars().count() >= 5 && typo::distance(a, b, 1) <= 1)
}

/// Whether two titles' `words` name the same kind of task: they share more
/// than half the words of the longer one.
pub fn similar(a: &[String], b: &[String]) -> bool {
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let shared = a
        .iter()
        .filter(|w| b.iter().any(|v| same_word(w, v)))
        .count();
    shared * 2 > a.len().max(b.len())
}

/// The estimate for a task titled `title`, in minutes, from `done`: the
/// titles of done tasks and the minutes each took, newest first. The median
/// of the most recent `MAX_SAMPLES` similar ones, once there are two;
/// otherwise none.
pub fn task_estimate<'a>(
    title: &str,
    done: impl IntoIterator<Item = (&'a str, i64)>,
) -> Option<i64> {
    let wanted = words(title);
    if wanted.is_empty() {
        return None;
    }
    let samples: Vec<i64> = done
        .into_iter()
        .filter(|(other, _)| similar(&wanted, &words(other)))
        .map(|(_, minutes)| minutes)
        .take(MAX_SAMPLES)
        .collect();
    (samples.len() >= 2).then(|| plan::estimate(0, &samples))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_given_minutes_then_focus_then_start_to_done() {
        assert_eq!(actual_minutes(Some(40), 25, Some(90), Some(30)), Some(40));
        assert_eq!(actual_minutes(None, 25, Some(90), Some(30)), Some(25));
        assert_eq!(actual_minutes(None, 0, Some(50), Some(30)), Some(50));
        assert_eq!(actual_minutes(None, 0, Some(90), None), Some(90));
    }

    #[test]
    fn never_reads_the_planned_length_as_time_taken() {
        assert_eq!(actual_minutes(None, 0, None, Some(30)), None);
        // Done before it started: not a working stretch.
        assert_eq!(actual_minutes(None, 0, Some(-5), Some(30)), None);
    }

    #[test]
    fn ignores_a_task_ticked_long_after_its_start() {
        // A 1 h task at 09:00 ticked at 20:00, and one with no length.
        assert_eq!(actual_minutes(None, 0, Some(11 * 60), Some(60)), None);
        assert_eq!(actual_minutes(None, 0, Some(11 * 60), None), None);
        assert_eq!(actual_minutes(None, 0, Some(120), Some(60)), Some(120));
        assert_eq!(actual_minutes(None, 0, Some(121), Some(60)), None);
    }

    #[test]
    fn matches_titles_written_differently() {
        let done = [
            ("Weekly review", 40),
            ("weekly reviews", 50),
            ("Wekly review 12", 45),
            ("Review the budget", 90),
            ("Call mum", 10),
        ];
        let probe = |title: &str| task_estimate(title, done.iter().map(|(t, m)| (*t, *m)));
        assert_eq!(probe("Do the weekly review"), Some(45));
        assert_eq!(probe("weekly review"), Some(45));
        // One similar task is not enough to go on.
        assert_eq!(probe("Call mum back"), None);
        assert_eq!(probe("Plant tomatoes"), None);
        assert_eq!(probe("the"), None);
    }

    #[test]
    fn reads_only_the_most_recent_samples() {
        let done: Vec<(&str, i64)> = std::iter::repeat_n(("Inbox zero", 10), MAX_SAMPLES)
            .chain(std::iter::repeat_n(("Inbox zero", 99), 30))
            .collect();
        assert_eq!(task_estimate("Inbox zero", done), Some(10));
    }
}
