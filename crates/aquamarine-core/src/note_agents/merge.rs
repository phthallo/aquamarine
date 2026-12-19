//! G17, the merge finder, and G20, homes and tags: which titles and tags
//! name the same thing, what one note adds to another when they merge, the
//! links to rewrite, and where a note with no home belongs. No model.
use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::{LineKind, lines, words};
use crate::markdown::{self, file_name, note_link, note_path_title};
use crate::typo;

/// A word this long or longer may be a letter off.
const MIN_TYPO_WORD: usize = 5;

/// A title as merges compare it: lower case, punctuation as spaces, runs of
/// space as one.
pub fn title_key(title: &str) -> String {
    words(title)
        .into_iter()
        .map(|(_, w)| w.to_lowercase().replace(['\'', '’'], ""))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Whether two words are one written two ways: a plural, or for words of 5
/// letters or more with the same first letter, one letter off. Words with
/// digits must match exactly.
fn same_word(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    if a.chars().any(|c| c.is_ascii_digit()) || b.chars().any(|c| c.is_ascii_digit()) {
        return false;
    }
    if plural_of(a, b) || plural_of(b, a) {
        return true;
    }
    a.chars().count().min(b.chars().count()) >= MIN_TYPO_WORD
        && a.chars().next() == b.chars().next()
        && typo::distance(a, b, 1) == 1
}

/// `many` is the plural of `one`: "notes", "boxes", "parties".
fn plural_of(one: &str, many: &str) -> bool {
    if one.chars().count() < 3 {
        return false;
    }
    many.strip_suffix('s') == Some(one)
        || many.strip_suffix("es") == Some(one)
        || one
            .strip_suffix('y')
            .is_some_and(|stem| many.strip_suffix("ies") == Some(stem))
}

/// Whether two titles name the same note or task: the same words, case,
/// punctuation and spacing aside, with at most one word written another
/// way (a plural or a typo). Different numbers never match, so "Week 1"
/// is not "Week 2".
pub fn same_title(a: &str, b: &str) -> bool {
    let (a, b) = (title_key(a), title_key(b));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b {
        return true;
    }
    let (a, b): (Vec<&str>, Vec<&str>) = (a.split(' ').collect(), b.split(' ').collect());
    if a.len() != b.len() {
        return false;
    }
    let differ: Vec<(&str, &str)> = a
        .iter()
        .zip(&b)
        .filter(|(x, y)| x != y)
        .map(|(x, y)| (*x, *y))
        .collect();
    differ.len() == 1 && same_word(differ[0].0, differ[0].1)
}

/// A tag as merges compare it: lower case, without `#`, and without the
/// `-`, `_`, `.` and spaces people write between its words.
pub fn tag_key(tag: &str) -> String {
    tag.trim()
        .trim_start_matches('#')
        .to_lowercase()
        .chars()
        .filter(|c| !matches!(c, '-' | '_' | '.' | ' '))
        .collect()
}

/// Whether two tags are one tag written two ways: case, separators, a
/// plural, or one letter off for tags of 5 letters or more. Tags whose
/// digits differ are kept apart ("q1", "q2").
pub fn near_tags(a: &str, b: &str) -> bool {
    let (a, b) = (tag_key(a), tag_key(b));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let digits = |s: &str| s.chars().filter(char::is_ascii_digit).collect::<String>();
    if digits(&a) != digits(&b) {
        return false;
    }
    a == b || same_word(&a, &b)
}

/// A workspace tag and how many records carry it.
#[derive(Clone, Debug, Deserialize)]
pub struct TagUse {
    pub name: String,
    pub uses: i64,
}

/// One tag folded into another.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct TagMerge {
    pub from: String,
    pub into: String,
}

/// Merges for each group of near-duplicate tags in `tags` (oldest first):
/// the most-used tag of a group stays, the oldest on a tie, and each other
/// one is merged into it.
pub fn tag_merges(tags: &[TagUse]) -> Vec<TagMerge> {
    let mut group: Vec<usize> = (0..tags.len()).collect();
    fn root(group: &mut [usize], i: usize) -> usize {
        let mut at = i;
        while group[at] != at {
            group[at] = group[group[at]];
            at = group[at];
        }
        at
    }
    for i in 0..tags.len() {
        for j in i + 1..tags.len() {
            if near_tags(&tags[i].name, &tags[j].name) {
                let (a, b) = (root(&mut group, i), root(&mut group, j));
                group[a.max(b)] = a.min(b);
            }
        }
    }
    let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
    for i in 0..tags.len() {
        let r = root(&mut group, i);
        groups.entry(r).or_default().push(i);
    }
    let mut roots: Vec<usize> = groups.keys().copied().collect();
    roots.sort_unstable();
    let mut out = Vec::new();
    for r in roots {
        let members = &groups[&r];
        if members.len() < 2 {
            continue;
        }
        // Most used; the first (oldest) wins a tie.
        let keep = *members
            .iter()
            .max_by(|a, b| tags[**a].uses.cmp(&tags[**b].uses).then(b.cmp(a)))
            .expect("a group has members");
        for &i in members {
            if i != keep {
                out.push(TagMerge {
                    from: tags[i].name.clone(),
                    into: tags[keep].name.clone(),
                });
            }
        }
    }
    out
}

/// A line as merges compare it: no list marker or checkbox, lower case,
/// words only.
fn line_key(line: &str) -> String {
    let mut rest = line.trim();
    for marker in [
        "- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "- ", "* ", "+ ",
    ] {
        if let Some(r) = rest.strip_prefix(marker) {
            rest = r;
            break;
        }
    }
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 && rest[digits..].starts_with(". ") {
        rest = &rest[digits + 2..];
    }
    title_key(rest)
}

/// What one note gives another when they merge.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Merged {
    /// The surviving note's body with the moved lines after it.
    pub body: String,
    /// How many lines moved.
    pub moved: usize,
}

/// `into` with the lines of `from` it does not have yet, in their order,
/// after a blank line. A line it has already (list marker, case and
/// punctuation aside) stays behind, and so does `from`'s frontmatter and a
/// first heading that only repeats a title. A code block moves whole, or
/// not at all when `into` has it.
pub fn merge_body(into: &str, from: &str, titles: &[&str]) -> Merged {
    let have: HashSet<String> = into
        .lines()
        .map(line_key)
        .filter(|k| !k.is_empty())
        .collect();
    let title_keys: HashSet<String> = titles.iter().map(|t| title_key(t)).collect();
    let mut kept: Vec<&str> = Vec::new();
    let mut moved = 0;
    let mut first_text = true;
    let lines = lines(from);
    let mut i = 0;
    while i < lines.len() {
        let (line, kind) = lines[i];
        match kind {
            LineKind::Frontmatter => {
                i += 1;
                continue;
            }
            LineKind::Code => {
                let start = i;
                while i < lines.len() && lines[i].1 == LineKind::Code {
                    i += 1;
                }
                let block: Vec<&str> = lines[start..i].iter().map(|(l, _)| *l).collect();
                if !into.contains(&block.join("\n")) {
                    // The lines inside its fences.
                    moved += block.len().saturating_sub(2).max(1);
                    kept.extend(block);
                }
                first_text = false;
                continue;
            }
            _ => {}
        }
        i += 1;
        let key = line_key(line.trim_start_matches('#'));
        if line.trim().is_empty() {
            if kept.last().is_some_and(|l| !l.trim().is_empty()) {
                kept.push("");
            }
            continue;
        }
        let repeats_title = first_text && kind == LineKind::Heading && title_keys.contains(&key);
        first_text = false;
        if repeats_title || (!key.is_empty() && have.contains(&line_key(line))) {
            continue;
        }
        kept.push(line);
        moved += 1;
    }
    while kept.last().is_some_and(|l| l.trim().is_empty()) {
        kept.pop();
    }
    if moved == 0 {
        return Merged {
            body: into.to_string(),
            moved: 0,
        };
    }
    let head = into.trim_end();
    let body = if head.is_empty() {
        format!("{}\n", kept.join("\n"))
    } else {
        format!("{head}\n\n{}\n", kept.join("\n"))
    };
    Merged { body, moved }
}

/// `body` with each link to the note titled `from` pointing at the note
/// titled `to` instead: `[[From]]`, `[[From|words]]`, `[[From#Heading]]`,
/// `![[From]]`, and Markdown links to its file, `[words](Folder/From.md)`,
/// which get `to`'s path from `folders` (top first). The words a reader
/// sees stay. With the count of links rewritten, or `None` when there were
/// none.
pub fn relink(body: &str, from: &str, to: &str, folders: &[String]) -> Option<(String, usize)> {
    let from_key = from.trim().to_lowercase();
    let from_file = file_name(from.trim()).to_lowercase();
    if from_key.is_empty() || to.trim().is_empty() {
        return None;
    }
    let doc = markdown::parse(body);
    let code = doc.code().to_vec();
    let mut edits: Vec<(std::ops::Range<usize>, String)> = Vec::new();
    for link in doc.wikilinks() {
        let open = if link.embed { 3 } else { 2 };
        let inner = &body[link.range.start + open..link.range.end - 2];
        let (target, alias) = match inner.split_once('|') {
            Some((t, a)) => (t, Some(a)),
            None => (inner, None),
        };
        let (name, heading) = match target.split_once('#') {
            Some((n, h)) => (n, Some(h)),
            None => (target, None),
        };
        if name.trim().to_lowercase() != from_key {
            continue;
        }
        let mut text = String::from(if link.embed { "![[" } else { "[[" });
        text.push_str(to.trim());
        if let Some(h) = heading {
            text.push('#');
            text.push_str(h);
        }
        if let Some(a) = alias {
            text.push('|');
            text.push_str(a);
        }
        text.push_str("]]");
        edits.push((link.range.clone(), text));
    }
    // Markdown links: `[label](href)` outside code whose file is `from`'s.
    let path = {
        let folders: Vec<&str> = folders.iter().map(String::as_str).collect();
        let link = note_link("x", &folders, to.trim());
        link[link.find("](").map_or(0, |at| at + 2)..link.len() - 1].to_string()
    };
    let mut at = 0;
    while let Some(found) = body[at..].find("](") {
        let open = at + found + 2;
        at = open;
        let Some(close) = body[open..].find(')') else {
            break;
        };
        let href = &body[open..open + close];
        if code.iter().any(|r| r.contains(&open)) || href.contains(char::is_whitespace) {
            continue;
        }
        let names_from = note_path_title(href).is_some_and(|t| {
            let t = t.to_lowercase();
            t == from_file || markdown::without_copy_number(&t) == Some(from_file.as_str())
        });
        if names_from {
            edits.push((open..open + close, path.clone()));
        }
    }
    if edits.is_empty() {
        return None;
    }
    edits.sort_by_key(|(r, _)| r.start);
    let mut out = String::with_capacity(body.len());
    let mut copied = 0;
    let mut count = 0;
    for (range, text) in edits {
        if range.start < copied {
            continue;
        }
        out.push_str(&body[copied..range.start]);
        out.push_str(&text);
        copied = range.end;
        count += 1;
    }
    out.push_str(&body[copied..]);
    Some((out, count))
}

/// Words too common to say what a note is about.
const COMMON: &[&str] = &[
    "the", "and", "for", "with", "that", "this", "from", "have", "has", "was", "are", "were",
    "will", "but", "not", "you", "your", "our", "out", "all", "can", "about", "into", "then",
    "than", "them", "they", "there", "their", "what", "when", "which", "who", "how", "its", "also",
    "just", "some", "more", "any", "one", "two", "get", "got", "need", "needs", "todo", "note",
    "notes",
];

/// The words that say what a note is about: 3 letters or more, not common,
/// lower case, a plural's "s" dropped.
fn topic_words(title: &str, body: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    for text in [title, body] {
        for (_, w) in words(text) {
            let w = w.to_lowercase();
            if w.chars().count() < 3
                || w.chars().all(|c| c.is_ascii_digit())
                || COMMON.contains(&w.as_str())
            {
                continue;
            }
            let w = match w.strip_suffix('s') {
                Some(stem) if stem.chars().count() >= 3 && !stem.ends_with('s') => stem.to_string(),
                _ => w,
            };
            out.insert(w);
        }
    }
    out
}

/// A note a home may be found among.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Neighbour {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    /// The folder it is in, or none at the top level.
    #[serde(default)]
    pub folder: Option<String>,
}

/// Where a note with no home could go.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Home {
    /// The folder most of its closest notes share.
    pub folder: Option<String>,
    /// Ids of the notes to link to, closest first.
    pub related: Vec<String>,
}

/// Shared topic words needed before two notes count as close.
const MIN_SHARED: usize = 3;
/// Dice overlap of topic words needed before two notes count as close.
const MIN_CLOSE: f64 = 0.2;
/// Close notes a folder is chosen from.
const NEAREST: usize = 5;
/// Close notes that must share a folder before it is suggested.
const FOLDER_AGREES: usize = 2;
/// Notes it links to at most.
const RELATED: usize = 3;

/// A home for the note `title`/`body` among `others`: the folder that at
/// least 2 of its 5 closest notes share and more of them share than any
/// other, and links to its 3 closest. Closeness is the overlap of topic
/// words in title and body. Nothing close: an empty home.
pub fn suggest_home(title: &str, body: &str, others: &[Neighbour]) -> Home {
    Homes::new(others).suggest("", title, body)
}

/// The notes homes are found among, with their topic words read once, for
/// finding homes for many notes.
pub struct Homes<'n> {
    notes: &'n [Neighbour],
    words: Vec<HashSet<String>>,
}

impl<'n> Homes<'n> {
    pub fn new(notes: &'n [Neighbour]) -> Self {
        Self {
            notes,
            words: notes
                .iter()
                .map(|n| topic_words(&n.title, &n.body))
                .collect(),
        }
    }

    /// [`suggest_home`] for the note `id`, which is never its own neighbour.
    pub fn suggest(&self, id: &str, title: &str, body: &str) -> Home {
        let mine = topic_words(title, body);
        if mine.is_empty() {
            return Home::default();
        }
        let close: Vec<(f64, &Neighbour)> = self
            .notes
            .iter()
            .zip(&self.words)
            .filter(|(other, _)| id.is_empty() || other.id != id)
            .filter_map(|(other, theirs)| {
                let shared = mine.intersection(theirs).count();
                let score = 2.0 * shared as f64 / (mine.len() + theirs.len()) as f64;
                (shared >= MIN_SHARED && score >= MIN_CLOSE).then_some((score, other))
            })
            .collect();
        home_of(close)
    }
}

fn home_of(mut close: Vec<(f64, &Neighbour)>) -> Home {
    close.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.id.cmp(&b.1.id)));
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for (_, other) in close.iter().take(NEAREST) {
        let Some(folder) = other.folder.as_deref() else {
            continue;
        };
        match counts.iter_mut().find(|(f, _)| *f == folder) {
            Some((_, n)) => *n += 1,
            None => counts.push((folder, 1)),
        }
    }
    let best = counts.iter().map(|(_, n)| *n).max().unwrap_or(0);
    let leaders: Vec<&str> = counts
        .iter()
        .filter(|(_, n)| *n == best)
        .map(|(f, _)| *f)
        .collect();
    let folder = (best >= FOLDER_AGREES && leaders.len() == 1).then(|| leaders[0].to_string());
    Home {
        folder,
        related: close
            .iter()
            .take(RELATED)
            .map(|(_, o)| o.id.clone())
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_match_as_people_retype_them() {
        // (a, b, same)
        let table = [
            ("Venue options", "Venue options", true),
            ("Venue options", "  venue   OPTIONS ", true),
            ("Venue options", "Venue options.", true),
            ("Venue options", "Venue: options", true),
            ("Venue option", "Venue options", true),
            ("Party ideas", "Party idea", true),
            ("Party", "Parties", true),
            ("Venue optoins", "Venue options", true),
            ("Catering quotes", "Caterng quotes", true),
            ("Don't forget", "Dont forget", true),
            ("Week 1 notes", "Week 2 notes", false),
            ("Budget 2025", "Budget 2026", false),
            ("Fix bug A", "Fix bug B", false),
            ("Call mum", "Call mom", false),
            ("Venue options", "Venue options list", false),
            ("Venue options", "Catering options", false),
            ("Venue options", "Menu options", false),
            ("", "", false),
            ("Draft", "Graft", false),
        ];
        for (a, b, same) in table {
            assert_eq!(same_title(a, b), same, "{a:?} {b:?}");
            assert_eq!(same_title(b, a), same, "{b:?} {a:?}");
        }
    }

    #[test]
    fn tags_match_across_case_separators_plurals_and_typos() {
        let table = [
            ("meeting", "Meeting", true),
            ("meeting", "#meeting", true),
            ("to-read", "toread", true),
            ("to-read", "to_read", true),
            ("to-read", "To Read", true),
            ("meeting", "meetings", true),
            ("recipe", "recipes", true),
            ("box", "boxes", true),
            ("party", "parties", true),
            ("project", "projcet", true),
            ("research", "reserch", true),
            ("q1", "q2", false),
            ("2025", "2026", false),
            ("work", "word", false),
            ("cat", "car", false),
            ("idea", "ideal", false),
            ("travel", "gravel", false),
            ("design", "designer", false),
            ("", "a", false),
        ];
        for (a, b, near) in table {
            assert_eq!(near_tags(a, b), near, "{a:?} {b:?}");
            assert_eq!(near_tags(b, a), near, "{b:?} {a:?}");
        }
    }

    #[test]
    fn the_most_used_tag_of_a_group_stays_and_the_oldest_wins_a_tie() {
        let tags = |list: &[(&str, i64)]| -> Vec<TagUse> {
            list.iter()
                .map(|(n, u)| TagUse {
                    name: n.to_string(),
                    uses: *u,
                })
                .collect()
        };
        let merges = tag_merges(&tags(&[
            ("meeting", 2),
            ("recipe", 1),
            ("meetings", 9),
            ("meetngs", 1),
            ("recipes", 1),
            ("q1", 4),
            ("q2", 4),
        ]));
        let pairs: Vec<(&str, &str)> = merges
            .iter()
            .map(|m| (m.from.as_str(), m.into.as_str()))
            .collect();
        assert_eq!(
            pairs,
            [
                ("meeting", "meetings"),
                ("meetngs", "meetings"),
                ("recipes", "recipe")
            ]
        );
    }

    #[test]
    fn a_merge_moves_only_what_the_survivor_lacks() {
        let into = "# Venue options\n\n- Town Hall, 200 people\n- Library\n";
        let from = "---\ntags: [venue]\n---\n# Venue options\n\n* town hall, 200 people.\n- Scout hall\n\n```\nquote: 400\n```\n";
        let merged = merge_body(into, from, &["Venue options"]);
        assert_eq!(
            merged.body,
            "# Venue options\n\n- Town Hall, 200 people\n- Library\n\n- Scout hall\n\n```\nquote: 400\n```\n"
        );
        assert_eq!(merged.moved, 2);
        // Nothing new: the body stays as it is.
        let same = merge_body(into, "- library\n\n- TOWN HALL 200 people", &[]);
        assert_eq!((same.body.as_str(), same.moved), (into, 0));
        // A code block the survivor has stays behind whole.
        let code = merge_body("```\nx\n```\n", "```\nx\n```\n", &[]);
        assert_eq!(code.moved, 0);
        // Into an empty note.
        assert_eq!(merge_body("", "Hello there", &[]).body, "Hello there\n");
    }

    #[test]
    fn links_to_the_merged_note_point_at_the_survivor() {
        let body = "See [[Venue notes]], [[venue notes|the venues]] and [[Venue notes#Prices]].\n\
                    ![[Venue notes]]\n[list](Plans/Venue%20notes.md) and `[[Venue notes]]`\n\
                    [[Venue notes 2]] stays.";
        let (out, count) =
            relink(body, "Venue notes", "Venue options", &["Events".into()]).unwrap();
        assert_eq!(
            out,
            "See [[Venue options]], [[Venue options|the venues]] and [[Venue options#Prices]].\n\
             ![[Venue options]]\n[list](Events/Venue%20options.md) and `[[Venue notes]]`\n\
             [[Venue notes 2]] stays."
        );
        assert_eq!(count, 5);
        assert_eq!(relink("No links here", "Venue notes", "X", &[]), None);
    }

    #[test]
    fn a_note_with_no_home_goes_where_its_closest_notes_are() {
        let n = |id: &str, title: &str, body: &str, folder: Option<&str>| Neighbour {
            id: id.into(),
            title: title.into(),
            body: body.into(),
            folder: folder.map(str::to_string),
        };
        let others = [
            n(
                "a",
                "Hackathon venue",
                "Town hall booking, catering for hackathon, judges",
                Some("Events"),
            ),
            n(
                "b",
                "Hackathon judges",
                "Judges list for the hackathon, catering, prizes",
                Some("Events"),
            ),
            n(
                "c",
                "Hackathon prizes",
                "Prizes and judges for the hackathon venue",
                Some("Projects"),
            ),
            n("d", "Groceries", "Milk, eggs, bread", Some("Home")),
        ];
        let home = suggest_home(
            "Hackathon catering",
            "Catering quotes for the hackathon: judges and the venue",
            &others,
        );
        assert_eq!(home.folder.as_deref(), Some("Events"));
        assert_eq!(home.related.len(), 3);
        assert!(!home.related.contains(&"d".to_string()));
        // Nothing close: no folder and no links.
        assert_eq!(
            suggest_home("Groceries", "Milk", &others[..3]),
            Home::default()
        );
        // One close note is not enough to choose a folder.
        let one = suggest_home("Hackathon catering", "judges venue catering", &others[..1]);
        assert_eq!((one.folder, one.related.len()), (None, 1));
    }
}
