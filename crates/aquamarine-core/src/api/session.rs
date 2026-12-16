//! Signing in: /server, /session and /profile.
use serde::{Deserialize, Serialize};

use super::AccountRef;

/// `GET /server`, which needs no token.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Server {
    pub name: String,
    pub origin: String,
    pub sign_in: SignInMethods,
    /// `open` or `closed`. Missing from servers older than closed sign-ups,
    /// which are open.
    #[serde(default = "open")]
    pub sign_up: String,
    /// Whether this is the public hosted server.
    #[serde(default)]
    pub hosted: bool,
}

fn open() -> String {
    "open".into()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SignInMethods {
    pub github: bool,
    pub email: bool,
    /// Missing from servers older than Google sign-in.
    #[serde(default)]
    pub google: bool,
}

/// `POST /session/github/web` and `/session/google/web` (201): the browser
/// opens `url`, and the client polls with `code`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GithubWebStarted {
    pub code: String,
    pub url: String,
}

/// 202 from the GitHub polls while the person has not finished:
/// "pending", or "slow_down" from the device flow.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SignInPending {
    pub status: String,
}

/// A new device token (201). `user` is null until the person has made a
/// profile with `POST /profile`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SignedIn {
    pub token: String,
    pub user: Option<UserRef>,
    pub accounts: Vec<AccountRef>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct UserRef {
    pub id: String,
    pub name: String,
}

/// `POST /profile` (201).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Profile {
    pub user: UserRef,
    /// Oldest first, so a workspace the person was invited to comes before
    /// the one just made for them; the app opens the first.
    pub accounts: Vec<AccountRef>,
}
