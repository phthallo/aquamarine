//! `POST /web/recipe`: the recipe a web page publishes as schema.org
//! `Recipe` JSON-LD, read by the server because a browser may not fetch
//! another site's page. The page is fetched like the AI's `web_fetch`
//! (https only, no private or local address, at most 1 MB) and nothing of
//! it is stored. Recipes' "Import from a web page" calls it through
//! `aquamarine.web.recipe`.
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::auth::{Controller, Ctx, Rule};
use crate::params::Params;
use crate::routes::ai::web_fetch::{self, Kind, html_text};
use crate::{ApiError, AppState};

pub struct WebRecipesController;

impl Controller for WebRecipesController {
    const PATH: &'static str = "web/recipes";
    // Any token may ask: the answer is a public page's recipe, nothing of
    // the workspace.
    const READ: Rule = Rule::All(&[]);
    const WRITE: Rule = Rule::All(&[]);
}

pub fn router() -> Router<AppState> {
    Router::new().route("/web/recipe", post(create))
}

/// Pages a workspace may read in `WINDOW`.
const PER_WINDOW: u32 = 30;
const WINDOW: Duration = Duration::from_secs(600);
const MAX_STEPS: usize = 100;
const MAX_INGREDIENTS: usize = 200;

#[derive(Deserialize, Default)]
#[serde(default)]
struct RecipeParams {
    url: String,
}

async fn create(
    ctx: Ctx<WebRecipesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let p: RecipeParams = params.parse()?;
    let url = p.url.trim().to_string();
    if url.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Paste the address of a recipe page.",
        ));
    }
    if state
        .rate_limits
        .exceeded_for("web_recipe", None, Some(ctx.account.id), PER_WINDOW, WINDOW)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many pages read. Try again in a few minutes.",
        ));
    }
    let page = tokio::task::spawn_blocking(move || web_fetch::fetch(&url))
        .await
        .map_err(|_| ApiError::internal())?
        .map_err(|problem| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, problem))?;
    let recipe = (page.kind == Kind::Html)
        .then(|| recipe_in(&page.body))
        .flatten()
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "This page has no recipe the app can read.",
            )
        })?;
    Ok(Json(normalized(&recipe, &page.url)))
}

/// The first schema.org `Recipe` in the page's JSON-LD scripts.
fn recipe_in(html: &str) -> Option<Value> {
    let lower = html.to_ascii_lowercase();
    let mut at = 0;
    while let Some(open) = lower[at..].find("<script").map(|found| at + found) {
        let tag_end = open + lower[open..].find('>')? + 1;
        let close = tag_end + lower[tag_end..].find("</script")?;
        at = close;
        if !lower[open..tag_end].contains("ld+json") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(html[tag_end..close].trim()) else {
            continue;
        };
        if let Some(recipe) = find_recipe(&value, 0) {
            return Some(recipe.clone());
        }
    }
    None
}

fn find_recipe(value: &Value, depth: usize) -> Option<&Value> {
    if depth > 6 {
        return None;
    }
    match value {
        Value::Array(items) => items.iter().find_map(|item| find_recipe(item, depth + 1)),
        Value::Object(map) => {
            let is_recipe = match map.get("@type") {
                Some(Value::String(kind)) => kind == "Recipe",
                Some(Value::Array(kinds)) => kinds.iter().any(|k| k.as_str() == Some("Recipe")),
                _ => false,
            };
            if is_recipe {
                return Some(value);
            }
            map.get("@graph")
                .or_else(|| map.get("mainEntity"))
                .and_then(|inner| find_recipe(inner, depth + 1))
        }
        _ => None,
    }
}

/// Plain text of a JSON-LD string, which may hold HTML and entities.
fn text(value: &Value) -> Option<String> {
    let text = html_text(value.as_str()?);
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

fn cut(text: String, limit: usize) -> String {
    match text.char_indices().nth(limit) {
        Some((at, _)) => text[..at].trim_end().to_string(),
        None => text,
    }
}

/// The recipe in the shape Recipes imports: steps and ingredients as text,
/// which the extension splits into amounts and assigns to steps.
fn normalized(recipe: &Value, url: &str) -> Value {
    let field = |name: &str| recipe.get(name).unwrap_or(&Value::Null);
    let (servings, servings_unit) = yield_of(field("recipeYield"));
    let ingredients: Vec<String> = match field("recipeIngredient") {
        Value::Null => list(field("ingredients")),
        found => list(found),
    }
    .into_iter()
    .map(|line| cut(line, 300))
    .take(MAX_INGREDIENTS)
    .collect();
    let mut steps = Vec::new();
    instructions(field("recipeInstructions"), &mut steps, 0);
    steps.truncate(MAX_STEPS);
    json!({
        "name": text(field("name")).map(|name| cut(name, 200)),
        "description": text(field("description")).map(|d| cut(d, 2000)),
        "servings": servings,
        "servings_unit": servings_unit,
        "prep_minutes": minutes(field("prepTime")),
        "cook_minutes": minutes(field("cookTime")),
        "ingredients": ingredients,
        "steps": steps.into_iter().map(|s| cut(s, 2000)).collect::<Vec<_>>(),
        "source_url": url,
    })
}

fn list(value: &Value) -> Vec<String> {
    match value {
        Value::Array(items) => items.iter().filter_map(text).collect(),
        Value::String(_) => text(value).into_iter().collect(),
        _ => Vec::new(),
    }
}

/// `recipeInstructions`: one text, a list of texts, `HowToStep`s, or
/// `HowToSection`s of steps.
fn instructions(value: &Value, out: &mut Vec<String>, depth: usize) {
    if depth > 4 {
        return;
    }
    match value {
        Value::String(raw) => out.extend(
            raw.split(['\n', '\r'])
                .filter_map(|line| text(&Value::String(line.to_string())))
                .map(|line| strip_number(&line).to_string()),
        ),
        Value::Array(items) => {
            for item in items {
                instructions(item, out, depth + 1);
            }
        }
        Value::Object(map) => {
            if let Some(items) = map.get("itemListElement") {
                instructions(items, out, depth + 1);
            } else if let Some(step) = map.get("text").or_else(|| map.get("name")).and_then(text) {
                out.push(step);
            }
        }
        _ => {}
    }
}

/// "1. Whisk" or "Step 2: Bake" without its number.
fn strip_number(line: &str) -> &str {
    let rest = line
        .strip_prefix("Step ")
        .or_else(|| line.strip_prefix("step "))
        .unwrap_or(line);
    let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let after = &rest[digits..];
    // The punctuation is ASCII, so `after[1..]` falls on a character boundary.
    let numbered = digits > 0
        && after.starts_with(['.', ')', ':'])
        && after[1..].starts_with(char::is_whitespace);
    if !numbered {
        return line;
    }
    match after[1..].trim_start() {
        "" => line,
        step => step,
    }
}

/// `recipeYield`, such as 4, "4", "4 servings" or ["4", "4 servings"]:
/// the first number and the words after it.
fn yield_of(value: &Value) -> (Option<f64>, Option<String>) {
    let mut best = (None, None);
    let texts: Vec<String> = match value {
        Value::Number(n) => return (n.as_f64().filter(|n| *n > 0.0), None),
        Value::Array(items) => items
            .iter()
            .filter_map(|item| item.as_f64().map(|n| n.to_string()).or_else(|| text(item)))
            .collect(),
        _ => text(value).into_iter().collect(),
    };
    for yielded in texts {
        let start = yielded.find(|c: char| c.is_ascii_digit());
        let Some(start) = start else { continue };
        let rest = &yielded[start..];
        let end = rest
            .find(|c: char| !(c.is_ascii_digit() || c == '.'))
            .unwrap_or(rest.len());
        let Some(number) = rest[..end].parse::<f64>().ok().filter(|n| *n > 0.0) else {
            continue;
        };
        let unit = rest[end..]
            .trim_start_matches(|c: char| c == '-' || c.is_ascii_digit() || c.is_whitespace())
            .split(['(', ',', ';'])
            .next()
            .unwrap_or_default()
            .trim()
            .to_string();
        let unit = (!unit.is_empty()).then(|| cut(unit, 40));
        if best.0.is_none() || (best.1.is_none() && unit.is_some()) {
            best = (Some(number), unit);
        }
    }
    best
}

/// An ISO 8601 duration such as "PT1H30M" or "P0DT0H20M" in whole minutes.
fn minutes(value: &Value) -> Option<i64> {
    let raw = value.as_str()?.trim().to_ascii_uppercase();
    let rest = raw.strip_prefix('P')?;
    let (days, time) = match rest.split_once('T') {
        Some((days, time)) => (days, time),
        None => (rest, ""),
    };
    let mut total = 0.0;
    let mut add = |part: &str, units: &[(char, f64)]| -> Option<()> {
        let mut number = String::new();
        for c in part.chars() {
            if c.is_ascii_digit() || c == '.' {
                number.push(c);
            } else {
                let scale = units.iter().find(|(u, _)| *u == c)?.1;
                total += number.parse::<f64>().ok()? * scale;
                number.clear();
            }
        }
        number.is_empty().then_some(())
    };
    add(days, &[('D', 1440.0)])?;
    add(time, &[('H', 60.0), ('M', 1.0), ('S', 1.0 / 60.0)])?;
    Some(total.round() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(json: &str) -> String {
        format!(
            "<html><head><script>var a = 1;</script>\
             <SCRIPT type=\"application/ld+json\">{json}</SCRIPT></head><body>x</body></html>"
        )
    }

    #[test]
    fn finds_the_recipe_wherever_the_page_puts_it() {
        let cases = [
            (r#"{"@type":"Recipe","name":"Soup"}"#, Some("Soup")),
            (
                r#"[{"@type":"WebSite"},{"@type":"Recipe","name":"Soup"}]"#,
                Some("Soup"),
            ),
            (
                r#"{"@graph":[{"@type":"Person"},{"@type":["Recipe","NewsArticle"],"name":"Soup"}]}"#,
                Some("Soup"),
            ),
            (
                r#"{"@type":"WebPage","mainEntity":{"@type":"Recipe","name":"Soup"}}"#,
                Some("Soup"),
            ),
            (r#"{"@type":"Article","name":"Not food"}"#, None),
            (r#"{"@type":"Recipe", broken"#, None),
        ];
        for (json, want) in cases {
            let found = recipe_in(&page(json));
            assert_eq!(
                found.as_ref().and_then(|r| r["name"].as_str()),
                want,
                "{json}"
            );
        }
        assert_eq!(recipe_in("<p>no scripts</p>"), None);
    }

    #[test]
    fn instructions_become_steps_in_every_shape() {
        let cases = [
            (
                json!("Whisk the eggs.\nFold in flour."),
                vec!["Whisk the eggs.", "Fold in flour."],
            ),
            (
                json!(["1. Whisk", "Step 2: Bake &amp; cool"]),
                vec!["Whisk", "Bake & cool"],
            ),
            (
                json!([{"@type":"HowToStep","text":"<p>Whisk</p>"},{"@type":"HowToStep","name":"Bake"}]),
                vec!["Whisk", "Bake"],
            ),
            (
                json!([{"@type":"HowToSection","name":"Dough","itemListElement":[{"text":"Mix"},{"text":"Knead"}]},{"text":"Bake"}]),
                vec!["Mix", "Knead", "Bake"],
            ),
            (json!("2 eggs, beaten"), vec!["2 eggs, beaten"]),
            (
                json!(["1½ cups milk, warmed", "3) Rest 1.5 h"]),
                vec!["1½ cups milk, warmed", "Rest 1.5 h"],
            ),
            (json!(null), vec![]),
        ];
        for (value, want) in cases {
            let mut out = Vec::new();
            instructions(&value, &mut out, 0);
            assert_eq!(out, want, "{value}");
        }
    }

    #[test]
    fn yields_and_durations_read_as_numbers() {
        let yields = [
            (json!(4), (Some(4.0), None)),
            (json!("4"), (Some(4.0), None)),
            (json!("Serves 6 (about 1 cup each)"), (Some(6.0), None)),
            (
                json!("24 cookies"),
                (Some(24.0), Some("cookies".to_string())),
            ),
            (
                json!(["8", "8 slices"]),
                (Some(8.0), Some("slices".to_string())),
            ),
            (
                json!("4-6 servings"),
                (Some(4.0), Some("servings".to_string())),
            ),
            (json!("some"), (None, None)),
        ];
        for (value, want) in yields {
            assert_eq!(yield_of(&value), want, "{value}");
        }
        let durations = [
            ("PT20M", Some(20)),
            ("PT1H30M", Some(90)),
            ("P0DT0H45M", Some(45)),
            ("pt90s", Some(2)),
            ("P1D", Some(1440)),
            ("20 minutes", None),
            ("PT", Some(0)),
        ];
        for (raw, want) in durations {
            assert_eq!(minutes(&json!(raw)), want, "{raw}");
        }
    }
}
