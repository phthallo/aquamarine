//! The cases, one module per group of routes that moves to Rust together
//! (see docs/server-routes.md). A case's name starts with its module.
mod ai;
mod attachments;
mod auth;
mod authenticator;
mod calendar;
mod diagnostics;
mod extensions;
mod focus;
mod integrations;
mod keys;
mod mcp;
mod pages;
mod projects;
mod published;
mod routines;
mod runner;
mod sealed;
mod settings;
mod signin;
mod site;
mod sync;
mod tasks;
mod workspace;

use aquamarine_contract::{Env, Outcome};

#[derive(Clone, Copy)]
pub struct Case {
    pub name: &'static str,
    pub run: fn(&Env) -> Outcome,
}

pub const fn case(name: &'static str, run: fn(&Env) -> Outcome) -> Case {
    Case { name, run }
}

pub fn all() -> Vec<Case> {
    [
        auth::CASES,
        workspace::CASES,
        projects::CASES,
        tasks::CASES,
        pages::CASES,
        attachments::CASES,
        calendar::CASES,
        routines::CASES,
        focus::CASES,
        extensions::CASES,
        settings::CASES,
        integrations::CASES,
        signin::CASES,
        site::CASES,
        published::CASES,
        ai::CASES,
        keys::CASES,
        sealed::CASES,
        runner::CASES,
        mcp::CASES,
        sync::CASES,
        diagnostics::CASES,
    ]
    .into_iter()
    .flat_map(|cases| cases.iter().copied())
    .collect()
}

/// Today in UTC, the seeded workspaces' time zone.
pub fn today() -> chrono::NaiveDate {
    chrono::Utc::now().date_naive()
}
