//! `draw`: a diagram, a graph, a quiz, a timeline, a comparison, worked
//! steps or a simulation under the reply. The model gives the
//! content only, one part a call; the app lays it out and draws it
//! (`clients/app/src/screens/drawing.tsx`). Of a simulation it gives the code
//! too, which only the app runs (`clients/app/src/drawing/interpreter.ts`). A run keeps one `drawing` block
//! with its parts. Each part has a text version, for what can't draw it.
use std::collections::HashMap;

use aquamarine_core::untrusted;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::blocks::{cut_at_word, squished};
use super::reply_check::sentences;
use super::workspace::array;
use crate::routes::tasks::Ws;
use crate::{ApiError, params};

pub(super) mod formula;

pub(super) const DRAW: &str = "draw";
pub(super) const BLOCK: &str = "drawing";
/// The run's line while its drawing is made.
pub(super) const STEP: &str = "Drawing";

/// The text versions of run `r`'s drawing, or null: what a search reads.
pub(super) const TEXT_SQL: &str = "(SELECT string_agg(part #>> '{}', E'\\n\\n') FROM \
     jsonb_path_query(r.blocks, '$[*] ? (@.type == \"drawing\").parts[*].text') drawn(part))";

const KINDS: [&str; 7] = [
    "diagram",
    "graph",
    "quiz",
    "timeline",
    "comparison",
    "steps",
    "simulation",
];
/// The refused calls of one kind before the model is told to use words.
const TRIES: usize = 2;
/// The things to put right that one refusal names.
const WRONG_TOLD: usize = 5;
const PARTS_LIMIT: usize = 6;
const BLOCK_LIMIT: usize = 48_000;
const TITLE_LIMIT: usize = 40;
const NAME_LIMIT: usize = 60;
const UNIT_LIMIT: usize = 20;
const LINE_LIMIT: usize = 240;
const NOTES_LIMIT: usize = 5;
const ITEMS_LIMIT: usize = 40;
const LEVELS_LIMIT: usize = 4;
const CURVES_LIMIT: usize = 4;
const POINTS_LIMIT: usize = 200;
/// The points of a curve that its text version lists.
const POINTS_TOLD: usize = 20;
const SLIDERS_LIMIT: usize = 3;
const STEPS_LIMIT: f64 = 1_000.0;
/// Past this an axis can't be drawn: the distance of its ends has to fit too.
const NUMBER_LIMIT: f64 = 1e300;
const QUESTIONS_LIMIT: usize = 10;
const ANSWERS_LIMIT: usize = 4;
/// The other ways to write a typed answer.
const FORMS_LIMIT: usize = 5;
const COLUMNS_LIMIT: usize = 8;
const ROWS_LIMIT: usize = 30;
const SWITCHES_LIMIT: usize = 2;
const READINGS_LIMIT: usize = 3;
const CODE_LIMIT: usize = 12_000;
/// How high the frame of a simulation may be for its width, which have one
/// scale.
const SHAPE_LIMITS: (f64, f64) = (0.25, 2.0);
const CODE_TOLD: &str = "simulation: JavaScript that defines \
start(inputs), which returns the state, plain data that holds all that changes; \
step(state, inputs, dt), which moves it on by dt = 1/60 s; \
draw(state, inputs), which returns { shapes, readings }, readings being numbers in the order of readings; \
and, where a shape can be dragged, drag(state, inputs, x, y, name). \
inputs has the sliders by name and the switches as 1 or 0, and they can change at any time. \
Shapes, in the units of x and y, y up, later ones on top: \
{type:'circle',x,y,r}, {type:'rect',x,y,w,h} from the lower left, {type:'line',x1,y1,x2,y2}, \
{type:'path',points:[[x,y]],closed}, {type:'text',x,y,text}, \
each with color (blue, amber, violet, green, ink or grey), fill (true or false), width in pixels and drag (a name). \
At most 200 shapes, 2000 points and 20 texts of 60 characters. \
For a swing change the speed first, then the place by the new speed, or it grows. \
There is no page, network, timer or Date. Example, with x -2 to 2 and y -2.2 to 0.3: \
const start=()=>({a:0.6,v:0}); \
const step=(s,i,dt)=>{s.v-=i.g*Math.sin(s.a)*dt;s.a+=s.v*dt}; \
const at=(s)=>[2*Math.sin(s.a),-2*Math.cos(s.a)]; \
const draw=(s)=>{const [x,y]=at(s);return {shapes:[{type:'line',x1:0,y1:0,x2:x,y2:y,color:'ink'},{type:'circle',x,y,r:0.15,color:'blue',drag:'Bob'}],readings:[s.a*57.3]}}; \
const drag=(s,i,x,y)=>{s.a=Math.atan2(x,-y);s.v=0}";

pub(super) fn definition() -> Value {
    let axis = json!({
        "type": "object",
        "properties": {
            "label": { "type": "string" },
            "unit": { "type": "string" },
            "min": { "type": "number" },
            "max": { "type": "number" },
        },
        "required": ["label"],
    });
    json!({
        "name": DRAW,
        "description": "Show a drawing under your reply, when the user asks for one or for help to understand or revise a topic. Call it once for each kind that helps. Look the topic up in the user's notes first, and draw what they say even where you know otherwise. To change a drawing, send the whole new one. Keep your reply to one or two sentences that don't repeat it.",
        "input_schema": {
            "type": "object",
            "properties": {
                "kind": { "type": "string", "enum": KINDS, "description": "simulation only when watching it change or trying it is the point; a formula on axes is a graph" },
                "title": { "type": "string", "maxLength": TITLE_LIMIT },
                "say": { "type": "string", "description": "One sentence on what it shows" },
                "notes": { "type": "array", "items": { "type": "string" }, "description": "Ids of the user's notes it is made from" },
                "added": { "type": "string", "description": "What in it is not from those notes, such as a curve or its numbers" },
                "differs": { "type": "string", "description": "Where they differ from what you know" },
                "items": {
                    "type": "array",
                    "description": "diagram, also a flow or decision: its parts, each name once and with an arrow or a place in another",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": { "type": "string" },
                            "in": { "type": "string", "description": "Name of the item it is inside" },
                        },
                        "required": ["name"],
                    },
                },
                "arrows": {
                    "type": "array",
                    "description": "diagram: between names of items",
                    "items": {
                        "type": "object",
                        "properties": {
                            "from": { "type": "string" },
                            "to": { "type": "string" },
                            "label": { "type": "string" },
                        },
                        "required": ["from", "to"],
                    },
                },
                "entries": {
                    "type": "array",
                    "description": "timeline: in order. steps: a worked answer line by line, the result last",
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": { "type": "string", "description": "timeline: the date" },
                            "text": { "type": "string" },
                        },
                        "required": ["text"],
                    },
                },
                "columns": { "type": "array", "items": { "type": "string" }, "description": "comparison: the things compared" },
                "rows": { "type": "array", "items": { "type": "array", "items": { "type": "string" } }, "description": "comparison: each its name, then a cell for each column" },
                "x": axis,
                "y": axis,
                "curves": {
                    "type": "array",
                    "maxItems": CURVES_LIMIT,
                    "description": "graph: each with a formula or points",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": { "type": "string" },
                            "formula": { "type": "string", "description": "Such as 20*exp(-k*x)-5" },
                            "points": { "type": "array", "items": { "type": "array", "items": { "type": "number" } }, "description": "[x, y] pairs" },
                        },
                        "required": ["name"],
                    },
                },
                "sliders": {
                    "type": "array",
                    "maxItems": SLIDERS_LIMIT,
                    "description": "graph: variables of the formulas. One named x reads the curves at x. simulation: numbers that the code gets",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": { "type": "string" },
                            "label": { "type": "string" },
                            "unit": { "type": "string" },
                            "min": { "type": "number" },
                            "max": { "type": "number" },
                            "value": { "type": "number", "description": "Where it starts" },
                        },
                        "required": ["name", "label", "min", "max"],
                    },
                },
                "switches": {
                    "type": "array",
                    "maxItems": SWITCHES_LIMIT,
                    "description": "simulation",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": { "type": "string" },
                            "label": { "type": "string" },
                            "on": { "type": "boolean", "description": "At the start" },
                        },
                        "required": ["name", "label"],
                    },
                },
                "readings": {
                    "type": "array",
                    "maxItems": READINGS_LIMIT,
                    "description": "simulation: the numbers under it",
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": { "type": "string" },
                            "unit": { "type": "string" },
                        },
                        "required": ["label"],
                    },
                },
                "code": { "type": "string", "maxLength": CODE_LIMIT, "description": CODE_TOLD },
                "questions": {
                    "type": "array",
                    "maxItems": QUESTIONS_LIMIT,
                    "description": "quiz",
                    "items": {
                        "type": "object",
                        "properties": {
                            "question": { "type": "string" },
                            "answers": { "type": "array", "items": { "type": "string" }, "description": "2 to 4 to choose from. None for an answer the user types" },
                            "right": { "type": "string", "description": "Word for word. For a typed one, short, with other forms after |" },
                            "why": { "type": "string" },
                        },
                        "required": ["question", "right", "why"],
                    },
                },
            },
            "required": ["kind", "title"],
        },
    })
}

/// A `draw` call as a part, or what the model has to put right. `refused`
/// counts the refused calls of the run by kind. `may_cite`: whether a tool
/// gave the run that note.
pub(super) async fn part(
    conn: &mut PgConnection,
    ws: &Ws,
    input: &Value,
    refused: &mut HashMap<String, usize>,
    may_cite: impl Fn(&Uuid) -> bool,
) -> Result<Result<Value, String>, ApiError> {
    let kind = input
        .get("kind")
        .and_then(Value::as_str)
        .and_then(|kind| KINDS.iter().find(|known| **known == kind));
    let tries = refused
        .entry(kind.map_or("", |kind| kind).into())
        .or_default();
    let words = "Don't call draw for it again: answer in words, and don't mention the drawing.";
    if *tries >= TRIES {
        return Ok(Err(format!("Nothing is shown. {words}")));
    }
    let content = match kind {
        Some(&"diagram") => diagram(input),
        Some(&"graph") => graph(input),
        Some(&"quiz") => quiz(input),
        Some(&"comparison") => comparison(input),
        Some(&"simulation") => simulation(input),
        Some(kind) => entries(input, *kind == "timeline"),
        None => Err(format!("kind must be one of {}", KINDS.join(", "))),
    };
    let title = text(input.get("title"), TITLE_LIMIT);
    let content = content.and_then(|content| match title.is_empty() {
        true => Err("title is missing".into()),
        false => Ok(content),
    });
    let (mut part, told) = match content {
        Ok(content) => content,
        Err(why) => {
            *tries += 1;
            let next = match *tries < TRIES {
                true => "Call draw once more with that put right.",
                false => words,
            };
            return Ok(Err(format!("Nothing is shown: {why}. {next}")));
        }
    };
    let notes = cited(conn, ws, input, may_cite).await?;
    let say = text(input.get("say"), LINE_LIMIT);
    let added = after_label(text(input.get("added"), LINE_LIMIT));
    let differs = match notes.is_empty() {
        true => String::new(),
        false => text(input.get("differs"), LINE_LIMIT),
    };
    let mut lines = vec![title.clone()];
    lines.extend(Some(say.clone()).filter(|say| !say.is_empty()));
    lines.extend(told);
    if !notes.is_empty() {
        lines.push("From your notes.".into());
    }
    if !differs.is_empty() {
        lines.push(format!("Your notes differ: {differs}"));
    }
    lines.extend(match (notes.is_empty(), added.is_empty()) {
        (true, true) => Some("Not from your notes.".into()),
        (false, true) => None,
        (_, false) => Some(format!("Not from your notes: {added}")),
    });
    part.insert("kind".into(), json!(kind));
    part.insert("title".into(), json!(title));
    for (key, value) in [("say", say), ("added", added), ("differs", differs)] {
        if !value.is_empty() {
            part.insert(key.into(), json!(value));
        }
    }
    part.insert("notes".into(), json!(notes));
    // An app that doesn't know the block shows this as Markdown: these make
    // no link, picture or tag of it there.
    let told = lines.join("\n").replace('[', "(").replace(']', ")");
    let told = told.replace('<', "‹").replace('>', "›");
    part.insert("text".into(), json!(told));
    Ok(Ok(Value::Object(part)))
}

/// Adds `part` to the run's drawing, in the place of one of the same kind and
/// title. Answers what the model is told, and whether that is an error.
pub(super) fn keep(stored: &mut Vec<Value>, part: Value) -> (String, bool) {
    let at = stored.iter().position(|b| b["type"] == json!(BLOCK));
    let mut parts = at.map_or_else(Vec::new, |at| array(stored[at].get("parts")));
    let title = part["title"].as_str().unwrap_or_default().to_string();
    let kind = part["kind"].as_str().unwrap_or_default().to_string();
    let uncited = part["notes"] == json!([]);
    match parts
        .iter_mut()
        .find(|p| p["kind"] == part["kind"] && p["title"] == part["title"])
    {
        Some(earlier) => *earlier = part,
        None => parts.push(part),
    }
    let block = json!({ "type": BLOCK, "parts": parts });
    if parts.len() > PARTS_LIMIT || block.to_string().len() > BLOCK_LIMIT {
        let told =
            "Not shown: the drawings of this reply are too many or too long. Go on without it.";
        return (told.into(), true);
    }
    match at {
        Some(at) => stored[at] = block,
        None => stored.push(block),
    }
    let label = if uncited {
        " It is marked as not from the user's notes, as it names no note that a tool gave you."
    } else {
        ""
    };
    (
        format!(
            "The {kind} \"{title}\" is shown under your reply. Don't repeat it there.{label} \
             The app says where it is from under its title, so leave that out of your reply too."
        ),
        false,
    )
}

/// The `drawing` block as an answer has it, with its text version.
pub(super) fn shown(mut block: Value) -> Value {
    let text = text_of(&block);
    block["text"] = json!(text);
    block
}

/// The text version of a `drawing` block.
pub(super) fn text_of(block: &Value) -> String {
    let parts = block["parts"].as_array().into_iter().flatten();
    let texts: Vec<&str> = parts.filter_map(|part| part["text"].as_str()).collect();
    texts.join("\n\n")
}

/// `reply` without a sentence that only says "Not from your notes", which a
/// part of `block` has under its title.
pub(super) fn without_label(reply: &str, block: &Value) -> String {
    let labelled = |part: &Value| part["notes"] == json!([]) || part.get("added").is_some();
    if !(block["parts"].as_array().into_iter().flatten()).any(labelled) {
        return reply.into();
    }
    let label = |sentence: &str| {
        let said = sentence.trim().trim_end_matches('.').to_lowercase();
        let said = said.replace("isn't", "is not").replace("isn’t", "is not");
        matches!(
            said.strip_suffix("not from your notes").map(str::trim),
            Some("" | "this is" | "it is" | "that is")
        )
    };
    let kept = sentences(reply).into_iter().filter(|s| !label(s));
    kept.collect::<String>().trim_end().into()
}

/// `added` without "Not from your notes" at its start: the app puts that label
/// before it. The label takes the rest of its sentence along, except after a
/// colon.
fn after_label(added: String) -> String {
    const LABEL: &str = "not from your notes";
    let Some(rest) = (added.get(..LABEL.len()))
        .filter(|start| start.eq_ignore_ascii_case(LABEL))
        .map(|_| &added[LABEL.len()..])
    else {
        return added;
    };
    let rest = match rest.strip_prefix(':') {
        Some(after) => after,
        None => rest.split_once(". ").map_or("", |(_, after)| after),
    };
    rest.trim().into()
}

/// The ids of the notes that the drawings of `blocks` are made from.
pub(super) fn notes_of(blocks: &[Value]) -> Vec<Uuid> {
    blocks
        .iter()
        .filter(|block| block["type"] == json!(BLOCK))
        .filter_map(|block| block["parts"].as_array())
        .flatten()
        .filter_map(|part| part["notes"].as_array())
        .flatten()
        .filter_map(|note| Uuid::parse_str(note["id"].as_str()?).ok())
        .collect()
}

/// The notes that a call names, by id only: a title may be encrypted later.
async fn cited(
    conn: &mut PgConnection,
    ws: &Ws,
    input: &Value,
    may_cite: impl Fn(&Uuid) -> bool,
) -> Result<Vec<Value>, ApiError> {
    let mut ids: Vec<Uuid> = Vec::new();
    for sent in array(input.get("notes")) {
        let sent = params::to_s(&sent);
        if let Ok(id) = Uuid::parse_str(sent.trim())
            && !ids.contains(&id)
            && may_cite(&id)
        {
            ids.push(id);
        }
    }
    ids.truncate(NOTES_LIMIT);
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let found: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages \
         WHERE account_id = $1 AND id = ANY($2) AND kind = 'page'",
    )
    .bind(ws.account_id)
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    ids.retain(|id| found.contains(id));
    Ok(ids.iter().map(|id| json!({ "id": id })).collect())
}

/// A part's own fields, and the lines of its text version.
pub(super) type Content = Result<(Map<String, Value>, Vec<String>), String>;

fn fields(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(fields) => fields,
        _ => Map::new(),
    }
}

/// Text of the model on one line, without what can't be seen.
pub(super) fn text(value: Option<&Value>, limit: usize) -> String {
    let text = squished(value, usize::MAX);
    cut_at_word(
        &squished(Some(&json!(untrusted::clean(&text))), usize::MAX),
        limit,
    )
}

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// All that is wrong at once, as the model gets one more try.
fn none_wrong(wrong: &[String]) -> Result<(), String> {
    match wrong.is_empty() {
        true => Ok(()),
        false => Err(wrong[..wrong.len().min(WRONG_TOLD)].join("; ")),
    }
}

fn at_most(list: &[Value], limit: usize, name: &str) -> Result<(), String> {
    match list.len() > limit {
        true => Err(format!("{name} has {}, at most {limit}", list.len())),
        false => Ok(()),
    }
}

fn diagram(input: &Value) -> Content {
    let given = array(input.get("items"));
    if given.is_empty() {
        return Err("items is empty; give the parts of the diagram".into());
    }
    at_most(&given, ITEMS_LIMIT, "items")?;
    let mut names: Vec<String> = Vec::new();
    for (n, item) in given.iter().enumerate() {
        let name = text(
            item.get("name").or(Some(item).filter(|i| i.is_string())),
            NAME_LIMIT,
        );
        if name.is_empty() {
            return Err(format!("item {} has no name", n + 1));
        }
        if names.iter().any(|known| same(known, &name)) {
            return Err(format!(
                "two items are called \"{name}\"; give each a name of its own"
            ));
        }
        names.push(name);
    }
    let find = |value: Option<&Value>, what: &str| {
        let name = text(value, NAME_LIMIT);
        let at = names.iter().position(|known| same(known, &name));
        at.ok_or_else(|| format!("{what} \"{name}\" is not the name of an item; add it to items"))
    };
    let mut inside: Vec<Option<usize>> = Vec::new();
    for item in &given {
        let within = item.get("in").filter(|v| !text(Some(v), 1).is_empty());
        inside.push(within.map(|v| find(Some(v), "in:")).transpose()?);
    }
    for (at, name) in names.iter().enumerate() {
        let mut level = 1;
        let mut up = inside[at];
        while let Some(parent) = up {
            level += 1;
            if parent == at || level > names.len() {
                return Err(format!("\"{name}\" is inside itself"));
            }
            up = inside[parent];
        }
        if level > LEVELS_LIMIT {
            return Err(format!(
                "\"{name}\" is {level} levels deep, at most {LEVELS_LIMIT}"
            ));
        }
    }
    let sent = array(input.get("arrows"));
    at_most(&sent, ITEMS_LIMIT, "arrows")?;
    let mut arrows: Vec<Value> = Vec::new();
    let mut told: Vec<String> = Vec::new();
    let mut wrong: Vec<String> = Vec::new();
    for arrow in &sent {
        let ends = [("from", "arrow from"), ("to", "arrow to")];
        let ends = ends.map(|(key, what)| find(arrow.get(key), what));
        let (from, to) = match ends {
            [Ok(from), Ok(to)] if from != to => (from, to),
            [Ok(from), Ok(_)] => {
                wrong.push(format!("an arrow goes from \"{}\" to itself", names[from]));
                continue;
            }
            ends => {
                wrong.extend(ends.into_iter().filter_map(Result::err));
                continue;
            }
        };
        let label = text(arrow.get("label"), NAME_LIMIT);
        told.push(match label.is_empty() {
            true => format!("{} → {}", names[from], names[to]),
            false => format!("{} → {}: {label}", names[from], names[to]),
        });
        arrows.push(json!({ "from": from, "to": to, "label": label }));
    }
    none_wrong(&wrong)?;
    let mut lines: Vec<String> = Vec::new();
    let mut alone: Vec<String> = Vec::new();
    for (at, name) in names.iter().enumerate() {
        let within = names.iter().zip(&inside).filter(|(_, up)| **up == Some(at));
        let within: Vec<&str> = within.map(|(name, _)| name.as_str()).collect();
        let named = |a: &Value| a["from"] == json!(at) || a["to"] == json!(at);
        if !within.is_empty() {
            lines.push(format!("In {name}: {}", within.join(", ")));
        } else if inside[at].is_none() && !arrows.iter().any(named) {
            alone.push(format!("\"{name}\""));
        }
    }
    if !alone.is_empty() {
        return Err(format!(
            "nothing joins {} to the rest; give each an arrow or put it in an item, or leave it out",
            alone.join(", ")
        ));
    }
    lines.extend(told);
    let items: Vec<Value> = names
        .iter()
        .zip(&inside)
        .map(|(name, within)| match within {
            Some(at) => json!({ "name": name, "in": at }),
            None => json!({ "name": name }),
        })
        .collect();
    Ok((fields(json!({ "items": items, "arrows": arrows })), lines))
}

/// The entries of a timeline, each with its date, or the lines of a worked
/// answer, which the app numbers.
fn entries(input: &Value, dated: bool) -> Content {
    let given = array(input.get("entries"));
    if given.is_empty() {
        return Err("entries is empty".into());
    }
    at_most(&given, ITEMS_LIMIT, "entries")?;
    let mut entries: Vec<Value> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    let mut wrong: Vec<String> = Vec::new();
    for (n, entry) in given.iter().enumerate() {
        let n = n + 1;
        let label = text(entry.get("label"), NAME_LIMIT);
        let said = text(
            entry.get("text").or(Some(entry).filter(|e| e.is_string())),
            LINE_LIMIT,
        );
        if said.is_empty() {
            wrong.push(format!("entry {n} has no text"));
        } else if dated && label.is_empty() {
            wrong.push(format!("entry {n} has no label; give its date"));
        } else if dated {
            lines.push(format!("{label}: {said}"));
            entries.push(json!({ "label": label, "text": said }));
        } else {
            lines.push(format!("{n}. {said}"));
            entries.push(json!({ "text": said }));
        }
    }
    none_wrong(&wrong)?;
    Ok((fields(json!({ "entries": entries })), lines))
}

fn comparison(input: &Value) -> Content {
    let texts = |list: &[Value], limit: usize| -> Vec<String> {
        list.iter().map(|one| text(Some(one), limit)).collect()
    };
    let columns = array(input.get("columns"));
    at_most(&columns, COLUMNS_LIMIT, "columns")?;
    let columns = texts(&columns, NAME_LIMIT);
    if columns.is_empty() || columns.iter().any(String::is_empty) {
        return Err("columns needs a name for each thing compared".into());
    }
    let given = array(input.get("rows"));
    if given.is_empty() {
        return Err("rows is empty".into());
    }
    at_most(&given, ROWS_LIMIT, "rows")?;
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    let mut wrong: Vec<String> = Vec::new();
    for (n, row) in given.iter().enumerate() {
        let n = n + 1;
        let mut row = texts(&array(Some(row)), LINE_LIMIT);
        if row.len() != columns.len() + 1 {
            wrong.push(format!(
                "row {n} has {} texts, not its name and {} cells",
                row.len(),
                columns.len()
            ));
            continue;
        }
        row[0] = cut_at_word(&row[0], NAME_LIMIT);
        if row[0].is_empty() {
            wrong.push(format!("row {n} has no name"));
            continue;
        }
        let cells = columns.iter().zip(&row[1..]);
        let cells = cells.filter(|(_, cell)| !cell.is_empty());
        let cells: Vec<String> = cells
            .map(|(name, cell)| format!("{name}: {cell}"))
            .collect();
        lines.push(format!("{}. {}", row[0], cells.join("; ")));
        rows.push(row);
    }
    none_wrong(&wrong)?;
    Ok((fields(json!({ "columns": columns, "rows": rows })), lines))
}

/// `label (unit)`.
fn with_unit(label: &str, unit: &str) -> String {
    match unit.is_empty() {
        true => label.into(),
        false => format!("{label} ({unit})"),
    }
}

fn number(value: &Value) -> Option<f64> {
    params::number(value).filter(|n| n.abs() < NUMBER_LIMIT)
}

/// An axis or a slider: its label, unit and ends.
struct Range {
    label: String,
    unit: String,
    ends: Option<(f64, f64)>,
}

fn range(value: Option<&Value>, name: &str) -> Result<Range, String> {
    let of = |key: &str| value.and_then(|value| value.get(key));
    let end = |key: &str| of(key).and_then(number);
    let ends = end("min").zip(end("max"));
    if ends.is_some_and(|(min, max)| min >= max) {
        return Err(format!("{name}: min must be less than max"));
    }
    let label = text(of("label"), NAME_LIMIT);
    if label.is_empty() {
        return Err(format!("{name} has no label"));
    }
    Ok(Range {
        label,
        unit: text(of("unit"), UNIT_LIMIT),
        ends,
    })
}

/// The sliders, the variables that they and x are, and their lines of the text
/// version.
type Sliders = (Vec<Value>, Vec<(String, f64)>, Vec<String>);

/// `axis`: the ends of the x axis of a graph, which a slider x moves along.
fn sliders(input: &Value, axis: Option<(f64, f64)>) -> Result<Sliders, String> {
    let sent = array(input.get("sliders"));
    at_most(&sent, SLIDERS_LIMIT, "sliders")?;
    let mut sliders: Vec<Value> = Vec::new();
    let mut vars: Vec<(String, f64)> = vec![("x".into(), 0.0)];
    let mut told: Vec<String> = Vec::new();
    for slider in &sent {
        let name = text(slider.get("name"), NAME_LIMIT);
        if !formula::is_variable(&name) {
            return Err(format!(
                "slider name \"{name}\" must be a short word of letters, not a function"
            ));
        }
        let moves_x = name == "x";
        if vars
            .iter()
            .skip(usize::from(moves_x))
            .any(|(known, _)| *known == name)
            || sliders.iter().any(|s| s["name"] == json!(name))
        {
            return Err(format!("two sliders are called {name}"));
        }
        let of = range(Some(slider), &format!("slider {name}"))?;
        let (mut min, mut max) = of
            .ends
            .ok_or_else(|| format!("slider {name} needs min and max"))?;
        // Past the axis there is no curve to read.
        if let (true, Some((from, to))) = (moves_x, axis) {
            (min, max) = (min.max(from), max.min(to));
            if min >= max {
                return Err("slider x lies outside the x axis".into());
            }
        }
        let number = |key: &str| slider.get(key).and_then(number);
        let value = number("value")
            .unwrap_or(f64::midpoint(min, max))
            .clamp(min, max);
        let step = number("step")
            .filter(|step| *step > 0.0 && (max - min) / step <= STEPS_LIMIT)
            .unwrap_or_else(|| tidy_step((max - min) / 50.0));
        told.push(format!(
            "Slider {}: {name} from {min} to {max}, at {value}",
            with_unit(&of.label, &of.unit)
        ));
        if !moves_x {
            vars.push((name.clone(), value));
        }
        sliders.push(json!({
            "name": name, "label": of.label, "unit": of.unit,
            "min": min, "max": max, "step": step, "value": value,
        }));
    }
    Ok((sliders, vars, told))
}

/// The code is checked for its length and the names of its functions, never
/// read or run here.
fn simulation(input: &Value) -> Content {
    if text(input.get("say"), LINE_LIMIT).is_empty() {
        return Err("say is missing; say in one sentence what it shows".into());
    }
    let ends = |key: &str| {
        let of = |end: &str| input.get(key)?.get(end).and_then(number);
        of("min")
            .zip(of("max"))
            .filter(|(min, max)| min < max)
            .ok_or_else(|| format!("{key} needs a min and a max that is greater"))
    };
    let (x, y) = (ends("x")?, ends("y")?);
    let shape = (y.1 - y.0) / (x.1 - x.0);
    if !(SHAPE_LIMITS.0..=SHAPE_LIMITS.1).contains(&shape) {
        return Err(format!(
            "x and y have one scale, so y must span {} to {} times what x does",
            SHAPE_LIMITS.0, SHAPE_LIMITS.1
        ));
    }
    let (sliders, _, mut lines) = sliders(input, None)?;

    let sent = array(input.get("switches"));
    at_most(&sent, SWITCHES_LIMIT, "switches")?;
    let mut switches: Vec<Value> = Vec::new();
    for switch in &sent {
        let name = text(switch.get("name"), NAME_LIMIT);
        let label = text(switch.get("label"), NAME_LIMIT);
        if !formula::is_variable(&name) {
            return Err(format!(
                "switch name \"{name}\" must be a short word of letters, not a function"
            ));
        }
        if sliders
            .iter()
            .chain(&switches)
            .any(|s| s["name"] == json!(name))
        {
            return Err(format!("two controls are called {name}"));
        }
        if label.is_empty() {
            return Err(format!("switch {name} has no label"));
        }
        let on = switch.get("on").and_then(params::boolean) == Some(true);
        lines.push(format!(
            "Switch {label}: {name}, {}",
            if on { "on" } else { "off" }
        ));
        switches.push(json!({ "name": name, "label": label, "on": on }));
    }

    let sent = array(input.get("readings"));
    at_most(&sent, READINGS_LIMIT, "readings")?;
    let mut readings: Vec<Value> = Vec::new();
    for (n, reading) in sent.iter().enumerate() {
        let label = text(reading.get("label"), NAME_LIMIT);
        let unit = text(reading.get("unit"), UNIT_LIMIT);
        if label.is_empty() {
            return Err(format!("reading {} has no label", n + 1));
        }
        lines.push(format!("Reads {}", with_unit(&label, &unit)));
        readings.push(json!({ "label": label, "unit": unit }));
    }

    let code = input
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or_default();
    // What can't be seen is left out, and the ends of lines, as a note that
    // keeps it has none.
    let code: String = code.chars().filter(|c| !untrusted::invisible(*c)).collect();
    let code: Vec<&str> = code.lines().map(str::trim_end).collect();
    let code = code.join("\n");
    let long = code.chars().count();
    if long > CODE_LIMIT {
        return Err(format!("code has {long} characters, at most {CODE_LIMIT}"));
    }
    let missing = ["start", "step", "draw"].map(|name| (name, code.contains(name)));
    if let Some((name, _)) = missing.iter().find(|(_, there)| !there) {
        return Err(format!("code doesn't define {name}"));
    }
    Ok((
        fields(json!({
            "x": { "min": x.0, "max": x.1 },
            "y": { "min": y.0, "max": y.1 },
            "sliders": sliders, "switches": switches, "readings": readings, "code": code,
        })),
        lines,
    ))
}

pub(super) fn graph(input: &Value) -> Content {
    let given = array(input.get("curves"));
    if given.is_empty() {
        return Err("curves is empty; give each a name and a formula or points".into());
    }
    at_most(&given, CURVES_LIMIT, "curves")?;
    let (x, y) = (range(input.get("x"), "x")?, range(input.get("y"), "y")?);

    let (sliders, mut vars, told) = sliders(input, x.ends)?;

    let mut curves: Vec<Value> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    let mut wrong: Vec<String> = Vec::new();
    let (mut from, mut to) = (f64::INFINITY, f64::NEG_INFINITY);
    for (n, curve) in given.iter().enumerate() {
        let mut name = text(curve.get("name"), NAME_LIMIT);
        if name.is_empty() && given.len() == 1 {
            name.clone_from(&y.label);
        }
        if name.is_empty() {
            return Err(format!("curve {} has no name", n + 1));
        }
        if curves
            .iter()
            .any(|c| same(c["name"].as_str().unwrap_or_default(), &name))
        {
            return Err(format!("two curves are called \"{name}\""));
        }
        let points = array(curve.get("points"));
        let written = formula::plain(&params::to_s(&curve["formula"]));
        if points.is_empty() {
            let written = written.strip_prefix("y =").unwrap_or(&written).trim();
            if written.is_empty() {
                return Err(format!("curve \"{name}\" needs a formula or points"));
            }
            if x.ends.is_none() {
                wrong.push("x needs min and max for a formula".into());
            }
            let (min, max) = x.ends.unwrap_or((0.0, 1.0));
            let mut any = false;
            for step in 0..=50 {
                vars[0].1 = min + (max - min) * f64::from(step) / 50.0;
                let named: Vec<(&str, f64)> = vars.iter().map(|(n, v)| (n.as_str(), *v)).collect();
                match formula::value(written, &named) {
                    Ok(value) => any |= value.is_finite(),
                    Err(why) => {
                        wrong.push(format!("the formula of \"{name}\" {why}"));
                        any = true;
                        break;
                    }
                }
            }
            if !any {
                wrong.push(format!(
                    "the formula of \"{name}\" has no value between x {min} and {max}"
                ));
            }
            // In Markdown two stars make text italic.
            lines.push(format!("{name}: {}", written.replace('*', "·")));
            curves.push(json!({ "name": name, "formula": written }));
        } else {
            let points = points_of(&points, &name)?;
            let ends = [&points[0], &points[points.len() - 1]];
            from = from.min(ends[0].0);
            to = to.max(ends[1].0);
            let every = points.len().div_ceil(POINTS_TOLD);
            let some = points.iter().step_by(every);
            let some: Vec<String> = some.map(|(x, y)| format!("{x}, {y}")).collect();
            lines.push(format!("{name}: {}", some.join("; ")));
            let points: Vec<Value> = points.iter().map(|(x, y)| json!([x, y])).collect();
            curves.push(json!({ "name": name, "points": points }));
        }
    }
    none_wrong(&wrong)?;
    for slider in &sliders {
        let name = slider["name"].as_str().unwrap_or_default();
        let named = |c: &Value| {
            let formula = c["formula"].as_str().unwrap_or_default();
            let mut words = formula.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'));
            words.any(|word| word == name)
        };
        if name != "x" && !curves.iter().any(named) {
            return Err(format!("no formula has the slider {name} in it"));
        }
    }
    // An axis that is too short would cut points off.
    let (min, max) = x
        .ends
        .map_or((from, to), |(min, max)| (min.min(from), max.max(to)));
    if min >= max {
        return Err("the points need at least two different values of x".into());
    }
    lines.splice(
        0..0,
        [
            format!("Across: {}, {min} to {max}", with_unit(&x.label, &x.unit)),
            format!("Up: {}", with_unit(&y.label, &y.unit)),
        ],
    );
    lines.extend(told);
    let mut up = json!({ "label": y.label, "unit": y.unit });
    if let Some((min, max)) = y.ends {
        up["min"] = json!(min);
        up["max"] = json!(max);
    }
    let part = json!({
        "x": { "label": x.label, "unit": x.unit, "min": min, "max": max },
        "y": up,
        "curves": curves,
        "sliders": sliders,
    });
    Ok((fields(part), lines))
}

/// A curve's points in the order of x.
fn points_of(given: &[Value], name: &str) -> Result<Vec<(f64, f64)>, String> {
    at_most(given, POINTS_LIMIT, &format!("curve \"{name}\""))?;
    let mut points: Vec<(f64, f64)> = Vec::new();
    for point in given {
        let number = |at: usize| point.get(at).and_then(number);
        points.push(number(0).zip(number(1)).ok_or_else(|| {
            format!("curve \"{name}\": each point is two numbers, such as [0, 20]")
        })?);
    }
    if points.len() < 2 {
        return Err(format!("curve \"{name}\" needs at least two points"));
    }
    points.sort_by(|a, b| a.0.total_cmp(&b.0));
    Ok(points)
}

/// The nearest of 1, 2 and 5 times a power of ten that isn't above `step`.
fn tidy_step(step: f64) -> f64 {
    let ten = 10_f64.powf(step.log10().floor());
    let many = [5.0, 2.0].into_iter().find(|many| ten * many <= step);
    // As written: 0.02, not 0.020000000000000004.
    let tidy = ten * many.unwrap_or(1.0);
    format!("{tidy:.0e}").parse().unwrap_or(tidy)
}

fn quiz(input: &Value) -> Content {
    let given = array(input.get("questions"));
    if given.is_empty() {
        return Err("questions is empty".into());
    }
    at_most(&given, QUESTIONS_LIMIT, "questions")?;
    let mut questions: Vec<Value> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    let mut rights: Vec<String> = Vec::new();
    let mut wrong: Vec<String> = Vec::new();
    for (n, one) in given.iter().enumerate() {
        let n = n + 1;
        let question = text(one.get("question"), LINE_LIMIT);
        let why = text(one.get("why"), LINE_LIMIT);
        if question.is_empty() || why.is_empty() {
            wrong.push(format!("question {n} needs question, right and why"));
            continue;
        }
        let answers = array(one.get("answers"));
        at_most(&answers, ANSWERS_LIMIT, &format!("answers of question {n}"))?;
        let answers: Vec<String> = answers.iter().map(|a| text(Some(a), LINE_LIMIT)).collect();
        lines.push(format!("{n}. {question}"));
        if answers.is_empty() {
            // One that is cut could never be typed.
            let forms: Vec<String> = params::to_s(&one["right"])
                .split('|')
                .map(|form| text(Some(&json!(form)), usize::MAX))
                .filter(|form| !form.is_empty() && form.chars().count() <= NAME_LIMIT)
                .take(FORMS_LIMIT)
                .collect();
            let Some(first) = forms.first() else {
                wrong.push(format!(
                    "question {n} needs answers to choose from, or a right one of at most {NAME_LIMIT} characters"
                ));
                continue;
            };
            rights.push(format!("{n}. {first}. {why}"));
            questions.push(json!({ "question": question, "right": forms, "why": why }));
            continue;
        }
        let repeated = |at: usize| answers[..at].iter().any(|a| same(a, &answers[at]));
        if answers.len() < 2 || (0..answers.len()).any(|at| answers[at].is_empty() || repeated(at))
        {
            wrong.push(format!("question {n} needs 2 to 4 different answers"));
            continue;
        }
        let right = text(one.get("right"), LINE_LIMIT);
        let Some(at) = answers.iter().position(|a| same(a, &right)) else {
            wrong.push(format!(
                "question {n}: right must be one of its answers, word for word"
            ));
            continue;
        };
        for (letter, answer) in ('a'..).zip(&answers) {
            lines.push(format!("{letter}) {answer}"));
        }
        rights.push(format!("{n}. {}. {why}", answers[at]));
        questions
            .push(json!({ "question": question, "answers": answers, "right": at, "why": why }));
    }
    none_wrong(&wrong)?;
    lines.push("Answers".into());
    lines.extend(rights);
    Ok((fields(json!({ "questions": questions })), lines))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_simulation_past_a_limit_is_refused_and_its_text_has_no_code() {
        let good = json!({
            "say": "A lamp",
            "x": { "min": 0, "max": 10 }, "y": { "min": 0, "max": 5 },
            "sliders": [{ "name": "volts", "label": "Battery", "min": 0, "max": 9 }],
            "switches": [{ "name": "closed", "label": "Switch" }],
            "readings": [{ "label": "Current", "unit": "A" }],
            "code": "const start=()=>({}),\u{202e} step=()=>{},\r\n draw=()=>({shapes:[]})",
        });
        let (part, lines) = simulation(&good).unwrap();
        assert_eq!(
            part["code"],
            "const start=()=>({}), step=()=>{},\n draw=()=>({shapes:[]})"
        );
        assert!(!lines.join("\n").contains("=>"), "{lines:?}");
        let control = |name: &str| json!({ "name": name, "label": "A", "min": 0, "max": 1 });
        for (key, value) in [
            ("say", json!("")),
            ("x", json!({ "min": 0 })),
            ("y", json!({ "min": 0, "max": 1 })),
            ("sliders", json!(vec![control("a"); 4])),
            ("switches", json!([control("volts")])),
            ("switches", json!([control("__proto__")])),
            (
                "switches",
                json!([control("a"), control("b"), control("c")]),
            ),
            ("readings", json!(vec![control("a"); 4])),
            ("code", json!("start step")),
            ("code", json!({ "start": "step draw" })),
            (
                "code",
                json!(format!("start step draw {}", "x".repeat(CODE_LIMIT))),
            ),
        ] {
            let mut bad = good.clone();
            bad[key] = value;
            assert!(simulation(&bad).is_err(), "{key}: {}", bad[key]);
        }
    }
}
