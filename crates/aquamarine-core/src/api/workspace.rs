//! The signed-in workspace: /me and /onboarding.
use std::collections::BTreeMap;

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
    /// The signed-in user joined after the workspace's onboarding and has
    /// not yet finished or skipped their own step (light or dark).
    #[serde(default)]
    pub setup_pending: bool,
    /// The signed-in user has connected their first AI model since they came
    /// here, and setup left questions for it (`MemberSetup::owed`). Sent only
    /// when true.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub questions_pending: bool,
    /// Every preference with its value or default. Some (layouts, theme
    /// tokens) are the clients' own shapes, so they stay JSON.
    pub preferences: Map<String, Value>,
    /// The workspace's other members, so a client can say who wrote what.
    /// Left out in a workspace of one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub others: Vec<OtherMember>,
    /// The workspace's agents, which tasks can be assigned to. Never in
    /// `others`: they are not people and cannot sign in. Left out when
    /// there are none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<OtherMember>,
    /// Whether its channels have someone to talk to or are in use, so that
    /// the app shows Channels.
    #[serde(default)]
    pub channels: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct OtherMember {
    pub user_id: String,
    pub name: String,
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
    /// The asking member's own answers to the four questions.
    pub member: MemberSetup,
}

/// The first step's answers, which pre-fill the later steps.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct OnboardingAnswers {
    /// Any of "work", "study", "personal" and "writing".
    pub uses: Vec<String>,
    /// "weekdays", "early", "evenings" or "every_day".
    pub hours: Option<String>,
}

/// One member's answers to the questions step (`memberships.setup`). Once
/// the member finishes or skips, only `done`, `owed` and `asked` are kept.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct MemberSetup {
    /// The question the member is on, 0 to 3.
    pub at: u8,
    pub answers: MemberAnswers,
    /// Keyed by question: "working_on", "days", "dropping" or "people".
    pub follow_ups: BTreeMap<String, FollowUp>,
    pub facts: Vec<Fact>,
    /// The first tasks the model drafted, kept so a reload does not draft
    /// again; `project` is any project name, checked only when finishing.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub drafts: Vec<DraftTask>,
    /// Indexes into `drafts` of the ones the member added.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub added: Vec<u8>,
    /// The project names as the member edited them on the last step; none
    /// while they follow the answers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<String>>,
    pub done: bool,
    /// The questions setup left for when the member connects an AI model.
    /// While there are some, answers are kept after `done` too.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub owed: Vec<String>,
    /// The member went through those questions, here for every workspace of
    /// theirs, so none asks them again.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub asked: bool,
}

/// The answers as typed, each at most 2,000 characters.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct MemberAnswers {
    pub working_on: Option<String>,
    pub days: Option<String>,
    pub dropping: Option<String>,
    pub people: Option<String>,
}

/// The model's follow-up to one answer (at most 200 characters) and the
/// member's answer to it (at most 2,000), null when skipped.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FollowUp {
    pub question: String,
    pub answer: Option<String>,
}

/// A short line about the member, learned from one question's answers.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Fact {
    /// The question it came from.
    pub question: String,
    /// At most 200 characters.
    pub text: String,
    /// "note", "project", "weekly" or "person".
    pub kind: String,
    /// None for "note". "project": `name` and `ends` ("YYYY-MM").
    /// "weekly": `label`, `days` (weekday names), `start` and `end`
    /// ("HH:MM"). "person": `name` and `role`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<FactValue>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct FactValue {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ends: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
}

/// `POST /onboarding/follow_up`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FollowUpRequest {
    /// The question just answered.
    pub question: String,
    pub answers: MemberAnswers,
    pub follow_ups: BTreeMap<String, FollowUp>,
    /// Titles of what the member brought in, when they allowed it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub titles: Option<Vec<String>>,
}

/// What `POST /onboarding/follow_up` answers: one follow-up or none, and
/// the facts for the question asked.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FollowUpAnswer {
    pub follow_up: Option<String>,
    pub facts: Vec<Fact>,
}

/// `POST /onboarding/draft_tasks`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DraftTasksRequest {
    pub answers: MemberAnswers,
    pub follow_ups: BTreeMap<String, FollowUp>,
    pub facts: Vec<Fact>,
    /// The project names on the "Projects" step.
    pub projects: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub titles: Option<Vec<String>>,
}

/// What `POST /onboarding/draft_tasks` answers: at most 5 tasks.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DraftTasks {
    pub tasks: Vec<DraftTask>,
}

/// A first task: also what `PATCH /onboarding` takes in `tasks` when
/// finishing. `project` names one of the projects sent, or is null.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DraftTask {
    pub title: String,
    pub minutes: u16,
    pub project: Option<String>,
}
