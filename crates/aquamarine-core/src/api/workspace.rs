//! The signed-in workspace: /me, /onboarding, /today, /search and /report.
use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::calendar::CalendarEvent;
use super::pages::{FoundPage, FoundTitle};
use super::projects::Project;
use super::routines::Routine;
use super::tasks::Task;
use super::{AccountRef, NO_BODY, optional};
use crate::store::{
    ApiError, Clock, Encryption, Keys, Method, NotePage, Storage, Store, Transport,
};

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// `GET /today`, for `date` or today; sealed events come opened.
    pub async fn today(&self, date: Option<&str>) -> Result<Today, ApiError> {
        let query = optional(&[("date", date)]);
        let mut today: Today = self.request(Method::Get, "/today", &query, NO_BODY).await?;
        today.events = self.open_events(today.events);
        Ok(today)
    }

    /// `GET /search?q=`; sealed page titles come opened. While the
    /// workspace encrypts its notes the server cannot read their text, so
    /// the notes this device holds open that match are added.
    pub async fn search(&self, q: &str) -> Result<Search, ApiError> {
        let mut found: Search = self
            .request(Method::Get, "/search", &[("q", q)], NO_BODY)
            .await?;
        found.pages = found
            .pages
            .into_iter()
            .map(|p| self.open_found(p))
            .collect();
        if !matches!(self.page_encryption(), Encryption::Plain) {
            let known: HashSet<String> = found.pages.iter().map(|p| p.fields.id.clone()).collect();
            let here = self.search_here(q).pages;
            found
                .pages
                .extend(here.into_iter().filter(|p| !known.contains(&p.fields.id)));
        }
        Ok(found)
    }

    /// What `GET /search` answers, from the records on this device: notes
    /// by title and body, newest first; tasks by title and notes; projects
    /// and routines by name. Archived notes, projects and routines are left
    /// out. The match ignores case; an empty query matches nothing.
    pub fn search_here(&self, q: &str) -> Search {
        let needle = q.trim().to_lowercase();
        let hit = |text: Option<&str>| {
            !needle.is_empty() && text.is_some_and(|t| t.to_lowercase().contains(&needle))
        };
        let mut pages: Vec<NotePage> = self
            .pages()
            .into_iter()
            .filter(|p| p.is_note() && p.fields.archived_at.is_none())
            .filter(|p| hit(p.title()) || hit(p.body()))
            .collect();
        pages.sort_by(|a, b| b.fields.updated_at.cmp(&a.fields.updated_at));
        Search {
            query: q.trim().to_string(),
            pages: pages
                .into_iter()
                .map(|p| FoundPage {
                    title: FoundTitle::Plain(p.title().unwrap_or_default().to_string()),
                    fields: p.fields,
                })
                .collect(),
            tasks: self
                .tasks()
                .into_iter()
                .filter(|t| hit(Some(&t.title)) || hit(Some(&t.notes)))
                .collect(),
            projects: self
                .projects()
                .into_iter()
                .filter(|p| p.archived_at.is_none() && hit(Some(&p.name)))
                .collect(),
            routines: self
                .routines()
                .into_iter()
                .filter(|r| r.archived_at.is_none() && hit(Some(&r.name)))
                .collect(),
        }
    }

    /// `GET /report`: the week holding `date`, or this week.
    pub async fn week_report(&self, date: Option<&str>) -> Result<Report, ApiError> {
        let query = optional(&[("date", date)]);
        self.request(Method::Get, "/report", &query, NO_BODY).await
    }

    pub async fn onboarding(&self) -> Result<Onboarding, ApiError> {
        self.request(Method::Get, "/onboarding", &[], NO_BODY).await
    }

    pub async fn update_onboarding(
        &self,
        update: &OnboardingUpdate,
    ) -> Result<Onboarding, ApiError> {
        self.request(Method::Patch, "/onboarding", &[], Some(update))
            .await
    }
}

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
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Account {
    pub id: String,
    pub name: String,
    pub onboarded: bool,
    /// Every preference with its value or default. Some (layouts, theme
    /// tokens) are the clients' own shapes, so they stay JSON.
    pub preferences: Map<String, Value>,
}

/// `PATCH /me`: the preferences to change.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct MeUpdate {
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

/// `PATCH /onboarding`: saves one step ("workday", "look" or "first").
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct OnboardingUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    /// The step to resume at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferences: Option<Map<String, Value>>,
    /// The "first" step: up to five project names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<String>>,
    /// The "first" step: add the starter pages and tasks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starter: Option<bool>,
    /// Saves the first step's answers, whatever `step` is; the server keeps
    /// the saved value of a key left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers: Option<OnboardingAnswers>,
}

/// `GET /today`.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Today {
    pub date: String,
    pub scheduled: Vec<Task>,
    pub due: Vec<Task>,
    pub overdue: Vec<Task>,
    pub events: Vec<CalendarEvent>,
    pub routines: Vec<Routine>,
    pub inbox_count: i64,
    pub next_task: Option<Task>,
}

/// `GET /search?q=`. A list the token cannot read is empty.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Search {
    pub query: String,
    pub pages: Vec<FoundPage>,
    pub tasks: Vec<Task>,
    pub projects: Vec<Project>,
    pub routines: Vec<Routine>,
}

/// `GET /report?date=`: the week around `date`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Report {
    pub week: Week,
    pub empty: bool,
    pub focus_minutes: i64,
    pub flow_sessions: i64,
    pub tasks_done: i64,
    /// Percent of the week's work hours spent in flow sessions.
    pub flow_efficiency: i64,
    pub routines_finished: i64,
    /// The day with the most focus, if any.
    pub peak_day: Option<String>,
    pub by_day: Vec<ReportDay>,
    pub by_project: Vec<ReportProject>,
    pub routine_runs: Vec<ReportRun>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Week {
    pub start: String,
    pub end: String,
    pub previous: String,
    pub next: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReportDay {
    pub date: String,
    pub focus_minutes: i64,
    pub flow_sessions: i64,
    pub tasks_done: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReportProject {
    /// "No project" for tasks without one.
    pub name: String,
    pub minutes: i64,
    pub tasks: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReportRun {
    pub id: String,
    pub routine_id: String,
    pub name: String,
    pub icon: Option<String>,
    pub finished_at: Option<String>,
    pub actual_seconds: i64,
}
