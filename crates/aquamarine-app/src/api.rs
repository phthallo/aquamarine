//! Reaching the server: the core's `Transport` over HTTP, and the calls the
//! gate makes before a store exists.

use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::store::{Method, Request, Response, Transport, Unreachable};
use serde::de::DeserializeOwned;

pub type Reply = Pin<Box<dyn Future<Output = Result<Response, Unreachable>>>>;

/// Sends a request to the server at `server` (scheme and host, no path).
/// The core's `Transport` cannot be a trait object, so the app holds this.
pub trait Backend {
    fn send(&self, server: &str, request: Request) -> Reply;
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

/// HTTP with ureq, one thread per request so the event loop never waits.
pub struct Http {
    agent: ureq::Agent,
}

/// How long the server has to answer; choose-a-server.md gives 20 s.
const TIMEOUT: Duration = Duration::from_secs(20);

impl Http {
    pub fn new() -> Http {
        let config = ureq::Agent::config_builder()
            .timeout_global(Some(TIMEOUT))
            .http_status_as_error(false)
            .build();
        Http {
            agent: config.into(),
        }
    }
}

impl Default for Http {
    fn default() -> Self {
        Http::new()
    }
}

impl Backend for Http {
    fn send(&self, server: &str, request: Request) -> Reply {
        let (tx, rx) = futures_channel::oneshot::channel();
        let agent = self.agent.clone();
        let url = format!("{server}/api/v1{}", request.path);
        std::thread::spawn(move || {
            let _ = tx.send(send_blocking(&agent, &url, request));
        });
        Box::pin(async move { rx.await.unwrap_or(Err(Unreachable)) })
    }
}

fn send_blocking(
    agent: &ureq::Agent,
    url: &str,
    request: Request,
) -> Result<Response, Unreachable> {
    let method = match request.method {
        Method::Get => "GET",
        Method::Post => "POST",
        Method::Patch => "PATCH",
        Method::Put => "PUT",
        Method::Delete => "DELETE",
    };
    let mut builder = ureq::http::Request::builder()
        .method(method)
        .uri(url)
        .header("Accept", "application/json");
    if !request.token.is_empty() {
        builder = builder.header("Authorization", format!("Bearer {}", request.token));
    }
    if let Some(account) = &request.account {
        builder = builder.header("X-Aquamarine-Account", account);
    }
    let result = match request.body {
        Some(body) => {
            let req = builder
                .header("Content-Type", "application/json")
                .body(body)
                .map_err(|_| Unreachable)?;
            agent.run(req)
        }
        None => {
            let req = builder.body(()).map_err(|_| Unreachable)?;
            agent.run(req)
        }
    };
    let mut response = result.map_err(|_| Unreachable)?;
    let status = response.status().as_u16();
    let body = response
        .body_mut()
        .read_to_string()
        .map_err(|_| Unreachable)?;
    Ok(Response { status, body })
}
