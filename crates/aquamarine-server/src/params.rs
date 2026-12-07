//! Request parameters as a Rails controller sees them, and the
//! `ActiveModel` casts and messages the routes reproduce.
use axum::body::Bytes;
use axum::extract::{FromRequest, Request};
use axum::http::{StatusCode, header};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value, json};

use crate::{ApiError, AppState, preferences};

/// The JSON or form body merged with the query string, the query winning
/// as in `ActionDispatch::Http::Parameters#parameters`. Form keys ending in
/// `[]` become arrays and `name[field]` an object; deeper keys are dropped.
pub struct Params(pub Map<String, Value>);

impl FromRequest<AppState> for Params {
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &AppState) -> Result<Self, ApiError> {
        let query = request.uri().query().unwrap_or("").to_string();
        let content_type = request
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let body = Bytes::from_request(request, state)
            .await
            .map_err(|_| bad_request())?;
        let mut params = Map::new();
        if !body.iter().all(u8::is_ascii_whitespace) {
            if content_type.contains("json") {
                match serde_json::from_slice(&body).map_err(|_| bad_request())? {
                    Value::Object(map) => params = map,
                    // Rails keeps a non-object JSON body under `_json`.
                    other => {
                        params.insert("_json".into(), other);
                    }
                }
            } else if content_type.starts_with("application/x-www-form-urlencoded") {
                params = form(&body);
            }
        }
        params.extend(form(query.as_bytes()));
        Ok(Self(params))
    }
}

/// What a malformed body, a missing required parameter or any other
/// `ActionController::BadRequest` answers, as Rails renders them.
pub(crate) fn bad_request() -> ApiError {
    ApiError::with(
        StatusCode::BAD_REQUEST,
        json!({ "status": 400, "error": "Bad Request" }),
    )
}

fn form(bytes: &[u8]) -> Map<String, Value> {
    let mut params = Map::new();
    for (key, value) in form_urlencoded::parse(bytes) {
        if let Some(name) = key.strip_suffix("[]") {
            if name.contains('[') {
                continue;
            }
            let entry = params
                .entry(name.to_string())
                .or_insert_with(|| Value::Array(vec![]));
            if let Value::Array(items) = entry {
                items.push(Value::String(value.into_owned()));
            }
        } else if let Some((name, field)) = key
            .strip_suffix(']')
            .and_then(|k| k.split_once('['))
            .filter(|(name, field)| !name.is_empty() && !field.contains(['[', ']']))
        {
            if !params.get(name).is_some_and(Value::is_object) {
                params.insert(name.to_string(), Value::Object(Map::new()));
            }
            if let Some(Value::Object(fields)) = params.get_mut(name) {
                fields.insert(field.to_string(), Value::String(value.into_owned()));
            }
        } else if !key.contains('[') {
            params.insert(key.into_owned(), Value::String(value.into_owned()));
        }
    }
    params
}

/// One field of a write: left out, sent as null, or sent with a value.
#[derive(Default)]
pub enum Patch<T> {
    #[default]
    Keep,
    Clear,
    Set(T),
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Patch<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(Option::<T>::deserialize(deserializer)?.map_or(Self::Clear, Self::Set))
    }
}

impl<T> Patch<T> {
    /// What the field becomes, or `None` when the request left it out.
    pub fn sent(self) -> Option<Option<T>> {
        match self {
            Self::Keep => None,
            Self::Clear => Some(None),
            Self::Set(value) => Some(Some(value)),
        }
    }

    pub fn set(self, slot: &mut Option<T>) {
        if let Some(value) = self.sent() {
            *slot = value;
        }
    }
}

/// A sent string, unless it is blank.
pub fn filled(text: Option<String>) -> Option<String> {
    text.filter(|text| !blank(text))
}

impl Params {
    /// The parameters as `T`; a field of the wrong type is a 422 that names it.
    pub fn parse<T: DeserializeOwned>(&self) -> Result<T, ApiError> {
        serde_path_to_error::deserialize(Value::Object(self.0.clone())).map_err(|error| {
            let field = error.path().to_string().replace('_', " ");
            let mut letters = field.chars();
            let first = letters.next().map(|c| c.to_ascii_uppercase());
            let field: String = first.into_iter().chain(letters).collect();
            invalid(&[format!("{field} has the wrong type")])
        })
    }

    pub fn has(&self, key: &str) -> bool {
        self.0.contains_key(key)
    }

    pub fn get(&self, key: &str) -> Option<&Value> {
        self.0.get(key)
    }

    /// A key `permit(:key)` lets through: present with a scalar or null.
    pub fn scalar(&self, key: &str) -> Option<&Value> {
        self.0.get(key).filter(|v| scalar(v))
    }

    /// A key `permit(key: [])` lets through: an array of scalars.
    pub fn list(&self, key: &str) -> Option<&Vec<Value>> {
        self.0
            .get(key)
            .and_then(Value::as_array)
            .filter(|items| items.iter().all(scalar))
    }

    /// `params[key].present?`.
    pub fn present(&self, key: &str) -> bool {
        self.0.get(key).is_some_and(present)
    }

    /// `params[key].to_s`.
    pub fn text(&self, key: &str) -> String {
        self.0.get(key).map(to_s).unwrap_or_default()
    }

    /// `params.require(key)`: a present value or `false`.
    pub fn require(&self, key: &str) -> Result<&Value, ApiError> {
        self.0
            .get(key)
            .filter(|v| present(v) || **v == Value::Bool(false))
            .ok_or_else(bad_request)
    }
}

fn scalar(value: &Value) -> bool {
    !matches!(value, Value::Array(_) | Value::Object(_))
}

/// Ruby's `present?`.
pub fn present(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::String(s) => !blank(s),
        Value::Array(items) => !items.is_empty(),
        Value::Object(map) => !map.is_empty(),
        _ => true,
    }
}

/// Ruby's `String#blank?`.
pub fn blank(text: &str) -> bool {
    text.chars().all(char::is_whitespace)
}

/// Ruby's `to_s` for the scalars JSON holds.
pub fn to_s(value: &Value) -> String {
    preferences::text(value)
}

/// Ruby's `String#strip`.
pub fn strip(text: &str) -> &str {
    text.trim_start_matches([' ', '\t', '\n', '\x0b', '\x0c', '\r'])
        .trim_end_matches([' ', '\t', '\n', '\x0b', '\x0c', '\r', '\0'])
}

/// What a string column holds for a value (`ActiveModel::Type::String`).
pub fn string(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::Bool(true) => Some("t".into()),
        Value::Bool(false) => Some("f".into()),
        other => Some(to_s(other)),
    }
}

/// What an integer column holds for a value (`ActiveModel::Type::Integer`).
pub fn integer(value: &Value) -> Option<i64> {
    match value {
        Value::Null => None,
        Value::Bool(b) => Some(i64::from(*b)),
        Value::String(s) if blank(s) => None,
        other => Some(preferences::integer(other)),
    }
}

/// What a boolean column holds for a value (`ActiveModel::Type::Boolean`);
/// `None` for null and "".
pub fn boolean(value: &Value) -> Option<bool> {
    match value {
        Value::Null => None,
        Value::Bool(b) => Some(*b),
        Value::Number(n) => Some(n.as_f64() != Some(0.0)),
        Value::String(s) if s.is_empty() => None,
        Value::String(s) => Some(!matches!(
            s.as_str(),
            "0" | "f" | "F" | "false" | "FALSE" | "off" | "OFF"
        )),
        _ => Some(true),
    }
}

/// The number `validates numericality:` reads from the value as sent, or
/// `None` when it is not one.
pub fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => {
            let s = s.trim();
            let numeric = s
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'+' | b'e' | b'E'));
            if numeric { s.parse().ok() } else { None }
        }
        _ => None,
    }
}

/// `ActiveRecord::RecordInvalid` as the API renders it: the full messages
/// joined with `to_sentence`.
pub fn invalid(messages: &[String]) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, sentence(messages))
}

/// `Array#to_sentence`.
pub fn sentence(messages: &[String]) -> String {
    match messages {
        [] => String::new(),
        [one] => one.clone(),
        [first, second] => format!("{first} and {second}"),
        [rest @ .., last] => format!("{}, and {last}", rest.join(", ")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_cast_like_active_model() {
        assert_eq!(integer(&json!("2x")), Some(2));
        assert_eq!(integer(&json!(2.9)), Some(2));
        assert_eq!(integer(&json!(" ")), None);
        assert_eq!(integer(&json!(null)), None);
        assert_eq!(number(&json!("1e3")), Some(1000.0));
        assert_eq!(number(&json!("abc")), None);
        assert_eq!(string(&json!(5)), Some("5".into()));
        assert_eq!(strip("  Work \n"), "Work");
        assert!(!present(&json!("  ")));
        assert!(!present(&json!(false)));
    }
    #[test]
    fn errors_join_into_one_sentence() {
        let one = |n: usize| (1..=n).map(|i| format!("E{i}")).collect::<Vec<_>>();
        let sentence = |n| {
            let resp = invalid(&one(n));
            format!("{resp:?}")
        };
        assert!(sentence(2).contains("E1 and E2"));
        assert!(sentence(3).contains("E1, E2, and E3"));
    }
}
