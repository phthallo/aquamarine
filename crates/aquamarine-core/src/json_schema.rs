//! The draft 2020-12 JSON Schema checks `json_schemer` makes on extension
//! records, with its messages in its "classic" order, and a structural
//! check that a declared schema is one. Patterns are Ruby regular
//! expressions (`ruby_regex`). `format` is not asserted and
//! `unevaluatedItems`/`unevaluatedProperties` are not applied.
use std::cell::Cell;

use crate::markdown::percent_decode;
use regex::Regex;
use serde_json::{Map, Value, json};

/// `json_schemer`'s keyword order (its 2020-12 vocabularies, in order).
const ORDER: &[&str] = &[
    "$ref",
    "allOf",
    "anyOf",
    "oneOf",
    "not",
    "if",
    "then",
    "else",
    "dependentSchemas",
    "prefixItems",
    "items",
    "contains",
    "properties",
    "patternProperties",
    "additionalProperties",
    "propertyNames",
    "type",
    "enum",
    "const",
    "multipleOf",
    "maximum",
    "exclusiveMaximum",
    "minimum",
    "exclusiveMinimum",
    "maxLength",
    "minLength",
    "pattern",
    "maxItems",
    "minItems",
    "uniqueItems",
    "maxContains",
    "minContains",
    "maxProperties",
    "minProperties",
    "required",
    "dependentRequired",
];

const MAX_DEPTH: usize = 64;

/// Schemas one check may apply. A `$ref` can point back at its own schema,
/// and each branch that does multiplies the work per level of depth.
const MAX_STEPS: usize = 200_000;
pub const TOO_MANY_STEPS: &str = "value takes too many steps to check against the schema";

/// One schema or keyword result.
struct Outcome {
    valid: bool,
    error: String,
    nested: Vec<Outcome>,
    ignore_nested: bool,
}

impl Outcome {
    fn leaf(valid: bool, error: String) -> Self {
        Self {
            valid,
            error,
            nested: Vec::new(),
            ignore_nested: false,
        }
    }
}

/// The problems `JSONSchemer.schema(schema).validate(instance)` lists, as
/// messages such as "value at `/name` is not a string".
pub fn problems(schema: &Value, instance: &Value) -> Vec<String> {
    let checker = Checker {
        root: schema,
        steps: Cell::new(MAX_STEPS),
        stopped: Cell::new(false),
    };
    let result = checker.schema(schema, instance, &mut Vec::new(), None, 0);
    if checker.stopped.get() {
        return vec![TOO_MANY_STEPS.into()];
    }
    let mut out = Vec::new();
    if result.valid {
        return out;
    }
    let mut stack = vec![result];
    while let Some(mut result) = stack.pop() {
        if result.ignore_nested || result.nested.is_empty() {
            out.push(result.error);
            continue;
        }
        let before = stack.len();
        for nested in std::mem::take(&mut result.nested).into_iter().rev() {
            if !nested.valid {
                stack.push(nested);
            }
        }
        if stack.len() == before {
            out.push(result.error);
        }
    }
    out
}

struct Checker<'s> {
    root: &'s Value,
    steps: Cell<usize>,
    stopped: Cell<bool>,
}

impl Checker<'_> {
    fn schema(
        &self,
        schema: &Value,
        instance: &Value,
        at: &mut Vec<String>,
        parent: Option<&str>,
        depth: usize,
    ) -> Outcome {
        let Some(left) = self.steps.get().checked_sub(1) else {
            self.stopped.set(true);
            return Outcome::leaf(false, String::new());
        };
        self.steps.set(left);
        let fallback = format!("value at {} does not match schema", place(at));
        let map = match schema {
            Value::Bool(false) => {
                let error = if parent == Some("additionalProperties") {
                    format!(
                        "object property at {} is a disallowed additional property",
                        place(at)
                    )
                } else {
                    fallback
                };
                return Outcome::leaf(false, error);
            }
            Value::Object(map) if !map.is_empty() && depth < MAX_DEPTH => map,
            _ => return Outcome::leaf(true, fallback),
        };
        let mut nested = Vec::new();
        for keyword in ORDER {
            if let Some(value) = map.get(*keyword)
                && let Some(result) = self.keyword(keyword, value, map, instance, at, depth)
            {
                nested.push(result);
            }
        }
        Outcome {
            valid: nested.iter().all(|r| r.valid),
            error: fallback,
            nested,
            ignore_nested: false,
        }
    }

    fn keyword(
        &self,
        keyword: &str,
        value: &Value,
        schema: &Map<String, Value>,
        instance: &Value,
        at: &mut Vec<String>,
        depth: usize,
    ) -> Option<Outcome> {
        let here = place(at);
        let sub = |s: &Value, inst: &Value, at: &mut Vec<String>| {
            self.schema(s, inst, at, Some(keyword), depth + 1)
        };
        let result = |valid: bool, error: String, nested: Vec<Outcome>| Outcome {
            valid,
            error,
            nested,
            ignore_nested: false,
        };
        Some(match keyword {
            "$ref" => {
                let target = value.as_str().and_then(|r| local_ref(self.root, r))?;
                sub(target, instance, at)
            }
            "allOf" | "anyOf" | "oneOf" => {
                let nested: Vec<Outcome> = value
                    .as_array()?
                    .iter()
                    .map(|s| sub(s, instance, at))
                    .collect();
                let passing = nested.iter().filter(|r| r.valid).count();
                let (valid, error) = match keyword {
                    "allOf" => (
                        passing == nested.len(),
                        format!("value at {here} does not match all `allOf` schemas"),
                    ),
                    "anyOf" => (
                        passing > 0,
                        format!("value at {here} does not match any `anyOf` schemas"),
                    ),
                    _ => (
                        passing == 1,
                        format!("value at {here} does not match exactly one `oneOf` schema"),
                    ),
                };
                Outcome {
                    ignore_nested: keyword == "oneOf" && passing > 1,
                    ..result(valid, error, nested)
                }
            }
            "not" => {
                let inner = sub(value, instance, at);
                result(
                    !inner.valid,
                    format!("value at {here} matches `not` schema"),
                    inner.nested,
                )
            }
            "if" => result(true, String::new(), Vec::new()),
            "then" | "else" => {
                let condition = schema.get("if")?;
                let passed = sub(condition, instance, at).valid;
                if passed != (keyword == "then") {
                    return None;
                }
                let inner = sub(value, instance, at);
                result(
                    inner.valid,
                    format!("value at {here} does not match conditional `{keyword}` schema"),
                    inner.nested,
                )
            }
            "dependentSchemas" => {
                let object = instance.as_object()?;
                let nested: Vec<Outcome> = jsonb_order(value.as_object()?)
                    .into_iter()
                    .filter(|(key, _)| object.contains_key(*key))
                    .map(|(_, s)| sub(s, instance, at))
                    .collect();
                result(
                    nested.iter().all(|r| r.valid),
                    format!("value at {here} does not match applicable `dependentSchemas` schemas"),
                    nested,
                )
            }
            "prefixItems" => {
                let items = instance.as_array()?;
                let nested: Vec<Outcome> = value
                    .as_array()?
                    .iter()
                    .zip(items)
                    .enumerate()
                    .map(|(i, (s, item))| within(at, &i.to_string(), |at| sub(s, item, at)))
                    .collect();
                result(
                    nested.iter().all(|r| r.valid),
                    format!(
                        "array items at {here} do not match corresponding `prefixItems` schemas"
                    ),
                    nested,
                )
            }
            "items" => {
                let items = instance.as_array()?;
                let offset = schema
                    .get("prefixItems")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                let nested: Vec<Outcome> = items
                    .iter()
                    .enumerate()
                    .skip(offset)
                    .map(|(i, item)| within(at, &i.to_string(), |at| sub(value, item, at)))
                    .collect();
                result(
                    nested.iter().all(|r| r.valid),
                    format!("array items at {here} do not match `items` schema"),
                    nested,
                )
            }
            "contains" => {
                let items = instance.as_array()?;
                let nested: Vec<Outcome> = items
                    .iter()
                    .enumerate()
                    .map(|(i, item)| within(at, &i.to_string(), |at| sub(value, item, at)))
                    .collect();
                let matching = nested.iter().filter(|r| r.valid).count() as f64;
                let least = schema
                    .get("minContains")
                    .and_then(Value::as_f64)
                    .unwrap_or(1.0);
                Outcome {
                    ignore_nested: true,
                    ..result(
                        matching >= least,
                        format!(
                            "array at {here} does not contain enough items that match `contains` schema"
                        ),
                        nested,
                    )
                }
            }
            "maxContains" | "minContains" => {
                let items = instance.as_array()?;
                let contains = schema.get("contains")?;
                let limit = value.as_f64()?;
                let matching = items
                    .iter()
                    .enumerate()
                    .filter(|(i, item)| {
                        within(at, &i.to_string(), |at| sub(contains, item, at)).valid
                    })
                    .count() as f64;
                let (valid, word) = if keyword == "maxContains" {
                    (matching <= limit, "greater")
                } else {
                    (matching >= limit, "less")
                };
                result(
                    valid,
                    format!(
                        "number of array items at {here} matching `contains` schema is {word} than: {}",
                        ruby_inspect(value)
                    ),
                    Vec::new(),
                )
            }
            "properties" => {
                let object = instance.as_object()?;
                let nested: Vec<Outcome> = jsonb_order(value.as_object()?)
                    .into_iter()
                    .filter_map(|(key, s)| {
                        let item = object.get(key)?;
                        Some(within(at, key, |at| sub(s, item, at)))
                    })
                    .collect();
                result(
                    nested.iter().all(|r| r.valid),
                    format!(
                        "object properties at {here} do not match corresponding `properties` schemas"
                    ),
                    nested,
                )
            }
            "patternProperties" => {
                let object = instance.as_object()?;
                let mut nested = Vec::new();
                for (pattern, s) in jsonb_order(value.as_object()?) {
                    let Some(regex) = ruby_regex(pattern) else {
                        continue;
                    };
                    for (key, item) in object.iter().filter(|(k, _)| regex.is_match(k)) {
                        nested.push(within(at, key, |at| sub(s, item, at)));
                    }
                }
                result(
                    nested.iter().all(|r| r.valid),
                    format!(
                        "object properties at {here} do not match corresponding `patternProperties` schemas"
                    ),
                    nested,
                )
            }
            "additionalProperties" => {
                let object = instance.as_object()?;
                let declared = schema.get("properties").and_then(Value::as_object);
                let patterns: Vec<Regex> = schema
                    .get("patternProperties")
                    .and_then(Value::as_object)
                    .map(|p| p.keys().filter_map(|k| ruby_regex(k)).collect())
                    .unwrap_or_default();
                let nested: Vec<Outcome> = object
                    .iter()
                    .filter(|(key, _)| {
                        !declared.is_some_and(|d| d.contains_key(*key))
                            && !patterns.iter().any(|p| p.is_match(key))
                    })
                    .map(|(key, item)| within(at, key, |at| sub(value, item, at)))
                    .collect();
                result(
                    nested.iter().all(|r| r.valid),
                    format!(
                        "object properties at {here} do not match `additionalProperties` schema"
                    ),
                    nested,
                )
            }
            "propertyNames" => {
                let object = instance.as_object()?;
                let nested: Vec<Outcome> = object
                    .keys()
                    .map(|key| within(at, key, |at| sub(value, &Value::String(key.clone()), at)))
                    .collect();
                result(
                    nested.iter().all(|r| r.valid),
                    format!("object property names at {here} do not match `propertyNames` schema"),
                    nested,
                )
            }
            "type" => {
                let valid = match value {
                    Value::String(name) => is_type(name, instance),
                    Value::Array(names) => names
                        .iter()
                        .any(|n| n.as_str().is_some_and(|n| is_type(n, instance))),
                    _ => return None,
                };
                let error = match value.as_str() {
                    Some("null") => format!("value at {here} is not null"),
                    Some("boolean") => format!("value at {here} is not a boolean"),
                    Some("number") => format!("value at {here} is not a number"),
                    Some("integer") => format!("value at {here} is not an integer"),
                    Some("string") => format!("value at {here} is not a string"),
                    Some("array") => format!("value at {here} is not an array"),
                    Some("object") => format!("value at {here} is not an object"),
                    _ => format!(
                        "value at {here} is not one of the types: {}",
                        ruby_to_s(value)
                    ),
                };
                result(valid, error, Vec::new())
            }
            "enum" => result(
                value.as_array()?.iter().any(|v| ruby_eq(v, instance)),
                format!("value at {here} is not one of: {}", ruby_inspect(value)),
                Vec::new(),
            ),
            "const" => result(
                ruby_eq(value, instance),
                format!("value at {here} is not: {}", ruby_to_s(value)),
                Vec::new(),
            ),
            "multipleOf" => {
                let divisor = value.as_f64()?;
                let valid = instance.as_f64().is_none_or(|n| multiple_of(n, divisor));
                result(
                    valid,
                    format!(
                        "number at {here} is not a multiple of: {}",
                        ruby_to_s(value)
                    ),
                    Vec::new(),
                )
            }
            "maximum" | "exclusiveMaximum" | "minimum" | "exclusiveMinimum" => {
                let limit = value.as_f64()?;
                let (holds, words): (fn(f64, f64) -> bool, _) = match keyword {
                    "maximum" => (|n, l| n <= l, "greater than"),
                    "exclusiveMaximum" => (|n, l| n < l, "greater than or equal to"),
                    "minimum" => (|n, l| n >= l, "less than"),
                    _ => (|n, l| n > l, "less than or equal to"),
                };
                result(
                    instance.as_f64().is_none_or(|n| holds(n, limit)),
                    format!("number at {here} is {words}: {}", ruby_to_s(value)),
                    Vec::new(),
                )
            }
            "maxLength" | "minLength" => {
                let limit = value.as_f64()?;
                let length = instance.as_str().map(|s| s.chars().count() as f64);
                let (valid, word) = if keyword == "maxLength" {
                    (length.is_none_or(|n| n <= limit), "greater")
                } else {
                    (length.is_none_or(|n| n >= limit), "less")
                };
                result(
                    valid,
                    format!(
                        "string length at {here} is {word} than: {}",
                        ruby_to_s(value)
                    ),
                    Vec::new(),
                )
            }
            "pattern" => {
                let pattern = value.as_str()?;
                let regex = ruby_regex(pattern)?;
                result(
                    instance.as_str().is_none_or(|s| regex.is_match(s)),
                    format!("string at {here} does not match pattern: {pattern}"),
                    Vec::new(),
                )
            }
            "maxItems" | "minItems" => {
                let limit = value.as_f64()?;
                let size = instance.as_array().map(|a| a.len() as f64);
                let (valid, word) = if keyword == "maxItems" {
                    (size.is_none_or(|n| n <= limit), "greater")
                } else {
                    (size.is_none_or(|n| n >= limit), "less")
                };
                result(
                    valid,
                    format!("array size at {here} is {word} than: {}", ruby_to_s(value)),
                    Vec::new(),
                )
            }
            "uniqueItems" => {
                let valid = value != &Value::Bool(true)
                    || instance.as_array().is_none_or(|items| {
                        items
                            .iter()
                            .enumerate()
                            .all(|(i, a)| items[..i].iter().all(|b| a != b))
                    });
                result(
                    valid,
                    format!("array items at {here} are not unique"),
                    Vec::new(),
                )
            }
            "maxProperties" | "minProperties" => {
                let limit = value.as_f64()?;
                let size = instance.as_object().map(|o| o.len() as f64);
                let (valid, word) = if keyword == "maxProperties" {
                    (size.is_none_or(|n| n <= limit), "greater")
                } else {
                    (size.is_none_or(|n| n >= limit), "less")
                };
                result(
                    valid,
                    format!("object size at {here} is {word} than: {}", ruby_to_s(value)),
                    Vec::new(),
                )
            }
            "required" => {
                let object = instance.as_object()?;
                let missing: Vec<&str> = value
                    .as_array()?
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|key| !object.contains_key(*key))
                    .collect();
                result(
                    missing.is_empty(),
                    format!(
                        "object at {here} is missing required properties: {}",
                        missing.join(", ")
                    ),
                    Vec::new(),
                )
            }
            "dependentRequired" => {
                let object = instance.as_object()?;
                let valid = value.as_object()?.iter().all(|(key, needed)| {
                    !object.contains_key(key)
                        || needed.as_array().is_none_or(|needed| {
                            needed
                                .iter()
                                .filter_map(Value::as_str)
                                .all(|n| object.contains_key(n))
                        })
                });
                result(
                    valid,
                    format!("object at {here} is missing required `dependentRequired` properties"),
                    Vec::new(),
                )
            }
            _ => return None,
        })
    }
}

/// Runs `f` with `key` appended to the instance location.
fn within<T>(at: &mut Vec<String>, key: &str, f: impl FnOnce(&mut Vec<String>) -> T) -> T {
    at.push(key.to_string());
    let out = f(at);
    at.pop();
    out
}

/// `formatted_instance_location`: "root", or the JSON pointer in backticks.
fn place(at: &[String]) -> String {
    if at.is_empty() {
        return "root".into();
    }
    let pointer: String = at
        .iter()
        .map(|t| format!("/{}", t.replace('~', "~0").replace('/', "~1")))
        .collect();
    format!("`{pointer}`")
}

/// A `#` or `#/json/pointer` reference within the schema.
pub fn local_ref<'s>(root: &'s Value, reference: &str) -> Option<&'s Value> {
    let pointer = reference.strip_prefix('#')?;
    if pointer.is_empty() {
        return Some(root);
    }
    root.pointer(&percent_decode(pointer)?)
}

/// An object's entries in the order Postgres keeps jsonb keys (shorter
/// first, then bytewise), which is how Rails reads a stored schema.
pub fn jsonb_order(map: &Map<String, Value>) -> Vec<(&String, &Value)> {
    let mut entries: Vec<_> = map.iter().collect();
    entries.sort_by(|(a, _), (b, _)| a.len().cmp(&b.len()).then_with(|| a.cmp(b)));
    entries
}

fn is_type(name: &str, value: &Value) -> bool {
    match name {
        "null" => value.is_null(),
        "boolean" => value.is_boolean(),
        "number" => value.is_number(),
        "integer" => match value {
            Value::Number(n) => {
                n.is_i64() || n.is_u64() || n.as_f64().is_some_and(|f| f.fract() == 0.0)
            }
            _ => false,
        },
        "string" => value.is_string(),
        "array" => value.is_array(),
        "object" => value.is_object(),
        _ => false,
    }
}

fn multiple_of(number: f64, divisor: f64) -> bool {
    if divisor == 0.0 {
        return false;
    }
    let quotient = number / divisor;
    (quotient - quotient.round()).abs() < 1e-9
}

/// Ruby's `==` on parsed JSON: 1 equals 1.0, and key order is ignored.
pub fn ruby_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => match (x.as_i64(), y.as_i64()) {
            (Some(x), Some(y)) => x == y,
            _ => x.as_f64() == y.as_f64(),
        },
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(a, b)| ruby_eq(a, b))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).is_some_and(|w| ruby_eq(v, w)))
        }
        _ => a == b,
    }
}

/// Ruby's `to_s`: a string as itself, nil as "", anything else as `inspect`.
pub fn ruby_to_s(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => ruby_inspect(other),
    }
}

/// Ruby 3.4's `inspect` of parsed JSON.
pub fn ruby_inspect(value: &Value) -> String {
    match value {
        Value::Null => "nil".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => match n.as_f64() {
            Some(f) if !(n.is_i64() || n.is_u64()) => float_to_s(f),
            _ => n.to_string(),
        },
        Value::String(s) => Value::String(s.clone()).to_string(),
        Value::Array(items) => format!(
            "[{}]",
            items
                .iter()
                .map(ruby_inspect)
                .collect::<Vec<_>>()
                .join(", ")
        ),
        Value::Object(map) => {
            if map.is_empty() {
                return "{}".into();
            }
            let pairs: Vec<String> = map
                .iter()
                .map(|(k, v)| {
                    format!(
                        "{} => {}",
                        ruby_inspect(&Value::String(k.clone())),
                        ruby_inspect(v)
                    )
                })
                .collect();
            format!("{{{}}}", pairs.join(", "))
        }
    }
}

/// Ruby's `Float#to_s`.
pub fn float_to_s(f: f64) -> String {
    if f.is_nan() {
        return "NaN".into();
    }
    if f.is_infinite() {
        return if f > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    let sci = format!("{f:e}");
    let (mantissa, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let negative = mantissa.starts_with('-');
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let sign = if negative { "-" } else { "" };
    if (-4..=14).contains(&exp) {
        let point = exp + 1;
        let (int, frac) = if point <= 0 {
            (
                "0".to_string(),
                format!("{}{digits}", "0".repeat((-point) as usize)),
            )
        } else if point as usize >= digits.len() {
            (
                format!("{digits}{}", "0".repeat(point as usize - digits.len())),
                String::new(),
            )
        } else {
            (
                digits[..point as usize].to_string(),
                digits[point as usize..].to_string(),
            )
        };
        let frac = if frac.is_empty() { "0".into() } else { frac };
        format!("{sign}{int}.{frac}")
    } else {
        let (first, rest) = digits.split_at(1);
        let rest = if rest.is_empty() { "0" } else { rest };
        let esign = if exp < 0 { '-' } else { '+' };
        format!("{sign}{first}.{rest}e{esign}{:02}", exp.abs())
    }
}

/// A Ruby regular expression as the `regex` crate reads it: `^` and `$`
/// match at line ends, and `\d`, `\w`, `\s` and `\h` are ASCII. `None` when
/// it uses something the crate lacks, such as lookaround.
pub fn ruby_regex(pattern: &str) -> Option<Regex> {
    let mut out = String::from("(?m)");
    let mut in_class = 0usize;
    let mut chars = pattern.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                let next = chars.next()?;
                let class = match next.to_ascii_lowercase() {
                    'd' => Some("0-9"),
                    'w' => Some("0-9A-Za-z_"),
                    's' => Some("\\t\\n\\x0B\\x0C\\r "),
                    'h' => Some("0-9a-fA-F"),
                    _ => None,
                };
                match class {
                    Some(set) => {
                        let negated = next.is_ascii_uppercase();
                        match (in_class > 0, negated) {
                            (true, false) => out.push_str(set),
                            _ => {
                                out.push('[');
                                if negated {
                                    out.push('^');
                                }
                                out.push_str(set);
                                out.push(']');
                            }
                        }
                    }
                    None => {
                        out.push('\\');
                        out.push(next);
                    }
                }
            }
            '[' => {
                in_class += 1;
                out.push(c);
            }
            ']' if in_class > 0 => {
                in_class -= 1;
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    Regex::new(&out).ok()
}

/// Whether `schema` is a draft 2020-12 JSON Schema, as far as the keywords
/// this server applies go: each one holds the kind of value the
/// meta-schema requires.
pub fn valid_schema(schema: &Value) -> bool {
    valid_at(schema, 0)
}

fn valid_at(schema: &Value, depth: usize) -> bool {
    if depth > MAX_DEPTH {
        return false;
    }
    let map = match schema {
        Value::Bool(_) => return true,
        Value::Object(map) => map,
        _ => return false,
    };
    let sub = |v: &Value| valid_at(v, depth + 1);
    let schemas = |v: &Value| v.as_object().is_some_and(|m| m.values().all(sub));
    let schema_list = |v: &Value| {
        v.as_array()
            .is_some_and(|items| !items.is_empty() && items.iter().all(sub))
    };
    let count = |v: &Value| match v {
        Value::Number(n) => n.as_f64().is_some_and(|f| f >= 0.0 && f.fract() == 0.0),
        _ => false,
    };
    let strings = |v: &Value, unique: bool| {
        v.as_array().is_some_and(|items| {
            items.iter().all(Value::is_string)
                && (!unique
                    || items
                        .iter()
                        .enumerate()
                        .all(|(i, a)| !items[..i].contains(a)))
        })
    };
    let type_name = |v: &Value| {
        v.as_str().is_some_and(|t| {
            matches!(
                t,
                "null" | "boolean" | "object" | "array" | "number" | "integer" | "string"
            )
        })
    };
    map.iter().all(|(keyword, value)| match keyword.as_str() {
        "$ref" | "$id" | "$anchor" | "$schema" | "$comment" | "$dynamicRef" | "$dynamicAnchor"
        | "title" | "description" | "format" => value.is_string(),
        "type" => {
            type_name(value)
                || value.as_array().is_some_and(|names| {
                    !names.is_empty()
                        && names.iter().all(type_name)
                        && names
                            .iter()
                            .enumerate()
                            .all(|(i, a)| !names[..i].contains(a))
                })
        }
        "enum" | "examples" => value.is_array(),
        "multipleOf" => value.as_f64().is_some_and(|f| f > 0.0),
        "maximum" | "exclusiveMaximum" | "minimum" | "exclusiveMinimum" => value.is_number(),
        "maxLength" | "minLength" | "maxItems" | "minItems" | "maxContains" | "minContains"
        | "maxProperties" | "minProperties" => count(value),
        "pattern" => value.as_str().is_some_and(|p| ruby_regex(p).is_some()),
        "uniqueItems" | "readOnly" | "writeOnly" | "deprecated" => value.is_boolean(),
        "required" => strings(value, true),
        "dependentRequired" => value
            .as_object()
            .is_some_and(|m| m.values().all(|v| strings(v, true))),
        "properties" | "$defs" | "definitions" | "dependentSchemas" => schemas(value),
        "patternProperties" => {
            schemas(value)
                && value
                    .as_object()
                    .is_some_and(|m| m.keys().all(|k| ruby_regex(k).is_some()))
        }
        "additionalProperties"
        | "propertyNames"
        | "items"
        | "contains"
        | "not"
        | "if"
        | "then"
        | "else"
        | "unevaluatedItems"
        | "unevaluatedProperties" => sub(value),
        "prefixItems" | "allOf" | "anyOf" | "oneOf" => schema_list(value),
        _ => true,
    })
}

/// What is wrong with a tool call's arguments under the tool's input schema.
pub enum Wrong {
    /// The required fields left out.
    Missing(Vec<String>),
    /// What the schema refuses, as [`problems`] words it.
    Invalid(Vec<String>),
}

/// Missing required fields first, then any other problem.
pub fn arguments_wrong(schema: &Value, args: &Map<String, Value>) -> Option<Wrong> {
    let missing: Vec<String> = schema
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|key| !args.contains_key(*key))
        .map(str::to_string)
        .collect();
    if !missing.is_empty() {
        return Some(Wrong::Missing(missing));
    }
    let mut schema = schema.clone();
    if schema.get("type").is_none() {
        schema["type"] = json!("object");
    }
    let found = problems(&schema, &Value::Object(args.clone()));
    (!found.is_empty()).then_some(Wrong::Invalid(found))
}

/// [`arguments_wrong`] as one line.
pub fn argument_problem(schema: &Value, args: &Map<String, Value>) -> Option<String> {
    Some(match arguments_wrong(schema, args)? {
        Wrong::Missing(names) => format!("Missing required arguments: {}", names.join(", ")),
        Wrong::Invalid(problems) => format!("Invalid arguments: {}", problems.join(", ")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn person() -> Value {
        json!({
            "type": "object",
            "additionalProperties": false,
            "required": ["name"],
            "properties": {
                "name": { "type": "string", "minLength": 1, "maxLength": 5 },
                "birthday": { "type": "string", "pattern": "^(\\d{4}-|--)\\d{2}-\\d{2}$" },
                "tags": { "type": "array", "maxItems": 2, "items": { "type": "string" } },
                "kind": { "enum": ["a", "b"] },
                "age": { "type": "integer", "minimum": 0 }
            }
        })
    }

    #[test]
    fn messages_match_json_schemer() {
        let schema = person();
        assert!(problems(&schema, &json!({ "name": "Lee", "birthday": "--04-12" })).is_empty());
        assert_eq!(
            problems(&schema, &json!({ "name": 5 })),
            vec!["value at `/name` is not a string"]
        );
        assert_eq!(
            problems(&schema, &json!({})),
            vec!["object at root is missing required properties: name"]
        );
        assert_eq!(
            problems(
                &schema,
                &json!({ "name": "Leeeeee", "birthday": "4/12", "tags": ["x", 1, "z"], "kind": "c", "age": -1.5, "extra": 1 })
            ),
            vec![
                "value at `/age` is not an integer",
                "number at `/age` is less than: 0",
                "value at `/kind` is not one of: [\"a\", \"b\"]",
                "string length at `/name` is greater than: 5",
                "value at `/tags/1` is not a string",
                "array size at `/tags` is greater than: 2",
                "string at `/birthday` does not match pattern: ^(\\d{4}-|--)\\d{2}-\\d{2}$",
                "object property at `/extra` is a disallowed additional property",
            ]
        );
    }

    #[test]
    fn ruby_patterns_are_ascii_and_line_anchored() {
        let word = ruby_regex("^[\\w-]{1,4}$").unwrap();
        assert!(word.is_match("ab-c"));
        assert!(!word.is_match("ébc"));
        assert!(word.is_match("x\nabc"));
        assert!(ruby_regex("(?<=a)b").is_none());
    }

    #[test]
    fn declared_schemas_are_checked_against_the_meta_schema() {
        assert!(valid_schema(&person()));
        assert!(!valid_schema(
            &json!({ "type": "object", "properties": { "a": { "type": "strin" } } })
        ));
        assert!(!valid_schema(
            &json!({ "type": "object", "required": "name" })
        ));
        assert!(!valid_schema(
            &json!({ "type": "object", "properties": { "a": { "maxLength": -1 } } })
        ));
    }

    #[test]
    fn a_schema_that_refers_to_itself_stops_at_the_step_limit() {
        let schema = json!({ "type": "object", "allOf": [{ "$ref": "#" }, { "$ref": "#" }, { "$ref": "#" }] });
        assert_eq!(problems(&schema, &json!({})), vec![TOO_MANY_STEPS]);
        let list = json!({ "type": "array", "items": { "type": "object", "properties": { "next": { "$ref": "#" } } } });
        assert!(problems(&list, &json!([{ "next": [{ "next": [] }] }])).is_empty());
    }
}
