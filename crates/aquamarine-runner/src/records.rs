//! An end-to-end encrypted extension collection's records, opened here, as
//! `CollectionKeys.readAll` and `openAll` read them in the app.
use serde_json::Value;

use crate::api::{self, Api};
use crate::keys::Keys;

/// `GET /extensions/:extension/records/:collection` answers this many at a
/// time.
const PAGE: usize = 500;

pub struct Opened {
    pub id: String,
    /// The record's data as it was sealed: the client's `JSON.stringify`,
    /// with its keys in the order it wrote them.
    pub json: String,
    pub updated_at: String,
}

/// Every record that opens, as the server lists them; `None` when this
/// runner holds no key for the collection.
pub async fn opened(
    api: &Api,
    keys: &Keys,
    extension: &str,
    collection: &str,
) -> api::Result<Option<Vec<Opened>>> {
    if !keys.holds(extension, collection) {
        return Ok(None);
    }
    let mut out = Vec::new();
    for offset in (0..).step_by(PAGE) {
        let rows = api
            .get(&format!(
                "/extensions/{extension}/records/{collection}?limit={PAGE}&offset={offset}"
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
            let Some(plain) = keys.open(extension, collection, text("id"), version, ciphertext)
            else {
                continue;
            };
            let Ok(json) = std::str::from_utf8(&plain) else {
                continue;
            };
            out.push(Opened {
                id: text("id").to_string(),
                json: json.to_string(),
                updated_at: text("updated_at").to_string(),
            });
        }
        if rows.len() < PAGE {
            break;
        }
    }
    Ok(Some(out))
}
