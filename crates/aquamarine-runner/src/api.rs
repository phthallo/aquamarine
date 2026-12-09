//! The server's `/api/v1`, as the runner's session reaches it.
use std::time::Duration;

use reqwest::{Client, Method, StatusCode};
use serde_json::Value;

/// A refusal or failure, with the server's own message when it sent one.
#[derive(Debug)]
pub struct Error {
    /// `None` when no response came.
    pub status: Option<StatusCode>,
    pub message: String,
    /// The response's JSON, `Null` when there was none.
    pub body: Value,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.status {
            Some(status) => write!(f, "{} ({status})", self.message),
            None => f.write_str(&self.message),
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

pub struct Api {
    client: Client,
    base: String,
    token: String,
}

impl Drop for Api {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.token);
    }
}

/// One client for the server and the provider: TLS with ring, no
/// redirects, so a key goes to no other host.
pub fn client() -> Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(30))
        .build()
        .expect("the TLS backend is built in")
}

impl Api {
    pub fn new(client: Client, server: &str, token: &str) -> Self {
        Self {
            client,
            base: format!("{}/api/v1", server.trim_end_matches('/')),
            token: token.to_string(),
        }
    }

    pub async fn call(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value> {
        let mut request = self
            .client
            .request(method, format!("{}{path}", self.base))
            .bearer_auth(&self.token)
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(120));
        if let Some(body) = body {
            request = request
                .header("Content-Type", "application/json")
                .body(serde_json::to_vec(body).unwrap_or_default());
        }
        let response = request.send().await.map_err(|_| Error {
            status: None,
            message: format!("could not reach {}", self.base),
            body: Value::Null,
        })?;
        let status = response.status();
        let bytes = response.bytes().await.unwrap_or_default();
        let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if status.is_success() {
            return Ok(body);
        }
        let message = body
            .get("error")
            .and_then(Value::as_str)
            .map_or_else(|| format!("the server answered {status}"), str::to_string);
        Err(Error {
            status: Some(status),
            message,
            body,
        })
    }

    pub async fn get(&self, path: &str) -> Result<Value> {
        self.call(Method::GET, path, None).await
    }

    pub async fn post(&self, path: &str, body: &Value) -> Result<Value> {
        self.call(Method::POST, path, Some(body)).await
    }

    pub async fn put(&self, path: &str, body: &Value) -> Result<Value> {
        self.call(Method::PUT, path, Some(body)).await
    }
}
