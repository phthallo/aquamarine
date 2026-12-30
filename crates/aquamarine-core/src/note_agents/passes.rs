//! The notes agents' rule passes over a set of notes: what each proposes,
//! from the notes and what the agent proposed before. The server reads both
//! from its database (`routes/ai/rule_passes.rs`), and where notes are
//! end-to-end encrypted the member's app from the notes it opened
//! (`clients/app/src/device_passes.ts`).
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    DATE_PLACEHOLDER, DISTIL_SECTION, Daily, Homes, LinkOptions, Neighbour, Newer, Target, Topic,
    distil, heading_signature, link_mentions, stale_lines, template_body,
};
use crate::identity;
use crate::markdown::note_link;

pub const REPLACE_LINE: &str = "notes_replace_line";
pub const GARDEN_LINKS: &str = "notes_garden_links";
pub const CHECK_LINES: &str = "notes_check_lines";
pub const DISTIL: &str = "notes_distil";
pub const SPOT_TEMPLATES: &str = "notes_spot_templates";
pub const FIND_HOMES: &str = "notes_find_homes";
/// The most notes one pass reads in full.
pub const NOTES_READ: usize = 200;
/// The most notes, people and projects of each kind that the gardener links
/// to, and the most notes that homes are found among.
pub const TARGETS: usize = 2000;
/// How far back the line check reads notes.
pub const CHECK_DAYS: i64 = 30;
/// How far back the distiller reads daily notes.
pub const DISTIL_DAYS: i64 = 7;
/// How far back template spotting reads notes.
pub const TEMPLATE_DAYS: i64 = 90;
/// Links one note gets from the gardener in a day.
const LINKS_A_DAY: usize = 10;
/// Notes that share headings before a template is offered.
const TEMPLATE_AFTER: usize = 3;
/// The most homes one run proposes.
const HOMES_A_RUN: usize = 20;

/// `body` with the one line that reads `line` replaced by `text`. The line
/// must occur exactly once, so that the change lands where it was meant.
pub fn replace_line(body: &str, line: &str, text: &str) -> Result<String, &'static str> {
    if line.is_empty() || line.contains('\n') {
        return Err("Give the line as the note has it, without line breaks.");
    }
    if text.contains('\n') {
        return Err("The new text must be one line.");
    }
    let mut found = 0;
    let mut out = String::with_capacity(body.len() + text.len());
    for piece in body.split_inclusive('\n') {
        let (content, end) = match piece.strip_suffix("\r\n") {
            Some(content) => (content, "\r\n"),
            None => match piece.strip_suffix('\n') {
                Some(content) => (content, "\n"),
                None => (piece, ""),
            },
        };
        if content == line {
            found += 1;
            out.push_str(text);
        } else {
            out.push_str(content);
        }
        out.push_str(end);
    }
    match found {
        0 => Err("The line is no longer in the note."),
        1 => Ok(out),
        _ => Err("The line is in the note more than once."),
    }
}

/// One change a pass proposes.
#[derive(Debug, Serialize)]
pub struct Proposal {
    pub tool: &'static str,
    pub args: Value,
    pub summary: String,
    /// Saved at once when the step saves; otherwise it waits.
    pub may_save: bool,
    /// Shown only as a suggestion mark in the note's margin.
    pub margin_only: bool,
}

/// A note as the passes read it.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub body: String,
    pub aliases: Vec<String>,
    pub link_titles: Vec<String>,
    /// A daily note's day.
    pub note_date: Option<NaiveDate>,
    /// The day all of it was written, when that is known.
    pub written_on: Option<NaiveDate>,
    /// The day it was last changed.
    pub updated_on: NaiveDate,
    pub updated_at: NaiveDateTime,
    /// The folder it is in.
    pub folder: Option<String>,
}

/// What the gardener proposed for a note before, whatever became of it.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Linked {
    /// The titles, in lower case.
    pub titles: HashSet<String>,
    /// How many of them in the last day.
    pub today: usize,
}

/// A project a mention may link to.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub other_names: Vec<String>,
    /// Its own note, which doesn't link to it.
    pub note: Option<String>,
}

/// What the gardener links to. Each kind is given the latest first.
#[derive(Default)]
pub struct Targets {
    all: Vec<Target>,
    /// A project's own note, and the target of the project.
    own: Vec<(String, String)>,
}

impl Targets {
    pub fn add_notes(&mut self, notes: impl IntoIterator<Item = Target>) {
        let notes = notes.into_iter().enumerate();
        self.all.extend(notes.map(|(n, note)| Target {
            id: target_id(n, note.id),
            ..note
        }));
    }

    /// Records of People, each its id and data. An archived one is left out.
    pub fn add_people(&mut self, people: impl IntoIterator<Item = (String, Value)>) {
        let text = |value: &Value| value.as_str().map_or("", str::trim).to_string();
        let shown = people
            .into_iter()
            .filter(|(_, data)| data["archived"] != json!(true) && !text(&data["name"]).is_empty());
        self.all.extend(shown.enumerate().map(|(n, (id, data))| {
            Target {
                record: Some(format!("people/{id}")),
                id: target_id(n, id),
                title: text(&data["name"]),
                aliases: std::iter::once(text(&data["nickname"]))
                    .chain(identity::other_names(&data).map(String::from))
                    .collect(),
                folders: Vec::new(),
            }
        }));
    }

    pub fn add_projects(&mut self, projects: impl IntoIterator<Item = Project>) {
        for (n, project) in projects.into_iter().enumerate() {
            let record = Some(format!("aquamarine/project-{}", project.id));
            let id = target_id(n, project.id);
            self.own.extend(project.note.map(|note| (note, id.clone())));
            self.all.push(Target {
                record,
                id,
                title: project.name,
                aliases: project.other_names,
                folders: Vec::new(),
            });
        }
    }
}

/// The id of the `n`th target of its kind. One past `TARGETS` has none and is
/// not linked: it is there so that its name counts as taken.
fn target_id(n: usize, id: String) -> String {
    if n < TARGETS { id } else { String::new() }
}

/// G16: mentions of `targets` in the `changed` notes. `before` is by note.
pub fn garden(
    changed: &[Note],
    targets: &Targets,
    before: &HashMap<String, Linked>,
    markdown: bool,
) -> Vec<Proposal> {
    let none = Linked::default();
    let mut out = Vec::new();
    for note in changed {
        let Linked { titles, today } = before.get(&note.id).unwrap_or(&none);
        let left = LINKS_A_DAY.saturating_sub(*today);
        if left == 0 {
            continue;
        }
        let tried = targets.all.iter();
        let own = targets.own.iter().filter(|(page, _)| *page == note.id);
        let skip = tried
            .filter(|t| titles.contains(&t.title.to_lowercase()))
            .map(|t| t.id.clone())
            .chain(own.map(|(_, project)| project.clone()))
            .chain([String::new()])
            .collect();
        let options = LinkOptions {
            own_title: note.title.clone(),
            markdown,
            limit: left,
            skip,
        };
        for edit in link_mentions(&note.body, &targets.all, &options) {
            let mut args = json!({
                "id": note.id,
                "line": edit.line,
                "text": edit.text,
                "link": edit.title,
            });
            if !edit.exact {
                args["reason"] = json!(format!("Close to “{}”", edit.title));
            }
            out.push(Proposal {
                tool: REPLACE_LINE,
                summary: format!("Link “{}” to {}", edit.found, edit.title),
                args,
                may_save: edit.exact,
                margin_only: !edit.exact,
            });
        }
    }
    out
}

/// G18: lines in recent `notes` that have gone out of date. `asked` holds the
/// note and line of each one suggested before.
pub fn check(notes: &[Note], asked: &HashSet<(String, String)>, today: NaiveDate) -> Vec<Proposal> {
    let by_title: HashMap<String, usize> = notes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.title.to_lowercase(), i))
        .collect();
    let mut out = Vec::new();
    for note in notes {
        let own = note.title.to_lowercase();
        // Notes it links to and notes that link to it, changed after it.
        let newer: Vec<Newer> = notes
            .iter()
            .filter(|other| other.id != note.id && other.updated_at > note.updated_at)
            .filter(|other| {
                note.link_titles.iter().any(|t| {
                    by_title
                        .get(&t.to_lowercase())
                        .is_some_and(|i| notes[*i].id == other.id)
                }) || other.link_titles.iter().any(|t| t.to_lowercase() == own)
            })
            .map(|other| Newer {
                title: other.title.clone(),
                date: other.updated_on.to_string(),
                body: other.body.clone(),
            })
            .collect();
        for edit in stale_lines(&note.body, note.written_on, today, &newer) {
            if asked.contains(&(note.id.clone(), edit.line.clone())) {
                continue;
            }
            out.push(Proposal {
                tool: REPLACE_LINE,
                summary: format!("Update “{}”", edit.line.trim()),
                args: json!({
                    "id": note.id,
                    "line": edit.line,
                    "text": edit.text,
                    "reason": edit.reason,
                }),
                may_save: false,
                margin_only: true,
            });
        }
    }
    out
}

/// G19: lines of the last week's daily notes, gathered into the notes they
/// name. `waiting` holds the notes with a proposal that still waits.
pub fn distil_days(days: &[Note], candidates: &[Note], waiting: &HashSet<String>) -> Vec<Proposal> {
    let named: HashSet<String> = days
        .iter()
        .flat_map(|d| d.link_titles.iter().map(|t| t.to_lowercase()))
        .collect();
    let mut daily = Vec::with_capacity(days.len());
    for day in days {
        let Some(date) = day.note_date else { continue };
        daily.push(Daily {
            title: day.title.clone(),
            date: date.to_string(),
            body: day.body.clone(),
        });
    }
    // Topics: notes a daily note links to, or whose title a tag spells.
    let text: String = daily.iter().map(|d| d.body.to_lowercase()).collect();
    let topics: Vec<(&Note, Topic)> = candidates
        .iter()
        .filter(|n| {
            let tag = format!(
                "#{}",
                n.title
                    .trim()
                    .to_lowercase()
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join("-")
            );
            named.contains(&n.title.to_lowercase()) || text.contains(&tag)
        })
        .map(|n| {
            (
                n,
                Topic {
                    id: n.id.clone(),
                    title: n.title.clone(),
                    aliases: n.aliases.clone(),
                },
            )
        })
        .collect();
    let only: Vec<Topic> = topics.iter().map(|(_, t)| t.clone()).collect();
    let bodies: HashMap<String, &str> = topics
        .iter()
        .map(|(n, t)| (t.id.clone(), n.body.as_str()))
        .collect();
    let mut out = Vec::new();
    for found in distil(&daily, &only) {
        if waiting.contains(&found.topic) {
            continue;
        }
        let body = bodies.get(&found.topic).copied().unwrap_or_default();
        let entries: Vec<String> = found
            .entries
            .into_iter()
            .filter(|e| !body.contains(e.trim_start_matches("- ")))
            .collect();
        if entries.is_empty() {
            continue;
        }
        let count = entries.len();
        out.push(Proposal {
            tool: "notes_upsert",
            summary: format!(
                "Add {count} {} from daily notes to “{}”",
                if count == 1 { "line" } else { "lines" },
                found.title
            ),
            args: json!({ "id": found.topic, "section": DISTIL_SECTION, "entries": entries }),
            may_save: true,
            margin_only: false,
        });
    }
    out
}

/// G21: a template for each heading structure that three `notes` (newest
/// first) share and none of the `templates`, made or offered, has.
pub fn templates(notes: &[Note], templates: &[String]) -> Vec<Proposal> {
    let taken: HashSet<String> = templates
        .iter()
        .filter_map(|b| heading_signature(b))
        .collect();
    let mut groups: HashMap<String, Vec<&Note>> = HashMap::new();
    for note in notes {
        if let Some(signature) = heading_signature(&note.body) {
            groups.entry(signature).or_default().push(note);
        }
    }
    let mut groups: Vec<(String, Vec<&Note>)> = groups
        .into_iter()
        .filter(|(signature, notes)| notes.len() >= TEMPLATE_AFTER && !taken.contains(signature))
        .collect();
    groups.sort_by_key(|(_, notes)| std::cmp::Reverse(notes[0].updated_at));
    groups
        .into_iter()
        .map(|(_, notes)| {
            let first = notes[0];
            let body = template_body(&first.body);
            let title = template_title(&body, &first.title);
            Proposal {
                tool: "notes_create",
                summary: format!(
                    "Make a template from {} notes like “{}”",
                    notes.len(),
                    first.title
                ),
                args: json!({ "title": title, "body": body, "template": true }),
                may_save: true,
                margin_only: false,
            }
        })
        .collect()
}

/// A template's title: its first heading without the date, else the note's
/// title, then "template".
fn template_title(body: &str, fallback: &str) -> String {
    let name = heading_name(body)
        .or_else(|| heading_name(&template_body(&format!("# {fallback}\n"))))
        .unwrap_or_default();
    if name.is_empty() {
        "Template".into()
    } else {
        format!("{name} template")
    }
}

/// The first heading of a template's body, without its date.
fn heading_name(body: &str) -> Option<String> {
    body.lines()
        .find(|l| l.starts_with('#'))
        .map(|l| l.trim_start_matches('#').replace(DATE_PLACEHOLDER, ""))
        .map(|l| {
            let mut words: Vec<&str> = l
                .split_whitespace()
                .filter(|w| !matches!(*w, "-" | "–" | "—" | ":" | ","))
                .collect();
            // "Week of {{date}}" names a week, not a "Week of".
            while words.last().is_some_and(|w| {
                matches!(
                    w.to_lowercase().as_str(),
                    "of" | "for" | "on" | "the" | "from"
                )
            }) {
                words.pop();
            }
            words.join(" ").trim_end_matches([':', ',']).to_string()
        })
        .filter(|l| !l.is_empty())
}

/// How links to notes are written: the path of each folder, top first, by id.
#[derive(Debug, Default, Deserialize)]
pub struct Titled {
    pub markdown: bool,
    pub paths: HashMap<String, Vec<String>>,
}

/// G20: a folder and links for each of the `homeless` among `notes`, by
/// index. `skip` holds the ids of those to leave alone.
pub fn homes(
    notes: &[Neighbour],
    homeless: &[usize],
    skip: &HashSet<String>,
    write: &Titled,
) -> Vec<Proposal> {
    let titles: HashMap<&str, &str> = notes
        .iter()
        .map(|n| (n.id.as_str(), n.title.as_str()))
        .collect();
    let parents: HashMap<&str, &str> = notes
        .iter()
        .filter_map(|n| Some((n.id.as_str(), n.folder.as_deref()?)))
        .collect();
    let mut out = Vec::new();
    let mut homes = 0;
    let index = Homes::new(notes);
    for &i in homeless {
        if homes >= HOMES_A_RUN {
            break;
        }
        let note = &notes[i];
        if skip.contains(&note.id) {
            continue;
        }
        let home = index.suggest(&note.id, &note.title, &note.body);
        if home.folder.is_none() && home.related.is_empty() {
            continue;
        }
        homes += 1;
        if let Some(folder) = &home.folder {
            let name = write
                .paths
                .get(folder)
                .and_then(|path| path.last())
                .map_or("", String::as_str);
            out.push(Proposal {
                tool: "notes_move",
                summary: format!("Move “{}” into {}", note.title.trim(), name.trim()),
                args: json!({ "id": note.id, "parent_id": folder }),
                may_save: true,
                margin_only: false,
            });
        }
        if !home.related.is_empty() {
            let links: Vec<String> = home
                .related
                .iter()
                .filter_map(|r| {
                    let title = titles.get(r.as_str())?.trim();
                    if !write.markdown {
                        return Some(format!("[[{title}]]"));
                    }
                    let path = parents
                        .get(r.as_str())
                        .and_then(|p| write.paths.get(*p))
                        .cloned()
                        .unwrap_or_default();
                    let path: Vec<&str> = path.iter().map(String::as_str).collect();
                    Some(note_link(title, &path, title))
                })
                .collect();
            out.push(Proposal {
                tool: "notes_append",
                summary: format!(
                    "Link “{}” to {}",
                    note.title.trim(),
                    home.related
                        .iter()
                        .filter_map(|r| titles.get(r.as_str()))
                        .map(|t| format!("“{}”", t.trim()))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
                args: json!({ "id": note.id, "text": format!("Related: {}", links.join(", ")) }),
                may_save: true,
                margin_only: false,
            });
        }
    }
    out
}

/// Every note of a workspace, as the member's app opened them, and what the
/// server knows of an agent's pass over them.
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Opened {
    pub now: NaiveDateTime,
    pub today: NaiveDate,
    /// When the pass was last run over the notes.
    pub since: NaiveDateTime,
    /// Pages that are no template, draft or in the trash.
    pub notes: Vec<Note>,
    /// The bodies of the templates.
    pub templates: Vec<String>,
    /// Ids of the notes a week old at the top level, without tags.
    pub unsorted: HashSet<String>,
    /// Ids of the notes that another member just changed.
    pub busy: HashSet<String>,
    pub markdown: bool,
    /// Each folder's path, top first.
    pub paths: HashMap<String, Vec<String>>,
    /// The records of People that the app can read, the latest first.
    pub people: Vec<Person>,
    /// Projects that are not archived, the last changed first.
    pub projects: Vec<Project>,
    /// What the agent proposed before.
    pub earlier: Vec<Earlier>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Person {
    pub id: String,
    pub data: Value,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Earlier {
    pub tool: String,
    pub arguments: Value,
    pub waiting: bool,
    pub at: NaiveDateTime,
}

impl Earlier {
    fn text(&self, key: &str) -> Option<String> {
        self.arguments[key].as_str().map(str::to_string)
    }
}

/// What the pass `tool` proposes over `opened`, reading as many notes as the
/// server does of plain ones.
pub fn over(tool: &str, mut opened: Opened) -> Vec<Proposal> {
    opened.notes.sort_by_key(|n| Reverse(n.updated_at));
    let Opened {
        now,
        today,
        since,
        notes,
        mut templates,
        unsorted,
        busy,
        markdown,
        paths,
        people,
        projects,
        earlier,
    } = opened;
    let by = |name: &'static str| earlier.iter().filter(move |e| e.tool == name);
    let changed = |since: NaiveDateTime, daily: bool| -> Vec<Note> {
        let read = notes.iter().filter(|n| n.updated_at > since);
        read.filter(|n| daily || n.note_date.is_none())
            .take(NOTES_READ)
            .cloned()
            .collect()
    };
    let titled = || {
        let titled = |n: &&Note| n.note_date.is_none() && !n.title.trim().is_empty();
        notes.iter().filter(titled)
    };
    match tool {
        GARDEN_LINKS => {
            let mut before: HashMap<String, Linked> = HashMap::new();
            for one in by(REPLACE_LINE) {
                if let (Some(id), Some(link)) = (one.text("id"), one.text("link")) {
                    let linked = before.entry(id).or_default();
                    linked.titles.insert(link.to_lowercase());
                    linked.today += usize::from(one.at > now - TimeDelta::days(1));
                }
            }
            let folders = |n: &Note| paths.get(n.folder.as_ref()?).filter(|_| markdown).cloned();
            let mut targets = Targets::default();
            targets.add_notes(titled().map(|n| Target {
                id: n.id.clone(),
                title: n.title.clone(),
                aliases: n.aliases.clone(),
                folders: folders(n).unwrap_or_default(),
                record: None,
            }));
            targets.add_people(people.into_iter().map(|p| (p.id, p.data)));
            targets.add_projects(projects);
            garden(&changed(since, true), &targets, &before, markdown)
        }
        CHECK_LINES => {
            let asked = by(REPLACE_LINE)
                .filter_map(|e| Some((e.text("id")?, e.text("line")?)))
                .collect();
            check(
                &changed(now - TimeDelta::days(CHECK_DAYS), true),
                &asked,
                today,
            )
        }
        DISTIL => {
            let from = today - TimeDelta::days(DISTIL_DAYS);
            let mut days: Vec<Note> = notes
                .iter()
                .filter(|n| n.note_date.is_some_and(|day| day >= from))
                .cloned()
                .collect();
            days.sort_by_key(|n| n.note_date);
            days.truncate(NOTES_READ);
            let topics: Vec<Note> = titled().take(TARGETS).cloned().collect();
            let waiting = by("notes_upsert").filter(|e| e.waiting);
            distil_days(
                &days,
                &topics,
                &waiting.filter_map(|e| e.text("id")).collect(),
            )
        }
        SPOT_TEMPLATES => {
            templates.extend(by("notes_create").filter_map(|e| e.text("body")));
            let since = now - TimeDelta::days(TEMPLATE_DAYS);
            self::templates(&changed(since, false), &templates)
        }
        FIND_HOMES => {
            // The notes that link to each title.
            let mut linked: HashMap<String, Vec<&str>> = HashMap::new();
            for note in &notes {
                for title in &note.link_titles {
                    let from = linked.entry(title.trim().to_lowercase()).or_default();
                    from.push(&note.id);
                }
            }
            let is_linked = |n: &Note| {
                let from = linked.get(&n.title.trim().to_lowercase());
                from.is_some_and(|from| from.iter().any(|id| *id != n.id))
            };
            let read: Vec<&Note> = titled().take(TARGETS).collect();
            let homeless: Vec<usize> = (0..read.len())
                .filter(|&i| {
                    let note = read[i];
                    unsorted.contains(&note.id) && note.link_titles.is_empty() && !is_linked(note)
                })
                .collect();
            let neighbours: Vec<Neighbour> = read
                .iter()
                .map(|n| Neighbour {
                    id: n.id.clone(),
                    title: n.title.clone(),
                    body: n.body.clone(),
                    folder: n.folder.clone().filter(|f| paths.contains_key(f)),
                })
                .collect();
            let asked = by("notes_move").chain(by("notes_append"));
            let skip = asked.filter_map(|e| e.text("id")).chain(busy).collect();
            homes(&neighbours, &homeless, &skip, &Titled { markdown, paths })
        }
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_replaced_only_where_it_occurs_once() {
        let body = "# Plan\r\nVenue: TBD\r\nFood\n";
        assert_eq!(
            replace_line(body, "Venue: TBD", "Venue: Town Hall").as_deref(),
            Ok("# Plan\r\nVenue: Town Hall\r\nFood\n")
        );
        assert_eq!(replace_line("a\nb", "b", "c").as_deref(), Ok("a\nc"));
        assert!(replace_line("a\na", "a", "b").is_err());
        assert!(replace_line("a", "missing", "b").is_err());
        assert!(replace_line("a", "a", "b\nc").is_err());
        assert!(replace_line("a", "", "b").is_err());
        // A line is a whole line: "Venue: TBD later" is not "Venue: TBD".
        assert!(replace_line("Venue: TBD later", "Venue: TBD", "x").is_err());
    }

    /// The app sends every note, so what the server's queries leave out is
    /// left out here: a link proposed before, and notes from before `since`.
    #[test]
    fn a_pass_over_opened_notes_proposes_each_link_once() {
        let run = |since: &str, earlier: Value| {
            let note = |id: &str, title: &str, body: &str| {
                json!({ "id": id, "title": title, "body": body, "updated_on": "2026-12-30",
                    "updated_at": "2026-12-30T09:00:00" })
            };
            let opened = json!({ "now": "2026-12-30T10:00:00", "today": "2026-12-30", "since": since,
                "notes": [note("a", "Plan", "See Venue options first"), note("b", "Venue options", "")],
                "earlier": earlier });
            let found = over(GARDEN_LINKS, serde_json::from_value(opened).unwrap());
            let texts = found
                .iter()
                .map(|p| p.args["text"].as_str().unwrap().to_string());
            texts.collect::<Vec<_>>()
        };
        assert_eq!(
            run("2026-12-30T08:00:00", json!([])),
            ["See [[Venue options]] first"]
        );
        assert!(run("2026-12-30T09:30:00", json!([])).is_empty());
        let before = json!([{ "tool": REPLACE_LINE, "at": "2026-12-29T10:00:00",
            "arguments": { "id": "a", "link": "Venue options" } }]);
        assert!(run("2026-12-30T08:00:00", before).is_empty());
    }

    /// The records an app sends beside its notes: neither an archived person
    /// nor the project of the note itself is linked.
    #[test]
    fn a_pass_over_opened_notes_links_people_and_projects() {
        let opened = json!({ "now": "2026-12-30T10:00:00", "today": "2026-12-30", "since": "2026-12-30T08:00:00",
            "notes": [{ "id": "a", "title": "Plan", "updated_at": "2026-12-30T09:00:00",
                "body": "Ask Priya Shah\nAsk Omar Haddad\nSee BIO214\nSee Garden plan" }],
            "people": [{ "id": "p", "data": { "name": "Priya Shah" } },
                { "id": "o", "data": { "name": "Omar Haddad", "archived": true } }],
            "projects": [{ "id": "b", "name": "Biology", "other_names": ["BIO214"] },
                { "id": "g", "name": "Garden plan", "note": "a" }] });
        let found = over(GARDEN_LINKS, serde_json::from_value(opened).unwrap());
        let texts: Vec<&str> = found
            .iter()
            .filter_map(|p| p.args["text"].as_str())
            .collect();
        assert_eq!(
            texts,
            [
                "Ask [@Priya Shah](aquamarine:people/p)",
                "See [BIO214](aquamarine:aquamarine/project-b)"
            ]
        );
    }
}
