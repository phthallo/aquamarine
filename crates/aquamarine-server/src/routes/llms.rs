//! `/llms.txt` (https://llmstxt.org): what Aquamarine is, and a link to the
//! Markdown copy of each docs page, at the request's own origin.
use std::fmt::Write as _;

use axum::Router;
use axum::http::{HeaderMap, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;

use super::docs::PAGES;
use crate::AppState;
use crate::site::request_origin;

pub fn router() -> Router<AppState> {
    Router::new().route("/llms.txt", get(show))
}

async fn show(headers: HeaderMap) -> Response {
    let base_url = request_origin(&headers);
    let mut body = llms_txt(&base_url);
    body.push_str(&super::community::llms_section(&base_url).await);
    (
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::CACHE_CONTROL, "max-age=0, private, must-revalidate"),
        ],
        body,
    )
        .into_response()
}

fn llms_txt(base_url: &str) -> String {
    let mut out = String::from(
        "# Aquamarine\n\n\
         > Notes, tasks and a calendar on a server you host yourself, saved as Markdown, \
         with an optional AI model. It has a REST API, an MCP server for agents, and \
         JavaScript extensions.\n\n\
         To set up a server, follow Self-hosting. To connect an agent to a server, follow \
         MCP server.\n\n\
         ## Docs\n\n",
    );
    for page in &PAGES {
        let _ = writeln!(
            out,
            "- [{}]({base_url}/docs/{}.md): {}",
            page.title, page.slug, page.summary
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{PAGES, llms_txt};

    #[test]
    fn lists_the_markdown_copy_of_every_docs_page() {
        let text = llms_txt("https://notes.example.com");
        assert!(text.starts_with("# Aquamarine\n\n> "));
        for page in &PAGES {
            assert!(
                text.contains(&format!(
                    "- [{}](https://notes.example.com/docs/{}.md): ",
                    page.title, page.slug
                )),
                "{}",
                page.slug
            );
        }
    }
}
