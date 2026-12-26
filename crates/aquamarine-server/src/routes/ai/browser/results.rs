//! A browser task's results: the cards the model saves, each figure checked
//! against the page text the task read, and the one change that adds them to
//! a canvas once the member accepts it.
use std::collections::HashSet;
use std::sync::LazyLock;

use aquamarine_core::untrusted;
use chrono::NaiveDateTime;
use regex::Regex;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::agent;
use super::super::toolbox::{argument_problem, workspace_tool};
use super::super::workspace::{CARD_GAP, text_card};
use super::protocol::{address, has_card, site};
use super::task::{Task, cut};
use crate::ApiError;
use crate::routes::sealed;

/// The change a task proposes. No model is offered it.
pub(in crate::routes::ai) const TOOL: &str = "notes_add_results";
pub(in crate::routes::ai) const DESCRIPTION: &str = "Add a browser task's results to the canvas `id`, or to a new canvas named `title`, as text cards in a group named `title`.";

pub(in crate::routes::ai) fn input_schema() -> Value {
    json!({
        "id": { "type": "string", "description": "The canvas's id" },
        "title": { "type": "string" },
        "cards": { "type": "array", "items": { "type": "string" }, "description": "Markdown, one per card" },
    })
}
pub(super) const SAVE_CARD: &str = "save_card";

const MAX_CARDS: usize = 30;
const SOURCE_SHOWN: usize = 120;
const COLUMNS: usize = 4;

/// A page the task read.
pub(super) struct Read {
    pub url: String,
    pub text: String,
    pub at: NaiveDateTime,
}

pub(super) async fn reads(conn: &mut PgConnection, run: Uuid) -> Result<Vec<Read>, sqlx::Error> {
    let rows: Vec<(String, String, NaiveDateTime)> = sqlx::query_as(
        "SELECT url, text, read_at FROM browser_task_reads WHERE run_id = $1 ORDER BY id DESC",
    )
    .bind(run)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(url, text, at)| Read {
            url,
            text: words(&text),
            at,
        })
        .collect())
}

pub(super) fn definition() -> Value {
    let text = |limit: usize, about: &str| json!({ "type": "string", "minLength": 1, "maxLength": limit, "description": about });
    let source = text(
        300,
        "The words on the page that say so, copied exactly from a read or a find",
    );
    let currency = json!({ "type": "string", "pattern": "^[A-Z]{3}$", "description": "ISO code, such as EUR" });
    let amount = json!({ "type": "number", "minimum": 0, "maximum": 1_000_000_000 });
    let page = text(2_000, "The page this is on, when it is not the card's page");
    json!({
        "name": SAVE_CARD,
        "description": "Save one result as a card on the member's canvas. Save each as soon as you have its figures; saving the same name and url again replaces the card. Every figure needs the page's own words as its source, and is refused when they are not in what you read. Put what you could not find in missing with the reason, never a guess. Do not convert currencies.",
        "input_schema": {
            "type": "object",
            "required": ["name", "url"],
            "additionalProperties": false,
            "properties": {
                "name": text(120, "What the card is about, such as the item and the shop"),
                "url": text(2_000, "The page the figures are on, as a read gave it"),
                "amounts": {
                    "type": "array",
                    "maxItems": 12,
                    "description": "The parts of the price, such as item, tax and shipping. Without a total they are added up, so list no amount that is not part of it.",
                    "items": {
                        "type": "object",
                        "required": ["label", "amount", "currency", "source"],
                        "additionalProperties": false,
                        "properties": {
                            "label": text(60, "Such as Shipping to Germany"),
                            "amount": amount,
                            "currency": currency,
                            "source": source,
                            "url": page,
                        },
                    },
                },
                "total": {
                    "type": "object",
                    "description": "Only a total that the page itself states",
                    "required": ["amount", "currency", "source"],
                    "additionalProperties": false,
                    "properties": {
                        "amount": amount,
                        "currency": currency,
                        "source": source,
                        "url": page,
                    },
                },
                "facts": {
                    "type": "array",
                    "maxItems": 12,
                    "items": {
                        "type": "object",
                        "required": ["label", "value", "source"],
                        "additionalProperties": false,
                        "properties": {
                            "label": text(60, "Such as Delivery time"),
                            "value": text(200, "The answer in a few words"),
                            "source": source,
                            "url": page,
                        },
                    },
                },
                "missing": {
                    "type": "array",
                    "maxItems": 12,
                    "items": {
                        "type": "object",
                        "required": ["label", "reason"],
                        "additionalProperties": false,
                        "properties": {
                            "label": text(60, "What is missing"),
                            "reason": text(200, "Why, such as: shown only after signing in"),
                        },
                    },
                },
            },
        },
    })
}

#[derive(Deserialize)]
struct Sent {
    name: String,
    url: String,
    #[serde(default)]
    amounts: Vec<Amount>,
    total: Option<Amount>,
    #[serde(default)]
    facts: Vec<Fact>,
    #[serde(default)]
    missing: Vec<Missing>,
}

#[derive(Deserialize)]
struct Amount {
    #[serde(default)]
    label: String,
    amount: f64,
    currency: String,
    source: String,
    url: Option<String>,
}

#[derive(Deserialize)]
struct Fact {
    label: String,
    value: String,
    source: String,
    url: Option<String>,
}

#[derive(Deserialize)]
struct Missing {
    label: String,
    reason: String,
}

/// Page text as sources are compared: without the numbers of controls, in
/// lower case and with single spaces.
fn words(text: &str) -> String {
    static CONTROL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\[\d+\]<[^>\n]{0,40}>").expect("a valid pattern"));
    CONTROL
        .replace_all(&untrusted::clean(text), " ")
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Every amount `text` can be read to state, in hundredths: `1,299.00`,
/// `1.299,00`, `1 299` and `49.9` alike.
fn amounts_in(text: &str) -> HashSet<i64> {
    static NUMBERS: LazyLock<[Regex; 2]> = LazyLock::new(|| {
        [
            r"[0-9]{1,3}(?:[.,'’ ][0-9]{3})+(?:[.,][0-9]{1,2})?",
            r"[0-9]+(?:[.,][0-9]{1,2})?",
        ]
        .map(|pattern| Regex::new(pattern).expect("a valid pattern"))
    });
    let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
    let mut found = HashSet::new();
    for pattern in NUMBERS.iter() {
        for number in pattern.find_iter(text) {
            // Part of a longer number, such as the 1,29 of 1,299, or a date.
            let mut before = text[..number.start()].chars().rev();
            let mut after = text[number.end()..].chars();
            let (last, next) = (before.next(), after.next());
            if digit(last)
                || digit(next)
                || (matches!(last, Some('.' | ',' | '\'' | '’')) && digit(before.next()))
                || (matches!(next, Some('.' | ',' | '\'' | '’')) && digit(after.next()))
            {
                continue;
            }
            let number = number.as_str();
            let (whole, part) = match number.rfind(['.', ',']) {
                Some(at) if number.len() - at <= 3 => (&number[..at], &number[at + 1..]),
                _ => (number, ""),
            };
            let digits: String = whole.chars().filter(char::is_ascii_digit).collect();
            if let Ok(cents) = format!("{digits}{part:0<2}").parse() {
                found.insert(cents);
            }
        }
    }
    found
}

fn cents(amount: f64) -> i64 {
    (amount * 100.0).round() as i64
}

fn says_free(text: &str) -> bool {
    static FREE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"\b(free|included?|includes|no (extra )?(cost|charge|fee)|kostenlos|kostenfrei|gratis|inklusive|inkl|inbegriffen|enthalten|gratuite?|offerte?|inclus|incluse|gratuit[oa]|incluid[oa]|inclus[oa]|darmow[ya]|zdarma)\b|無料|免费|包邮",
        )
        .expect("a valid pattern")
    });
    FREE.is_match(text)
}

/// How pages write a currency besides its code, in lower case.
fn signs(currency: &str) -> &'static [&'static str] {
    match currency {
        "EUR" => &["€", "euro", "euros"],
        "GBP" => &["£"],
        "USD" | "AUD" | "CAD" | "NZD" | "SGD" | "HKD" | "MXN" | "TWD" => &["$"],
        "JPY" => &["¥", "￥", "円"],
        "CNY" => &["¥", "￥", "元", "rmb"],
        "KRW" => &["₩", "원"],
        "INR" => &["₹", "rs"],
        "PLN" => &["zł"],
        "CZK" => &["kč"],
        "HUF" => &["ft"],
        "RON" => &["lei"],
        "SEK" | "NOK" | "DKK" => &["kr"],
        "CHF" => &["fr.", "sfr"],
        "TRY" => &["₺", "tl"],
        "UAH" => &["₴"],
        "ILS" => &["₪"],
        "BRL" => &["r$"],
        "VND" => &["₫", "đ"],
        "THB" => &["฿"],
        "PHP" => &["₱"],
        "ZAR" => &["r"],
        _ => &[],
    }
}

/// Whether `text` holds `sign` as a word of its own: not the `ft` of `gift`.
fn names(text: &str, sign: &str) -> bool {
    let latin = |c: char| c.is_ascii_alphabetic();
    let letter = |c: Option<char>| c.is_some_and(char::is_alphabetic);
    text.match_indices(sign).any(|(at, _)| {
        let inside = (sign.starts_with(latin) && letter(text[..at].chars().next_back()))
            || (sign.ends_with(latin) && letter(text[at + sign.len()..].chars().next()));
        !inside
    })
}

/// What the task read on the page `url`, at least once.
fn reads_of<'a>(reads: &'a [Read], url: &str) -> Result<Vec<&'a Read>, String> {
    let page = |url: &str| {
        address(url).map(|mut url| {
            url.set_fragment(None);
            url
        })
    };
    let wanted = page(url).ok_or_else(|| format!("{url} is not a web address"))?;
    let found: Vec<&Read> = reads
        .iter()
        .filter(|read| page(&read.url).as_ref() == Some(&wanted))
        .collect();
    if found.is_empty() {
        return Err(format!(
            "You have not read {url}. Give the address a read answered."
        ));
    }
    Ok(found)
}

/// The read of `url` that holds `source`.
fn read_with<'a>(reads: &'a [Read], url: &str, source: &str) -> Result<&'a Read, String> {
    let read = reads_of(reads, url)?;
    let source = words(source);
    if source.is_empty() {
        return Err("A source is empty".into());
    }
    read.into_iter()
        .find(|read| read.text.contains(&source))
        .ok_or_else(|| {
            format!(
                "These words are not in what you read on {url}: {source}. Copy them exactly, or \
                 list the figure in missing."
            )
        })
}

/// Words from outside or the model as plain text in Markdown.
pub(in crate::routes::ai) fn plain(text: &str) -> String {
    let text = untrusted::clean(text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace("://", ": //");
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(
            c,
            '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' | '#' | '|' | '~' | '$' | '@' | '&'
        ) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn link(url: &str) -> String {
    let Some(url) = address(url) else {
        return plain(url);
    };
    let to = url.as_str().replace('(', "%28").replace(')', "%29");
    format!("[{}](<{to}>)", plain(&site(&url)))
}

fn money(cents: i64, currency: &str) -> String {
    format!("{}.{:02} {currency}", cents / 100, cents % 100)
}

/// Checks a card the model saves and keeps it. Answers what the model is
/// told, or why the card was refused.
pub(super) fn save(
    cards: &mut Vec<Value>,
    reads: &[Read],
    input: &Value,
) -> Result<String, String> {
    let schema = definition()["input_schema"].take();
    let empty = Map::new();
    if let Some(wrong) = argument_problem(&schema, input.as_object().unwrap_or(&empty)) {
        return Err(wrong);
    }
    if has_card(&input.to_string()) {
        return Err("A card can't hold a payment card number".into());
    }
    let sent: Sent = serde_json::from_value(input.clone()).map_err(|error| error.to_string())?;
    if sent.amounts.is_empty() && sent.facts.is_empty() && sent.missing.is_empty() {
        return Err("Give at least one amount, fact or missing entry".into());
    }
    // The card names the page, so the task has to have read it.
    reads_of(reads, &sent.url)?;
    let mut latest: Option<NaiveDateTime> = None;
    let mut from = |source: &str, url: &Option<String>| -> Result<String, String> {
        let url = url.as_deref().unwrap_or(&sent.url);
        let read = read_with(reads, url, source)?;
        latest = latest.max(Some(read.at));
        let elsewhere = if url == sent.url {
            String::new()
        } else {
            format!(", {}", link(url))
        };
        Ok(format!(
            " (\"{}\"{elsewhere})",
            plain(&cut(source.trim(), SOURCE_SHOWN))
        ))
    };
    let checked = |amount: &Amount| -> Result<i64, String> {
        let source = words(&amount.source);
        let wanted = cents(amount.amount);
        let stated = amounts_in(&source).contains(&wanted) || (wanted == 0 && says_free(&source));
        if !stated {
            return Err(format!(
                "{} is not in its source: {source}",
                money(wanted, &amount.currency)
            ));
        }
        let url = amount.url.as_deref().unwrap_or(&sent.url);
        let page = read_with(reads, url, &amount.source)?;
        let code = amount.currency.to_lowercase();
        let named = |text: &str| {
            names(text, &code) || signs(&amount.currency).iter().any(|s| names(text, s))
        };
        if wanted != 0 && !named(&source) && !named(&page.text) {
            return Err(format!("The page does not state {}", amount.currency));
        }
        Ok(wanted)
    };

    let mut lines = vec![format!("**{}**", plain(&sent.name))];
    let mut sum = 0;
    let mut parts = Vec::new();
    for amount in &sent.amounts {
        let found = checked(amount)?;
        sum += found;
        parts.push(format!(
            "- {}: {}{}",
            plain(&amount.label),
            money(found, &amount.currency),
            from(&amount.source, &amount.url)?
        ));
    }
    match (&sent.total, sent.amounts.first()) {
        (Some(total), _) => lines.push(format!(
            "Total: **{}**{}",
            money(checked(total)?, &total.currency),
            from(&total.source, &total.url)?
        )),
        (None, Some(first))
            if sent.amounts.len() > 1
                && sent.missing.is_empty()
                && sent.amounts.iter().all(|a| a.currency == first.currency) =>
        {
            lines.push(format!(
                "Total, added up: **{}**",
                money(sum, &first.currency)
            ));
        }
        _ => {}
    }
    lines.push(String::new());
    lines.append(&mut parts);
    for fact in &sent.facts {
        let source = words(&fact.source);
        let stated: HashSet<&str> = numbers(&source).collect();
        let value = words(&fact.value);
        if let Some(number) = numbers(&value).find(|number| !stated.contains(number)) {
            return Err(format!(
                "{number} in \"{value}\" is not in its source: {source}"
            ));
        }
        lines.push(format!(
            "- {}: {}{}",
            plain(&fact.label),
            plain(&fact.value),
            from(&fact.source, &fact.url)?
        ));
    }
    for missing in &sent.missing {
        lines.push(format!(
            "- {}: not found. {}",
            plain(&missing.label),
            plain(&missing.reason)
        ));
    }
    lines.push(String::new());
    lines.push(match latest {
        Some(at) => format!(
            "{}, read {} UTC",
            link(&sent.url),
            at.format("%Y-%m-%d %H:%M")
        ),
        None => link(&sent.url),
    });

    let card = json!({ "name": sent.name, "url": sent.url, "text": lines.join("\n") });
    let same = cards
        .iter()
        .position(|c| c["name"] == card["name"] && c["url"] == card["url"]);
    match same {
        Some(at) => cards[at] = card,
        None if cards.len() >= MAX_CARDS => {
            return Err(format!("A task keeps at most {MAX_CARDS} cards"));
        }
        None => cards.push(card),
    }
    Ok(format!("Saved. Cards so far: {}.", cards.len()))
}

fn numbers(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_ascii_digit())
        .filter(|digits| !digits.is_empty())
}

/// Proposes the task's cards as one change. Answers whether they were kept:
/// not in a workspace whose notes have been encrypted since the task began.
pub(super) async fn propose(
    conn: &mut PgConnection,
    task: &Task,
    now: NaiveDateTime,
) -> Result<bool, ApiError> {
    let cards: Vec<&Value> = task
        .state
        .findings
        .iter()
        .map(|card| &card["text"])
        .collect();
    if cards.is_empty() {
        return Ok(true);
    }
    if sealed::current_version(conn, task.account, "pages")
        .await?
        .is_some()
    {
        return Ok(false);
    }
    // A canvas deleted since the task began is not brought back.
    let canvas: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT id, title FROM pages WHERE account_id = $1 AND id = $2 AND kind = 'canvas' \
         AND archived_at IS NULL",
    )
    .bind(task.account)
    .bind(task.state.canvas_id)
    .fetch_optional(&mut *conn)
    .await?;
    let count = match cards.len() {
        1 => "1 result".to_string(),
        n => format!("{n} results"),
    };
    let mut args = json!({ "title": task.state.title, "cards": cards });
    let summary = match canvas {
        Some((id, title)) => {
            args["id"] = json!(id.to_string());
            format!("Add {count} to “{title}”")
        }
        None => format!("Add {count} to a new canvas “{}”", task.state.title),
    };
    let Some(tool) = workspace_tool(conn, task.account, TOOL, false, true).await? else {
        return Err(super::super::internal("the results tool is missing"));
    };
    let mut args = args.as_object().cloned().unwrap_or_default();
    if agent::link_step_images(conn, task.run, task.account, &tool, &mut args)
        .await?
        .is_some()
    {
        return Ok(false);
    }
    agent::propose(
        conn,
        (task.run, task.user, task.account),
        &tool,
        Value::Object(args),
        &summary,
        now,
        None,
    )
    .await?;
    Ok(true)
}

/// A canvas with `cards` added below what it holds, in a group named `title`.
pub(in crate::routes::ai) fn place(body: &str, title: &str, cards: &[String]) -> Option<String> {
    let mut canvas: Value = if body.trim().is_empty() {
        json!({ "nodes": [], "edges": [] })
    } else {
        serde_json::from_str(body).ok()?
    };
    let nodes = canvas
        .as_object_mut()?
        .entry("nodes")
        .or_insert_with(|| json!([]))
        .as_array_mut()?;
    let at = |n: &Value, key: &str| n[key].as_f64().unwrap_or(0.0) as i64;
    let left = nodes.iter().map(|n| at(n, "x")).min().unwrap_or(0);
    let top = nodes
        .iter()
        .map(|n| at(n, "y") + at(n, "height") + 4 * CARD_GAP)
        .max()
        .unwrap_or(0);
    let columns = (1..COLUMNS)
        .find(|n| n * n >= cards.len())
        .unwrap_or(COLUMNS);
    let id = || json!(&Uuid::new_v4().simple().to_string()[..16]);
    let mut placed = Vec::new();
    let (mut y, mut width) = (top + CARD_GAP, 0);
    for row in cards.chunks(columns) {
        let mut x = left + CARD_GAP;
        let mut tallest = 0;
        for text in row {
            let mut card = Value::Object(text_card(text));
            card["id"] = id();
            card["x"] = json!(x);
            card["y"] = json!(y);
            x += at(&card, "width") + CARD_GAP;
            tallest = tallest.max(at(&card, "height"));
            placed.push(card);
        }
        width = width.max(x - left);
        y += tallest + CARD_GAP;
    }
    nodes.push(json!({
        "id": id(), "type": "group", "label": title,
        "x": left, "y": top, "width": width, "height": y - top,
    }));
    nodes.append(&mut placed);
    Some(canvas.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amounts_are_read_as_shops_write_them() {
        for (text, expected) in [
            ("Price €49.90", &[4990][..]),
            ("49,9 EUR", &[4990]),
            ("1,299.00", &[129_900]),
            ("1.299,00 €", &[129_900]),
            ("CHF 1'299.50", &[129_950]),
            ("$1,299", &[129_900]),
            ("¥4980", &[498_000]),
            ("was 60.00, now 49.90", &[6000, 4990]),
            ("no price", &[]),
        ] {
            let expected: HashSet<i64> = expected.iter().copied().collect();
            assert_eq!(amounts_in(text), expected, "{text}");
        }
    }

    const LAMP: &str = "https://shop.example/lamp";

    fn lamp() -> Vec<Read> {
        vec![Read {
            url: LAMP.into(),
            text: words("Lamp\n[3]<button> Price €49.90\nFree shipping\nReady in 3 days"),
            at: NaiveDateTime::default(),
        }]
    }

    #[test]
    fn a_card_holds_only_what_a_read_page_says() {
        let amount = |amount: f64, currency: &str, source: &str| {
            json!({ "name": "Lamp", "url": LAMP,
            "amounts": [{ "label": "Item", "amount": amount, "currency": currency, "source": source }] })
        };
        let mut unread = amount(49.9, "EUR", "Price €49.90");
        unread["url"] = json!("https://shop.example/chair");
        let fact = |value: &str| {
            json!({ "name": "Lamp", "url": LAMP,
            "facts": [{ "label": "Delivery", "value": value, "source": "Ready in 3 days" }] })
        };
        for (what, card, kept) in [
            (
                "the stated price",
                amount(49.9, "EUR", "Price €49.90"),
                true,
            ),
            (
                "free as nothing to pay",
                amount(0.0, "EUR", "Free shipping"),
                true,
            ),
            (
                "a figure the source lacks",
                amount(39.9, "EUR", "Price €49.90"),
                false,
            ),
            (
                "a source the page lacks",
                amount(39.9, "EUR", "Price €39.90"),
                false,
            ),
            (
                "another currency",
                amount(49.9, "USD", "Price €49.90"),
                false,
            ),
            ("a page that was not read", unread, false),
            ("a stated fact", fact("3 days"), true),
            ("a number the fact's source lacks", fact("5 days"), false),
        ] {
            let mut cards = Vec::new();
            let saved = save(&mut cards, &lamp(), &card);
            assert_eq!(saved.is_ok(), kept, "{what}: {saved:?}");
            assert_eq!(cards.len(), usize::from(kept), "{what}");
        }
    }

    #[test]
    fn parts_are_added_up_only_when_none_is_missing() {
        let mut card = json!({ "name": "Lamp", "url": LAMP, "amounts": [
            { "label": "Item", "amount": 49.9, "currency": "EUR", "source": "Price €49.90" },
            { "label": "Shipping", "amount": 0, "currency": "EUR", "source": "Free shipping" },
        ] });
        let mut cards = Vec::new();
        save(&mut cards, &lamp(), &card).unwrap();
        let text = |cards: &[Value]| cards[0]["text"].as_str().unwrap().to_string();
        assert!(text(&cards).contains("added up: **49.90 EUR**"));

        card["missing"] = json!([{ "label": "Tax", "reason": "Shown at the checkout" }]);
        save(&mut cards, &lamp(), &card).unwrap();
        assert_eq!(cards.len(), 1);
        assert!(!text(&cards).contains("added up"));
        assert!(text(&cards).contains("Tax: not found. Shown at the checkout"));
    }

    #[test]
    fn results_go_below_what_the_canvas_holds() {
        let body = json!({ "nodes": [{ "id": "a", "type": "text", "text": "Mine", "x": 40, "y": 10,
            "width": 200, "height": 300 }], "edges": [] })
        .to_string();
        let cards = ["One".to_string(), "Two".to_string()];
        let placed: Value = serde_json::from_str(&place(&body, "Lamps", &cards).unwrap()).unwrap();
        let nodes = placed["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 4);
        assert_eq!(nodes[0]["text"], "Mine");
        let group = &nodes[1];
        assert_eq!(group["label"], "Lamps");
        assert!(group["y"].as_i64().unwrap() >= 310);
        for card in &nodes[2..] {
            for (at, size) in [("x", "width"), ("y", "height")] {
                let (start, end) = (
                    &group[at],
                    group[at].as_i64().unwrap() + group[size].as_i64().unwrap(),
                );
                assert!(card[at].as_i64() > start.as_i64());
                assert!(card[at].as_i64().unwrap() + card[size].as_i64().unwrap() < end);
            }
        }
        assert_ne!(nodes[2]["x"], nodes[3]["x"]);
        assert_eq!(place("not JSON", "Lamps", &cards), None);
    }
}
