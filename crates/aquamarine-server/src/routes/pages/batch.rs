//! `POST /pages/batch`: pages made or replaced in one transaction, so an
//! import writes all of a chunk or none of it. Where notes are end-to-end
//! encrypted every page must come sealed by the device.
use axum::Router;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::post;
use serde_json::{Map, Value, json};

use super::{PageCtx, Save, client_ids, find_opened, json_response, ring, serialize};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState};

pub(super) const MAX_PAGES: usize = 200;
/// A note of 2 MB sealed and base64-encoded is about 2.7 MB.
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    Router::new().route(
        "/pages/batch",
        post(batch).layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
    )
}

/// The `pages` list as one set of params per page. Each must carry its
/// `id`.
pub(super) fn items(params: &Params) -> Result<Vec<Params>, ApiError> {
    let list = params
        .get("pages")
        .and_then(Value::as_array)
        .ok_or_else(params::bad_request)?;
    if list.is_empty() {
        return Err(params::bad_request());
    }
    if list.len() > MAX_PAGES {
        return Err(params::invalid(&[format!(
            "A batch holds at most {MAX_PAGES} pages"
        )]));
    }
    list.iter()
        .map(|item| {
            let item = Params(item.as_object().cloned().unwrap_or_else(Map::new));
            // A text column refuses NUL, which a JSON string can carry.
            let nul = item
                .0
                .values()
                .any(|v| v.as_str().is_some_and(|s| s.contains('\0')));
            if !item.present("id") || nul {
                return Err(params::bad_request());
            }
            Ok(item)
        })
        .collect()
}

/// Each item makes the page with its `id`, or replaces that page's text and
/// fields when the workspace has it; `kind` counts only for a new page, and
/// `parent_id` may name a page made earlier in the same batch. A plain page
/// is refused where notes are sealed, so the server never holds its text.
/// Any refusal rolls the whole batch back. Answers the pages in order.
async fn batch(
    ctx: PageCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let items = items(&params)?;
    let mut tx = state.pool.begin().await?;
    let sealing = super::sealed::current_version(&mut tx, account, super::SEALED)
        .await?
        .is_some();
    if sealing && items.iter().any(|item| !item.present("ciphertext")) {
        return Err(params::bad_request());
    }
    let keys = ring(&mut tx, &ctx).await?;
    let mut changes = Changes::new(account);
    let mut saved = Vec::with_capacity(items.len());
    for item in &items {
        let id = client_ids::requested(item)?.ok_or_else(params::bad_request)?;
        let exists = client_ids::made(&mut tx, "pages", account, id).await?;
        let mut save = if exists {
            Save::update(find_opened(&mut tx, &ctx, keys.as_ref(), &id.to_string()).await?)
        } else {
            let mut page = super::PageRow::new();
            page.id = id;
            Save::create(page)
        };
        save.assign(&mut tx, account, item, !exists).await?;
        save.assign_sealed(item)?;
        saved.push(
            save.run(&mut tx, account, &mut changes, keys.as_ref())
                .await?,
        );
    }
    if !sealing {
        let names: Vec<String> = saved
            .iter()
            .flat_map(|page| {
                std::iter::once(page.title.clone()).chain(page.aliases.iter().cloned())
            })
            .collect();
        super::refresh_links_to(&mut tx, account, &names, crate::time::now()).await?;
    }
    let events = changes.save(&mut tx).await?;
    let mut out = Vec::with_capacity(saved.len());
    for page in &saved {
        out.push(serialize(&mut tx, page, ctx.zone).await?);
    }
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::OK, json!({ "pages": out })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(value: Value) -> Params {
        Params(value.as_object().unwrap().clone())
    }

    fn refusal(body: Value) -> StatusCode {
        items(&params(body)).err().expect("refused").status()
    }

    fn sealed(id: &str) -> Value {
        json!({ "id": id, "ciphertext": "x", "key_version": 1 })
    }

    #[test]
    fn takes_only_a_nonempty_list_of_pages_with_ids() {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        let plain = json!({ "id": id, "title": "Plain", "body": "text" });
        assert_eq!(
            items(&params(json!({ "pages": [sealed(id), plain] })))
                .unwrap()
                .len(),
            2
        );
        let refused = [
            json!({}),
            json!({ "pages": [] }),
            json!({ "pages": [{ "title": "Plain", "body": "text" }] }),
            json!({ "pages": [{ "ciphertext": "x", "key_version": 1 }] }),
            json!({ "pages": [{ "id": id, "body": "a\u{0}b" }] }),
            json!({ "pages": ["not an object"] }),
            json!({ "pages": [{ "id": id, "ciphertext": "x\u{0}", "key_version": 1 }] }),
        ];
        for body in refused {
            assert_eq!(refusal(body.clone()), StatusCode::BAD_REQUEST, "{body}");
        }
    }

    #[test]
    fn refuses_more_pages_than_one_batch_holds() {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        let full: Vec<Value> = (0..MAX_PAGES).map(|_| sealed(id)).collect();
        assert!(items(&params(json!({ "pages": full }))).is_ok());
        let over: Vec<Value> = (0..=MAX_PAGES).map(|_| sealed(id)).collect();
        assert_eq!(
            refusal(json!({ "pages": over })),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
}
