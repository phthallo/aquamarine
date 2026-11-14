//! Whether a response has the shape of a recorded one.
//!
//! - Objects need exactly the recorded keys, each value checked in turn.
//! - Every element of an array must match one of the recorded elements; a
//!   recorded empty array accepts any array.
//! - Strings, numbers and booleans need only the same JSON type, since ids,
//!   timestamps and scrubbed secrets change between runs.
//! - `null` on either side matches anything: the recording cannot tell a
//!   nullable field from one that is always null.
//! - A path in `free` accepts any value of the recorded type. It is a JSON
//!   pointer where `*` stands for any key or index, for maps keyed by data
//!   such as `/tag_colors`.
use serde_json::Value;

pub fn check(expected: &Value, actual: &Value, free: &[&str]) -> Result<(), String> {
    walk(&mut Vec::new(), expected, actual, free)
}

fn walk(
    path: &mut Vec<String>,
    expected: &Value,
    actual: &Value,
    free: &[&str],
) -> Result<(), String> {
    if expected.is_null() || actual.is_null() {
        return Ok(());
    }
    if !same_type(expected, actual) {
        return Err(format!(
            "{} is {}, recorded as {}",
            pointer(path),
            kind(actual),
            kind(expected)
        ));
    }
    if free.iter().any(|f| matches(f, path)) {
        return Ok(());
    }
    match (expected, actual) {
        (Value::Object(e), Value::Object(a)) => {
            let missing: Vec<&String> = e.keys().filter(|k| !a.contains_key(*k)).collect();
            let extra: Vec<&String> = a.keys().filter(|k| !e.contains_key(*k)).collect();
            if !missing.is_empty() || !extra.is_empty() {
                return Err(format!(
                    "{}: missing keys {missing:?}, unexpected keys {extra:?}",
                    pointer(path)
                ));
            }
            for (key, value) in e {
                path.push(key.clone());
                let result = walk(path, value, &a[key], free);
                path.pop();
                result?;
            }
            Ok(())
        }
        (Value::Array(e), Value::Array(a)) => {
            if e.is_empty() {
                return Ok(());
            }
            for (i, item) in a.iter().enumerate() {
                path.push(i.to_string());
                let result = if e
                    .iter()
                    .any(|candidate| walk(path, candidate, item, free).is_ok())
                {
                    Ok(())
                } else {
                    walk(path, e.get(i).unwrap_or(&e[0]), item, free)
                };
                path.pop();
                result?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn same_type(a: &Value, b: &Value) -> bool {
    std::mem::discriminant(a) == std::mem::discriminant(b)
}

fn kind(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Array(_) => "an array",
        Value::Object(_) => "an object",
    }
}

fn pointer(path: &[String]) -> String {
    if path.is_empty() {
        "the body".to_string()
    } else {
        format!("/{}", path.join("/"))
    }
}

fn matches(pattern: &str, path: &[String]) -> bool {
    let parts: Vec<&str> = pattern.trim_start_matches('/').split('/').collect();
    parts.len() == path.len() && parts.iter().zip(path).all(|(p, s)| *p == "*" || p == s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keys_must_match_and_values_only_by_type() {
        let recorded = json!({ "id": "a", "n": 1, "tags": ["x"], "at": null });
        assert!(
            check(
                &recorded,
                &json!({ "id": "b", "n": 2, "tags": [], "at": "now" }),
                &[]
            )
            .is_ok()
        );
        assert!(check(&recorded, &json!({ "id": "b", "n": 2, "tags": [] }), &[]).is_err());
        assert!(
            check(
                &recorded,
                &json!({ "id": "b", "n": 2, "tags": [], "at": null, "x": 1 }),
                &[]
            )
            .is_err()
        );
        assert!(
            check(
                &recorded,
                &json!({ "id": 1, "n": 2, "tags": [], "at": null }),
                &[]
            )
            .is_err()
        );
        assert!(
            check(
                &recorded,
                &json!({ "id": "b", "n": 2, "tags": [3], "at": null }),
                &[]
            )
            .is_err()
        );
    }

    #[test]
    fn free_paths_take_any_keys() {
        let recorded = json!({ "colors": { "garden": "green" } });
        let actual = json!({ "colors": { "home": "blue" } });
        assert!(check(&recorded, &actual, &[]).is_err());
        assert!(check(&recorded, &actual, &["/colors"]).is_ok());
        assert!(
            check(
                &json!([{ "m": { "a": 1 } }]),
                &json!([{ "m": {} }]),
                &["/*/m"]
            )
            .is_ok()
        );
    }
}
