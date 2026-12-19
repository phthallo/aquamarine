//! `aq login`: a device token bound to one workspace and limited to what
//! aq does. The browser sign-ins are not offered: their tokens cannot be
//! limited.
use std::io::{self, BufRead, Write};
use std::time::{Duration, Instant};

use aquamarine_core::api::client::{Api, Method, client, secure_url};
use aquamarine_core::api::session::Server;
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::args::Login;
use crate::commands::{Done, refusal};
use crate::store::{self, State};

/// Every scope aq's commands use, and no other.
pub const SCOPES: &[&str] = &[
    "read:workspace",
    "read:tasks",
    "write:tasks",
    "read:projects",
    "read:notes",
    "write:notes",
    "read:calendar",
    "read:routines",
    "read:focus",
    "write:focus",
];

const DEVICE_NAME: &str = "aq command line";

fn prompt(question: &str) -> Result<Zeroizing<String>, String> {
    eprint!("{question}");
    io::stderr().flush().ok();
    let mut line = Zeroizing::new(String::new());
    io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|e| format!("could not read the answer: {e}"))?;
    let trimmed = Zeroizing::new(line.trim().to_string());
    if trimmed.is_empty() {
        return Err("no answer given".into());
    }
    Ok(trimmed)
}

/// Opens `url` in the browser when this machine has one; the address is
/// printed either way.
fn open(url: &str) {
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    let _ = std::process::Command::new(opener)
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
}

fn requested(login: &Login) -> Value {
    let mut body = json!({ "scopes": SCOPES, "device_name": DEVICE_NAME });
    if let Some(workspace) = &login.workspace {
        body["account_id"] = json!(workspace);
    }
    body
}

/// GitHub's device flow: an address and a code, then polling until the
/// person approves. `None` when the server has not set it up.
async fn github(api: &Api, login: &Login) -> Result<Option<Zeroizing<String>>, String> {
    let started = match api.post("/session/github/device", &json!({})).await {
        Ok(started) => started,
        Err(e) if e.status.is_some_and(|s| s.as_u16() == 422) => return Ok(None),
        Err(e) => return Err(refusal(&e)),
    };
    let url = started["verification_uri"].as_str().unwrap_or_default();
    let code = started["user_code"].as_str().unwrap_or_default();
    let device_code = started["device_code"].as_str().unwrap_or_default();
    let mut every = started["interval"].as_u64().unwrap_or(5).max(1);
    let until = Instant::now() + Duration::from_secs(started["expires_in"].as_u64().unwrap_or(900));
    eprintln!("Open {url} and enter the code {code}");
    open(url);
    let mut body = requested(login);
    body["device_code"] = json!(device_code);
    while Instant::now() < until {
        tokio::time::sleep(Duration::from_secs(every)).await;
        match api
            .send(Method::POST, "/session/github/token", Some(&body))
            .await
        {
            Ok((status, answer)) if status.as_u16() == 202 => {
                if answer["status"] == "slow_down" {
                    every += 5;
                }
            }
            Ok((_, answer)) => return signed_in(&answer).map(Some),
            Err(e) => return Err(refusal(&e)),
        }
    }
    Err("the code expired before it was approved; run aq login again".into())
}

async fn email(api: &Api, login: &Login) -> Result<Zeroizing<String>, String> {
    let address = match &login.email {
        Some(address) => Zeroizing::new(address.clone()),
        None => prompt("Email address: ")?,
    };
    let sent = api
        .post(
            "/session/code",
            &json!({ "email_address": address.as_str() }),
        )
        .await
        .map_err(|e| refusal(&e))?;
    let pending = sent["pending"].as_str().unwrap_or_default().to_string();
    let code = prompt("Code from the email: ")?;
    let mut body = requested(login);
    body["email_address"] = json!(address.as_str());
    body["pending"] = json!(pending);
    body["code"] = json!(code.as_str());
    let answer = api.post("/session", &body).await.map_err(|e| refusal(&e))?;
    signed_in(&answer)
}

fn signed_in(answer: &Value) -> Result<Zeroizing<String>, String> {
    if answer["user"].is_null() {
        return Err("this sign-in has no profile yet; finish signing up in the app, then run aq login again".into());
    }
    answer["token"]
        .as_str()
        .map(|t| Zeroizing::new(t.to_string()))
        .ok_or_else(|| "the server sent no token".into())
}

pub async fn login(login: &Login) -> Result<Done, String> {
    let saved = store::read().ok().flatten();
    let server = login
        .server
        .clone()
        .or_else(|| saved.as_ref().map(|s| s.server.clone()))
        .ok_or("give the server: aq login --server https://…")?;
    let server = server.trim_end_matches('/').to_string();
    if !secure_url(&server) {
        return Err(
            "aq sends its token only over https, or over plain http to this machine".into(),
        );
    }
    let anonymous = Api::new(client(), &server, "");
    let token = if login.token {
        prompt("Token from Settings > Devices: ")?
    } else {
        let methods: Server =
            serde_json::from_value(anonymous.get("/server").await.map_err(|e| refusal(&e))?)
                .map_err(|_| format!("{server} is not an Aquamarine server"))?;
        let by_github = if login.email.is_none() && methods.sign_in.github {
            github(&anonymous, login).await?
        } else {
            None
        };
        match by_github {
            Some(token) => token,
            None if methods.sign_in.email => email(&anonymous, login).await?,
            None => {
                return Err("this server offers no sign-in aq can use; make a token in Settings > Devices and run aq login --token".into());
            }
        }
    };
    let mut api = Api::new(client(), &server, &token);
    if let Some(workspace) = &login.workspace {
        api = api.in_account(workspace);
    }
    let me = api.get("/me").await.map_err(|e| refusal(&e))?;
    let account = me["account"]["id"].as_str().unwrap_or_default().to_string();
    let name = me["account"]["name"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let state = State {
        server: server.clone(),
        token: token.to_string(),
        account: account.clone(),
        account_name: name.clone(),
        last: None,
    };
    store::write(&state).map_err(|e| {
        format!(
            "could not save the sign-in to {}: {e}",
            store::path().display()
        )
    })?;
    let mut text = format!("Signed in to {name} on {server}.");
    let others: Vec<String> = me["accounts"]
        .as_array()
        .map(|all| {
            all.iter()
                .filter(|a| a["id"].as_str() != Some(account.as_str()))
                .map(|a| {
                    format!(
                        "  {}  {}",
                        a["id"].as_str().unwrap_or_default(),
                        a["name"].as_str().unwrap_or_default()
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    if login.workspace.is_none() && !others.is_empty() {
        text.push_str(&format!(
            "\nYour other workspaces; run aq login --workspace <id> to use one:\n{}",
            others.join("\n")
        ));
    }
    Ok(Done {
        text,
        json: json!({ "server": server, "account": { "id": account, "name": name } }),
    })
}

pub fn logout() -> Result<Done, String> {
    store::remove().map_err(|e| format!("could not remove {}: {e}", store::path().display()))?;
    Ok(Done {
        text: "Signed out. The token still shows in Settings > Devices until you revoke it there."
            .into(),
        json: json!({ "signed_out": true }),
    })
}
