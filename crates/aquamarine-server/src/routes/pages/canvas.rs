//! Pages of kind `canvas`, whose body is a JSON Canvas 1.0 file
//! (https://jsoncanvas.org/spec/1.0/). The server checks a plain canvas's
//! body, reads the notes it links and the text it is searched by, and lists
//! its cards for the AI. A sealed canvas is read only on the devices.
use std::collections::{HashMap, HashSet};

use aquamarine_core::markdown::publish;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::text;

pub const KIND: &str = "canvas";

const SIDES: &[&str] = &["top", "right", "bottom", "left"];
const ENDS: &[&str] = &["none", "arrow"];
const NODE_LIMIT: usize = 5_000;
const EDGE_LIMIT: usize = 10_000;
const BODY_LIMIT: usize = 2 * 1024 * 1024;
/// Arrows with an end that is not on a card, which JSON Canvas edges cannot
/// hold: each end is a card (`fromNode`, `toNode`) or a whole-number point
/// (`from`, `to`). Obsidian keeps the field and does not draw it. The app's
/// canvas/model.ts checks it the same way.
pub const ARROWS: &str = "x_aquamarine_arrows";
const POINT_LIMIT: f64 = 1_000_000_000.0;
/// How much of a text card the AI is given per card.
const CARD_TEXT_LIMIT: usize = 500;

/// SQL for the text a page is searched by: for a canvas, its text cards,
/// group labels and edge labels; for any other page, its body. Only a plain
/// canvas body is JSON; a sealed one is empty.
pub const SEARCHED_BODY: &str = "(CASE WHEN kind = 'canvas' AND ltrim(body, E' \\t\\r\\n') LIKE '{%' THEN \
     coalesce((SELECT string_agg(coalesce(n->>'text', n->>'label', ''), E'\\n') \
               FROM jsonb_array_elements(coalesce(body::jsonb->'nodes', '[]'::jsonb)) n), '') \
     || E'\\n' || \
     coalesce((SELECT string_agg(coalesce(e->>'label', ''), E'\\n') \
               FROM jsonb_array_elements(coalesce(body::jsonb->'edges', '[]'::jsonb) \
                                         || coalesce(body::jsonb->'x_aquamarine_arrows', '[]'::jsonb)) e), '') \
     ELSE body END)";

/// The first thing that keeps `body` from being a JSON Canvas this server
/// stores, or `None`. An empty body is an empty canvas.
pub fn problem(body: &str) -> Option<String> {
    if body.is_empty() {
        return None;
    }
    if body.len() > BODY_LIMIT {
        return Some("is too long (maximum is 2 MB)".into());
    }
    let Ok(Value::Object(canvas)) = serde_json::from_str::<Value>(body) else {
        return Some("is not a JSON object".into());
    };
    // Postgres reads the body as jsonb for search, which refuses \u0000.
    if canvas.iter().any(|(k, v)| k.contains('\0') || holds_nul(v)) {
        return Some("holds a NUL character".into());
    }
    let nodes = match list(&canvas, "nodes") {
        Ok(nodes) => nodes,
        Err(problem) => return Some(problem),
    };
    let edges = match list(&canvas, "edges") {
        Ok(edges) => edges,
        Err(problem) => return Some(problem),
    };
    if nodes.len() > NODE_LIMIT {
        return Some(format!("has more than {NODE_LIMIT} nodes"));
    }
    if edges.len() > EDGE_LIMIT {
        return Some(format!("has more than {EDGE_LIMIT} edges"));
    }
    let arrows = match list(&canvas, ARROWS) {
        Ok(arrows) => arrows,
        Err(problem) => return Some(problem),
    };
    if arrows.len() > EDGE_LIMIT {
        return Some(format!("has more than {EDGE_LIMIT} free arrows"));
    }
    let mut ids = HashSet::new();
    let mut node_ids = HashSet::new();
    for (i, node) in nodes.iter().enumerate() {
        let n = i + 1;
        let Value::Object(node) = node else {
            return Some(format!("node {n} is not an object"));
        };
        let Some(id) = node
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            return Some(format!("node {n} has no id"));
        };
        if !ids.insert(id) {
            return Some(format!("node {n} repeats the id \"{id}\""));
        }
        node_ids.insert(id);
        // Obsidian plugins add node types of their own; those are kept and
        // need only an id, a position and a size.
        let Some(kind) = node
            .get("type")
            .and_then(Value::as_str)
            .filter(|kind| !kind.is_empty())
        else {
            return Some(format!("node {n} has no type"));
        };
        for field in ["x", "y", "width", "height"] {
            if !node.get(field).is_some_and(integer) {
                return Some(format!("node {n} has no whole-number {field}"));
            }
        }
        let needs = match kind {
            "text" => Some("text"),
            "file" => Some("file"),
            "link" => Some("url"),
            _ => None,
        };
        if let Some(field) = needs
            && !node.get(field).is_some_and(Value::is_string)
        {
            return Some(format!("node {n} has no {field}"));
        }
    }
    for (i, edge) in edges.iter().enumerate() {
        let n = i + 1;
        let Value::Object(edge) = edge else {
            return Some(format!("edge {n} is not an object"));
        };
        let Some(id) = edge
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            return Some(format!("edge {n} has no id"));
        };
        if !ids.insert(id) {
            return Some(format!("edge {n} repeats the id \"{id}\""));
        }
        for field in ["fromNode", "toNode"] {
            let end = edge.get(field).and_then(Value::as_str).unwrap_or_default();
            if !node_ids.contains(end) {
                return Some(format!("edge {n} has a {field} that names no node"));
            }
        }
        if let Some(field) = unknown_style(edge) {
            return Some(format!("edge {n} has an unknown {field}"));
        }
    }
    for (i, arrow) in arrows.iter().enumerate() {
        let n = i + 1;
        let Value::Object(arrow) = arrow else {
            return Some(format!("free arrow {n} is not an object"));
        };
        let Some(id) = arrow
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            return Some(format!("free arrow {n} has no id"));
        };
        if !ids.insert(id) {
            return Some(format!("free arrow {n} repeats the id \"{id}\""));
        }
        for (card, point) in [("fromNode", "from"), ("toNode", "to")] {
            let named = arrow.get(card);
            if named.is_some_and(|v| !v.as_str().is_some_and(|id| node_ids.contains(id))) {
                return Some(format!("free arrow {n} has a {card} that names no node"));
            }
            let at = arrow.get(point);
            if at.is_some_and(|v| !whole_point(v)) {
                return Some(format!(
                    "free arrow {n} has a {point} that is not a whole-number point"
                ));
            }
            if named.is_some() == at.is_some() {
                return Some(format!("free arrow {n} needs one of {card} and {point}"));
            }
        }
        if let Some(field) = unknown_style(arrow) {
            return Some(format!("free arrow {n} has an unknown {field}"));
        }
    }
    None
}

/// The first side or end field of an edge or free arrow that holds a value
/// JSON Canvas does not name.
fn unknown_style(item: &Map<String, Value>) -> Option<&'static str> {
    [
        ("fromSide", SIDES),
        ("toSide", SIDES),
        ("fromEnd", ENDS),
        ("toEnd", ENDS),
    ]
    .into_iter()
    .find(|(field, allowed)| {
        item.get(*field)
            .is_some_and(|value| !value.as_str().is_some_and(|v| allowed.contains(&v)))
    })
    .map(|(field, _)| field)
}

/// `[x, y]`, two whole numbers no further than [`POINT_LIMIT`] from 0.
fn whole_point(value: &Value) -> bool {
    value.as_array().is_some_and(|xy| {
        xy.len() == 2
            && xy
                .iter()
                .all(|v| integer(v) && v.as_f64().is_some_and(|f| f.abs() <= POINT_LIMIT))
    })
}

fn list<'a>(canvas: &'a Map<String, Value>, key: &str) -> Result<&'a [Value], String> {
    match canvas.get(key) {
        None => Ok(&[]),
        Some(Value::Array(items)) => Ok(items),
        Some(_) => Err(format!("has {key} that is not a list")),
    }
}

fn holds_nul(value: &Value) -> bool {
    match value {
        Value::String(text) => text.contains('\0'),
        Value::Array(items) => items.iter().any(holds_nul),
        Value::Object(fields) => fields.iter().any(|(k, v)| k.contains('\0') || holds_nul(v)),
        _ => false,
    }
}

fn integer(value: &Value) -> bool {
    value.is_i64() || value.is_u64() || value.as_f64().is_some_and(|f| f.fract() == 0.0)
}

/// The canvas's nodes, and its arrows: the edges, then the free arrows.
fn nodes(body: &str) -> (Vec<Value>, Vec<Value>) {
    let Ok(Value::Object(mut canvas)) = serde_json::from_str::<Value>(body) else {
        return (Vec::new(), Vec::new());
    };
    let mut take = |key: &str| match canvas.remove(key) {
        Some(Value::Array(items)) => items,
        _ => Vec::new(),
    };
    let nodes = take("nodes");
    let mut arrows = take("edges");
    arrows.extend(take(ARROWS));
    (nodes, arrows)
}

fn field<'a>(item: &'a Value, key: &str) -> &'a str {
    item.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The field a note card keeps its note's id in, so the export can point it
/// at the file that note was written to. Obsidian keeps fields it does not
/// know.
pub const PAGE_FIELD: &str = "x_aquamarine_page";

/// The paths ("Work/Budget.md") of the note cards that have no note id.
pub fn unlinked_note_paths(body: &str) -> Vec<String> {
    let (nodes, _) = nodes(body);
    nodes
        .iter()
        .filter(|n| field(n, "type") == "file" && n.get(PAGE_FIELD).is_none())
        .map(|n| field(n, "file"))
        .filter(|path| note_title(path).is_some())
        .map(str::to_string)
        .collect()
}

/// `body` with each note card without a note id given the id `found` holds
/// for its lowercased path, or `None` when no card changed. The ids are
/// left out when they would take the body over its size limit, so a body
/// the client sent within the limit is never refused for them.
pub fn with_pages(body: &str, found: &HashMap<String, Uuid>) -> Option<String> {
    edit_file_nodes(body, |node| {
        if node.contains_key(PAGE_FIELD) {
            return false;
        }
        let path = node.get("file").and_then(Value::as_str).unwrap_or_default();
        let Some(id) = found.get(&path.to_lowercase()) else {
            return false;
        };
        node.insert(PAGE_FIELD.into(), json!(id.to_string()));
        true
    })
    .filter(|body| body.len() <= BODY_LIMIT)
}

/// `body` with each card's file set to the path `paths` holds for its note
/// id, or `None` when no card changed.
pub fn with_paths(body: &str, paths: &HashMap<Uuid, String>) -> Option<String> {
    edit_file_nodes(body, |node| {
        let Some(path) = node
            .get(PAGE_FIELD)
            .and_then(Value::as_str)
            .and_then(|id| Uuid::parse_str(id).ok())
            .and_then(|id| paths.get(&id))
        else {
            return false;
        };
        if node.get("file").and_then(Value::as_str) == Some(path.as_str()) {
            return false;
        }
        node.insert("file".into(), json!(path));
        true
    })
}

/// Runs `edit` on each file node; the body is written again only when an
/// edit changed one, as that puts its fields in name order.
fn edit_file_nodes(
    body: &str,
    mut edit: impl FnMut(&mut Map<String, Value>) -> bool,
) -> Option<String> {
    let Ok(mut canvas) = serde_json::from_str::<Value>(body) else {
        return None;
    };
    let mut changed = false;
    for node in canvas
        .get_mut("nodes")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        if let Some(node) = node.as_object_mut()
            && node.get("type").and_then(Value::as_str) == Some("file")
        {
            changed |= edit(node);
        }
    }
    changed.then(|| canvas.to_string())
}

/// The Markdown of the text cards, for the links and record references
/// they hold.
pub fn markdown(body: &str) -> String {
    let (nodes, _) = nodes(body);
    nodes
        .iter()
        .filter(|n| field(n, "type") == "text")
        .map(|n| field(n, "text"))
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The text a canvas is searched by: its text cards, group labels and edge
/// labels, one to a line, as [`SEARCHED_BODY`] reads them.
pub fn search_text(body: &str) -> String {
    let (nodes, edges) = nodes(body);
    let mut lines: Vec<&str> = nodes
        .iter()
        .map(|n| match field(n, "type") {
            "text" => field(n, "text"),
            _ => field(n, "label"),
        })
        .collect();
    lines.extend(edges.iter().map(|e| field(e, "label")));
    lines.retain(|line| !line.is_empty());
    lines.join("\n")
}

/// The titles of the notes a canvas links: each note card's file name, then
/// the links in its text cards. Edges link nothing.
pub fn link_titles(body: &str) -> Vec<String> {
    let (nodes, _) = nodes(body);
    let mut out: Vec<String> = Vec::new();
    for node in nodes.iter().filter(|n| field(n, "type") == "file") {
        let path = field(node, "file");
        if let Some(title) = note_title(path).or_else(|| canvas_file(path))
            && !out.contains(&title)
        {
            out.push(title);
        }
    }
    for title in text::wikilink_titles(&markdown(body)) {
        if !out.contains(&title) {
            out.push(title);
        }
    }
    out
}

/// "Folder/Note.md" names the note "Note"; a path to any other file names no
/// note.
fn note_title(path: &str) -> Option<String> {
    let name = &path[path.rfind('/').map_or(0, |i| i + 1)..];
    let stem = name.len().checked_sub(3)?;
    (stem > 0 && name.is_char_boundary(stem) && name[stem..].eq_ignore_ascii_case(".md"))
        .then(|| crate::params::strip(&name[..stem]).to_string())
        .filter(|title| !title.is_empty())
}

/// The name a Markdown link to "Folder/Board.canvas" links by,
/// "Board.canvas", read as a link to "Folder/Board.md" is, so escapes and
/// the query or fragment are treated the same.
pub fn path_title(href: &str) -> Option<String> {
    let end = href.find(['?', '#']).unwrap_or(href.len());
    let stem = end.checked_sub(".canvas".len())?;
    if !href.is_char_boundary(stem) || !href[stem..end].eq_ignore_ascii_case(".canvas") {
        return None;
    }
    aquamarine_core::markdown::note_path_title(&format!("{}.md{}", &href[..stem], &href[end..]))
        .map(|title| format!("{title}.canvas"))
}

/// The name a link is matched by: `[[Board.canvas]]` goes to the canvas
/// titled "Board".
pub fn link_name(title: &str) -> &str {
    let stem = title.len().saturating_sub(".canvas".len());
    if stem > 0 && title.is_char_boundary(stem) && title[stem..].eq_ignore_ascii_case(".canvas") {
        &title[..stem]
    } else {
        title
    }
}

/// "Folder/Board.canvas" in a file card links by "Board.canvas".
fn canvas_file(path: &str) -> Option<String> {
    let name = &path[path.rfind('/').map_or(0, |i| i + 1)..];
    (link_name(name).len() < name.len()).then(|| name.to_string())
}

/// Marks a text card of which [`cards`] gives only the first part.
pub const TEXT_CUT: &str = "text_cut";

/// Card `id` of a canvas as [`cards`] gives it, with all of its text and
/// the `connections` that join it, if any.
pub fn card(body: &str, id: &str) -> Option<Value> {
    let (nodes, edges) = nodes(body);
    let node = nodes.iter().find(|n| field(n, "id") == id)?;
    let mut card = shown(node, usize::MAX);
    let connections: Vec<Value> = edges
        .iter()
        .map(connection)
        .filter(|c| c["from"] == id || c["to"] == id)
        .collect();
    if !connections.is_empty() {
        card["connections"] = json!(connections);
    }
    Some(card)
}

/// A connection with the cards it joins. A free arrow's end that is a
/// point, not a card, is null.
fn connection(e: &Value) -> Value {
    let end = |key: &str| {
        e.get(key)
            .and_then(Value::as_str)
            .map_or(Value::Null, |id| json!(id))
    };
    let mut out = json!({
        "id": field(e, "id"),
        "from": end("fromNode"),
        "to": end("toNode"),
    });
    if !field(e, "label").is_empty() {
        out["label"] = json!(field(e, "label"));
    }
    out
}

/// A card with its kind, what it shows and where it is. Text over `limit`
/// characters is cut and marked.
fn shown(n: &Value, limit: usize) -> Value {
    let mut card = Map::new();
    card.insert("id".into(), json!(field(n, "id")));
    let kind = field(n, "type");
    match kind {
        "file" => {
            let path = field(n, "file");
            match note_title(path) {
                Some(title) => {
                    card.insert("kind".into(), json!("note"));
                    card.insert("title".into(), json!(title));
                }
                None => {
                    card.insert("kind".into(), json!("file"));
                    card.insert("file".into(), json!(path));
                }
            }
        }
        "link" => {
            card.insert("kind".into(), json!("link"));
            card.insert("url".into(), json!(field(n, "url")));
        }
        "group" => {
            card.insert("kind".into(), json!("group"));
            card.insert("label".into(), json!(field(n, "label")));
        }
        "text" => {
            card.insert("kind".into(), json!("text"));
            let mut rest = field(n, "text").chars();
            let text: String = rest.by_ref().take(limit).collect();
            card.insert("text".into(), json!(text));
            if rest.next().is_some() {
                card.insert(TEXT_CUT.into(), json!(true));
            }
        }
        // A plugin's node type: the AI sees that a card is there.
        other => {
            card.insert("kind".into(), json!("other"));
            card.insert("type".into(), json!(other));
        }
    }
    for key in ["x", "y", "width", "height"] {
        card.insert(key.into(), n.get(key).cloned().unwrap_or(Value::Null));
    }
    Value::Object(card)
}

/// What the AI reads of a canvas in place of its JSON: its cards, and the
/// connections between them, free arrows included.
pub fn cards(body: &str) -> Value {
    let (nodes, edges) = nodes(body);
    let cards: Vec<Value> = nodes.iter().map(|n| shown(n, CARD_TEXT_LIMIT)).collect();
    let connections: Vec<Value> = edges.iter().map(connection).collect();
    json!({ "cards": cards, "connections": connections })
}

/// The canvas file's pen strokes, and the field a text card keeps its
/// shape in.
const INK: &str = "x_aquamarine_ink";
const SHAPE_FIELD: &str = "x_aquamarine_shape";
const SHAPES: &[&str] = &["rectangle", "ellipse", "diamond", "sticky"];

/// A canvas as publishing keeps it: only what the public page draws. Text
/// cards lose their comments, a note card keeps only its note's name and a
/// file card its file name, so no folder or note id is published.
pub struct Published {
    pub body: String,
    /// Each note card's link key, as [`publish_source`] writes the link, and
    /// the note id the card carries.
    pub notes: Vec<(String, Uuid)>,
}

pub fn published(body: &str) -> Published {
    let canvas = match serde_json::from_str::<Value>(body) {
        Ok(Value::Object(canvas)) => canvas,
        _ => Map::new(),
    };
    let items = |key: &str| {
        canvas
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
    };
    let mut notes = Vec::new();
    let mut ids = HashSet::new();
    let mut out_nodes = Vec::new();
    for node in items("nodes") {
        let id = field(node, "id");
        let geometry: Option<Vec<f64>> = ["x", "y", "width", "height"]
            .iter()
            .map(|key| {
                node.get(*key)
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
            })
            .collect();
        let Some(&[x, y, width, height]) = geometry.as_deref() else {
            continue;
        };
        if id.is_empty() || width <= 0.0 || height <= 0.0 || !ids.insert(id) {
            continue;
        }
        let mut card = Map::new();
        card.insert("id".into(), json!(id));
        for (key, value) in [("x", x), ("y", y), ("width", width), ("height", height)] {
            card.insert(key.into(), json!(value));
        }
        if let Some(color) = node
            .get("color")
            .and_then(Value::as_str)
            .filter(|c| colour(c))
        {
            card.insert("color".into(), json!(color));
        }
        let kind = match field(node, "type") {
            "text" => {
                card.insert("text".into(), json!(publish::snapshot(field(node, "text"))));
                let shape = field(node, SHAPE_FIELD);
                if SHAPES.contains(&shape) {
                    card.insert("shape".into(), json!(shape));
                }
                "text"
            }
            "file" => {
                let path = field(node, "file");
                let name = &path[path.rfind('/').map_or(0, |i| i + 1)..];
                match note_title(path).or_else(|| canvas_file(path)) {
                    Some(note) => {
                        if let Some(page) = node
                            .get(PAGE_FIELD)
                            .and_then(Value::as_str)
                            .and_then(|id| Uuid::parse_str(id).ok())
                        {
                            notes.push((note.to_lowercase(), page));
                        }
                        card.insert("note".into(), json!(note));
                    }
                    None => {
                        card.insert("file".into(), json!(name));
                    }
                }
                "file"
            }
            "link" => {
                let url = field(node, "url");
                let lower = url.to_ascii_lowercase();
                if lower.starts_with("https://") || lower.starts_with("http://") {
                    card.insert("url".into(), json!(url));
                }
                "link"
            }
            "group" => {
                let label = field(node, "label");
                if !label.is_empty() {
                    card.insert("label".into(), json!(label));
                }
                "group"
            }
            _ => "other",
        };
        card.insert("type".into(), json!(kind));
        out_nodes.push(Value::Object(card));
    }
    let mut out_edges = Vec::new();
    let mut out_arrows = Vec::new();
    // An arrow end, as its field and value: a published card's id, or a
    // point of finite numbers.
    let end = |arrow: &Value, card: &'static str, point: &'static str| {
        if let Some(id) = arrow.get(card).and_then(Value::as_str) {
            return ids.contains(id).then(|| (card, json!(id)));
        }
        let xy = arrow.get(point)?.as_array()?;
        let x = xy.first()?.as_f64().filter(|v| v.is_finite())?;
        let y = xy.get(1)?.as_f64().filter(|v| v.is_finite())?;
        Some((point, json!([x, y])))
    };
    for (edge, free) in items("edges")
        .map(|e| (e, false))
        .chain(items(ARROWS).map(|a| (a, true)))
    {
        let id = field(edge, "id");
        let (Some(from), Some(to)) = (end(edge, "fromNode", "from"), end(edge, "toNode", "to"))
        else {
            continue;
        };
        // Free arrows need a point end; JSON Canvas edges need two cards.
        if id.is_empty() || free == (from.0 == "fromNode" && to.0 == "toNode") {
            continue;
        }
        let mut out = json!({ "id": id });
        out[from.0] = from.1;
        out[to.0] = to.1;
        for (key, allowed) in [
            ("fromSide", SIDES),
            ("toSide", SIDES),
            ("fromEnd", ENDS),
            ("toEnd", ENDS),
        ] {
            if allowed.contains(&field(edge, key)) {
                out[key] = json!(field(edge, key));
            }
        }
        if colour(field(edge, "color")) {
            out["color"] = json!(field(edge, "color"));
        }
        if !field(edge, "label").is_empty() {
            out["label"] = json!(field(edge, "label"));
        }
        if free {
            out_arrows.push(out);
        } else {
            out_edges.push(out);
        }
    }
    let mut ink = Vec::new();
    for stroke in items(INK) {
        let points: Vec<Value> = stroke
            .get("points")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|p| {
                let x = p.get(0)?.as_f64().filter(|v| v.is_finite())?;
                let y = p.get(1)?.as_f64().filter(|v| v.is_finite())?;
                Some(json!([x, y]))
            })
            .collect();
        let size = stroke
            .get("size")
            .and_then(Value::as_f64)
            .filter(|s| s.is_finite() && *s > 0.0);
        let (Some(size), false) = (size, points.is_empty()) else {
            continue;
        };
        let mut out = json!({ "points": points, "size": size });
        if colour(field(stroke, "color")) {
            out["color"] = json!(field(stroke, "color"));
        }
        ink.push(out);
    }
    Published {
        body: json!({
            "nodes": out_nodes,
            "edges": out_edges,
            "x_aquamarine_ink": ink,
            "x_aquamarine_arrows": out_arrows,
        })
        .to_string(),
        notes,
    }
}

/// A preset colour, "1" to "6", or a hex colour.
pub fn colour(color: &str) -> bool {
    matches!(color, "1" | "2" | "3" | "4" | "5" | "6")
        || (color.starts_with('#')
            && matches!(color.len(), 4 | 7)
            && color[1..].chars().all(|c| c.is_ascii_hexdigit()))
}

/// A [`published`] canvas as visitors get it: each text card's Markdown
/// through `text`, each note card with the `href` of its note's public page
/// when it has one, and each file card with the `src` of its image when it
/// is shown.
pub fn viewed(
    published: &str,
    text: impl Fn(&str) -> String,
    href: impl Fn(&str) -> Option<String>,
    src: impl Fn(&str) -> Option<String>,
) -> Value {
    let mut canvas = serde_json::from_str::<Value>(published).unwrap_or_else(|_| json!({}));
    for node in canvas
        .get_mut("nodes")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        let Some(node) = node.as_object_mut() else {
            continue;
        };
        let shown = match node.get("type").and_then(Value::as_str) {
            Some("text") => node
                .get("text")
                .and_then(Value::as_str)
                .map(|t| ("text", Some(text(t)))),
            Some("file") => match (node.get("note"), node.get("file")) {
                (Some(Value::String(note)), _) => Some(("href", href(&note.to_lowercase()))),
                (_, Some(Value::String(file))) => Some(("src", src(file))),
                _ => None,
            },
            _ => None,
        };
        if let Some((key, Some(value))) = shown {
            node.insert(key.into(), json!(value));
        }
    }
    canvas
}

/// The Markdown a published canvas's links are checked and resolved from,
/// read from its [`published`] body: the text cards, then a link for each
/// note card and an embed for each file card.
pub fn publish_source(published: &str) -> String {
    let (nodes, _) = nodes(published);
    let mut parts: Vec<String> = Vec::new();
    for node in &nodes {
        match field(node, "type") {
            "text" => parts.push(field(node, "text").to_string()),
            "file" if !field(node, "note").is_empty() => {
                let note = field(node, "note");
                if !note.contains(['[', ']', '|', '#']) {
                    parts.push(format!("[[{note}]]"));
                }
            }
            "file" if !field(node, "file").is_empty() => {
                let file = field(node, "file");
                if !file.contains(['[', ']', '|', '#']) {
                    parts.push(format!("![[{file}]]"));
                }
            }
            _ => {}
        }
    }
    parts.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = r#"{"nodes":[
        {"id":"a","type":"text","text":"Plan [[Trip]] with [Anna](aquamarine:people/p1)","x":0,"y":0,"width":200,"height":100},
        {"id":"b","type":"file","file":"Work/Budget.md","x":300,"y":0,"width":200,"height":100},
        {"id":"c","type":"file","file":"photo.png","x":0,"y":300,"width":200,"height":100},
        {"id":"g","type":"group","label":"Ideas","x":-10,"y":-10,"width":700,"height":500,"color":"4"}
      ],"edges":[{"id":"e","fromNode":"a","toNode":"b","label":"costs","toEnd":"arrow"}],
      "x_aquamarine_ink":[]}"#;

    #[test]
    fn a_json_canvas_with_unknown_fields_is_accepted_and_an_empty_body_is_an_empty_canvas() {
        assert_eq!(problem(GOOD), None);
        assert_eq!(problem(""), None);
        assert_eq!(problem("{}"), None);
        assert_eq!(
            problem(r#"{"nodes":[{"id":"m","type":"mindmap","x":0,"y":0,"width":1,"height":1}]}"#),
            None
        );
    }

    #[test]
    fn each_malformed_canvas_names_its_first_problem() {
        let node = |extra: &str| {
            format!(
                r#"{{"nodes":[{{"id":"a","type":"text","text":"","x":0,"y":0,"width":1,"height":1}}{extra}]}}"#
            )
        };
        let cases = [
            ("not json", "is not a JSON object".to_string()),
            ("[]", "is not a JSON object".to_string()),
            (
                r#"{"x_note":"a\u0000b"}"#,
                "holds a NUL character".to_string(),
            ),
            (r#"{"x_a\u0000b":1}"#, "holds a NUL character".to_string()),
            (
                r#"{"nodes":{}}"#,
                "has nodes that is not a list".to_string(),
            ),
            (
                r#"{"edges":"x"}"#,
                "has edges that is not a list".to_string(),
            ),
            (&node(", 3"), "node 2 is not an object".to_string()),
            (
                &node(r#",{"type":"text","text":"","x":0,"y":0,"width":1,"height":1}"#),
                "node 2 has no id".to_string(),
            ),
            (
                &node(r#",{"id":"a","type":"text","text":"","x":0,"y":0,"width":1,"height":1}"#),
                "node 2 repeats the id \"a\"".to_string(),
            ),
            (
                &node(r#",{"id":"b","x":0,"y":0,"width":1,"height":1}"#),
                "node 2 has no type".to_string(),
            ),
            (
                &node(r#",{"id":"b","type":"","x":0,"y":0,"width":1,"height":1}"#),
                "node 2 has no type".to_string(),
            ),
            (
                &node(r#",{"id":"b","type":"shape","x":0,"y":0,"width":1}"#),
                "node 2 has no whole-number height".to_string(),
            ),
            (
                &node(r#",{"type":"shape","x":0,"y":0,"width":1,"height":1}"#),
                "node 2 has no id".to_string(),
            ),
            (
                &node(r#",{"id":"b","type":"group","x":0.5,"y":0,"width":1,"height":1}"#),
                "node 2 has no whole-number x".to_string(),
            ),
            (
                &node(r#",{"id":"b","type":"group","x":0,"y":0,"width":1}"#),
                "node 2 has no whole-number height".to_string(),
            ),
            (
                &node(r#",{"id":"b","type":"file","x":0,"y":0,"width":1,"height":1}"#),
                "node 2 has no file".to_string(),
            ),
            (
                &node(r#",{"id":"b","type":"link","x":0,"y":0,"width":1,"height":1}"#),
                "node 2 has no url".to_string(),
            ),
            (
                &format!(
                    r#"{}, "edges":[{{"fromNode":"a","toNode":"a"}}]}}"#,
                    &node("")[..node("").len() - 1]
                ),
                "edge 1 has no id".to_string(),
            ),
            (
                &format!(
                    r#"{}, "edges":[{{"id":"a","fromNode":"a","toNode":"a"}}]}}"#,
                    &node("")[..node("").len() - 1]
                ),
                "edge 1 repeats the id \"a\"".to_string(),
            ),
            (
                &format!(
                    r#"{}, "edges":[{{"id":"e","fromNode":"a","toNode":"z"}}]}}"#,
                    &node("")[..node("").len() - 1]
                ),
                "edge 1 has a toNode that names no node".to_string(),
            ),
            (
                &format!(
                    r#"{}, "edges":[{{"id":"e","fromNode":"a","toNode":"a","fromSide":"middle"}}]}}"#,
                    &node("")[..node("").len() - 1]
                ),
                "edge 1 has an unknown fromSide".to_string(),
            ),
        ];
        for (body, expected) in cases {
            assert_eq!(problem(body), Some(expected), "{body}");
        }
    }

    #[test]
    fn free_arrows_need_unique_ids_and_a_card_or_whole_point_at_each_end() {
        let canvas = |arrows: &str| {
            format!(
                r#"{{"nodes":[{{"id":"a","type":"text","text":"","x":0,"y":0,"width":1,"height":1}}],
                    "edges":[{{"id":"e","fromNode":"a","toNode":"a"}}],"x_aquamarine_arrows":{arrows}}}"#
            )
        };
        for good in [
            r#"[]"#,
            r#"[{"id":"f","fromNode":"a","to":[40,-12]}]"#,
            r#"[{"id":"f","from":[0,0],"to":[5,5],"toEnd":"none","label":"x"}]"#,
        ] {
            assert_eq!(problem(&canvas(good)), None, "{good}");
        }
        let cases = [
            (r#"{}"#, "has x_aquamarine_arrows that is not a list"),
            (r#"[3]"#, "free arrow 1 is not an object"),
            (r#"[{"fromNode":"a","to":[0,0]}]"#, "free arrow 1 has no id"),
            (
                r#"[{"id":"e","fromNode":"a","to":[0,0]}]"#,
                "free arrow 1 repeats the id \"e\"",
            ),
            (
                r#"[{"id":"a","fromNode":"a","to":[0,0]}]"#,
                "free arrow 1 repeats the id \"a\"",
            ),
            (
                r#"[{"id":"f","fromNode":"z","to":[0,0]}]"#,
                "free arrow 1 has a fromNode that names no node",
            ),
            (
                r#"[{"id":"f","fromNode":"a","to":[0.5,0]}]"#,
                "free arrow 1 has a to that is not a whole-number point",
            ),
            (
                r#"[{"id":"f","fromNode":"a","to":[0,0,0]}]"#,
                "free arrow 1 has a to that is not a whole-number point",
            ),
            (
                r#"[{"id":"f","fromNode":"a","to":[0,2000000000]}]"#,
                "free arrow 1 has a to that is not a whole-number point",
            ),
            (
                r#"[{"id":"f","fromNode":"a"}]"#,
                "free arrow 1 needs one of toNode and to",
            ),
            (
                r#"[{"id":"f","fromNode":"a","from":[0,0],"to":[1,1]}]"#,
                "free arrow 1 needs one of fromNode and from",
            ),
            (
                r#"[{"id":"f","fromNode":"a","to":[0,0],"toSide":"middle"}]"#,
                "free arrow 1 has an unknown toSide",
            ),
        ];
        for (arrows, expected) in cases {
            assert_eq!(
                problem(&canvas(arrows)),
                Some(expected.to_string()),
                "{arrows}"
            );
        }
    }

    #[test]
    fn a_published_canvas_keeps_free_arrows_whose_cards_are_published() {
        let body = r#"{"nodes":[{"id":"a","type":"text","text":"hi","x":0,"y":0,"width":10,"height":10}],
            "edges":[],"x_aquamarine_arrows":[
              {"id":"f","fromNode":"a","to":[40,-12],"label":"next","x_private":"no"},
              {"id":"g","fromNode":"gone","to":[1,1]},
              {"id":"h","fromNode":"a","toNode":"a"}]}"#;
        let out: Value = serde_json::from_str(&published(body).body).unwrap();
        assert_eq!(
            out["x_aquamarine_arrows"],
            json!([{ "id": "f", "fromNode": "a", "to": [40.0, -12.0], "label": "next" }])
        );
        assert_eq!(
            cards(body)["connections"][0],
            json!({ "id": "f", "from": "a", "to": null, "label": "next" })
        );
        assert_eq!(search_text(body), "hi\nnext");
    }

    #[test]
    fn limits_count_nodes_edges_and_bytes() {
        let nodes: Vec<String> = (0..=NODE_LIMIT)
            .map(|i| format!(r#"{{"id":"n{i}","type":"group","x":0,"y":0,"width":1,"height":1}}"#))
            .collect();
        let body = format!(r#"{{"nodes":[{}]}}"#, nodes.join(","));
        assert_eq!(problem(&body), Some("has more than 5000 nodes".into()));
        let edges: Vec<String> = (0..=EDGE_LIMIT)
            .map(|i| format!(r#"{{"id":"e{i}","fromNode":"a","toNode":"a"}}"#))
            .collect();
        let body = format!(
            r#"{{"nodes":[{{"id":"a","type":"group","x":0,"y":0,"width":1,"height":1}}],"edges":[{}]}}"#,
            edges.join(",")
        );
        assert_eq!(problem(&body), Some("has more than 10000 edges".into()));
        let long = format!(
            r#"{{"nodes":[{{"id":"a","type":"text","text":"{}","x":0,"y":0,"width":1,"height":1}}]}}"#,
            "x".repeat(BODY_LIMIT)
        );
        assert_eq!(problem(&long), Some("is too long (maximum is 2 MB)".into()));
    }

    #[test]
    fn note_ids_are_not_added_when_they_would_take_the_body_over_the_limit() {
        let body = |text: &str| {
            json!({ "nodes": [
                { "id": "a", "type": "file", "file": "Budget.md", "x": 0, "y": 0, "width": 1, "height": 1 },
                { "id": "b", "type": "text", "text": text, "x": 0, "y": 0, "width": 1, "height": 1 },
            ] })
            .to_string()
        };
        let found = HashMap::from([("budget.md".to_string(), Uuid::nil())]);
        let small = body("");
        assert!(with_pages(&small, &found).is_some_and(|b| b.contains(PAGE_FIELD)));

        let full = body(&"x".repeat(BODY_LIMIT - small.len() - 10));
        assert_eq!(problem(&full), None);
        assert_eq!(with_pages(&full, &found), None);
    }

    #[test]
    fn reads_links_search_text_and_cards_but_not_edges_as_links() {
        assert_eq!(
            link_titles(GOOD),
            vec!["Budget".to_string(), "Trip".to_string()]
        );
        assert_eq!(
            text::record_refs(&markdown(GOOD)),
            vec!["people/p1".to_string()]
        );
        assert_eq!(
            search_text(GOOD),
            "Plan [[Trip]] with [Anna](aquamarine:people/p1)\nIdeas\ncosts"
        );
        let read = cards(GOOD);
        assert_eq!(
            read["cards"][1],
            json!({ "id": "b", "kind": "note", "title": "Budget", "x": 300, "y": 0, "width": 200, "height": 100 })
        );
        assert_eq!(read["cards"][2]["kind"], json!("file"));
        assert_eq!(read["cards"][3]["label"], json!("Ideas"));
        assert_eq!(
            read["connections"],
            json!([{ "id": "e", "from": "a", "to": "b", "label": "costs" }])
        );
    }

    #[test]
    fn a_card_with_long_text_is_marked_and_can_be_read_whole() {
        let long = "é".repeat(CARD_TEXT_LIMIT + 1);
        let body = json!({ "nodes": [
            { "id": "a", "type": "text", "text": long },
            { "id": "b", "type": "text", "text": "é".repeat(CARD_TEXT_LIMIT) },
        ] })
        .to_string();
        let read = cards(&body);
        assert_eq!(read["cards"][0]["text"], "é".repeat(CARD_TEXT_LIMIT));
        assert_eq!(read["cards"][0]["text_cut"], true);
        assert_eq!(read["cards"][1].get("text_cut"), None);

        let whole = card(&body, "a").unwrap();
        assert_eq!(whole["text"], long);
        assert_eq!(whole.get("text_cut"), None);
        assert_eq!(whole.get("connections"), None);
        assert_eq!(card(&body, "c"), None);
    }

    #[test]
    fn a_card_read_alone_has_the_connections_that_join_it() {
        let body = json!({
            "nodes": [{ "id": "a", "type": "text" }, { "id": "b", "type": "text" }],
            "edges": [
                { "id": "e", "fromNode": "a", "toNode": "b", "label": "then" },
                { "id": "f", "fromNode": "b", "toNode": "b" },
            ],
            ARROWS: [{ "id": "g", "toNode": "a" }],
        })
        .to_string();
        assert_eq!(
            card(&body, "a").unwrap()["connections"],
            json!([
                { "id": "e", "from": "a", "to": "b", "label": "then" },
                { "id": "g", "from": null, "to": "a" },
            ])
        );
    }

    #[test]
    fn a_canvas_path_or_name_keeps_canvas_only_and_others_are_not_canvases() {
        let cases = [
            ("Plans/Board.canvas", Some("Board.canvas")),
            ("My%20Board.CANVAS#cards", Some("My Board.canvas")),
            ("Board.canvas?x=1", Some("Board.canvas")),
            (".canvas", None),
            ("Board.md", None),
            ("https://example.com/Board.canvas", None),
            ("Board.canvasx", None),
        ];
        for (href, title) in cases {
            assert_eq!(path_title(href).as_deref(), title, "{href}");
        }
        assert_eq!(link_name("Board.Canvas"), "Board");
        assert_eq!(link_name("Board"), "Board");
        assert_eq!(link_name(".canvas"), ".canvas");
    }
}
