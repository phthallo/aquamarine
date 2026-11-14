//! The cases, one module per group of routes that moves to Rust together
//! (see docs/server-routes.md). A case's name starts with its module.
mod ai;
mod auth;
mod authenticator;
mod calendar;
mod extensions;
mod focus;
mod integrations;
mod keys;
mod mcp;
mod pages;
mod projects;
mod published;
mod routines;
mod sealed;
mod settings;
mod signin;
mod site;
mod tasks;
mod workspace;

use aquamarine_contract::{Env, Outcome};

#[derive(Clone, Copy)]
pub struct Case {
    pub name: &'static str,
    pub run: fn(&Env) -> Outcome,
    /// Checks a fix to a Rails bug, so a run against Rails skips it.
    pub rust_only: bool,
}

pub const fn case(name: &'static str, run: fn(&Env) -> Outcome) -> Case {
    Case {
        name,
        run,
        rust_only: false,
    }
}

pub const fn rust_only(name: &'static str, run: fn(&Env) -> Outcome) -> Case {
    Case {
        name,
        run,
        rust_only: true,
    }
}

pub fn all() -> Vec<Case> {
    [
        auth::CASES,
        workspace::CASES,
        projects::CASES,
        tasks::CASES,
        pages::CASES,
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
        mcp::CASES,
    ]
    .into_iter()
    .flat_map(|cases| cases.iter().copied())
    .collect()
}

/// Today in UTC, the seeded workspaces' time zone.
pub fn today() -> chrono::NaiveDate {
    chrono::Utc::now().date_naive()
}
