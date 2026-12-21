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
    task_estimate_from(title, done).map(|(minutes, _)| minutes)
}

/// [`task_estimate`] with the number of similar tasks it read.
pub fn task_estimate_from<'a>(
    title: &str,
    done: impl IntoIterator<Item = (&'a str, i64)>,
) -> Option<(i64, usize)> {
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
    (samples.len() >= 2).then(|| (plan::estimate(0, &samples), samples.len()))
}

/// A done task as [`bias`] reads it: its title, project, the length the
/// person set and the minutes it took.
#[derive(Clone, Copy, Debug)]
pub struct Sample<'a> {
    pub title: &'a str,
    pub project: Option<&'a str>,
    pub estimated: i64,
    pub actual: i64,
}

/// Which done tasks a [`Bias`] was read from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    /// Tasks with a similar title.
    Similar,
    /// Tasks in the same project.
    Project,
    /// All the person's tasks.
    All,
}

impl Scope {
    pub fn code(self) -> &'static str {
        match self {
            Scope::Similar => "similar",
            Scope::Project => "project",
            Scope::All => "all",
        }
    }
}

/// How the time tasks took compares with the length set for them: the
/// median of taken ÷ set, and how many tasks it was read from.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bias {
    pub ratio: f64,
    pub count: usize,
    pub scope: Scope,
}

/// Fewest similar or same-project tasks a [`Bias`] is read from.
pub const BIAS_MIN_NARROW: usize = 5;
/// Fewest tasks a [`Bias`] over all tasks is read from.
pub const BIAS_MIN_ALL: usize = 10;
const BIAS_CLAMP: (f64, f64) = (0.5, 4.0);
/// A ratio inside this range is close enough to say nothing.
const BIAS_QUIET: (f64, f64) = (0.8, 1.25);

/// How long tasks like `title` in `project` really take against the length
/// set for them, from `done` (newest first): tasks with a similar title
/// once there are [`BIAS_MIN_NARROW`], else tasks in the same project once
/// there are as many, else all tasks once there are [`BIAS_MIN_ALL`]. Each
/// scope reads its newest [`MAX_SAMPLES`]. The ratio is clamped to 0.5–4;
/// none when it is between 0.8 and 1.25, or there are too few tasks.
pub fn bias<'a>(
    title: &str,
    project: Option<&str>,
    done: impl IntoIterator<Item = Sample<'a>>,
) -> Option<Bias> {
    let done: Vec<Sample> = done
        .into_iter()
        .filter(|s| s.estimated > 0 && s.actual > 0)
        .collect();
    let wanted = words(title);
    let pick = |keep: &dyn Fn(&Sample) -> bool| -> Vec<f64> {
        done.iter()
            .filter(|s| keep(s))
            .take(MAX_SAMPLES)
            .map(|s| s.actual as f64 / s.estimated as f64)
            .collect()
    };
    let similar_ones = pick(&|s| similar(&wanted, &words(s.title)));
    let in_project = pick(&|s| project.is_some() && s.project == project);
    let (ratios, scope) = if similar_ones.len() >= BIAS_MIN_NARROW {
        (similar_ones, Scope::Similar)
    } else if in_project.len() >= BIAS_MIN_NARROW {
        (in_project, Scope::Project)
    } else {
        let all = pick(&|_| true);
        if all.len() < BIAS_MIN_ALL {
            return None;
        }
        (all, Scope::All)
    };
    let ratio = median(&ratios).clamp(BIAS_CLAMP.0, BIAS_CLAMP.1);
    if (BIAS_QUIET.0..=BIAS_QUIET.1).contains(&ratio) {
        return None;
    }
    Some(Bias {
        ratio,
        count: ratios.len(),
        scope,
    })
}

/// `length` minutes scaled by `bias`, to the nearest 5 minutes, from 5
/// minutes to a day.
pub fn biased(length: i64, bias: &Bias) -> i64 {
    let minutes = (length as f64 * bias.ratio / 5.0).round() as i64 * 5;
    minutes.clamp(5, 24 * 60)
}

fn median(values: &[f64]) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let mid = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        (sorted[mid - 1] + sorted[mid]) / 2.0
    }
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

    fn sample(
        title: &'static str,
        project: Option<&'static str>,
        estimated: i64,
        actual: i64,
    ) -> Sample<'static> {
        Sample {
            title,
            project,
            estimated,
            actual,
        }
    }

    #[test]
    fn bias_reads_similar_titles_then_the_project_then_all_tasks() {
        let reviews = std::iter::repeat_n(sample("Weekly review", None, 30, 60), 5);
        let house = std::iter::repeat_n(sample("Paint fence", Some("house"), 60, 180), 5);
        let other = std::iter::repeat_n(sample("Email Sam", None, 20, 10), 10);
        let done: Vec<Sample> = reviews.chain(house).chain(other).collect();

        let similar_bias = bias("weekly reviews", Some("house"), done.clone()).unwrap();
        assert_eq!(
            (similar_bias.ratio, similar_bias.count, similar_bias.scope),
            (2.0, 5, Scope::Similar)
        );
        let project_bias = bias("Fix the gutter", Some("house"), done.clone()).unwrap();
        assert_eq!(
            (project_bias.ratio, project_bias.count, project_bias.scope),
            (3.0, 5, Scope::Project)
        );
        // 20 tasks: 10 at ½, 5 at 2 and 5 at 3, so the median is 1.25: quiet.
        assert_eq!(bias("Fix the gutter", None, done.clone()), None);
        let all_bias = bias("Fix the gutter", None, done[5..].iter().copied()).unwrap();
        assert_eq!(
            (all_bias.ratio, all_bias.count, all_bias.scope),
            (0.5, 15, Scope::All)
        );
    }

    #[test]
    fn bias_needs_enough_tasks_with_both_lengths() {
        let four = std::iter::repeat_n(sample("Weekly review", None, 30, 60), 4);
        let unset = std::iter::repeat_n(sample("Weekly review", None, 0, 60), 5);
        let done: Vec<Sample> = four.chain(unset).collect();
        assert_eq!(bias("Weekly review", None, done), None);
        let nine: Vec<Sample> = std::iter::repeat_n(sample("Call", None, 30, 90), 9).collect();
        assert_eq!(bias("Something else", None, nine), None);
    }

    #[test]
    fn bias_is_clamped_and_quiet_near_one() {
        let ratio = |actual: i64| {
            let done: Vec<Sample> =
                std::iter::repeat_n(sample("Weekly review", None, 10, actual), 5).collect();
            bias("Weekly review", None, done).map(|b| b.ratio)
        };
        assert_eq!(ratio(100), Some(4.0));
        assert_eq!(ratio(2), Some(0.5));
        assert_eq!(ratio(8), None);
        assert_eq!(ratio(12), None);
        assert_eq!(ratio(13), Some(1.3));
        let two = Bias {
            ratio: 2.3,
            count: 5,
            scope: Scope::Similar,
        };
        assert_eq!(biased(60, &two), 140);
    }
}
