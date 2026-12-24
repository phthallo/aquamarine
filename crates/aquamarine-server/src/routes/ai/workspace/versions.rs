//! The version `notes_get` gives of a note's text, and the refusal of a
//! tool that would replace text its caller has not read as it is now.
use std::collections::{BTreeSet, HashSet};

use aquamarine_core::note_write::{NoSection, section};
use axum::http::StatusCode;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::{RESULT_LIMIT, array, fit_canvas_answer, note_answer, outline, params};
use crate::ApiError;
use crate::routes::pages::canvas::{self, TEXT_CUT};

/// The argument that holds the version a caller read.
pub(crate) const VERSION: &str = "version";
/// The argument that holds the versions of cards a caller read one by one.
pub(crate) const CARD_VERSIONS: &str = "card_versions";
/// The arguments that say what a caller read, not what it changes.
pub(crate) const READ_ARGS: [&str; 2] = [VERSION, CARD_VERSIONS];

/// Whether an overwrite is checked against the version its caller read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Overwrite {
    /// `shows`: the caller may read notes, so a refusal holds the text.
    /// `fitted`: its reads of a large canvas leave cards out (`for_model`).
    Checked { shows: bool, fitted: bool },
    /// A person approved the change, or set it up as a workflow's fixed step.
    Unchecked,
}

/// The version of a note's text or of one section's.
pub(crate) fn version_of(text: &str) -> String {
    Sha256::digest(text.as_bytes())[..6]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Whether `tool` with `args` replaces text a note already has.
pub(crate) fn overwrites(tool: &str, args: &Map<String, Value>) -> bool {
    match tool {
        // A null body empties the note. MCP's argument check refuses one, but
        // the in-app agent's calls have no such check.
        "notes_update" => args.contains_key("body"),
        "notes_replace_section" => true,
        "notes_edit_canvas" => removes_from_canvas(args),
        _ => false,
    }
}

/// Whether a `notes_edit_canvas` call removes cards or connections. Placing
/// and connecting cards replace no text.
pub(crate) fn removes_from_canvas(args: &Map<String, Value>) -> bool {
    ["remove", "disconnect"].iter().any(|key| {
        args.get(*key)
            .and_then(Value::as_array)
            .is_some_and(|ids| !ids.is_empty())
    })
}

/// The heading of the one section `tool` replaces.
pub(crate) fn heading_of(tool: &str, args: &Map<String, Value>) -> Option<String> {
    (tool == "notes_replace_section")
        .then(|| args.get("heading").map(params::to_s).unwrap_or_default())
}

pub(crate) fn sent_version(args: &Map<String, Value>) -> Option<String> {
    args.get(VERSION)
        .map(|sent| params::to_s(sent).trim().to_string())
        .filter(|sent| !sent.is_empty())
}

/// Lets a call without a version reach the tool, whose refusal holds the
/// text and version to send.
pub(crate) fn leave_to_tool(schema: &mut Value) {
    if let Some(Value::Array(required)) = schema.get_mut("required") {
        required.retain(|key| key != VERSION);
    }
}

/// `schema` for a caller that sends no version: a workflow's fixed step, or
/// a device, which compares the note itself.
pub(crate) fn without_version(schema: &mut Value) {
    leave_to_tool(schema);
    if let Some(Value::Object(properties)) = schema.get_mut("properties") {
        for key in READ_ARGS {
            properties.remove(key);
        }
    }
}

/// Where the tools a device is offered ask for a version.
const ASKS: [&str; 2] = [
    ", so send `version` from notes_get with it",
    " Read the section with notes_get first and send the `version` it gives.",
];

/// A tool's `description` for a caller that sends no version.
pub(crate) fn without_ask(description: &str) -> String {
    ASKS.iter()
        .fold(description.to_string(), |text, ask| text.replace(ask, ""))
}

/// The text of a page whose title and body are open; `None` when it is
/// sealed for this reader.
pub(crate) fn readable_body(page: &Value) -> Option<&str> {
    match page.get("body") {
        Some(Value::String(body)) => Some(body),
        _ if page.get("ciphertext").is_some_and(|c| !c.is_null()) => None,
        _ => Some(""),
    }
}

/// Whether `sent` is the version of `body`, or of its section `heading`.
pub(crate) fn is_current(body: &str, heading: Option<&str>, sent: &str) -> bool {
    version_of(body) == sent
        || heading
            .and_then(|heading| section(body, heading).ok())
            .is_some_and(|text| version_of(&text) == sent)
}

const CHANGED: &str = "Nothing was saved: this note changed after you read it.";
const NO_VERSION: &str = "Nothing was saved: this change needs the version that notes_get gives.";
const REDO: &str = "Its current text and version are below. Redo your change on that text and call again with that version.";
const TOO_LONG: &str = "It is too long to show here. Read it with notes_get, or one section of it with heading, and call again with the version that read gives.";
const NO_HEADING: &str = "It has no heading with that text; its headings are below. Read the section you need with notes_get and call again.";
const CANVAS_CUT: &str = "The canvas is too long to show whole here. Read it with notes_get and call again with the version that read gives. To remove a card that the read marks `text_cut` or leaves out, or to delete a connection that the read leaves out, also read the card, or a card the connection joins, with `card` and send the version of that read in `card_versions`.";
const READ_CARDS: &str = "Read each of them with notes_get and `card`, and call again with the version each read gives in `card_versions`. If the read of a card gives no version, the card is too long for you to remove, or to delete its connections; tell the person.";
const CANNOT_READ: &str = "Nothing was saved: this change needs the current version of the note, and you do not have permission to read notes. Add text with notes_append, or ask for permission to read notes.";

/// Room left for what a caller writes before or after the refusal.
const SPARE: usize = 500;

/// Why `page`, opened and as the API answers it, can't be overwritten by a
/// caller that read version `sent`; `None` when it can. A page still sealed
/// is left to the tool, which refuses it without its text.
pub(crate) fn refusal(
    page: &Value,
    heading: Option<&str>,
    sent: Option<&str>,
    shows: bool,
) -> Option<ApiError> {
    let body = readable_body(page)?;
    if sent.is_some_and(|sent| is_current(body, heading, sent)) {
        return None;
    }
    if !shows {
        return Some(conflict(CANNOT_READ.into(), Map::new()));
    }
    let why = if sent.is_some() { CHANGED } else { NO_VERSION };
    let mut shown = Map::new();
    for key in ["id", "title"] {
        if let Some(value) = page.get(key).filter(|v| !v.is_null()) {
            shown.insert(key.into(), value.clone());
        }
    }
    if crate::routes::web_read::marked_untrusted(body) {
        shown.insert("untrusted".into(), json!(true));
    }
    match heading.map(|heading| section(body, heading)) {
        Some(Err(NoSection::Missing)) => {
            shown.insert("all_headings".into(), json!(outline(body)));
            return Some(conflict(format!("{why} {NO_HEADING}"), shown));
        }
        Some(Err(several)) => {
            shown.insert("all_headings".into(), json!(outline(body)));
            return Some(conflict(format!("{why} {}", several.message("")), shown));
        }
        _ => {}
    }
    let mut whole = shown.clone();
    if let Ok(Value::Object(mut read)) = note_answer(page.clone(), heading.unwrap_or_default()) {
        for key in ["body", "section", "canvas", VERSION] {
            if let Some(value) = read.remove(key) {
                whole.insert(key.into(), value);
            }
        }
    }
    let size = serde_json::to_string(&whole).map_or(usize::MAX, |text| text.chars().count());
    let fits = size <= RESULT_LIMIT - SPARE;
    if let Some(canvas) = whole.get("canvas") {
        let cards = canvas["cards"].as_array().into_iter().flatten();
        if !fits || cards.into_iter().any(|card| card[TEXT_CUT] == true) {
            return Some(conflict(format!("{why} {CANVAS_CUT}"), shown));
        }
    }
    if fits {
        return Some(conflict(format!("{why} {REDO}"), whole));
    }
    let headings = outline(body);
    if !headings.is_empty() {
        shown.insert("all_headings".into(), json!(headings));
    }
    Some(conflict(format!("{why} {TOO_LONG}"), shown))
}

/// Why `tool` with `args` can't replace text of `page`: [`refusal`], and for
/// cards that the canvas's read did not show whole, [`unread_cards`].
pub(crate) fn refused_overwrite(
    page: &Value,
    tool: &str,
    args: &Map<String, Value>,
    shows: bool,
    fitted: bool,
) -> Option<ApiError> {
    let heading = heading_of(tool, args);
    let sent = sent_version(args);
    refusal(page, heading.as_deref(), sent.as_deref(), shows).or_else(|| {
        (tool == "notes_edit_canvas")
            .then(|| unread_cards(page, args, shows, fitted))
            .flatten()
    })
}

/// The version of a card as [`canvas::card`] gives it, with its connections,
/// wherever it sits.
pub(crate) fn card_version(card: &Value) -> String {
    let mut card = card.clone();
    if let Value::Object(fields) = &mut card {
        for key in ["x", "y", "width", "height"] {
            fields.remove(key);
        }
    }
    version_of(&card.to_string())
}

/// Whether the model's read of canvas `page` leaves cards or connections out.
pub(crate) fn canvas_cut(page: &Value) -> bool {
    note_answer(page.clone(), "").is_ok_and(|mut read| {
        fit_canvas_answer(&mut read);
        read["canvas"].get("cards_left_out").is_some()
    })
}

/// Refuses to remove cards, or connections by themselves or with a card, of
/// which the canvas's read showed only a part or nothing, unless `args` hold
/// the version of the card, or of a card the connection joins, as it is now.
/// What the canvas does not have is left to the tool.
fn unread_cards(
    page: &Value,
    args: &Map<String, Value>,
    shows: bool,
    fitted: bool,
) -> Option<ApiError> {
    let body = readable_body(page)?;
    let mut read = note_answer(page.clone(), "").ok()?;
    if fitted {
        fit_canvas_answer(&mut read);
    }
    let shown = |id: &str| {
        let mut cards = read["canvas"]["cards"].as_array().into_iter().flatten();
        cards.any(|card| card["id"] == id && card[TEXT_CUT] != true)
    };
    let listed = |key: &str| {
        args.get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
    };
    // The cards read one by one, as they are now.
    let read_alone: HashSet<&str> = listed(CARD_VERSIONS)
        .filter_map(|one| Some((one["card"].as_str()?, one[VERSION].as_str()?)))
        .filter(|(id, sent)| {
            canvas::card(body, id).is_some_and(|card| card_version(&card) == *sent)
        })
        .map(|(id, _)| id)
        .collect();
    let removed: HashSet<&str> = listed("remove").filter_map(Value::as_str).collect();
    let disconnected: HashSet<&str> = listed("disconnect").filter_map(Value::as_str).collect();
    let mut unread: BTreeSet<String> = removed
        .iter()
        .filter(|id| !shown(id) && !read_alone.contains(*id) && canvas::card(body, id).is_some())
        .map(|id| id.to_string())
        .collect();
    let mut unreadable = Vec::new();
    let read_connections: HashSet<String> = array(read["canvas"].get("connections"))
        .iter()
        .map(Value::to_string)
        .collect();
    for connection in array(canvas::cards(body).get("connections")) {
        let ends = [&connection["from"], &connection["to"]].map(Value::as_str);
        let goes_with = ends.into_iter().flatten().find(|id| removed.contains(id));
        let id = connection["id"].as_str().unwrap_or_default();
        if (goes_with.is_none() && !disconnected.contains(id))
            || read_connections.contains(&connection.to_string())
            || ends.into_iter().flatten().any(|id| read_alone.contains(id))
        {
            continue;
        }
        let joined = || {
            let mut ends = ends.into_iter().flatten();
            ends.find(|id| canvas::card(body, id).is_some())
        };
        match goes_with.or_else(joined) {
            Some(card) => {
                unread.insert(card.to_string());
            }
            None => unreadable.push(quoted(id)),
        }
    }
    if unread.is_empty() && unreadable.is_empty() {
        return None;
    }
    if !shows {
        return Some(conflict(CANNOT_READ.into(), Map::new()));
    }
    let message = if unreadable.is_empty() {
        let unread: Vec<String> = unread.iter().map(|id| quoted(id)).collect();
        format!(
            "Nothing was saved: you have not read all of these cards and their connections: {}. {READ_CARDS}",
            unread.join(", ")
        )
    } else {
        format!(
            "Nothing was saved: the canvas is too long for you to read these connections, which join no card: {}. Leave them out of `disconnect` and tell the person.",
            unreadable.join(", ")
        )
    };
    Some(conflict(message, Map::new()))
}

fn quoted(id: &str) -> String {
    format!("\"{id}\"")
}

fn conflict(message: String, mut details: Map<String, Value>) -> ApiError {
    details.insert("error".into(), json!(message));
    ApiError::with(StatusCode::CONFLICT, Value::Object(details))
}

#[cfg(test)]
mod tests {
    use super::*;

    const BODY: &str = "# Trip\nintro\n## Packing\nsocks\n## Route\nnorth\n";

    fn page(body: &str) -> Value {
        json!({ "id": "p", "title": "Trip", "body": body, "version": version_of(body) })
    }

    #[test]
    fn an_overwrite_goes_on_only_with_the_version_of_the_text_it_replaces() {
        let (whole, packing) = (version_of(BODY), version_of("## Packing\nsocks\n"));
        let elsewhere = BODY.replace("north", "south");
        let here = BODY.replace("socks", "boots");
        for (body, heading, sent, saves) in [
            (BODY, None, Some(whole.as_str()), true),
            (BODY, Some("packing"), Some(whole.as_str()), true),
            (BODY, Some("packing"), Some(packing.as_str()), true),
            // Another section changed after the read.
            (
                elsewhere.as_str(),
                Some("packing"),
                Some(packing.as_str()),
                true,
            ),
            (
                elsewhere.as_str(),
                Some("packing"),
                Some(whole.as_str()),
                false,
            ),
            (elsewhere.as_str(), None, Some(whole.as_str()), false),
            (
                here.as_str(),
                Some("packing"),
                Some(packing.as_str()),
                false,
            ),
            // A read of one section does not cover the whole note.
            (BODY, None, Some(packing.as_str()), false),
            (BODY, Some("Route"), Some(packing.as_str()), false),
            (BODY, None, None, false),
            (BODY, Some("packing"), None, false),
        ] {
            assert_eq!(
                refusal(&page(body), heading, sent, true).is_none(),
                saves,
                "{body:?} {heading:?} {sent:?}"
            );
        }
    }

    #[test]
    fn a_refusal_holds_the_current_text_with_the_version_to_send() {
        let refused = |heading| refusal(&page(BODY), heading, Some("old"), true).unwrap();
        let whole = refused(None);
        assert_eq!(whole.status(), StatusCode::CONFLICT);
        assert_eq!(whole.body()["body"], BODY);
        let sent = whole.body()["version"].as_str().unwrap().to_string();
        assert!(refusal(&page(BODY), None, Some(&sent), true).is_none());

        let one = refused(Some("Packing"));
        assert_eq!(one.body()["section"], "## Packing\nsocks\n");
        assert_eq!(one.body().get("body"), None);
        let sent = one.body()["version"].as_str().unwrap().to_string();
        assert!(refusal(&page(BODY), Some("Packing"), Some(&sent), true).is_none());

        let gone = refused(Some("Weather"));
        assert!(gone.body()["all_headings"].to_string().contains("Packing"));
        for key in ["body", "section", "version"] {
            assert_eq!(gone.body().get(key), None, "{key}");
        }
    }

    #[test]
    fn a_refusal_without_all_the_text_gives_no_version() {
        let long = format!("## Log\n{}\n## Packing\nsocks\n", "é".repeat(RESULT_LIMIT));
        let refused = refusal(&page(&long), None, None, true).unwrap();
        assert!(
            refused.body()["all_headings"]
                .to_string()
                .contains("Packing")
        );
        for key in ["body", "version"] {
            assert_eq!(refused.body().get(key), None, "{key}");
        }
        // A short section of the same note still fits.
        let one = refusal(&page(&long), Some("Packing"), None, true).unwrap();
        assert_eq!(one.body()["version"], version_of("## Packing\nsocks\n"));
    }

    #[test]
    fn a_refusal_shows_a_canvas_only_with_all_of_its_text() {
        let refused = |text: &str, cards: usize| {
            let nodes: Vec<Value> = (0..cards)
                .map(|n| json!({ "id": n.to_string(), "type": "text", "text": text }))
                .collect();
            let body = json!({ "nodes": nodes }).to_string();
            let mut page = page(&body);
            page["kind"] = json!("canvas");
            refusal(&page, None, None, true).unwrap()
        };
        let whole = refused("Call the bank", 2);
        assert!(whole.body()["version"].is_string());
        assert_eq!(whole.body()["canvas"]["cards"][1]["text"], "Call the bank");

        for (text, cards) in [("x".repeat(600), 1), ("x".repeat(400), 60)] {
            let refused = refused(&text, cards);
            let why = refused.body()["error"].as_str().unwrap();
            assert!(why.contains("`card`") && !why.contains("heading"), "{why}");
            for key in ["canvas", "version", "all_headings"] {
                assert_eq!(refused.body().get(key), None, "{key}");
            }
        }
    }

    #[test]
    fn a_card_not_read_whole_is_removed_only_with_its_own_version() {
        let board = |first: &str, x: i64| {
            let mut nodes = vec![json!({ "id": "long", "type": "text", "text": first, "x": x })];
            let short = "x".repeat(400);
            nodes.extend(
                (0..60).map(|n| json!({ "id": n.to_string(), "type": "text", "text": short })),
            );
            let mut page = page(&json!({ "nodes": nodes }).to_string());
            page["kind"] = json!("canvas");
            page
        };
        let long = "Ask about the deposit. ".repeat(50);
        let read = board(&long, 0);
        let card = |page: &Value, id: &str| {
            card_version(&canvas::card(page["body"].as_str().unwrap(), id).unwrap())
        };
        let saves = |page: &Value, remove: &str, sent: Option<String>, fitted: bool| {
            let mut args = json!({ "remove": [remove], "version": page["version"] });
            if let Some(sent) = sent {
                args["card_versions"] = json!([{ "card": remove, "version": sent }]);
            }
            let args = args.as_object().unwrap();
            refused_overwrite(page, "notes_edit_canvas", args, true, fitted).is_none()
        };
        assert!(!saves(&read, "long", None, false));
        assert!(saves(&read, "long", Some(card(&read, "long")), false));
        // The first cards fit in the read that a model gets, the last do not.
        assert!(saves(&read, "0", None, true));
        assert!(!saves(&read, "59", None, true));
        assert!(saves(&read, "59", Some(card(&read, "59")), true));
        assert!(saves(&read, "59", None, false));

        let moved = board(&long, 500);
        assert!(saves(&moved, "long", Some(card(&read, "long")), false));
        let typed = board(&format!("{long}Paid."), 0);
        assert!(!saves(&typed, "long", Some(card(&read, "long")), false));
    }

    /// A canvas of 60 cards, of which the model's read holds about 40, with
    /// a connection that the read shows, one to a card it leaves out, and one
    /// between shown cards and a free arrow whose labels don't fit.
    fn connected_board(label: &str) -> Value {
        let short = "x".repeat(400);
        let nodes: Vec<Value> = (0..60)
            .map(|n| json!({ "id": n.to_string(), "type": "text", "text": short }))
            .collect();
        let long = "y".repeat(600);
        let mut page = page(
            &json!({ "nodes": nodes, "edges": [
                { "id": "seen", "fromNode": "0", "toNode": "1" },
                { "id": "far", "fromNode": "2", "toNode": "59", "label": label },
                { "id": "wordy", "fromNode": "3", "toNode": "4", "label": long },
            ], canvas::ARROWS: [{ "id": "free", "label": long }] })
            .to_string(),
        );
        page["kind"] = json!("canvas");
        page
    }

    #[test]
    fn a_connection_the_read_left_out_is_deleted_only_with_the_version_of_its_card() {
        let read = connected_board("pays");
        let relabelled = connected_board("owes");
        let refused = |page: &Value, delete: Value, sent: &[&str], fitted: bool| {
            let sent: Vec<Value> = sent
                .iter()
                .map(|id| {
                    let card = canvas::card(read["body"].as_str().unwrap(), id).unwrap();
                    json!({ "card": id, "version": card_version(&card) })
                })
                .collect();
            let mut args = delete;
            args["version"] = page["version"].clone();
            args["card_versions"] = json!(sent);
            let args = args.as_object().unwrap();
            refused_overwrite(page, "notes_edit_canvas", args, true, fitted)
                .map(|e| e.body()["error"].as_str().unwrap().to_string())
        };
        let unread = |id: &str| {
            Some(format!(
                "Nothing was saved: you have not read all of these cards and their connections: \"{id}\". {READ_CARDS}"
            ))
        };
        for (delete, sent, answer) in [
            (json!({ "remove": ["0"] }), &[][..], None),
            (json!({ "disconnect": ["seen"] }), &[], None),
            (json!({ "remove": ["2"] }), &[], unread("2")),
            (json!({ "remove": ["2"] }), &["2"], None),
            (json!({ "remove": ["4"] }), &[], unread("4")),
            (json!({ "disconnect": ["far"] }), &[], unread("2")),
            (json!({ "disconnect": ["far"] }), &["59"], None),
            (json!({ "disconnect": ["wordy"] }), &["2"], unread("3")),
            (json!({ "disconnect": ["gone"] }), &[], None),
        ] {
            let label = format!("{delete} with {sent:?}");
            assert_eq!(
                refused(&read, delete.clone(), sent, true),
                answer,
                "{label}"
            );
            assert_eq!(refused(&read, delete, sent, false), None, "{label}");
        }
        let free = refused(&read, json!({ "disconnect": ["free"] }), &[], true).unwrap();
        assert!(free.contains("which join no card: \"free\""), "{free}");
        // The label changed after the card was read.
        let stale = refused(&relabelled, json!({ "remove": ["2"] }), &["2"], true);
        assert_eq!(stale, unread("2"));
    }

    #[test]
    fn a_canvas_is_cut_when_the_models_read_leaves_some_of_it_out() {
        assert!(canvas_cut(&connected_board("pays")));
        let mut small = page(&json!({ "nodes": [{ "id": "a", "type": "text" }] }).to_string());
        small["kind"] = json!("canvas");
        assert!(!canvas_cut(&small));
        assert!(!canvas_cut(&page(&"long note ".repeat(5_000))));
    }

    #[test]
    fn a_caller_that_may_not_read_notes_is_shown_nothing_of_the_note() {
        for heading in [None, Some("Packing"), Some("Weather")] {
            let refused = refusal(&page(BODY), heading, Some("old"), false).unwrap();
            assert_eq!(refused.body(), &json!({ "error": CANNOT_READ }));
        }
    }

    #[test]
    fn a_clips_text_is_marked_in_a_refusal_as_in_a_read() {
        let clip = "---\nuntrusted: true\n---\n## Packing\nsocks\n";
        for heading in [None, Some("Packing")] {
            let refused = refusal(&page(clip), heading, None, true).unwrap();
            assert_eq!(refused.body()["untrusted"], true, "{heading:?}");
        }
    }

    #[test]
    fn a_sealed_note_is_left_to_its_tool() {
        let sealed = json!({ "id": "p", "ciphertext": "abc" });
        assert!(refusal(&sealed, None, None, true).is_none());
    }

    #[test]
    fn a_device_is_not_asked_for_a_version() {
        use crate::routes::ai::toolbox::DEVICE_NOTE_TOOLS;
        for tool in super::super::tools() {
            if !DEVICE_NOTE_TOOLS.contains(&tool.name) {
                continue;
            }
            assert!(
                !without_ask(tool.description).contains("version"),
                "{}",
                tool.name
            );
            let mut schema = tool.input_schema;
            without_version(&mut schema);
            assert!(!schema.to_string().contains("version"), "{}", tool.name);
        }
    }
}
