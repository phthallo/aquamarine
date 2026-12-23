//! Typo tolerance for words people write quickly. The client reads days
//! with this code too (crates/aquamarine-wasm); its `fuzzy.ts` uses the
//! same distance for names.

pub const WEEKDAYS: [&str; 7] = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
];

/// Edits from `a` to `b`, a swap of two neighbours counting as one; any
/// value over `max` means "more than `max`".
pub fn distance(a: &str, b: &str, max: usize) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    if a.len().abs_diff(b.len()) > max {
        return max + 1;
    }
    let mut d = vec![vec![0usize; b.len() + 1]; a.len() + 1];
    for (i, row) in d.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in d[0].iter_mut().enumerate() {
        *cell = j;
    }
    for i in 1..=a.len() {
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut v = (d[i - 1][j] + 1)
                .min(d[i][j - 1] + 1)
                .min(d[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                v = v.min(d[i - 2][j - 2] + 1);
            }
            d[i][j] = v;
        }
    }
    d[a.len()][b.len()]
}

/// The day or "tomorrow" a lowercase word written with a typo stands for:
/// "fridy", "firday", "tomorow", "2moro". Not a real word a typo away
/// ("sundae", "frida"), a plural, or a word as close to two days.
pub fn day(word: &str) -> Option<&'static str> {
    match word {
        "2moro" | "2morro" | "2morrow" | "2mrw" | "tmrrw" | "tomoz" => return Some("tomorrow"),
        "wensday" | "wendsday" | "wenesday" => return Some("wednesday"),
        "sundae" | "sundry" | "sunray" | "sunway" | "sunay" | "sunda" | "sundar" | "monda"
        | "munday" | "manday" | "frida" | "thursby" | "thurstan" | "saturnal" | "saturity"
        | "tomorrower" => {
            return None;
        }
        _ => {}
    }
    if word.ends_with('s') {
        return None;
    }
    let mut close: Vec<(usize, &'static str)> = WEEKDAYS
        .iter()
        .chain(&["tomorrow"])
        .filter_map(|&day| {
            let n = word.chars().count().min(day.len());
            let allow = if n >= 7 {
                2
            } else if n >= 4 {
                1
            } else {
                0
            };
            if allow == 0 || word == day || !word.starts_with(&day[..1]) {
                return None;
            }
            let d = distance(word, day, allow);
            (d <= allow).then_some((d, day))
        })
        .collect();
    close.sort();
    match close.as_slice() {
        [(d, day), rest @ ..] if rest.first().is_none_or(|(e, _)| e > d) => Some(day),
        _ => None,
    }
}
