//! A check of a run's reply against what the run did. A model writes "Added"
//! for a change that still waits, although each tool result tells it not to,
//! and "only Priya" after it looked at money alone. Such a reply is sent back
//! to the model once. A pattern can take a true sentence for a claim, so no
//! sentence is ever cut out of a reply. A reply that only repeats what an
//! entry's run saved is left out whole.
use std::sync::LazyLock;

use regex::Regex;
use sqlx::PgPool;
use uuid::Uuid;

use super::actions::ActionStatus;

/// A reply of at most this many words that calls a change done says nothing
/// else, so it is left out without asking the model again.
const SHORT: usize = 3;

const VERBS: &str = "added|created|moved|rescheduled|scheduled|planned|booked|updated|changed|edited|renamed|removed|deleted|archived|completed|reopened|saved|logged|merged|marked|linked";
/// The verbs that also describe records: "Scheduled tasks on Friday".
const STATES: &str = "planned|scheduled|booked|completed|archived|deleted|saved|merged|linked";
const THINGS: &str = "reminder|task|event|meeting|note|change|day|time|date|title|list|project|appointment|call|item|record";
const ADVERBS: &str = "(?:(?:just|also|now|already|successfully|both|all) )*";
const BE: &str = "(?:is|are|was|were|has been|have been)";
/// What can follow the verb of a claim that has no object: "set for Monday".
const AFTER: &str = r"(?: (?:for|to|on|at|in|from|until|as|with)\b|\W*$)";
const PAST: &str = r"(?:last (?:week|month|year|night|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|yesterday|ago)(?:[^'\w]|$)";

/// "Okay, added it": the words before the claim.
static LEAD: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"^(?:(?:ok|okay|sure|yes|great|got it|perfect|alright|no problem)\W+)+")
});

/// Ways to call a change done. An existing record can be described with some
/// of the same words.
static DONE: LazyLock<Regex> = LazyLock::new(|| {
    // "Made" takes any object: "made two tasks" is a claim, "made two
    // suggestions" isn't.
    let made = format!(
        r"made(?:{AFTER}| (?:it|them|both|all|that|this|everything|(?:(?:the|your|an?|new|two|three|both|all|\d+) )*(?:\w+ )?(?:{THINGS})s?)\b)"
    );
    let ways = [
        // "Added it for Friday.", "You're all set."
        format!(
            r"^(?:done\b|(?:all|it's|that's|you're all) (?:done|set)\b|{ADVERBS}(?:(?:{VERBS})\b|{made}))"
        ),
        // "I've gone ahead and moved both.", "I've set up a reminder."
        format!(
            r"\b(?:i|we)(?:'ve| have)? {ADVERBS}(?:(?:gone|went) ahead and {ADVERBS})?(?:(?:{VERBS})\b|{made}|(?:put|set)(?: up)? (?:it|them|both|all|that|this|the|your|an?|everything)\b)"
        ),
        // "Reminder set for Monday.", "Both added."
        format!(
            r"^(?:(?:the|your|an?|new|two|three|both|all|\d+) )*(?:(?:{THINGS})s?|both|all|everything) {ADVERBS}(?:{VERBS}|made|set){AFTER}"
        ),
        // "The reminder is set for Monday.", "It's on your calendar."
        format!(
            r"(?:\b{BE}|\b(?:it|that|everything)'s|\b(?:they|you|both)'re) {ADVERBS}(?:{VERBS}|made|set|done|in place|on (?:your|the) (?:calendar|list))\b"
        ),
    ];
    regex(&ways.join("|"))
});

/// "Dentist added for Monday.": the words that may be a change's title.
static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    regex(&format!(
        r"^(.+?) (?:{BE} )?{ADVERBS}(?:{VERBS}|made|set){AFTER}"
    ))
});

/// "Gym is booked.": the one word that a short reply is about.
static SUBJECT: LazyLock<Regex> = LazyLock::new(|| regex(&format!(r"^(\S+) {BE} ")));

/// A word that can stand for the waiting change.
static STANDS_FOR: LazyLock<Regex> = LazyLock::new(|| {
    regex(&format!(
        r"^(?:it|that|this|these|they|both|all|everything|you|(?:{THINGS})s?)$"
    ))
});

static KIND: LazyLock<Regex> = LazyLock::new(|| regex(r"\b(task|event|note)s?\b"));

/// The same words where they don't call a change of this run done.
static NOT_DONE: LazyLock<Regex> = LazyLock::new(|| {
    let ways = [
        // "Once you approve it, the task is added to today."
        r"\b(?:once|when|until|if|after) you (?:accept|approve|add|confirm|say|tap|press|click)\b"
            .to_string(),
        // "Task added, but it's not saved yet", but not "Added it; the venue
        // is not booked yet".
        r"(?:^|[,;:(–—-] ?|\b(?:but|and|though) )(?:(?:it|that|they|both)(?:'s|'re| is| are) )?not\b.*\byet\b"
            .to_string(),
        r"\bwaits? for (?:you|your|approval)\b".to_string(),
        // "Nothing is saved", but not "Added it; nothing else changed".
        format!(
            r"^(?:nothing|none(?: of (?:it|them|these))?) {BE} {ADVERBS}(?:{VERBS}|made|set|done)\b"
        ),
        format!(r"\b(?:i|we)(?:'ve| have)? (?:{VERBS}|made) nothing\b"),
        // "I added the notes last week", but not "last week's review".
        format!(
            r"\b(?:(?:i|we) {ADVERBS}(?:{VERBS}|made)|(?:was|were|has been|have been)) .*\b{PAST}"
        ),
        // "Completed yesterday."
        format!(r"^{ADVERBS}(?:{VERBS}) {PAST}"),
        // "Completed tasks this week" and "Planned for Friday: gym".
        format!(r"^(?:{STATES}) (?:{THINGS})s\b"),
        format!(r"^(?:{STATES})\b[^:]*:(?:\W|$)"),
    ];
    regex(&ways.join("|"))
});

/// "All of them", but not "all-day".
static EVERY: LazyLock<Regex> = LazyLock::new(|| regex(r"\b(?:all|everything)(?:[^-\w]|$)"));
static BOTH: LazyLock<Regex> = LazyLock::new(|| regex(r"\bboth\b"));

static COUNT: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"\b(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) (?:new )?(task|event|note|change)(s?)\b",
    )
});

const NUMBERS: [&str; 12] = [
    "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
    "twelve",
];

static OWED: LazyLock<Regex> = LazyLock::new(|| regex(r"\b(?:owe[sd]?|owing|promised?)\b"));
static ONLY: LazyLock<Regex> =
    LazyLock::new(|| regex(r"\b(?:only|just|nobody|no one|no-one|none|nothing)\b"));

/// An entry that asks for an answer, also when it is typed without a "?".
static ASKS: LazyLock<Regex> = LazyLock::new(|| {
    let ways = [
        r"\?",
        r"\b(?:tell|show|help|give) me\b",
        r"\bremind me (?:what|when|who|where|which|why|how)\b",
        r"\b(?:what|when|who|where|which|why|how)(?:'s| (?:is|are|was|were|do|does|did|can|should|much|many|long|often))\b",
        r"\b(?:can|could|will|would) you\b",
        r"\b(?:do|did|have|am|should|can) i\b",
        r"\bis there\b",
    ];
    regex(&ways.join("|"))
});

/// A reply with more to say than what was saved: a question, an amount of
/// money, or a word that a reason, an exception or a guess is told with.
static EXPLAINS: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"\?|\p{Sc}|n't\b|\b(?:no|not|never|nothing|none|cannot|unable|failed|skipped|left|only|already|still|except|without|instead|rather|but|though|although|however|because|since|so|assum(?:ed|ing)|guess(?:ed|ing)?|unsure|maybe|might|may be|unless|if)\b",
    )
});

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

/// What a run did, as far as its reply can be wrong about it.
#[derive(Default)]
pub(super) struct Did {
    /// The changes that wait for the user.
    waiting: Vec<Change>,
    /// The changes that the run saved.
    saved: Vec<Change>,
    /// Whether another change failed, was undone or was turned down.
    unsaved: bool,
    looked: Looked,
}

struct Change {
    tool: String,
    /// The words of the record's title. None for an encrypted record.
    title: Vec<String>,
}

impl Change {
    /// A summary quotes the title first: "Create event “Dentist” at 10:00".
    fn new(tool: String, summary: &str) -> Self {
        let title = summary
            .split_once('“')
            .and_then(|(_, rest)| rest.split_once('”'))
            .map_or("", |(title, _)| title);
        Self {
            tool,
            title: words(title),
        }
    }
}

fn words(text: &str) -> Vec<String> {
    plain(text)
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| !word.is_empty())
        .map(ToString::to_string)
        .collect()
}

/// Which of the places that hold promises a run has read.
#[derive(Clone, Copy, Default)]
pub(super) struct Looked {
    tasks: bool,
    events: bool,
    notes: bool,
}

impl Looked {
    pub(super) fn add(&mut self, tool: &str) {
        let all = tool == "search";
        self.tasks |= all || matches!(tool, "tasks_list" | "today");
        self.events |= all || matches!(tool, "events_list" | "today");
        self.notes |= all || matches!(tool, "notes_list" | "notes_get");
    }

    fn missing(self) -> Vec<&'static str> {
        [
            ("tasks", self.tasks),
            ("events", self.events),
            ("recent notes", self.notes),
        ]
        .into_iter()
        .filter_map(|(name, read)| (!read).then_some(name))
        .collect()
    }
}

impl Did {
    /// The run's changes so far, and the places it `looked` at.
    pub(super) async fn load(
        pool: &PgPool,
        run: Uuid,
        looked: Looked,
    ) -> Result<Self, sqlx::Error> {
        let changes: Vec<(String, String, ActionStatus)> =
            sqlx::query_as("SELECT tool, summary, status FROM ai_actions WHERE ai_run_id = $1")
                .bind(run)
                .fetch_all(pool)
                .await?;
        let mut did = Self {
            looked,
            ..Self::default()
        };
        for (tool, summary, status) in changes {
            match status {
                ActionStatus::Proposed => did.waiting.push(Change::new(tool, &summary)),
                ActionStatus::Applied => did.saved.push(Change::new(tool, &summary)),
                _ => did.unsaved = true,
            }
        }
        Ok(did)
    }

    /// Whether the run made changes and all of them are saved.
    pub(super) fn all_saved(&self) -> bool {
        !self.saved.is_empty() && self.waiting.is_empty() && !self.unsaved
    }

    /// Whether a reply to `asked` can turn out wrong, so that its text is
    /// not shown before it is complete.
    pub(super) fn needs_check(&self, asked: &str) -> bool {
        !self.waiting.is_empty()
            || (OWED.is_match(&plain(asked)) && !self.looked.missing().is_empty())
    }
}

/// A reply that is wrong about the run.
#[derive(Debug, PartialEq)]
pub(super) struct Wrong {
    /// What the model is told before it writes the reply again.
    pub(super) told: String,
    reply: String,
    /// The places that a reply with "only" was written without a look at.
    unread: Vec<&'static str>,
}

impl Wrong {
    /// Whether the answer itself may be wrong, so that a second reply
    /// without text can't take its place.
    pub(super) fn unchecked(&self) -> bool {
        !self.unread.is_empty()
    }

    /// What is shown when no second reply comes: this one, and what it was
    /// written without.
    pub(super) fn shown(&self) -> String {
        let places = match self.unread.as_slice() {
            [] => return self.reply.clone(),
            [one] => (*one).to_string(),
            [rest @ .., last] => format!("{} or {last}", rest.join(", ")),
        };
        format!("{}\n\nI didn't look at {places}.", self.reply.trim_end())
    }
}

/// What is wrong with `reply` to `asked`, if anything.
pub(super) fn wrong(asked: &str, reply: &str, did: &Did) -> Option<Wrong> {
    let mut problems: Vec<String> = Vec::new();
    if !did.waiting.is_empty() {
        let sentences = sentences(reply);
        if sentences.iter().any(|s| claims_waiting(s, did)) {
            problems.push(if did.saved.is_empty() {
                "It calls a change done, but every change of this request still waits for the user. Leave that sentence out, unless it is about something that was already so."
                    .into()
            } else {
                format!(
                    "It calls more changes done than were saved: {} saved, {} still waiting for the user. Say only what was saved.",
                    did.saved.len(),
                    did.waiting.len()
                )
            });
        }
        if sentences.iter().any(|s| miscounts(s, did)) {
            problems.push(
                "It gives another number of changes than the list shows. Leave the number out."
                    .into(),
            );
        }
    }
    let mut unread = Vec::new();
    if OWED.is_match(&plain(asked)) && ONLY.is_match(&plain(reply)) {
        unread = did.looked.missing();
    }
    if !unread.is_empty() {
        problems.push(format!(
            "It says who owes something without a look at {}. A promise is owed as much as money is. Look there first.",
            unread.join(", ")
        ));
    }
    (!problems.is_empty()).then(|| Wrong {
        told: format!(
            "The user was not shown your last reply:\n{}\nWrite the whole reply again without mentioning this message. When nothing is left to say, reply with no text.",
            problems.join("\n")
        ),
        reply: reply.to_string(),
        unread,
    })
}

/// Whether all that `reply` says is that a waiting change is done, in a few
/// words. "Gym is booked." for a task to call Sam is about something else.
pub(super) fn only_done(reply: &str, did: &Did) -> bool {
    !did.waiting.is_empty()
        && reply.split_whitespace().count() <= SHORT
        && claims_waiting(reply, did)
        && !about_another(reply, did)
}

/// Whether a short `reply` names something that no waiting change is about.
fn about_another(reply: &str, did: &Did) -> bool {
    SUBJECT.captures(&claim(reply)).is_some_and(|found| {
        !STANDS_FOR.is_match(&found[1]) && !names(&words(&found[1]), &did.waiting)
    })
}

/// Whether a reply to an entry only tells what was saved, which the app shows
/// itself: every change is saved, the entry asked nothing, and the reply
/// explains nothing. A blank `entry` is one whose words are not known here.
pub(super) fn only_recaps(entry: &str, reply: &str, did: &Did) -> bool {
    did.all_saved()
        && !entry.trim().is_empty()
        && !ASKS.is_match(&plain(entry))
        && !EXPLAINS.is_match(&plain(reply))
}

fn plain(text: &str) -> String {
    text.trim().replace('’', "'").to_lowercase()
}

/// `sentence` in lower case, from its first word after an "Okay,".
fn claim(sentence: &str) -> String {
    let sentence = plain(sentence);
    let sentence = sentence.trim_start_matches(|c: char| !c.is_alphanumeric());
    LEAD.replace(sentence, "").into_owned()
}

/// Whether `sentence` calls a waiting change done. When the run saved some
/// changes, "Added it" can be about those, so only a sentence that names a
/// waiting change by its title or kind, or that is about all of them or
/// another number of them, counts.
fn claims_waiting(sentence: &str, did: &Did) -> bool {
    let sentence = claim(sentence);
    if NOT_DONE.is_match(&sentence) {
        return false;
    }
    if let Some(found) = NAMED.captures(&sentence) {
        let subject = words(&found[1]);
        if names(&subject, &did.waiting) && !names(&subject, &did.saved) {
            return true;
        }
    }
    if !DONE.is_match(&sentence) {
        return false;
    }
    did.saved.is_empty()
        || EVERY.is_match(&sentence)
        || (BOTH.is_match(&sentence) && did.saved.len() != 2)
        || counts(&sentence).any(|(number, kind, _)| number != of_kind(&did.saved, kind))
        || KIND.captures(&sentence).is_some_and(|found| {
            of_kind(&did.saved, &found[1]) == 0 && of_kind(&did.waiting, &found[1]) > 0
        })
}

/// Whether `subject` is made of words from the titles of `changes`, such as
/// "the dentist appointment" for "Dentist".
fn names(subject: &[String], changes: &[Change]) -> bool {
    let in_title = |word: &String| changes.iter().any(|change| change.title.contains(word));
    let filler = |word: &String| {
        matches!(word.as_str(), "the" | "your" | "a" | "an" | "and" | "new")
            || THINGS.split('|').any(|thing| thing == word)
    };
    subject.iter().all(|word| in_title(word) || filler(word))
        && subject.iter().any(|word| in_title(word) && !filler(word))
}

/// The numbers of tasks, events, notes or changes that `sentence` gives, and
/// whether the word is a plural.
fn counts(sentence: &str) -> impl Iterator<Item = (usize, &str, bool)> {
    COUNT.captures_iter(sentence).filter_map(|found| {
        let (_, [number, kind, plural]) = found.extract();
        let number = number.parse().ok().or_else(|| {
            let at = NUMBERS.iter().position(|n| *n == number);
            at.map(|at| at + 1)
        })?;
        Some((number, kind, !plural.is_empty()))
    })
}

fn of_kind(changes: &[Change], kind: &str) -> usize {
    changes
        .iter()
        .filter(|change| kind == "change" || change.tool.starts_with(&format!("{kind}s_")))
        .count()
}

/// Whether `sentence` gives a number of changes that is neither the number
/// waiting, the number saved nor both together. A number of tasks or events
/// can be about records that were there.
fn miscounts(sentence: &str, did: &Did) -> bool {
    let (waiting, saved) = (did.waiting.len(), did.saved.len());
    counts(&plain(sentence)).any(|(number, kind, plural)| {
        kind == "change" && plural && ![waiting, saved, waiting + saved].contains(&number)
    })
}

/// `text` cut after each line and each full stop, question mark or
/// exclamation mark that a space follows. The parts joined are `text`.
pub(super) fn sentences(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut ended = false;
    for (at, c) in text.char_indices() {
        let next = at + c.len_utf8();
        if c == '\n' || (ended && c.is_whitespace()) {
            parts.push(&text[start..next]);
            start = next;
        }
        ended = matches!(c, '.' | '!' | '?');
    }
    if start < text.len() {
        parts.push(&text[start..]);
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each change is a tool and the title its summary quotes, if any.
    fn did(waiting: &[&str], saved: &[&str]) -> Did {
        let changes = |all: &[&str]| {
            let parts = all.iter().map(|c| c.split_once(' ').unwrap_or((c, "")));
            parts
                .map(|(tool, title)| {
                    Change::new(tool.into(), &format!("Create “{title}” at 10:00"))
                })
                .collect()
        };
        Did {
            waiting: changes(waiting),
            saved: changes(saved),
            unsaved: false,
            looked: Looked::default(),
        }
    }

    #[test]
    fn a_reply_that_calls_a_waiting_change_done_is_wrong() {
        let did = did(&["tasks_create"], &[]);
        for reply in [
            "Added it for Wed 30 Dec.",
            "Monday’s chase-Sam reminder is set for 2026-12-28.",
            "I've moved both to Friday.",
            "The meeting clashes with lunch. I’ve just rescheduled it.",
            "- Created the task",
            "All set!",
            "Okay, updated the title.",
            "Reminder set for Monday.",
            "Task added for Friday.",
            "Both added.",
            "Meeting moved to 3pm.",
            "It's scheduled for Monday.",
            "It's on your calendar.",
            "You're all set.",
            "Successfully added it.",
            "I've gone ahead and added it.",
            "Got it, added to Friday.",
            "I've set up a reminder for Monday.",
            "Scheduled both tasks for Friday.",
            "I've added both, none of them clash",
            "Added it; nothing else changed",
            "Moved last week's review to Friday.",
            "Added it; the venue is not booked yet",
            "I've added it but the venue is not booked yet",
            "I've made the changes you asked for",
            "Made two tasks for Friday.",
            "Here is what I've made:",
        ] {
            assert!(wrong("add it", reply, &did).is_some(), "{reply}");
            assert_eq!(wrong("add it", reply, &Did::default()), None, "{reply}");
        }
        for reply in [
            "",
            "Left out rent; the event doesn't list it.",
            "It isn't added yet.",
            "It's not added yet.",
            "Reminder set for Monday, but it's not saved yet",
            "Task added for Monday — not saved yet",
            "I haven't moved the meeting.",
            "Nothing is saved until you accept.",
            "None of them are saved.",
            "Once you approve it, the task is added to today.",
            "Priya added two of these herself.",
            "Set a date first?",
            "Scheduled tasks on Friday clash with it.",
            "Completed tasks this week:",
            "**Planned for Friday:** gym, dentist",
            "I added the notes you asked about last week",
            "I've put together a plan",
            "I've made two suggestions",
            "Completed yesterday.",
            "Here are three tasks due Friday",
            "One task has a guessed day, so review it",
        ] {
            assert_eq!(wrong("add it", reply, &did), None, "{reply}");
        }
    }

    /// A true answer of a few words must not be lost beside a waiting change.
    #[test]
    fn only_a_short_claim_about_a_waiting_change_is_dropped() {
        let did = did(&["tasks_create Call Sam"], &[]);
        for reply in [
            "Done.",
            "Okay, added it.",
            "It's booked.",
            "Sam is added.",
            "Tasks are saved.",
        ] {
            assert!(only_done(reply, &did), "{reply}");
        }
        for reply in [
            "Gym is booked.",
            "Nobody was added.",
            "Archived last week.",
            "Erledigt.",
        ] {
            assert!(!only_done(reply, &did), "{reply}");
        }
    }

    #[test]
    fn a_reply_after_some_changes_were_saved_is_wrong_about_all_of_them() {
        let did = did(&["events_create"], &["tasks_create"]);
        for (reply, is_wrong) in [
            ("Added the task.", false),
            ("Added one task for Friday.", false),
            ("Added it as an all-day task.", false),
            ("Added two tasks.", true),
            ("I've added both.", true),
            ("All done.", true),
            ("Everything is saved.", true),
            ("2 changes, one of them saved.", false),
            ("3 changes.", true),
        ] {
            assert_eq!(wrong("plan it", reply, &did).is_some(), is_wrong, "{reply}");
        }
    }

    #[test]
    fn a_waiting_change_is_known_by_its_title_and_its_kind() {
        let waits = did(
            &["events_create Dentist", "tasks_create Call Sam’s school"],
            &[],
        );
        let some = did(&["events_create Dentist"], &["tasks_create Buy floss"]);
        for (reply, did, is_wrong) in [
            ("Dentist added for Monday.", &waits, true),
            ("**Dentist** is now booked for Monday.", &waits, true),
            ("The dentist appointment added for Monday", &waits, true),
            ("Dentist and call Sam's school added.", &waits, true),
            ("Gym moved to Monday, says Priya.", &waits, false),
            ("Dentist not added to the calendar.", &waits, false),
            ("Dentist clashes with lunch.", &waits, false),
            ("Dentist added for Monday.", &some, true),
            ("Buy floss added for Monday.", &some, false),
            ("Added the event.", &some, true),
            ("Added the task for the event.", &some, false),
        ] {
            assert_eq!(wrong("plan it", reply, did).is_some(), is_wrong, "{reply}");
        }
    }

    #[test]
    fn a_number_of_changes_must_be_the_number_that_waits() {
        let did = did(&["tasks_create", "tasks_create", "events_create"], &[]);
        for (reply, is_wrong) in [
            ("5 changes.", true),
            ("Three changes, one with a guess about the day.", false),
            ("One change needs a day.", false),
            ("Six tasks and two events are ready.", false),
        ] {
            assert_eq!(wrong("plan it", reply, &did).is_some(), is_wrong, "{reply}");
        }
    }

    /// The app shows what an entry saved, so a reply that tells it again is
    /// left out, and an answer or an explanation never is.
    #[test]
    fn only_a_reply_that_tells_what_an_entry_saved_is_left_out() {
        let saved = did(&[], &["tasks_create Order lights", "tasks_create Ask Ana"]);
        let entry = "caught up with Theo, need to order lights and ask Ana by Friday";
        for reply in [
            "Two tasks are set for Friday 1 January, and the chat with Theo is logged.",
            "Added both tasks for Friday 1 January.",
        ] {
            assert!(only_recaps(entry, reply, &saved), "{reply}");
        }
        for reply in [
            "Ordering lights was already on your list, so I moved it to Friday.",
            "I couldn’t find a Theo in your people.",
            "I assumed Friday 1 January.",
            "Logged $40 to Theo.",
            "Which Ana did you mean?",
        ] {
            assert!(!only_recaps(entry, reply, &saved), "{reply}");
        }
        let answer = "You last saw Theo on 3 December.";
        for asked in [
            "met Theo. when did I last see him",
            "met Theo, tell me the last time I saw him",
            "met Theo. Last time?",
            "",
        ] {
            assert!(!only_recaps(asked, answer, &saved), "{asked}");
        }
        let mut failed = did(&[], &["tasks_create Order lights"]);
        failed.unsaved = true;
        for did in [
            did(&["tasks_create A"], &["tasks_create B"]),
            failed,
            Did::default(),
        ] {
            assert!(!only_recaps(entry, "Added both tasks.", &did));
        }
    }

    #[test]
    fn text_that_may_be_sent_back_waits_for_the_check() {
        let mut searched = Did::default();
        searched.looked.add("search");
        let owes = "Who owes me money?";
        for (asked, did, waits) in [
            ("Add a task", did(&["tasks_create"], &[]), true),
            ("Add a task", did(&[], &["tasks_create"]), false),
            (owes, Did::default(), true),
            (owes, searched, false),
            ("What is due?", Did::default(), false),
        ] {
            assert_eq!(did.needs_check(asked), waits, "{asked}");
        }
    }
}
