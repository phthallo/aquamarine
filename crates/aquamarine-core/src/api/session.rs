//! Signing in: /server, /session, /profile and /accounts.
use serde::{Deserialize, Serialize};

use super::AccountRef;
use crate::store::{ApiError, Clock, Keys, Method, Storage, Store, Transport};

// The sign-in calls (/server, /session, /session/code, /session/github/*)
// are made before the store holds a token, so they are not here.
impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// `POST /profile`, after the first sign-in.
    pub async fn create_profile(&self, profile: &ProfileRequest) -> Result<Profile, ApiError> {
        self.request(Method::Post, "/profile", &[], Some(profile))
            .await
    }

    /// `POST /accounts`: a new workspace.
    pub async fn create_workspace(&self, name: &str) -> Result<AccountRef, ApiError> {
        let body = NewAccount { name: name.into() };
        self.request(Method::Post, "/accounts", &[], Some(&body))
            .await
    }
}

/// `GET /server`, which needs no token.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Server {
    pub name: String,
    pub origin: String,
    pub sign_in: SignInMethods,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SignInMethods {
    pub github: bool,
    pub email: bool,
}

/// `POST /session/code`: emails a sign-in code. Answers 202 with no body.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CodeRequest {
    pub email_address: String,
}

/// `POST /session` with an emailed code, and `POST /session/github/web/token`
/// with the code of a pending GitHub sign-in.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CodeSignIn {
    pub code: String,
    /// The address the emailed code was sent to; `POST /session` needs it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email_address: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
}

/// `POST /session/github/web`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct GithubWebRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
}

/// `POST /session/github/web` (201): the browser opens `url`, and the
/// client polls with `code`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GithubWebStarted {
    pub code: String,
    pub url: String,
}

/// `POST /session/github/device`: GitHub's device flow.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GithubDeviceCode {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

/// `POST /session/github/token`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GithubTokenRequest {
    pub device_code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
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

/// `POST /profile`: the first sign-in's name and timezone.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ProfileRequest {
    pub name: String,
    pub timezone: String,
}

/// `POST /profile` (201).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Profile {
    pub user: UserRef,
    pub accounts: Vec<AccountRef>,
}

/// `POST /accounts`, which answers an [`AccountRef`].
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NewAccount {
    pub name: String,
}
