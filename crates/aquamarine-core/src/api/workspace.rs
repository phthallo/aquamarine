//! The signed-in workspace: /me, /onboarding, /today, /search and /report.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::calendar::CalendarEvent;
use super::pages::FoundPage;
use super::projects::Project;
use super::routines::Routine;
use super::tasks::Task;
use super::{AccountRef, NO_BODY, optional};
use crate::store::{ApiError, Clock, Keys, Method, Storage, Store, Transport};

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// `GET /today`, for `date` or today; sealed events come opened.
    pub async fn today(&self, date: Option<&str>) -> Result<Today, ApiError> {
        let query = optional(&[("date", date)]);
        let mut today: Today = self.request(Method::Get, "/today", &query, NO_BODY).await?;
        today.events = self.open_events(today.events);
        Ok(today)
    }

    /// `GET /search?q=`; sealed page titles come opened.
    pub async fn search(&self, q: &str) -> Result<Search, ApiError> {
        let mut found: Search = self
            .request(Method::Get, "/search", &[("q", q)], NO_BODY)
            .await?;
        found.pages = found
            .pages
            .into_iter()
            .map(|p| self.open_found(p))
            .collect();
        Ok(found)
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
    /// The newest change feed id; a client that starts from here has seen
    /// everything before it.
    pub cursor: i64,
    /// Tag name to color, for tags not "gray".
    pub tag_colors: Map<String, Value>,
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
