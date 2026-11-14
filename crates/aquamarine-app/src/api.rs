//! Reaching the server: the core's `Transport` over HTTP, and the calls the
//! gate makes before a store exists.

use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;

use aquamarine_core::store::{Method, Request, Response, Transport, Unreachable};
use serde::de::DeserializeOwned;

#[cfg(not(target_arch = "wasm32"))]
pub use crate::platform::Http;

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
