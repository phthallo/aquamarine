//! People's people for a run's `<device_context>`, as `sealedPeople` in
//! `clients/app/src/extensions/host.ts` reads them: only where they are end
//! to end encrypted and this runner holds their key.
use serde_json::Value;

use crate::api::{self, Api};
use crate::keys::{Keys, PEOPLE};

/// `GET /extensions/people/records/people` answers this many at a time.
const RECORDS: usize = 500;

pub struct Person {
    pub id: String,
    pub name: String,
    /// `close` as the record holds it, or `null`.
    pub close: String,
    pub updated_at: String,
}

/// Every person, newest first; `None` when People's people are not sealed
/// or this runner holds no key for them.
pub async fn read(api: &Api, keys: &Keys) -> api::Result<Option<Vec<Person>>> {
    if keys.people.is_empty() {
        return Ok(None);
    }
    let mut out = Vec::new();
    for offset in (0..).step_by(RECORDS) {
        let rows = api
            .get(&format!(
                "/extensions/{PEOPLE}/records/{PEOPLE}?limit={RECORDS}&offset={offset}"
            ))
            .await?;
        let rows = rows.as_array().cloned().unwrap_or_default();
        for row in &rows {
            let text = |key: &str| row.get(key).and_then(Value::as_str).unwrap_or("");
            let version = row
                .get("key_version")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            let (Some(ciphertext), Some(version)) =
                (row.get("ciphertext").and_then(Value::as_str), version)
            else {
                continue;
            };
            let Some(plain) = keys.open(PEOPLE, PEOPLE, text("id"), version, ciphertext) else {
                continue;
            };
            let Ok(json) = std::str::from_utf8(&plain) else {
                continue;
            };
            let parsed: Value = serde_json::from_str(json).unwrap_or(Value::Null);
            let name = parsed.get("name").and_then(Value::as_str).unwrap_or("");
            let close = match parsed.get("close") {
                Some(Value::Object(_)) => member(json, "close").unwrap_or("null"),
                _ => "null",
            };
            out.push(Person {
                id: text("id").to_string(),
                name: name.to_string(),
                close: close.to_string(),
                updated_at: text("updated_at").to_string(),
            });
        }
        if rows.len() < RECORDS {
            break;
        }
    }
    Ok(Some(out))
}

/// The text of the value of `key` in the JSON object `json`, as it was
/// written. The client re-serializes a parsed object in its own key order,
/// which this keeps and `Value` would sort.
pub fn member<'a>(json: &'a str, key: &str) -> Option<&'a str> {
    let b = json.as_bytes();
    let mut i = skip_space(b, 0);
    if b.get(i) != Some(&b'{') {
        return None;
    }
    i += 1;
    loop {
        i = skip_space(b, i);
        if b.get(i) == Some(&b'}') {
            return None;
        }
        let name_end = skip_string(b, i)?;
        let name = &json[i + 1..name_end - 1];
        i = skip_space(b, name_end);
        if b.get(i) != Some(&b':') {
            return None;
        }
        i = skip_space(b, i + 1);
        let end = skip_value(b, i)?;
        if name == key {
            return Some(&json[i..end]);
        }
        i = skip_space(b, end);
        match b.get(i) {
            Some(b',') => i += 1,
            _ => return None,
        }
    }
}

fn skip_space(b: &[u8], mut i: usize) -> usize {
    while matches!(b.get(i), Some(b' ' | b'\t' | b'\n' | b'\r')) {
        i += 1;
    }
    i
}

/// The index after the string that starts at `i`.
fn skip_string(b: &[u8], i: usize) -> Option<usize> {
    if b.get(i) != Some(&b'"') {
        return None;
    }
    let mut j = i + 1;
    while let Some(&c) = b.get(j) {
        match c {
            b'\\' => j += 2,
            b'"' => return Some(j + 1),
            _ => j += 1,
        }
    }
    None
}

/// The index after the value that starts at `i`.
fn skip_value(b: &[u8], i: usize) -> Option<usize> {
    match b.get(i)? {
        b'"' => skip_string(b, i),
        b'{' | b'[' => {
            let mut depth = 0usize;
            let mut j = i;
            while let Some(&c) = b.get(j) {
                match c {
                    b'"' => {
                        j = skip_string(b, j)?;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth -= 1;
                        if depth == 0 {
                            return Some(j + 1);
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            None
        }
        _ => {
            let mut j = i;
            while b
                .get(j)
                .is_some_and(|c| !matches!(c, b',' | b'}' | b']' | b' ' | b'\t' | b'\n' | b'\r'))
            {
                j += 1;
            }
            (j > i).then_some(j)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::member;

    #[test]
    fn a_member_keeps_its_key_order_and_escapes() {
        let json = r#"{"name":"A \"b\"","close":{"z":1,"a":{"q":"}"},"m":[1,"]"]},"x":null}"#;
        assert_eq!(
            member(json, "close"),
            Some(r#"{"z":1,"a":{"q":"}"},"m":[1,"]"]}"#)
        );
        assert_eq!(member(json, "x"), Some("null"));
        assert_eq!(member(json, "missing"), None);
    }
}
