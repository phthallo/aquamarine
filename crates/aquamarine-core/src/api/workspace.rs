//! The signed-in workspace: /me and /onboarding.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::AccountRef;

/// `GET /me` and `PATCH /me`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Me {
    pub user: User,
    pub account: Account,
    pub accounts: Vec<AccountRef>,
    /// Pending invitations to workspaces the user is not in yet.
    #[serde(default)]
    pub invitations: Vec<PendingInvitation>,
    /// The newest change feed id; a client that starts from here has seen
    /// everything before it.
    pub cursor: i64,
    /// Tag name to color, for tags not "gray".
    pub tag_colors: Map<String, Value>,
}

/// An entry of `Me::invitations`, accepted with
/// `POST /invitations/{id}/accept` and declined with
/// `DELETE /invitations/{id}`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PendingInvitation {
    pub id: String,
    pub account_name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct User {
    pub id: String,
    pub name: String,
    pub email_address: String,
    pub ai_enabled: bool,
    /// Whether this person agreed to send crash reports: "granted",
    /// "declined", or none when not asked yet.
    #[serde(default)]
    pub diagnostics_consent: Option<String>,
    /// Whether this person runs the server and may open its stats page.
    /// Only the app's own sessions are told.
    #[serde(default)]
    pub operator: bool,
}

/// The wording version of the crash report question. Raise it when the
/// question's text changes, so a stored answer names the text it answered.
pub const DIAGNOSTICS_CONSENT_VERSION: i32 = 1;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Account {
    pub id: String,
    pub name: String,
    pub onboarded: bool,
    /// The signed-in user's role here: "owner", "admin" or "member".
    pub role: String,
    /// Every preference with its value or default. Some (layouts, theme
    /// tokens) are the clients' own shapes, so they stay JSON.
    pub preferences: Map<String, Value>,
}

/// `GET /onboarding` and `PATCH /onboarding`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Onboarding {
    pub done: bool,
    /// The step the person is on, so another device resumes there.
    pub step: String,
    /// The workday and look preferences onboarding sets.
    pub preferences: Map<String, Value>,
    /// Project names.
    pub projects: Vec<String>,
    pub answers: OnboardingAnswers,
}

/// The first step's answers, which pre-fill the later steps.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct OnboardingAnswers {
    /// Any of "work", "study", "personal" and "writing".
    pub uses: Vec<String>,
    /// "weekdays", "early", "evenings" or "every_day".
    pub hours: Option<String>,
}
