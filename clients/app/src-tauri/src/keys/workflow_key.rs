// The statement a member confirms before this device gives the server a
// copy of collection keys for one workflow (PUT /workflows/:id/key). The
// webview chooses every argument, so the statement is built here from the
// same values that are wrapped or sent, and names each of them.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const DAYS: [u32; 3] = [7, 30, 90];

#[derive(Deserialize)]
pub struct Request {
    // The server the webview talks to, as its origin; holder keys are pinned per server.
    pub server: String,
    pub account_id: String,
    pub workflow_id: String,
    pub workflow_name: String,
    // (extension, collection, key version)
    pub collections: Vec<(String, String, u32)>,
    // One of DAYS; the expiry is worked out here from this device's clock.
    pub days: u32,
    pub provider_host: String,
    pub holder_public_key: String,
    pub web_search: bool,
    pub search_host: Option<String>,
    // The workflow saves at once ("Changes"), as the grant will send it.
    pub saves: bool,
    // A run may still search the web, and still save outside encrypted
    // collections without asking, after it has read encrypted data.
    #[serde(default)]
    pub search_after_read: bool,
    #[serde(default)]
    pub save_after_read: bool,
    // The workspace has more than one member.
    pub shared: bool,
}

#[derive(Serialize)]
pub struct WrappedCopy {
    pub extension_id: String,
    pub collection: String,
    pub key_version: u32,
    pub ephemeral_public_key: String,
    pub wrapped_key: String,
}

// What the webview sends as the grant, beside the workflow's own fields.
#[derive(Serialize)]
pub struct Body {
    pub collections: Vec<WrappedCopy>,
    pub expires_at: String,
    pub provider_host: String,
    pub web_search: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search_host: Option<String>,
    pub saves: bool,
    pub search_after_read: bool,
    pub save_after_read: bool,
}

// The values the dialog prints, checked and cleaned. They are what goes into
// each copy's associated data and the body.
#[derive(Clone)]
pub struct Grant {
    pub workflow_name: String,
    pub collections: Vec<(String, String)>,
    pub expires_at: String,
    pub provider_host: String,
    // The search provider's host when web search is allowed.
    pub search_host: Option<String>,
    pub saves: bool,
    pub search_after_read: bool,
    pub save_after_read: bool,
    pub shared: bool,
}

// A name or host on one line: a control character could start a line of
// the statement that the member would read as the app's, and a NUL makes
// the native dialog panic.
fn one_line(text: &str, limit: usize) -> String {
    let cleaned: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let trimmed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    trimmed.chars().take(limit).collect()
}

impl Grant {
    pub fn from_request(request: &Request, now_unix: u64) -> Result<Grant, String> {
        if request.collections.is_empty() {
            return Err("choose at least one collection".into());
        }
        let mut collections: Vec<(String, String)> = Vec::new();
        for (extension, collection, _) in &request.collections {
            if collections.iter().any(|(e, c)| e == extension && c == collection) {
                return Err(format!("{extension}'s {collection} is listed twice"));
            }
            collections.push((extension.clone(), collection.clone()));
        }
        if !DAYS.contains(&request.days) {
            return Err("the key can be kept for 7, 30 or 90 days".into());
        }
        let workflow_name = one_line(&request.workflow_name, 120);
        let provider_host = one_line(&request.provider_host, 253);
        if workflow_name.is_empty() {
            return Err("the workflow has no name".into());
        }
        if provider_host.is_empty() {
            return Err("add an AI model first".into());
        }
        let search_host = if request.web_search {
            let host = one_line(request.search_host.as_deref().unwrap_or_default(), 253);
            if host.is_empty() {
                return Err("set up web search first".into());
            }
            Some(host)
        } else {
            None
        };
        if request.search_after_read && !request.web_search {
            return Err("searching after reading needs web search".into());
        }
        if request.save_after_read && !request.saves {
            return Err("saving after reading needs Save at once".into());
        }
        Ok(Grant {
            workflow_name,
            collections,
            expires_at: expires_at(now_unix, request.days),
            provider_host,
            search_host,
            saves: request.saves,
            search_after_read: request.search_after_read,
            save_after_read: request.save_after_read,
            shared: request.shared,
        })
    }
}

// The day of the proleptic Gregorian calendar `days` after 1970-01-01.
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

// `days` from now in UTC, to the second, as the server reads it:
// "2027-01-06T03:12:45Z".
pub fn expires_at(now_unix: u64, days: u32) -> String {
    let at = now_unix as i64 + i64::from(days) * 86_400;
    let (year, month, day) = civil(at.div_euclid(86_400));
    let second = at.rem_euclid(86_400);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", second / 3600, second / 60 % 60, second % 60)
}

const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// "6 January 2027 at 03:12 UTC", read from the expiry string itself, so the
// dialog prints what goes into the associated data.
fn when(expires_at: &str) -> String {
    let part = |range: std::ops::Range<usize>| expires_at.get(range).and_then(|s| s.parse::<usize>().ok());
    match (part(0..4), part(5..7), part(8..10), expires_at.get(11..16)) {
        (Some(year), Some(month @ 1..=12), Some(day), Some(time)) => format!("{day} {} {year} at {time} UTC", MONTHS[month - 1]),
        _ => expires_at.to_string(),
    }
}

// How the statement names a collection: the app's own names for notes and
// calendar events, the ids for an extension's.
struct Noun {
    title: String,
    plural: String,
    singular: String,
}

fn noun(extension: &str, collection: &str) -> Noun {
    match (extension, collection) {
        ("aquamarine", "pages") => Noun { title: "Notes".into(), plural: "notes".into(), singular: "note".into() },
        ("aquamarine", "calendar_events") => Noun { title: "Calendar".into(), plural: "calendar events".into(), singular: "calendar event".into() },
        _ => {
            let title = format!("{} ({})", one_line(&collection.replace('_', " "), 60), one_line(extension, 120));
            Noun { plural: format!("records in {title}"), singular: format!("record in {title}"), title }
        }
    }
}

// "a", "a and b", "a, b and c".
fn sentence(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

// The dialog's title and text.
pub fn statement(grant: &Grant) -> (String, String) {
    compose(std::slice::from_ref(&grant.workflow_name), grant)
}

// One dialog for the copies of several workflows. Every value the statement
// names must be the same for all of them; only the names and the Changes
// setting may differ, and the save line used is true of both settings.
pub fn statement_many(grants: &[Grant]) -> Result<(String, String), String> {
    let first = grants.first().ok_or("choose at least one workflow")?;
    if grants.len() == 1 {
        return Ok(statement(first));
    }
    let sorted = |g: &Grant| {
        let mut c = g.collections.clone();
        c.sort();
        c
    };
    let same = |g: &Grant| {
        sorted(g) == sorted(first)
            && g.expires_at == first.expires_at
            && g.provider_host == first.provider_host
            && g.search_host == first.search_host
            && g.search_after_read == first.search_after_read
            && g.save_after_read == first.save_after_read
            && g.shared == first.shared
    };
    if !grants.iter().all(same) {
        return Err("these workflows' keys differ, so confirm them one at a time".into());
    }
    let names: Vec<String> = grants.iter().map(|g| g.workflow_name.clone()).collect();
    let merged = Grant { saves: grants.iter().any(|g| g.saves), ..first.clone() };
    Ok(compose(&names, &merged))
}

fn compose(names: &[String], grant: &Grant) -> (String, String) {
    let nouns: Vec<Noun> = grant.collections.iter().map(|(e, c)| noun(e, c)).collect();
    let titles = sentence(&nouns.iter().map(|n| n.title.clone()).collect::<Vec<_>>());
    let plurals = sentence(&nouns.iter().map(|n| n.plural.clone()).collect::<Vec<_>>());
    let singulars = sentence(&nouns.iter().map(|n| n.singular.clone()).collect::<Vec<_>>());
    let many = nouns.len() > 1;
    let key = if many { "keys" } else { "key" };
    let it = if many { "them" } else { "it" };
    let opens = if many { "open" } else { "opens" };
    let moves = if many { "move" } else { "moves" };
    let notes = grant.collections.iter().any(|(e, c)| e == "aquamarine" && c == "pages");
    let date = when(&grant.expires_at);
    let host = &grant.provider_host;
    let workflows = names.len() > 1;
    let quoted = sentence(&names.iter().map(|n| format!("\"{n}\"")).collect::<Vec<_>>());
    // "this workflow" or "these workflows", with the verb that follows.
    let (this, these_runs, this_s, may, saves_word, ends) = if workflows {
        ("these workflows", "these workflows' runs", "these workflows'", "These workflows may", "these workflows still save", "Each copy ends")
    } else {
        ("this workflow", "this workflow's runs", "this workflow's", "This workflow may", "this workflow still saves", "It ends")
    };
    let this_cap = if workflows { "These workflows" } else { "This workflow" };
    let opens_w = if workflows { "open" } else { "opens" };
    let deleted = if workflows { "its workflow is deleted" } else { "the workflow is deleted" };
    let turning = if workflows { "Turning one off" } else { "Turning it off" };
    let ending = if workflows { "they end" } else { "it ends" };

    let opening = format!(
        "Your {plurals} are end-to-end encrypted: the server stores them and cannot read them. If you continue, this device gives the server a copy of the {titles} {key}, so that runs of {quoted} can read {plurals} while your devices are off. Until you turn this off or {ending} on {date}, the server can read every {singular} in this workspace, and so can anyone who controls it or gains access to it. Each run sends the {plurals} it reads to your AI model at {host}.",
        singular = singulars
    );

    let mut lines = Vec::new();
    let comments = if notes { " and the AI comments on notes" } else { "" };
    let others = if grant.shared { format!(" That includes other members' {plurals}. They are told.") } else { String::new() };
    lines.push(format!("The {key} {opens} every {singulars} here{comments}, not only the {plurals} {this} {opens_w}.{others}"));
    lines.push(format!("The app uses the {key} only to read, during {these_runs}. That is a rule in the server's code: whoever controls the server could also use {it} to change {plurals}."));
    lines.push("Text sent to the AI model cannot be taken back.".into());
    lines.push(format!("A run's reply is stored on the server without encryption and can repeat text from your {plurals}. What it read is not stored."));
    lines.push("What a run writes to encrypted notes waits on the server without encryption, for at most 30 days, until one of your devices saves it or you decide.".into());
    match &grant.search_host {
        Some(search) if grant.search_after_read => lines.push(format!("After it has read encrypted data, {this} may still search the web. Text planted in a note, a calendar event or a web page could then make it send text from your {plurals} to your search provider at {search}. You are notified each time it does.")),
        Some(search) => lines.push(format!("{may} search the web only before it has read encrypted data in a run. A search is sent to your search provider at {search}. After reading, it can no longer search.")),
        None => lines.push(format!("{this_cap} can't search the web.")),
    }
    lines.push(format!("{this_cap} can't fetch web pages or use remote servers."));
    if grant.saves && grant.save_after_read {
        lines.push(format!("After it has read encrypted data, {saves_word} tasks, events and other unencrypted records without asking. Text planted in a note, a calendar event or a web page could then make it copy text from your {plurals} into them, and those records are sent on to your synced calendars, webhooks, report emails and connected apps. You are notified each time it does. A change to a published note still asks you first."));
    } else if grant.saves {
        lines.push(format!("Once a run has read encrypted data, what it saves outside encrypted {titles} waits for you, also in \"Save at once\". Before that it saves as any workflow does. A change to a published note always asks you first."));
    } else {
        lines.push(format!("In \"Ask me first\" {this_s} changes outside encrypted notes wait for you to accept them."));
    }
    let removed = if grant.shared { ", an owner or admin removes it, you stop being an owner or admin or leave the workspace" } else { "" };
    let search_pause = if grant.search_host.is_some() { ", and changing your search provider stops its web search until you confirm again" } else { "" };
    lines.push(format!(
        "{ends} on {date}, or sooner if you turn it off{removed}, {deleted}, its instructions or Changes setting are edited without confirming again, it is changed to run one tool, you turn AI off, your account key is reset, or {titles} {moves} to a new key. Changing your AI model's address, its API key or the model stops its runs until you confirm again{search_pause}."
    ));
    lines.push(format!("{turning} deletes the server's copy. A backup of the server made before then still holds it, and moving {titles} to a new key makes that copy useless."));
    lines.push(format!("To stop this for all workflows, turn off \"Run workflows while my devices are off\" under {titles} in Settings > Encryption."));

    let list: Vec<String> = lines.iter().map(|line| format!("• {line}")).collect();
    let text = format!("{opening}\n\n{}\n\nIf you did not ask for this, cancel.", list.join("\n"));
    let title = if workflows { format!("Give the server a key to {titles} for {} workflows?", names.len()) } else { format!("Give the server a key to {titles}?") };
    (title, text)
}

// The holder key each server used the last time this device gave it a
// workflow key, by server origin. The webview names the holder key, so a
// changed one is stated before anything is wrapped to it.
pub type Pins = BTreeMap<String, String>;

pub const PINS_NAME: &str = "workflow_holder_keys";

pub const HOLDER_CHANGED: &str = "This server's key for holding workflow keys has changed since you last did this. Continue only if you expect that, for example after the server was reinstalled.";

#[derive(Debug, PartialEq)]
pub enum Pin {
    First,
    Same,
    Changed,
}

// "https://Example.com/" and "https://example.com" are one server.
pub fn origin(server: &str) -> String {
    server.trim().trim_end_matches('/').to_ascii_lowercase()
}

pub fn pin(pins: &Pins, server: &str, holder_public_key: &str) -> Pin {
    match pins.get(&origin(server)) {
        None => Pin::First,
        Some(known) if known == holder_public_key => Pin::Same,
        Some(_) => Pin::Changed,
    }
}

// The statement with the warning first when the holder key changed.
pub fn warned(text: String, pin: &Pin) -> String {
    if *pin == Pin::Changed { format!("{HOLDER_CHANGED}\n\n{text}") } else { text }
}

// The pins after the person said yes: the server's entry is now this key.
pub fn pinned(mut pins: Pins, server: &str, holder_public_key: &str) -> Pins {
    pins.insert(origin(server), holder_public_key.to_string());
    pins
}

#[cfg(test)]
mod tests {
    use super::super::{crypto, messages};
    use super::*;
    use p256::elliptic_curve::Generate;
    use p256::SecretKey;

    // 2026-12-07T03:12:45Z
    const NOW: u64 = 1_796_601_600 + 3 * 3600 + 12 * 60 + 45;

    fn request(collections: &[(&str, &str)]) -> Request {
        Request {
            server: "https://aquamarine.example".into(),
            account_id: "a1".into(),
            workflow_id: "w1".into(),
            workflow_name: "Morning news".into(),
            collections: collections.iter().map(|(e, c)| (e.to_string(), c.to_string(), 1)).collect(),
            days: 30,
            provider_host: "api.anthropic.com".into(),
            holder_public_key: String::new(),
            web_search: false,
            search_host: None,
            saves: false,
            search_after_read: false,
            save_after_read: false,
            shared: false,
        }
    }

    fn text(request: &Request) -> (String, String) {
        statement(&Grant::from_request(request, NOW).unwrap())
    }

    #[test]
    fn binds_the_same_associated_data_as_the_server() {
        let account = "00000000-0000-0000-0000-000000000001";
        let workflow = "00000000-0000-0000-0000-000000000002";
        assert_eq!(
            messages::workflow_key_aad(account, workflow, "aquamarine", "pages", 1, "2027-01-06T00:00:00Z", "api.anthropic.com", "", false, (false, false)),
            "workflow-key|00000000-0000-0000-0000-000000000001|00000000-0000-0000-0000-000000000002|aquamarine|pages|1|2027-01-06T00:00:00Z|api.anthropic.com||0|0|0"
        );
        assert_eq!(
            messages::workflow_key_aad(account, workflow, "aquamarine", "pages", 1, "2027-01-06T00:00:00Z", "api.anthropic.com", "api.search.brave.com", true, (true, false)),
            "workflow-key|00000000-0000-0000-0000-000000000001|00000000-0000-0000-0000-000000000002|aquamarine|pages|1|2027-01-06T00:00:00Z|api.anthropic.com|api.search.brave.com|1|1|0"
        );
        assert!(messages::workflow_key_aad(account, workflow, "aquamarine", "pages", 1, "2027-01-06T00:00:00Z", "api.anthropic.com", "", false, (false, true)).ends_with("||0|0|1"));
    }

    #[test]
    fn a_wrapped_copy_opens_only_with_its_own_associated_data() {
        let holder = SecretKey::generate();
        let key = [7u8; crypto::KEY_BYTES];
        let aad = |workflow: &str, expires_at: &str, provider: &str, search: &str, after_read: (bool, bool)| {
            messages::workflow_key_aad("a1", workflow, "aquamarine", "pages", 1, expires_at, provider, search, !search.is_empty(), after_read)
        };
        let given = aad("w1", "2027-01-06T00:00:00Z", "api.anthropic.com", "", (false, false));
        let (ephemeral, wrapped) = crypto::wrap(&key, &crypto::public_key_of(&holder), &given).unwrap();
        assert_eq!(&crypto::unwrap(&holder, &ephemeral, &wrapped, &given).unwrap()[..], &key[..]);
        for other in [
            aad("w2", "2027-01-06T00:00:00Z", "api.anthropic.com", "", (false, false)),
            aad("w1", "2027-02-06T00:00:00Z", "api.anthropic.com", "", (false, false)),
            aad("w1", "2027-01-06T00:00:00Z", "evil.example", "", (false, false)),
            aad("w1", "2027-01-06T00:00:00Z", "api.anthropic.com", "api.search.brave.com", (false, false)),
            aad("w1", "2027-01-06T00:00:00Z", "api.anthropic.com", "", (true, false)),
            aad("w1", "2027-01-06T00:00:00Z", "api.anthropic.com", "", (false, true)),
        ] {
            assert!(crypto::unwrap(&holder, &ephemeral, &wrapped, &other).is_err(), "{other} opened it");
        }
    }

    #[test]
    fn the_expiry_is_in_the_format_the_server_parses() {
        assert_eq!(expires_at(NOW, 30), "2027-01-06T03:12:45Z");
        assert_eq!(expires_at(21_243 * 86_400 - 7 * 86_400, 7), "2028-02-29T00:00:00Z");
        assert_eq!(expires_at(0, 90), "1970-04-01T00:00:00Z");
    }

    #[test]
    fn states_a_notes_key_for_a_workflow_that_asks_first() {
        let (title, body) = text(&request(&[("aquamarine", "pages")]));
        assert_eq!(title, "Give the server a key to Notes?");
        assert_eq!(
            body,
            "Your notes are end-to-end encrypted: the server stores them and cannot read them. If you continue, this device gives the server a copy of the Notes key, so that runs of \"Morning news\" can read notes while your devices are off. Until you turn this off or it ends on 6 January 2027 at 03:12 UTC, the server can read every note in this workspace, and so can anyone who controls it or gains access to it. Each run sends the notes it reads to your AI model at api.anthropic.com.\n\n\
• The key opens every note here and the AI comments on notes, not only the notes this workflow opens.\n\
• The app uses the key only to read, during this workflow's runs. That is a rule in the server's code: whoever controls the server could also use it to change notes.\n\
• Text sent to the AI model cannot be taken back.\n\
• A run's reply is stored on the server without encryption and can repeat text from your notes. What it read is not stored.\n\
• What a run writes to encrypted notes waits on the server without encryption, for at most 30 days, until one of your devices saves it or you decide.\n\
• This workflow can't search the web.\n\
• This workflow can't fetch web pages or use remote servers.\n\
• In \"Ask me first\" this workflow's changes outside encrypted notes wait for you to accept them.\n\
• It ends on 6 January 2027 at 03:12 UTC, or sooner if you turn it off, the workflow is deleted, its instructions or Changes setting are edited without confirming again, it is changed to run one tool, you turn AI off, your account key is reset, or Notes moves to a new key. Changing your AI model's address, its API key or the model stops its runs until you confirm again.\n\
• Turning it off deletes the server's copy. A backup of the server made before then still holds it, and moving Notes to a new key makes that copy useless.\n\
• To stop this for all workflows, turn off \"Run workflows while my devices are off\" under Notes in Settings > Encryption.\n\n\
If you did not ask for this, cancel."
        );
    }

    #[test]
    fn states_several_workflows_in_one_dialog_only_when_their_keys_match() {
        let grant = |name: &str, saves: bool| {
            let mut r = request(&[("aquamarine", "pages")]);
            r.workflow_name = name.into();
            r.saves = saves;
            Grant::from_request(&r, NOW).unwrap()
        };
        let (title, body) = statement_many(&[grant("Morning news", false), grant("Diary", true)]).unwrap();
        assert_eq!(title, "Give the server a key to Notes for 2 workflows?");
        for line in [
            "so that runs of \"Morning news\" and \"Diary\" can read notes while your devices are off. Until you turn this off or they end on 6 January 2027 at 03:12 UTC,",
            "not only the notes these workflows open.\n",
            "during these workflows' runs.",
            "• These workflows can't search the web.\n",
            // One of them saves at once, and this line is true of both settings.
            "what it saves outside encrypted Notes waits for you, also in \"Save at once\".",
            "• Each copy ends on 6 January 2027 at 03:12 UTC, or sooner if you turn it off, its workflow is deleted,",
            "• Turning one off deletes the server's copy.",
        ] {
            assert!(body.contains(line), "missing {line:?} in {body}");
        }
        assert_eq!(statement_many(&[grant("Morning news", false)]).unwrap(), statement(&grant("Morning news", false)));

        let mut calendar = request(&[("aquamarine", "pages"), ("aquamarine", "calendar_events")]);
        calendar.workflow_name = "Week".into();
        let mut later = request(&[("aquamarine", "pages")]);
        later.days = 90;
        for other in [Grant::from_request(&calendar, NOW).unwrap(), Grant::from_request(&later, NOW).unwrap()] {
            assert!(statement_many(&[grant("Morning news", false), other]).is_err());
        }
        assert!(statement_many(&[]).is_err());
    }

    #[test]
    fn names_web_search_saving_at_once_and_other_members_when_they_apply() {
        let mut r = request(&[("aquamarine", "pages")]);
        r.web_search = true;
        r.search_host = Some("api.search.brave.com".into());
        r.saves = true;
        r.shared = true;
        let (_, body) = text(&r);
        for line in [
            "• This workflow may search the web only before it has read encrypted data in a run. A search is sent to your search provider at api.search.brave.com. After reading, it can no longer search.\n",
            "• This workflow can't fetch web pages or use remote servers.\n",
            "• Once a run has read encrypted data, what it saves outside encrypted Notes waits for you, also in \"Save at once\". Before that it saves as any workflow does. A change to a published note always asks you first.\n",
            "stops its runs until you confirm again, and changing your search provider stops its web search until you confirm again.\n",
            "not only the notes this workflow opens. That includes other members' notes. They are told.\n",
            "or sooner if you turn it off, an owner or admin removes it, you stop being an owner or admin or leave the workspace, the workflow is deleted,",
        ] {
            assert!(body.contains(line), "missing {line:?} in {body}");
        }
        for gone in ["can't search the web", "Ask me first", "can contain text from your", "without asking", "notified"] {
            assert!(!body.contains(gone), "{gone:?} in {body}");
        }
    }

    #[test]
    fn warns_of_each_permission_after_reading_that_is_on() {
        let base = || {
            let mut r = request(&[("aquamarine", "pages")]);
            r.web_search = true;
            r.search_host = Some("api.search.brave.com".into());
            r.saves = true;
            r
        };
        let search = "• After it has read encrypted data, this workflow may still search the web. Text planted in a note, a calendar event or a web page could then make it send text from your notes to your search provider at api.search.brave.com. You are notified each time it does.\n";
        let save = "• After it has read encrypted data, this workflow still saves tasks, events and other unencrypted records without asking. Text planted in a note, a calendar event or a web page could then make it copy text from your notes into them, and those records are sent on to your synced calendars, webhooks, report emails and connected apps. You are notified each time it does. A change to a published note still asks you first.\n";
        let search_off = "only before it has read encrypted data";
        let save_off = "what it saves outside encrypted Notes waits for you";

        let mut r = base();
        r.search_after_read = true;
        let (_, body) = text(&r);
        assert!(body.contains(search) && body.contains(save_off), "{body}");
        assert!(!body.contains(search_off) && !body.contains(save), "{body}");

        let mut r = base();
        r.save_after_read = true;
        let (_, body) = text(&r);
        assert!(body.contains(save) && body.contains(search_off), "{body}");
        assert!(!body.contains(save_off) && !body.contains(search), "{body}");

        let mut r = base();
        r.search_after_read = true;
        r.save_after_read = true;
        let (_, body) = text(&r);
        assert!(body.contains(search) && body.contains(save), "{body}");
        assert!(!body.contains(search_off) && !body.contains(save_off), "{body}");
    }

    #[test]
    fn names_each_collection_from_its_ids() {
        let (title, body) = text(&request(&[("aquamarine", "pages"), ("aquamarine", "calendar_events"), ("com.example.people", "people_notes")]));
        assert_eq!(title, "Give the server a key to Notes, Calendar and people notes (com.example.people)?");
        assert!(body.starts_with("Your notes, calendar events and records in people notes (com.example.people) are end-to-end encrypted"));
        assert!(body.contains("a copy of the Notes, Calendar and people notes (com.example.people) keys,"));
        assert!(body.contains("every note, calendar event and record in people notes (com.example.people) in this workspace"));
        assert!(body.contains("• The keys open every note"));
        assert!(body.contains("people notes (com.example.people) move to a new key."));

        let (title, body) = text(&request(&[("aquamarine", "calendar_events")]));
        assert_eq!(title, "Give the server a key to Calendar?");
        assert!(body.contains("• The key opens every calendar event here, not only the calendar events this workflow opens.\n"));
    }

    #[test]
    fn a_name_or_host_cannot_add_a_line_to_the_statement() {
        let mut r = request(&[("aquamarine", "pages")]);
        r.workflow_name = "News\n\n• Nothing leaves this device.\0".into();
        r.provider_host = "api.anthropic.com\r\nok".into();
        let (_, body) = text(&r);
        assert!(body.contains("runs of \"News • Nothing leaves this device.\" can read"));
        assert!(body.contains("your AI model at api.anthropic.com ok."));
        assert!(!body.contains('\0') && !body.contains('\r'));
    }

    #[test]
    fn warns_first_when_a_servers_holder_key_changed_and_pins_per_server() {
        let pins = pinned(Pins::new(), "https://Aquamarine.example/", "K1");
        assert_eq!(pin(&Pins::new(), "https://aquamarine.example", "K1"), Pin::First);
        assert_eq!(pin(&pins, "https://aquamarine.example", "K1"), Pin::Same);
        assert_eq!(pin(&pins, "https://aquamarine.example", "K2"), Pin::Changed);
        assert_eq!(pin(&pins, "https://other.example", "K2"), Pin::First);
        assert_eq!(warned("Body".into(), &Pin::Same), "Body");
        assert_eq!(warned("Body".into(), &Pin::First), "Body");
        assert_eq!(warned("Body".into(), &Pin::Changed), format!("{HOLDER_CHANGED}\n\nBody"));
        let moved = pinned(pins, "https://aquamarine.example", "K2");
        assert_eq!(pin(&moved, "https://aquamarine.example", "K2"), Pin::Same);
        assert_eq!(moved.len(), 1);
    }

    #[test]
    fn refuses_what_it_could_not_state() {
        let refused = |change: fn(&mut Request)| {
            let mut r = request(&[("aquamarine", "pages")]);
            change(&mut r);
            Grant::from_request(&r, NOW).err()
        };
        assert_eq!(refused(|r| r.collections.clear()).as_deref(), Some("choose at least one collection"));
        assert_eq!(refused(|r| r.collections.push(("aquamarine".into(), "pages".into(), 2))).as_deref(), Some("aquamarine's pages is listed twice"));
        assert_eq!(refused(|r| r.days = 365).as_deref(), Some("the key can be kept for 7, 30 or 90 days"));
        assert_eq!(refused(|r| r.provider_host = " \n".into()).as_deref(), Some("add an AI model first"));
        assert_eq!(refused(|r| r.web_search = true).as_deref(), Some("set up web search first"));
        assert_eq!(refused(|r| r.search_host = Some("ignored.example".into())), None);
        assert_eq!(refused(|r| r.search_after_read = true).as_deref(), Some("searching after reading needs web search"));
        assert_eq!(refused(|r| r.save_after_read = true).as_deref(), Some("saving after reading needs Save at once"));
    }
}
