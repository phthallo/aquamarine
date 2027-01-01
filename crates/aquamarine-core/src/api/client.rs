//! A session's calls to the server's `/api/v1`, for native clients (the
//! runner and the `aq` command line). Not built for wasm: the app calls
//! the server itself.
use std::time::Duration;

pub use reqwest::{Client, Method, StatusCode};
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
    account: Option<String>,
}

impl Drop for Api {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.token);
    }
}

/// One client for the server and the provider: TLS with ring, no
/// redirects, so a token or key goes to no other host.
pub fn client() -> Client {
    client_within(Duration::from_secs(30))
}

/// [`client`], which gives up a connection that isn't there after `connect`.
pub fn client_within(connect: Duration) -> Client {
    // Deprecated for having no post-quantum key exchange. The provider that
    // has one, aws-lc-rs, adds a large C library to every build.
    #[expect(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(connect)
        .build()
        .expect("the TLS backend is built in")
}

/// Whether a token or note text may be sent to `url`: over https, or over
/// plain http to this machine only, as the desktop app allows
/// (`clients/app/src-tauri/capabilities/http.json`).
pub fn secure_url(url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url) else {
        return false;
    };
    let host = url.host_str().unwrap_or("");
    match url.scheme() {
        "https" => !host.is_empty(),
        "http" => {
            let host = host.trim_start_matches('[').trim_end_matches(']');
            host.eq_ignore_ascii_case("localhost")
                || host
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        }
        _ => false,
    }
}

impl Api {
    /// A session whose token is bound to one workspace, or one the server
    /// answers in its first workspace.
    pub fn new(client: Client, server: &str, token: &str) -> Self {
        Self {
            client,
            base: format!("{}/api/v1", server.trim_end_matches('/')),
            token: token.to_string(),
            account: None,
        }
    }

    /// Every call names this workspace (`X-Aquamarine-Account`).
    #[must_use]
    pub fn in_account(mut self, account: &str) -> Self {
        self.account = Some(account.to_string());
        self
    }

    pub async fn call(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value> {
        self.send(method, path, body).await.map(|(_, body)| body)
    }

    /// The status with the body, for routes that answer 202 while waiting.
    pub async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<(StatusCode, Value)> {
        self.send_within(Duration::from_secs(120), method, path, body)
            .await
    }

    /// [`Self::send`], given up after `limit`.
    pub async fn send_within(
        &self,
        limit: Duration,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<(StatusCode, Value)> {
        let mut request = self
            .client
            .request(method, format!("{}{path}", self.base))
            .header("Accept", "application/json")
            .timeout(limit);
        if !self.token.is_empty() {
            request = request.bearer_auth(&self.token);
        }
        if let Some(account) = &self.account {
            request = request.header("X-Aquamarine-Account", account);
        }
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
            return Ok((status, body));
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

    pub async fn patch(&self, path: &str, body: &Value) -> Result<Value> {
        self.call(Method::PATCH, path, Some(body)).await
    }

    pub async fn delete(&self, path: &str) -> Result<Value> {
        self.call(Method::DELETE, path, None).await
    }
}

#[cfg(test)]
mod tests {
    use super::secure_url;

    #[test]
    fn plain_http_reaches_only_this_machine() {
        for allowed in [
            "https://api.anthropic.com",
            "http://localhost:11434/v1",
            "http://127.0.0.1:8080",
            "http://[::1]:8080",
        ] {
            assert!(secure_url(allowed), "{allowed}");
        }
        for refused in [
            "http://example.com",
            "http://192.168.1.4:11434/v1",
            "http://localhost.example.com",
            "ftp://example.com",
            "example.com",
        ] {
            assert!(!secure_url(refused), "{refused}");
        }
    }
}
