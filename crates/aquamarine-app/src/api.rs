//! Reaching the server: the core's `Transport` over HTTP, and the calls the
//! gate makes before a store exists.

use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::store::{Method, Request, Response, Transport, Unreachable};
use serde::de::DeserializeOwned;

#[cfg(not(target_arch = "wasm32"))]
pub use crate::platform::Http;

pub type Reply = Pin<Box<dyn Future<Output = Result<Response, Unreachable>>>>;

/// Sends a request to the server at `server` (scheme and host, no path).
/// The core's `Transport` cannot be a trait object, so the app holds this.
pub trait Backend {
    fn send(&self, server: &str, request: Request) -> Reply;

    /// Reads `url` without credentials, such as an extension index.
    fn get(&self, url: &str) -> Reply;
}

/// The text at `url`, or the error to show.
#[cfg_attr(target_arch = "wasm32", allow(dead_code))] // Extensions run on the desktop only.
pub(crate) async fn read(backend: &dyn Backend, url: &str) -> Result<String, String> {
    match backend.get(url).await {
        Ok(response) if response.status < 400 => Ok(response.body),
        Ok(response) => Err(format!("{url} answered {}", response.status)),
        Err(Unreachable) => Err(format!("Could not reach {url}")),
    }
}

/// How long the server has to answer; choose-a-server.md gives 20 s.
pub(crate) const TIMEOUT: Duration = Duration::from_secs(20);

/// A request as it goes over HTTP, the same for every backend. No `Debug`:
/// the headers carry the session token.
pub(crate) struct HttpRequest {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<String>,
}

impl HttpRequest {
    pub(crate) fn get(url: &str) -> HttpRequest {
        HttpRequest {
            method: "GET",
            url: url.to_string(),
            headers: Vec::new(),
            body: None,
        }
    }

    pub(crate) fn new(server: &str, request: Request) -> HttpRequest {
        let method = match request.method {
            Method::Get => "GET",
            Method::Post => "POST",
            Method::Patch => "PATCH",
            Method::Put => "PUT",
            Method::Delete => "DELETE",
        };
        let mut headers = vec![("Accept", "application/json".to_string())];
        if !request.token.is_empty() {
            headers.push(("Authorization", format!("Bearer {}", request.token)));
        }
        if let Some(account) = request.account {
            headers.push(("X-Aquamarine-Account", account));
        }
        if request.body.is_some() {
            headers.push(("Content-Type", "application/json".to_string()));
        }
        HttpRequest {
            method,
            url: format!("{server}/api/v1{}", request.path),
            headers,
            body: request.body,
        }
    }
}

/// The server one store or gate step talks to.
#[derive(Clone)]
pub struct Api {
    pub backend: Rc<dyn Backend>,
    pub server: String,
}

impl Transport for Api {
    fn send(&self, request: Request) -> impl Future<Output = Result<Response, Unreachable>> {
        self.backend.send(&self.server, request)
    }
}

impl Api {
    /// Sends a request and reads its JSON answer, with the error texts of
    /// `clients/app/src/api.ts`.
    pub async fn call<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<serde_json::Value>,
        token: &str,
    ) -> Result<T, String> {
        let request = Request {
            method,
            path: path.to_string(),
            body: body.map(|b| b.to_string()),
            token: token.to_string(),
            account: None,
        };
        let response = self
            .backend
            .send(&self.server, request)
            .await
            .map_err(|Unreachable| format!("Could not reach {}", self.server))?;
        let json: Option<serde_json::Value> = serde_json::from_str(&response.body).ok();
        if response.status >= 400 {
            let message = json
                .as_ref()
                .and_then(|j| j.get("error"))
                .and_then(|e| e.as_str())
                .map(str::to_string);
            return Err(message.unwrap_or(format!("Request failed ({})", response.status)));
        }
        let unexpected = || {
            format!(
                "Unexpected reply from {} ({})",
                self.server, response.status
            )
        };
        let json = match json {
            Some(json) => json,
            None if response.body.trim().is_empty() => serde_json::Value::Null,
            None => return Err(unexpected()),
        };
        serde_json::from_value(json).map_err(|_| unexpected())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header<'a>(http: &'a HttpRequest, name: &str) -> Option<&'a str> {
        http.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    #[test]
    fn a_signed_in_write_sends_its_token_workspace_and_json_body() {
        let http = HttpRequest::new(
            "https://notes.example",
            Request {
                method: Method::Patch,
                path: "/tasks/t1?undo=1".into(),
                body: Some(r#"{"title":"Buy milk"}"#.into()),
                token: "tok".into(),
                account: Some("acc-1".into()),
            },
        );
        assert_eq!(http.method, "PATCH");
        assert_eq!(http.url, "https://notes.example/api/v1/tasks/t1?undo=1");
        assert_eq!(header(&http, "authorization"), Some("Bearer tok"));
        assert_eq!(header(&http, "x-aquamarine-account"), Some("acc-1"));
        assert_eq!(header(&http, "content-type"), Some("application/json"));
        assert_eq!(header(&http, "accept"), Some("application/json"));
        assert_eq!(http.body.as_deref(), Some(r#"{"title":"Buy milk"}"#));
    }

    #[test]
    fn an_anonymous_read_sends_no_credentials_or_body() {
        let http = HttpRequest::new(
            "http://localhost:3000",
            Request {
                method: Method::Get,
                path: "/server".into(),
                body: None,
                token: String::new(),
                account: None,
            },
        );
        assert_eq!(http.method, "GET");
        assert_eq!(http.url, "http://localhost:3000/api/v1/server");
        assert_eq!(header(&http, "authorization"), None);
        assert_eq!(header(&http, "x-aquamarine-account"), None);
        assert_eq!(header(&http, "content-type"), None);
        assert_eq!(header(&http, "accept"), Some("application/json"));
        assert_eq!(http.body, None);
    }
}
