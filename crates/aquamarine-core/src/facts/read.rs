//! The facts that one line of a note states, by rules. A line that isn't
//! plainly a statement gives nothing: a fact that is missed can still be found
//! in the note. No rule can tell that a fact is true, only that a line says it.
use std::collections::HashSet;
use std::sync::LazyLock;

use chrono::{Datelike, NaiveDate};
use regex::Regex;

use super::one_line;
use super::period::{Period, Way, day, period};
use crate::identity::Merges;
use crate::memory::Line;
use crate::people::{Names, Person, placed};
use crate::untrusted;

const LINE_CHARS: usize = 300;
/// The most facts of one line.
const MOST: usize = 3;
/// The shortest name of a project that is looked for in a text.
const PROJECT_CHARS: usize = 3;

/// Whom or what a fact is about.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Subject {
    /// Whoever wrote the line, as "I".
    Writer,
    /// The id of the person or project, as the line links it or as it was
    /// given to the [`Reader`].
    Record(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fact {
    pub subject: Subject,
    pub relation: &'static str,
    pub value: String,
    /// The same for values that say the same.
    pub key: String,
    pub starts_on: Option<NaiveDate>,
    pub ends_on: Option<NaiveDate>,
}

/// What stands for a record in a line while it is read: its place in
/// `Reader::named`, between two characters that no text has.
const OPEN: char = '\u{E000}';
const CLOSE: char = '\u{E001}';

pub(super) struct Mention {
    pub(super) id: String,
    pub(super) name: String,
    /// The words of the line for it.
    pub(super) written: String,
    pub(super) project: bool,
    /// A link, or a name of several words. One word can be any thing: "Dinner
    /// is done".
    pub(super) clear: bool,
}

/// A line that can be a statement, with all that says of what.
pub(super) struct Opened {
    /// The line without its marks, with places in `mentions` for the names.
    pub(super) text: String,
    pub(super) mentions: Vec<Mention>,
    /// "I" is whoever wrote the line.
    pub(super) mine: bool,
    pub(super) said: NaiveDate,
    /// The day of a daily note, where the line was written on it.
    day: Option<NaiveDate>,
}

/// Reads lines, with the people and projects they may name. The first of a
/// person's `names` is their own; an id is as a link has it, `people/<id>` or
/// `aquamarine/project-<id>`.
pub struct Reader<'a> {
    people: &'a [Person],
    names: Names,
    projects: &'a [Person],
    /// A link can name a record that is merged into one of these.
    merges: &'a Merges,
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).unwrap()
}

static LINK: LazyLock<Regex> =
    LazyLock::new(|| regex(r"\[([^\[\]]*)\]\(([^()\s]*)\)|\[\[(?:[^\[\]|]*\|)?([^\[\]|]*)\]\]"));
static LEAD: LazyLock<Regex> = LazyLock::new(|| {
    // A list mark, and the time that a line of a day's note can start with.
    regex(r"^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)?(?:\d{1,2}[:.]\d\d(?:\s*[ap]m)?\s*(?:[-–—:]\s+)?)?")
});
/// What an entry of a Journal section starts with (`note_write::journal`): its
/// time, and its writer's name where there are several. One written on another
/// day has that date there, and is not matched.
static STAMP: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"^\*\*(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?: · [^*\d][^*]*)?\*\*\s+")
});
static TAGS: LazyLock<Regex> = LazyLock::new(|| regex(r"(?:\s+#[\w/-]+)+\s*$"));

/// Words that make a line, or what it stands under, something other than a
/// plain statement of how things are.
const DOUBT: &str = "if unless whether when whenever while once until_i would could should might \
    may maybe perhaps probably possibly hopefully supposedly allegedly apparently hypothetically \
    theoretically technically basically practically imagine imagining imagined pretend pretending \
    pretended suppose supposing supposed assume assuming assumed wish wishes wished hope hopes \
    hoping hoped want wants wanted dream dreams dreamt dreamed dreaming guess guessing think thinks \
    thought thinking believe believes reckon reckons feel feels felt seem seems seemed wonder \
    wondering plan plans planning planned consider considering considered intend intends will won't \
    shall gonna wanna going_to about_to not never no nor nobody none nothing neither without cannot \
    used_to formerly previously anymore any_more no_longer almost nearly like as_if as_though than \
    say says said saying tell tells told telling hear hears heard according claims claimed wrote \
    writes asked asks answered replied quote quotes quoted joke jokes joking kidding jk lol lmao \
    rofl haha hahaha hehe sarcasm example eg e.g. fake spiritually mentally";
/// Those that what a line stands under has as well when its lines are no
/// statements of the writer's.
const ELSEWHERE: &str = "lyrics lyric song songs playlist album book books reading novel story \
    stories fiction film films movie movies series show shows poem poems chapter character \
    characters persona personas script dialogue draft drafts sample samples template templates \
    transcript minutes interview interviews scenario scenarios idea ideas question questions \
    exercise exercises vocabulary grammar duolingo lesson homework recipe recipes ingredients \
    roleplay game campaign d&d quotes headline headlines bio bios profile profiles goal goals \
    resolution resolutions years bucket_list vision affirmation affirmations manifestation someday \
    practice practise phrases translation translations flashcards examples research survey \
    surveys respondent respondents participants testimonial testimonials answers screenplay scene \
    monologue sketch cover_letter memories childhood timeline";
/// A date, or a part of one, that says of when the lines below it are.
pub(super) static DATED: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"(?ix)\b(?:
        (?:19|20)\d\d(?:s|-\d\d(?:-\d\d)?)?
        | \d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})
        | \d{1,2}/\d{1,2}
        | (?:\d{1,2}(?:st|nd|rd|th)?\ (?:of\ )?)?
          (?:january|february|march|april|may|june|july|august|september|october|november|december
          |jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)
          (?:\ \d{1,2}(?:st|nd|rd|th)?)?
        | (?:mon|tues|wednes|thurs|fri|satur|sun)day
        | yesterday
        )\b",
    )
});
/// Those of a talk with others, where "I" can be any of them.
const TALK: &str = "meeting meetings call standup sync 1:1 1-1 121 chat conversation conversations \
    messages message email emails mail mails letter letters notes_from interviewing";
/// Signs that a line isn't meant as it stands.
const SIGNS: [&str; 26] = [
    "?", "\"", "“", "”", "„", "«", "»", "`", "|", "<", "~~", "://", "…", "...", "😂", "🤣", "😅",
    "😜", "😉", "🙃", "😝", ":P", ";)", ":D", ";-)", "/s",
];

pub(super) fn words(text: &str) -> HashSet<String> {
    let split = text.split(|c: char| c.is_whitespace() || ",;!()[]*_=".contains(c));
    let trimmed = split.map(|word| word.trim_matches([':', '.', '\'', '#']).to_string());
    trimmed.filter(|word| !word.is_empty()).collect()
}

/// Whether one of `list`, words with `_` for a space, is in `text`. `low` is
/// `text` in lower case.
pub(super) fn has(list: &str, low: &str, words: &HashSet<String>) -> bool {
    list.split_whitespace()
        .any(|word| match word.contains('_') {
            true => format!(" {low} ").contains(&format!(" {} ", word.replace('_', " "))),
            false => words.contains(word),
        })
}

fn doubtful(text: &str) -> bool {
    let low = text.to_lowercase();
    let mut words = words(&low);
    // "May" is a month, and "may" is a doubt.
    if !text.split_whitespace().any(|word| word == "may") {
        words.remove("may");
    }
    SIGNS.iter().any(|sign| text.contains(sign))
        || words.iter().any(|word| word.ends_with("n't"))
        || has(DOUBT, &low, &words)
        || quoted(text)
}

/// Whether words stand in single quotes.
fn quoted(text: &str) -> bool {
    static SINGLE: LazyLock<Regex> = LazyLock::new(|| regex(r"(?:^|\s)[‘'][^\s].*[’'](?:\W|$)"));
    SINGLE.is_match(text)
}

const RECORD: &str = "\u{E000}\\d+\u{E001}";
const ADVERBS: &str =
    "(?:(?:just|recently|finally|now|currently|officially|still|also|have|has) )*";

fn sentence(pattern: &str) -> Regex {
    regex(&format!(
        "^{}$",
        pattern
            .replace("{S}", &format!("(?P<s>I|{RECORD})(?:'ve|'s)? {ADVERBS}"))
            .replace(
                "{IS}",
                &format!("(?P<s>I|{RECORD})(?:'m| am|'s| is) {ADVERBS}")
            )
            .replace("{OF}", &format!("(?P<s>[Mm]y|{RECORD}'s)"))
            .replace(
                "{P}",
                &format!("(?:[Tt]he )?(?P<s>{RECORD})(?P<project> project)?")
            )
            .replace("{WHO}", &format!("(?P<who>{RECORD})"))
    ))
}

/// A way to state a fact. What follows the pattern is the value and when it
/// holds, in `v`, unless `value` says it.
struct Rule {
    pattern: Regex,
    relation: &'static str,
    change: bool,
    read: Read,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Read {
    Place,
    Work,
    School,
    /// A place of work that was left. It holds up to the day in the line.
    LeftWork,
    Job,
    /// The group `kind`, and which one it is.
    Regular,
    Way,
    Habit,
    Away,
    Birthday,
    Leads,
    Due,
    Status,
}

static RULES: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    let rule = |pattern: &str, relation, change, read| Rule {
        pattern: sentence(pattern),
        relation,
        change,
        read,
    };
    let place = "(?:gym|climbing gym|club|tennis club|running club|swimming club|library)";
    let sport = "(?:swim|run|climb|cycle|row|dance|teach|volunteer|train|paint|work from home)";
    let mode = "(?:train|bus|tram|ferry|metro|tube|subway|bike|bicycle|car|scooter|foot)";
    let days = "(?:(?:on )?(?:Mondays|Tuesdays|Wednesdays|Thursdays|Fridays|Saturdays|Sundays)(?: and (?:Mondays|Tuesdays|Wednesdays|Thursdays|Fridays|Saturdays|Sundays))?|every (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday))";
    vec![
        rule("{S}lives? in (?P<v>.+)", "lives_in", false, Read::Place),
        rule(
            "{IS}(?:living|based) in (?P<v>.+)",
            "lives_in",
            false,
            Read::Place,
        ),
        rule(
            "{S}(?:moved|relocated) (?:back )?to (?P<v>.+)",
            "lives_in",
            true,
            Read::Place,
        ),
        rule(
            r"{S}moved from \p{Lu}[\p{L}'-]*(?: \p{Lu}[\p{L}'-]*)* to (?P<v>.+)",
            "lives_in",
            true,
            Read::Place,
        ),
        rule(
            "{S}works? (?:at|for) (?P<v>.+)",
            "works_at",
            false,
            Read::Work,
        ),
        rule(
            "{S}(?:started|started work|started working|started a (?:new )?job|got a (?:new )?job) at (?P<v>.+)",
            "works_at",
            true,
            Read::Work,
        ),
        rule(
            "{S}(?:left|quit) (?:my|his|her|their|the) job at (?P<v>.+)",
            "works_at",
            true,
            Read::LeftWork,
        ),
        rule("{S}works? as an? (?P<v>.+)", "job", false, Read::Job),
        rule(
            "{S}started (?:work |working )?as an? (?P<v>.+)",
            "job",
            true,
            Read::Job,
        ),
        rule(
            "{S}(?:study|studies) at (?P<v>.+)",
            "studies_at",
            false,
            Read::School,
        ),
        rule(
            "{IS}studying at (?P<v>.+)",
            "studies_at",
            false,
            Read::School,
        ),
        rule(
            "{S}started studying at (?P<v>.+)",
            "studies_at",
            true,
            Read::School,
        ),
        rule(
            &format!("{{OF}} (?P<new>new )?(?P<kind>{place}) is (?:now )?(?P<v>.+)"),
            "goes_to",
            false,
            Read::Regular,
        ),
        rule(
            &format!(
                "{{S}}joined (?:the )?(?P<v>\\p{{Lu}}.*?) (?P<kind>{place})(?: (?P<when>.+))?"
            ),
            "goes_to",
            true,
            Read::Regular,
        ),
        rule(
            &format!(
                "{{S}}(?:commutes?(?: to work)?|goe?s? to work|gets? to work) (?:by|on) (?P<v>{mode})"
            ),
            "commutes_by",
            false,
            Read::Way,
        ),
        rule(
            &format!("{{S}}takes? the (?P<v>{mode}) to work"),
            "commutes_by",
            false,
            Read::Way,
        ),
        rule(
            "{S}(?P<v>cycles?|bikes?|drives?|walks?|scooters?) to work",
            "commutes_by",
            false,
            Read::Way,
        ),
        rule(
            &format!(
                "{{S}}(?P<v>(?:(?:goe?s? to|do|does|play|plays|have|has) \\p{{L}}+(?: \\p{{L}}+)?|{sport}s?) {days})"
            ),
            "habit_on",
            false,
            Read::Habit,
        ),
        rule(
            "{IS}(?:away|on leave|on holiday|on vacation|out of office|overseas) (?P<v>.+)",
            "away",
            false,
            Read::Away,
        ),
        rule(
            "{OF} birthday(?: is(?: on)?|:) (?P<v>.+)",
            "birthday",
            false,
            Read::Birthday,
        ),
        rule(
            "(?P<s>I|{WHO}) was (?P<born>born) on (?P<v>.+)",
            "birthday",
            false,
            Read::Birthday,
        ),
        rule(
            "{WHO}(?:'s| is)? (?P<new>now )?(?:leads|leading|the lead (?:on|of|for)) {P}",
            "led_by",
            false,
            Read::Leads,
        ),
        rule(
            "{P} is (?P<new>now )?led by {WHO}",
            "led_by",
            false,
            Read::Leads,
        ),
        rule(
            "{P} is (?P<new>now )?due (?:on |by )?(?P<v>.+)",
            "due_on",
            false,
            Read::Due,
        ),
        rule(
            "{P} is (?P<new>now )?(?P<v>on hold|paused|cancelled|canceled|finished|done|complete|live|blocked|shipped|in review|on track)",
            "status",
            false,
            Read::Status,
        ),
    ]
});

/// Names with a capital that are no place, employer or school, in any part of
/// a value.
const NO_NAME: &str = "today yesterday tomorrow monday tuesday wednesday thursday friday saturday sunday mondays tuesdays \
    wednesdays thursdays fridays saturdays sundays january february march april may june july august \
    september october november december christmas easter ramadan eid diwali hanukkah thanksgiving \
    halloween am pm i i'm i've i'll i'd it me you he she we they us them him her this that these \
    those";
/// The same, as the first word: what else one can move to, work at or live in.
const NO_PLACE: &str = "a an one my your his our their some any free fun peace fear hope hell heaven \
    paradise limbo harmony exile denial narnia hogwarts mordor neverland mars utopia night home \
    table room desk seat floor level gate row group team part step phase chapter page section \
    column plan option version stage next step tier track sprint slide bed bench \
    slack teams linear jira notion obsidian aquamarine github gitlab git google android ios iphone \
    mac macos linux windows chrome firefox safari python rust typescript javascript react postgres \
    aws azure gcp discord signal telegram whatsapp zoom trello asana todoist evernote gmail outlook \
    spotify netflix excel word figma sales marketing engineering finance legal hr support product \
    design operations research microsoft amazon meta apple premium pro basic enterprise business utc gmt cet cst \
    est pst english spanish french german dutch italian japanese chinese act mode myself himself herself \
    vim emacs dawn dusk speed peanuts tears dread couch lounge leggings pyjamas middle minecraft \
    roblox oat";
const SMALL: &str = "of the de la le les du del della di da dos das do & on upon der den van von \
    am im an";

/// Whether `value` is a name: up to five words with a capital, and small ones
/// between them. A `place` can have its region after it, and no number in it.
pub(super) fn is_name(value: &str, place: bool) -> bool {
    let words: Vec<&str> = value.split(' ').collect();
    let bare = |word: &str| word.trim_end_matches([',', '.']).to_string();
    let named = |word: &str| {
        let word = bare(word);
        let low = word.to_lowercase();
        word.starts_with(char::is_uppercase)
            && word
                .chars()
                .all(|c| c.is_alphanumeric() || "'’-&.".contains(c))
            && !NO_NAME.split_whitespace().any(|no| no == low)
    };
    let first = bare(words[0]).to_lowercase();
    let (Some(last), true) = (words.last(), words.len() <= 5) else {
        return false;
    };
    value.chars().count() >= 2
        && value.matches(',').count() <= usize::from(place)
        && !(place && value.contains(|c: char| c.is_ascii_digit() || c == '&'))
        && !NO_PLACE.split_whitespace().any(|no| no == first)
        && named(words[0])
        && named(last)
        && !last.ends_with(',')
        && words
            .iter()
            .all(|word| named(word) || SMALL.split_whitespace().any(|small| small == *word))
}

const SCHOOL: &str = "university college school institute tafe academy uni polytechnic conservatorium \
    conservatory universiteit université universität hochschule";

pub(super) fn is_school(value: &str) -> bool {
    let low = value.to_lowercase();
    let acronym = !value.contains(' ')
        && (2..=6).contains(&value.chars().count())
        && value.chars().all(char::is_uppercase);
    acronym
        || low
            .split(' ')
            .any(|word| SCHOOL.split_whitespace().any(|s| s == word))
}

pub(super) fn is_job(value: &str) -> bool {
    const NO_JOB: &str = "team group pair couple whole unit charm treat joke gift bridge backup last \
        first one kind sort way result reminder in at on for to with of and or";
    let words: Vec<&str> = value.split(' ').collect();
    words.len() <= 4
        && words.iter().all(|word| {
            word.chars().count() > 1
                && word.chars().all(|c| c.is_alphabetic() || c == '-')
                && !NO_JOB
                    .split_whitespace()
                    .any(|no| no == word.to_lowercase())
        })
}

/// `text` as a value that `is` accepts, and the period after it.
fn split(
    text: &str,
    said: NaiveDate,
    change: bool,
    is: impl Fn(&str) -> bool,
) -> Option<(&str, Period)> {
    let ends = text.match_indices(' ').map(|(at, _)| at);
    ends.chain([text.len()]).rev().find_map(|at| {
        let value = &text[..at];
        let when = period(text[at..].trim_start(), said, change)?;
        is(value).then_some((value, when))
    })
}

impl<'a> Reader<'a> {
    pub fn new(people: &'a [Person], projects: &'a [Person], merges: &'a Merges) -> Self {
        Self {
            people,
            names: Names::new(people),
            projects,
            merges,
        }
    }

    /// Whether `line` has the words of a statement at all, and no mark that
    /// makes it something else, which costs less than to read it and needs no
    /// names.
    pub fn may_state(line: &str) -> bool {
        static VERBS: LazyLock<Regex> = LazyLock::new(|| {
            regex(
                r"\b(?:lives?|living|based|moved|relocated|works?|started|got|left|quit|study|studies|studying|gym|club|library|joined|commutes?|goe?s?|gets?|takes?|cycles?|bikes?|drives?|walks?|scooters?|do|does|plays?|have|has|swims?|runs?|climbs?|rows?|dances?|teachs?|volunteers?|trains?|paints?|away|leave|holiday|vacation|office|overseas|birthday|born|leads?|leading|led|due|is)\b",
            )
        });
        VERBS.is_match(line) && Self::may_tell(line)
    }

    /// Whether `line` has no mark or word that makes it something other than a
    /// statement, whatever its words are.
    pub fn may_tell(line: &str) -> bool {
        let text = without_lead(line).trim();
        // A checkbox, a quote, a heading or a picture, and not a link.
        let marked = text.starts_with(['[', '>', '#', '!'])
            && LINK.find(text).is_none_or(|link| link.start() != 0);
        !marked && line.chars().count() <= LINE_CHARS && !doubtful(&without_links(line))
    }

    /// The facts that line `at` of `lines`, those of a whole note, states.
    /// `said` is the day it was written; `day` that of a daily note, which
    /// dates what happened without a date of its own.
    pub fn read(
        &self,
        title: &str,
        lines: &[Line],
        at: usize,
        said: NaiveDate,
        day: Option<NaiveDate>,
    ) -> Vec<Fact> {
        if !Self::may_state(lines[at].text) {
            return Vec::new();
        }
        let Some(opened) = self.opened(title, lines, at, said, day) else {
            return Vec::new();
        };
        let Opened {
            text,
            mentions,
            mine,
            said,
            day,
        } = opened;
        let mut found: Vec<Fact> = Vec::new();
        for text in sentences(&text) {
            let facts = statement(&text, &mentions, said, day);
            // What isn't understood can take back the rest: "Big mistake."
            if facts.is_empty() {
                return Vec::new();
            }
            for fact in facts {
                if (mine || fact.subject != Subject::Writer) && !found.contains(&fact) {
                    found.push(fact);
                }
            }
        }
        found.truncate(MOST);
        found
    }

    /// Line `at` of `lines` as [`Self::read`] is given it, unless where it
    /// stands or whom it names keeps it from stating anything.
    pub(super) fn opened(
        &self,
        title: &str,
        lines: &[Line],
        at: usize,
        said: NaiveDate,
        day: Option<NaiveDate>,
    ) -> Option<Opened> {
        let line = lines[at].text;
        let journal = |title: &&str| title.trim().eq_ignore_ascii_case("journal");
        let entry = match lines[at].path.last().is_some_and(journal) {
            true => STAMP.find(line),
            false => None,
        };
        let lead = entry
            .or_else(|| LEAD.find(line))
            .map_or(0, |lead| lead.end());
        let text = line[lead..].trim();
        if text.contains([OPEN, CLOSE])
            || text.chars().any(untrusted::invisible)
            || taken_back(lines, at)
        {
            return None;
        }
        let (text, mentions) = self.named(text)?;
        let path: Vec<&str> = [title].into_iter().chain(lines[at].path.clone()).collect();
        // Above an entry is another entry, which says nothing about this one.
        let under: &[&str] = if entry.is_some() {
            &[]
        } else {
            &lines[at].under
        };
        let mine = self.context(&path, under, said, day.is_some())?;
        // An entry can be text that was shared from another app.
        let mine = mine && entry.is_none();
        let said = day.filter(|day| *day <= said).unwrap_or(said);
        let day = day.filter(|day| *day == said);
        Some(Opened {
            text,
            mentions,
            mine,
            said,
            day,
        })
    }

    /// Whether "I" is the writer in a line that stands there, or `None` where
    /// no line states a fact. `said`: the day it was written. `daily`: the
    /// first of `path` is the day of a daily note.
    fn context(&self, path: &[&str], under: &[&str], said: NaiveDate, daily: bool) -> Option<bool> {
        let mut mine = true;
        let place = |text: &str| {
            let text = without_links(text);
            let low = text.to_lowercase();
            let words = words(&low);
            let mine = !has(TALK, &low, &words) && placed(&text, &self.names).is_empty();
            (!doubtful(&text) && !has(ELSEWHERE, &low, &words)).then_some(mine)
        };
        for (at, text) in path.iter().enumerate() {
            // A title with the year the line is from is about no other time.
            let year = said.year().to_string();
            let other = |date: regex::Match| at > 0 || date.as_str() != year;
            if !(daily && at == 0) && DATED.find_iter(text).any(other) {
                return None;
            }
            mine &= place(text)?;
        }
        for (at, text) in under.iter().enumerate() {
            let end = text.trim_end();
            // Text that is only a date, such as a bold one, is a heading too.
            let titles =
                end.ends_with(':') || !DATED.replace_all(end, "").contains(char::is_alphabetic);
            if titles && DATED.is_match(end) {
                return None;
            }
            if end.ends_with(':') {
                mine &= place(end)?;
                // "Ana:" with what Ana says below it.
                mine &= !end.starts_with(|c: char| c.is_uppercase()) || end.contains(' ');
            } else if at + 1 == under.len() {
                let open = end.matches('"').count() % 2 == 1
                    || end.matches('“').count() > end.matches('”').count();
                let runs_on = !end.ends_with(['.', '!', '?', ';']);
                if open
                    || end.trim_start().starts_with('>')
                    || runs_on && doubtful(&without_links(end))
                {
                    return None;
                }
            }
            // "Tom Berg" with what Tom says below it.
            let bare = LEAD.replace(end, "").replace(['*', '_'], "");
            mine &= !is_name(bare.trim(), false);
        }
        Some(mine)
    }

    /// `text` with its links and names as places in the list of mentions, and
    /// without its marks. `None` where a name fits several records or one
    /// that isn't known, or the line names two people or two projects.
    fn named(&self, text: &str) -> Option<(String, Vec<Mention>)> {
        let mut mentions: Vec<Mention> = Vec::new();
        let mut out = String::new();
        let mut last = 0;
        for caps in LINK.captures_iter(text) {
            let all = caps.get(0)?;
            out.push_str(&text[last..all.start()]);
            last = all.end();
            if out.ends_with('!') {
                return None;
            }
            let label = caps
                .get(1)
                .or(caps.get(3))
                .map_or("", |label| label.as_str());
            let to = caps.get(2).map_or("", |to| to.as_str());
            let record = to.strip_prefix("aquamarine:").unwrap_or_default();
            let project = record.starts_with("aquamarine/project-");
            if project || record.starts_with("people/") {
                let known = if project { self.projects } else { self.people };
                let kept = self.merges.link(record);
                let one = known.iter().find(|one| one.id == kept)?;
                out.push_str(&place(&mut mentions, one, record, label, project, true));
            } else if all.len() == text.len() {
                // The words are the title of a page, such as one that was saved.
                return None;
            } else {
                out.push_str(label.trim_start_matches(['@', '&']));
            }
        }
        out.push_str(&text[last..]);
        let text = out
            .replace(['’', '‘'], "'")
            .replace("**", "")
            .replace("__", "");
        let text = TAGS.replace(&text, "").replace(['*', '='], "");

        let mut names = placed(&text, &self.names);
        names.sort_by_key(|name| std::cmp::Reverse(name.from));
        let mut out = text.clone();
        for name in names {
            let [person] = name.fits[..] else {
                return None;
            };
            let person = &self.people[person];
            let written = &text[name.from..name.to];
            let written = written.strip_suffix("'s").unwrap_or(written);
            let at = place(&mut mentions, person, &person.id, written, false, false);
            out.replace_range(name.from..name.from + written.len(), &at);
        }
        for project in self.projects {
            for name in project.names.iter().chain(&project.other_names) {
                if name.chars().count() < PROJECT_CHARS {
                    continue;
                }
                let joins = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '-');
                while let Some(at) = out
                    .match_indices(name.as_str())
                    .map(|(at, _)| at)
                    .find(|at| {
                        !joins(out[..*at].chars().next_back())
                            && !joins(out[at + name.len()..].chars().next())
                    })
                {
                    let clear = name.contains(' ');
                    let place = place(&mut mentions, project, &project.id, name, true, clear);
                    out.replace_range(at..at + name.len(), &place);
                }
            }
        }
        let several = |project: bool| {
            let ids = mentions
                .iter()
                .filter(|m| m.project == project)
                .map(|m| &m.id);
            ids.collect::<HashSet<_>>().len() > 1
        };
        (!several(false) && !several(true)).then_some((out, mentions))
    }
}

/// Adds `one` to `mentions` and answers what stands for it in the text.
fn place(
    mentions: &mut Vec<Mention>,
    one: &Person,
    id: &str,
    written: &str,
    project: bool,
    clear: bool,
) -> String {
    mentions.push(Mention {
        id: id.to_string(),
        name: one.names.first().cloned().unwrap_or_default(),
        written: written.to_string(),
        project,
        clear,
    });
    format!("{OPEN}{}{CLOSE}", mentions.len() - 1)
}

/// `text` with the labels of its links only.
fn without_links(text: &str) -> String {
    let label = |caps: &regex::Captures| {
        let label = caps.get(1).or(caps.get(3));
        label.map_or(String::new(), |label| label.as_str().to_string())
    };
    LINK.replace_all(text, label).into_owned()
}

/// Whether the line below line `at`, or one nested in it, takes back what it
/// says: "Not really", "until yesterday", "no longer".
fn taken_back(lines: &[Line], at: usize) -> bool {
    static BACK: LazyLock<Regex> = LazyLock::new(|| {
        regex(
            r"(?i)^\W*(?:(?:well|but|actually|or),? )*(?:not|nope|never|until|till|(?:just )?(?:kidding|joking))\b|^\W*no\W*$|\b(?:no longer|any ?more|not true)\b",
        )
    });
    let line = &lines[at];
    lines[at + 1..]
        .iter()
        .enumerate()
        .take_while(|(n, next)| {
            *n == 0 && next.path == line.path || next.under.contains(&line.text)
        })
        .any(|(_, next)| BACK.is_match(&next.said))
}

/// The sentences of `text`, without what ends them.
fn sentences(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut from = 0;
    for (at, end) in text.match_indices(['.', '!', ';']) {
        let after = &text[at + end.len()..];
        // "St. Kilda", "Mt. Eliza", "3.5".
        let word = text[from..at].rsplit(' ').next().unwrap_or_default();
        let short = end == "." && word.chars().count() <= 2 && word.starts_with(char::is_uppercase);
        if short || !after.is_empty() && !after.starts_with(' ') {
            continue;
        }
        found.push(&text[from..at]);
        from = at + end.len();
    }
    found.push(&text[from..]);
    let shown = |c: char| !c.is_alphanumeric() && c != CLOSE && c != ')';
    let whole = found
        .into_iter()
        .map(|text| text.trim_end_matches(shown).trim());
    whole
        .filter(|text| !text.is_empty())
        .map(str::to_string)
        .collect()
}

/// What a sentence states, also where a second statement of the same subject
/// follows after "and".
fn statement(
    text: &str,
    mentions: &[Mention],
    said: NaiveDate,
    day: Option<NaiveDate>,
) -> Vec<Fact> {
    static FIRST: LazyLock<Regex> = LazyLock::new(|| {
        regex(&format!(
            r"^(?P<when>Today|Yesterday|(?:On|In|Since) [^,]{{3,30}}?),? (?P<rest>(?:I|{RECORD})\b.*)$"
        ))
    });
    static AND: LazyLock<Regex> = LazyLock::new(|| {
        regex(&format!(
            r"^(?P<a>(?P<s>I|{RECORD})(?:'ve|'s|'m)? .+?),? and (?:I )?(?P<b>[a-z].+)$"
        ))
    });
    if let Some(fact) = one(text, mentions, said, day, None) {
        return fact;
    }
    if let Some(caps) = FIRST.captures(text) {
        let mut when = caps["when"].to_string();
        when[..1].make_ascii_lowercase();
        return one(&caps["rest"], mentions, said, day, Some(&when)).unwrap_or_default();
    }
    if let Some(caps) = AND.captures(text) {
        let first = one(&caps["a"], mentions, said, day, None);
        let second = one(
            &format!("{} {}", &caps["s"], &caps["b"]),
            mentions,
            said,
            day,
            None,
        );
        // Half a sentence that isn't understood can change what the other says.
        if let (Some(mut first), Some(second)) = (first, second) {
            first.extend(second);
            return first;
        }
    }
    Vec::new()
}

/// The facts of a text that is one statement. `when` is what stood before it.
fn one(
    text: &str,
    mentions: &[Mention],
    said: NaiveDate,
    day: Option<NaiveDate>,
    when: Option<&str>,
) -> Option<Vec<Fact>> {
    RULES
        .iter()
        .find_map(|rule| rule.read(text, mentions, said, day, when))
}

impl Rule {
    fn read(
        &self,
        text: &str,
        mentions: &[Mention],
        said: NaiveDate,
        noted: Option<NaiveDate>,
        when: Option<&str>,
    ) -> Option<Vec<Fact>> {
        let caps = self.pattern.captures(text)?;
        let group = |name: &str| caps.name(name).map(|group| group.as_str());
        let mention = |text: &str| {
            let at = text.trim_end_matches("'s").trim_matches([OPEN, CLOSE]);
            mentions.get(at.parse::<usize>().ok()?)
        };
        let of = group("s")?;
        let subject = match of {
            "I" | "My" | "my" => None,
            _ => Some(mention(of)?),
        };
        let of_project = matches!(self.read, Read::Leads | Read::Due | Read::Status);
        if subject.is_some_and(|subject| subject.project != of_project) {
            return None;
        }
        // A project of one word has to be linked, called a project, or led.
        if let Some(project) = subject.filter(|_| of_project)
            && !project.clear
            && group("project").is_none()
            && self.read != Read::Leads
        {
            return None;
        }
        let change = self.change || group("new").is_some();
        let v = group("v").unwrap_or_default();
        let v = match when {
            // Two dates are one too many.
            Some(when) if self.takes_date() => format!("{v} {when}"),
            Some(_) => return None,
            None => v.to_string(),
        };
        let name = |value: &str| value.strip_prefix("the ").unwrap_or(value).to_string();
        let mut also = None;
        let (value, mut period) = match self.read {
            Read::Place => {
                let is = |value: &str| is_name(&name(value), true);
                let (value, when) = split(&v, said, change, is)?;
                (value.to_string(), when)
            }
            Read::Work | Read::LeftWork => {
                let is = |value: &str| is_name(&name(value), false);
                match v.split_once(" as a ").or(v.split_once(" as an ")) {
                    Some((place, job)) if self.read == Read::Work => {
                        let (job, when) = split(job, said, change, is_job)?;
                        also = Some(("job", job.to_string()));
                        is(place).then(|| (place.to_string(), when))?
                    }
                    _ => {
                        let (value, when) = split(&v, said, change, is)?;
                        (value.to_string(), when)
                    }
                }
            }
            Read::School => {
                let is = |value: &str| is_name(&name(value), false) && is_school(value);
                let (value, when) = split(&v, said, change, is)?;
                (value.to_string(), when)
            }
            Read::Job => match v.split_once(" at ").or(v.split_once(" for ")) {
                Some((job, place)) => {
                    let is = |value: &str| is_name(&name(value), false);
                    let (place, when) = split(place, said, change, is)?;
                    also = Some(("works_at", place.to_string()));
                    is_job(job).then(|| (job.to_string(), when))?
                }
                None => {
                    let (job, when) = split(&v, said, change, is_job)?;
                    (job.to_string(), when)
                }
            },
            Read::Regular => {
                // One word can say how it is: "My gym is Packed".
                let is = |value: &str| match value.strip_prefix("the one in ") {
                    Some(place) => is_name(&name(place), true),
                    None => (self.change || value.contains(' ')) && is_name(&name(value), false),
                };
                let v = match group("when") {
                    Some(when) => format!("{v} {when}"),
                    None => v,
                };
                let (value, when) = split(&v, said, self.change, is)?;
                (format!("{}: {value}", group("kind")?), when)
            }
            Read::Way => (way(&v).to_string(), Period::default()),
            Read::Habit => (habit(&v)?, Period::default()),
            Read::Away => {
                let when = period(&v, said, false)?;
                when.end?;
                ("away".to_string(), when)
            }
            Read::Birthday => (
                birthday(&v, said, group("born").is_some())?,
                Period::default(),
            ),
            Read::Leads => {
                let who = mention(group("who")?).filter(|who| !who.project)?;
                also = Some(("", who.id.clone()));
                (who.name.clone(), Period::default())
            }
            Read::Due => {
                let on = day(&v, said, Way::After)?;
                (on.to_string(), Period::default())
            }
            Read::Status => (v.replace("canceled", "cancelled"), Period::default()),
        };
        // It can't have happened on a day to come.
        if change && period.start.is_some_and(|start| start > said) {
            return None;
        }
        if self.read == Read::LeftWork {
            // "In October" is over on its last day, or when it was written.
            let end = period.last.map(|last| last.min(said)).or(noted)?;
            period = Period {
                end: Some(end),
                ..Period::default()
            };
        } else if change && period.start.is_none() {
            // "I moved to Hobart" in a day's note.
            period.start = noted.filter(|noted| period.end.is_none_or(|end| *noted <= end));
        }
        let fact = |relation, value: &str, key: Option<String>| Fact {
            subject: subject.map_or(Subject::Writer, |of| Subject::Record(of.id.clone())),
            relation,
            value: one_line(value),
            key: key.unwrap_or_else(|| key_of(value)),
            starts_on: period.start,
            ends_on: period.end,
        };
        Some(match also {
            Some(("", id)) => vec![fact(self.relation, &value, Some(id))],
            Some((relation, other)) => vec![
                fact(self.relation, &value, None),
                fact(relation, &other, None),
            ],
            None => vec![fact(self.relation, &value, None)],
        })
    }

    /// Whether a date can follow the value.
    fn takes_date(&self) -> bool {
        matches!(
            self.read,
            Read::Place | Read::Work | Read::LeftWork | Read::School | Read::Job
        )
    }
}

/// `line` without its list mark and time.
fn without_lead(line: &str) -> &str {
    let lead = STAMP.find(line).or_else(|| LEAD.find(line));
    &line[lead.map_or(0, |lead| lead.end())..]
}

/// The words of a line, the same whatever links, marks or time it has.
pub fn words_of(line: &str) -> String {
    key_of(&without_links(without_lead(line)))
}

/// What a line says, without its mark, its time, and the addresses of its links.
pub fn plain(line: &str) -> String {
    let text = without_links(without_lead(line));
    let text = text.replace("**", "").replace("__", "");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// What two values that say the same have in common.
pub fn key_of(value: &str) -> String {
    let low = value.to_lowercase();
    let words = low
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty());
    let words = words.filter(|word| *word != "the");
    words.collect::<Vec<_>>().join(" ")
}

pub(super) fn way(text: &str) -> &str {
    match text {
        "bicycle" | "cycle" | "cycles" | "bikes" => "bike",
        "drive" | "drives" => "car",
        "walk" | "walks" => "foot",
        "scooters" => "scooter",
        "tube" | "subway" => "metro",
        other => other,
    }
}

/// The everyday activities that a habit can be about. Any other could be a
/// treatment, a faith or something else that is nobody's business.
pub(super) const ACTIVITIES: &str = "gym yoga pilates sport sports training swimming running jogging climbing \
    bouldering cycling rowing football soccer rugby cricket tennis squash badminton basketball \
    netball volleyball hockey golf karate judo boxing fencing athletics gymnastics skating surfing \
    hiking dance dancing ballet salsa music choir band orchestra guitar piano violin cello drums \
    singing language english french spanish german italian portuguese dutch japanese chinese korean \
    arabic craft crafts pottery ceramics knitting sewing painting drawing woodwork chess \
    volunteering work school university uni office library";
/// What can stand with one of them.
pub(super) const OF_ACTIVITY: &str =
    "to the class classes lesson lessons practice rehearsal club match";

/// `text` as anyone's habit: "goes to yoga every Monday" is "go to yoga on
/// Mondays".
fn habit(text: &str) -> Option<String> {
    let (verb, rest) = text.split_once(' ').unwrap_or((text, ""));
    let day = |word: &&str| !["on", "every"].contains(word) && !word.contains("day");
    let what: Vec<&str> = rest.split(' ').take_while(day).collect();
    if ["go", "goes", "do", "does", "play", "plays", "have", "has"].contains(&verb) {
        let is = |list: &str, word: &str| {
            let word = word.to_lowercase();
            list.split_whitespace().any(|one| one == word)
        };
        let all = |word: &&str| is(ACTIVITIES, word) || is(OF_ACTIVITY, word);
        if !what.iter().any(|word| is(ACTIVITIES, word)) || !what.iter().all(all) {
            return None;
        }
    }
    let verb = match verb {
        "goes" => "go",
        "does" => "do",
        "has" => "have",
        verb => verb.strip_suffix('s').unwrap_or(verb),
    };
    let rest = match rest.rsplit_once("every ") {
        Some((before, day)) => format!("{before}on {day}s"),
        None => rest.to_string(),
    };
    Some(format!("{verb} {rest}"))
}

/// `text` as People keeps a birthday: `YYYY-MM-DD`, or `--MM-DD` when the year
/// isn't said, or is the one it is next celebrated in.
pub(super) fn birthday(text: &str, said: NaiveDate, born: bool) -> Option<String> {
    let on = day(text, said, Way::Before)?;
    if !text.contains(|c: char| c.is_ascii_digit()) {
        return None;
    }
    let year = text.contains(&on.year().to_string());
    Some(
        match year && on <= said && (born || on.year() < said.year() - 1) {
            true => on.to_string(),
            false => on.format("--%m-%d").to_string(),
        },
    )
}
