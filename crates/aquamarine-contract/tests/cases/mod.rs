//! The cases, one module per group of routes that moves to Rust together
//! (see docs/server-routes.md). A case's name starts with its module.
mod about;
mod activity;
mod agent_access;
mod agent_asks;
mod agent_instructions;
mod agents;
mod agents_done;
mod ai;
mod ai_honest_reply;
mod ai_records;
mod asked_twice;
mod asks;
mod attachments;
mod audience_agents;
mod auth;
mod authenticator;
mod browser;
mod calendar;
mod capture_requests;
mod capture_token;
mod changes_since;
mod channels;
mod collections;
mod context;
mod corrections;
mod deleted_items;
mod device;
mod device_records;
mod diagnostics;
mod existing_records;
mod extensions;
mod fact_doubts;
mod fact_look;
mod fact_tidy;
mod focus;
mod goal_keeper;
mod identity;
mod ink;
mod integrations;
mod interrupted_runs;
mod journal;
mod keys;
mod left_off;
mod live;
mod mail;
mod marks;
mod mcp;
mod meaning;
mod meetings;
mod member_questions;
mod memory;
mod memory_tidy;
mod moved_dates;
mod near_tasks;
mod note_conflicts;
mod notes_agents;
mod notifications;
mod old_instructions;
mod pages;
mod past_failures;
mod people_pages;
mod presence;
mod projects;
mod published;
mod push;
mod recurring;
mod repeated_creates;
mod reports;
mod research;
mod resurfacing;
mod retries;
mod reviewer;
mod routines;
mod runner;
mod runs_on_auto;
mod saved_views;
mod scenarios;
mod sealed;
mod search_first;
mod service_jobs;
mod services;
mod settings;
mod settled_questions;
mod sheets;
mod signin;
mod site;
mod slack;
mod sources;
mod sync;
mod sync_retries;
mod task_agents;
mod tasks;
mod thinking;
mod view_feeds;
mod web;
mod whats_new;
mod workflow_draft;
mod workflow_notices;
mod workflow_requests;
mod workflow_versions;
mod working;
mod workspace;

pub use aquamarine_contract::runs::run_job;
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
        saved_views::CASES,
        view_feeds::CASES,
        pages::CASES,
        presence::CASES,
        context::CASES,
        corrections::CASES,
        marks::CASES,
        notes_agents::CASES,
        reports::CASES,
        meetings::CASES,
        member_questions::CASES,
        asks::CASES,
        memory::CASES,
        memory_tidy::CASES,
        note_conflicts::CASES,
        old_instructions::CASES,
        fact_doubts::CASES,
        fact_look::CASES,
        fact_tidy::CASES,
        goal_keeper::CASES,
        ink::CASES,
        attachments::CASES,
        calendar::CASES,
        routines::CASES,
        focus::CASES,
        extensions::CASES,
        collections::CASES,
        settings::CASES,
        settled_questions::CASES,
        sheets::CASES,
        agent_access::CASES,
        agent_asks::CASES,
        agent_instructions::CASES,
        agents::CASES,
        agents_done::CASES,
        reviewer::CASES,
        integrations::CASES,
        signin::CASES,
        site::CASES,
        published::CASES,
        ai::CASES,
        ai_honest_reply::CASES,
        ai_records::CASES,
        asked_twice::CASES,
        moved_dates::CASES,
        near_tasks::CASES,
        capture_requests::CASES,
        capture_token::CASES,
        changes_since::CASES,
        channels::CASES,
        journal::CASES,
        browser::CASES,
        keys::CASES,
        meaning::CASES,
        live::CASES,
        sealed::CASES,
        runner::CASES,
        mcp::CASES,
        sync::CASES,
        diagnostics::CASES,
        recurring::CASES,
        notifications::CASES,
        push::CASES,
        web::CASES,
        about::CASES,
        activity::CASES,
        working::CASES,
        workflow_draft::CASES,
        workflow_notices::CASES,
        workflow_requests::CASES,
        workflow_versions::CASES,
        device_records::CASES,
        runs_on_auto::CASES,
        device::CASES,
        research::CASES,
        task_agents::CASES,
        resurfacing::CASES,
        people_pages::CASES,
        existing_records::CASES,
        repeated_creates::CASES,
        identity::CASES,
        deleted_items::CASES,
        audience_agents::CASES,
        search_first::CASES,
        slack::CASES,
        mail::CASES,
        sources::CASES,
        left_off::CASES,
        service_jobs::CASES,
        services::CASES,
        sync_retries::CASES,
        thinking::CASES,
        whats_new::CASES,
        interrupted_runs::CASES,
        retries::CASES,
        past_failures::CASES,
        scenarios::CASES,
    ]
    .into_iter()
    .flat_map(|cases| cases.iter().copied())
    .collect()
}

/// Sends `request` while another connection holds row `id` of `table`, and
/// runs `change` (with `$1` the id) on that connection once the request
/// waits for the row: another member's save landing between the route's
/// read and its write.
pub fn meanwhile<T: Send>(
    env: &Env,
    table: &str,
    id: &str,
    change: &str,
    request: impl FnOnce() -> Result<T, String> + Send,
) -> Result<T, String> {
    let id = uuid::Uuid::parse_str(id).map_err(|e| e.to_string())?;
    let mut tx = env.begin()?;
    let lock = format!("SELECT 1 FROM {table} WHERE id = $1 FOR UPDATE");
    env.exec_in(&mut tx, sqlx::query(&lock).bind(id))?;
    std::thread::scope(|scope| {
        let sent = scope.spawn(request);
        // Dropping the transaction on a failure lets the request go on.
        let changed = (move || {
            env.wait_for_lock_of(&mut tx)?;
            env.exec_in(&mut tx, sqlx::query(change).bind(id))?;
            env.commit(tx)
        })();
        let answer = sent
            .join()
            .map_err(|_| "the request panicked".to_string())?;
        changed.and(answer)
    })
}

/// Sends `first`, which comes to wait for task `id`, and then `second`, and
/// lets go of the task once `second` waits as well or has its answer: two
/// requests that lock the same tasks in different orders end in a deadlock.
pub fn crossed<A: Send, B: Send>(
    env: &Env,
    id: &str,
    first: impl FnOnce() -> Result<A, String> + Send,
    second: impl FnOnce() -> Result<B, String> + Send,
) -> Result<(A, B), String> {
    crossed_on(env, "tasks", id, first, second)
}

/// [`crossed`] on row `id` of `table`.
pub fn crossed_on<A: Send, B: Send>(
    env: &Env,
    table: &str,
    id: &str,
    first: impl FnOnce() -> Result<A, String> + Send,
    second: impl FnOnce() -> Result<B, String> + Send,
) -> Result<(A, B), String> {
    let id = uuid::Uuid::parse_str(id).map_err(|e| e.to_string())?;
    let mut tx = env.begin()?;
    let lock = format!("SELECT 1 FROM {table} WHERE id = $1 FOR UPDATE");
    env.exec_in(&mut tx, sqlx::query(&lock).bind(id))?;
    std::thread::scope(|scope| {
        let first = scope.spawn(first);
        let waits = env.wait_for_lock_of(&mut tx);
        let second = scope.spawn(second);
        // Dropping the transaction on a failure lets both go on.
        let waits = waits.and_then(|()| {
            while !second.is_finished() && env.waiting_behind(&mut tx)? < 2 {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            env.commit(tx)
        });
        let panicked = |_| "a request panicked".to_string();
        let (first, second) = (first.join(), second.join());
        waits?;
        Ok((first.map_err(panicked)??, second.map_err(panicked)??))
    })
}

/// Today in UTC, the seeded workspaces' time zone.
pub fn today() -> chrono::NaiveDate {
    chrono::Utc::now().date_naive()
}

/// A trigger that runs `body` for each row a statement writes to, until this
/// is dropped: `on` is what comes after its name, up to `FOR EACH ROW`.
pub(super) struct Trigger<'a> {
    env: &'a Env,
    drop: String,
}

impl Drop for Trigger<'_> {
    fn drop(&mut self) {
        let _ = self.env.exec_script(&self.drop);
    }
}

pub(super) fn trigger<'a>(
    env: &'a Env,
    (name, table): (&str, &str),
    on: &str,
    body: &str,
) -> Result<Trigger<'a>, String> {
    let drop = format!("DROP TRIGGER IF EXISTS {name} ON {table}; ");
    env.exec_script(&format!(
        "{drop} CREATE OR REPLACE FUNCTION {name}() RETURNS trigger AS $$ BEGIN \
         {body} RETURN NEW; END $$ LANGUAGE plpgsql; \
         CREATE TRIGGER {name} {on} ON {table} FOR EACH ROW EXECUTE FUNCTION {name}();"
    ))?;
    Ok(Trigger { env, drop })
}

/// Runs `change` as soon as `action` is marked as being saved, just before
/// its service is called.
fn once_marked<'a>(
    env: &'a Env,
    name: &str,
    action: uuid::Uuid,
    change: &str,
) -> Result<Trigger<'a>, String> {
    trigger(
        env,
        (name, "ai_actions"),
        "AFTER UPDATE OF send_started_at",
        &format!(
            "IF NEW.id = '{action}' AND NEW.send_started_at > (now() AT TIME ZONE 'utc') - \
             interval '1 minute' AND NEW.error IS NULL THEN {change} END IF;"
        ),
    )
}

/// The member disconnects `server` just before the call of `action`.
pub(super) fn disconnected_meanwhile(
    env: &Env,
    server: uuid::Uuid,
    action: uuid::Uuid,
) -> Result<Trigger<'_>, String> {
    let name = format!("contract_disconnect_{}", action.simple());
    let change = format!(
        "UPDATE ai_actions SET status = 'rejected' WHERE id = NEW.id; \
         DELETE FROM remote_mcp_servers WHERE id = '{server}';"
    );
    once_marked(env, &name, action, &change)
}

/// Reading `server` fails just before the call of `action`, until this is
/// dropped.
pub(super) fn unreadable_server(
    env: &Env,
    server: uuid::Uuid,
    action: uuid::Uuid,
) -> Result<Trigger<'_>, String> {
    let name = format!("contract_unreadable_{}", action.simple());
    let change =
        format!("UPDATE remote_mcp_servers SET oauth_tokens = 'unreadable' WHERE id = '{server}';");
    let mut broken = once_marked(env, &name, action, &change)?;
    broken.drop +=
        &format!("UPDATE remote_mcp_servers SET oauth_tokens = NULL WHERE id = '{server}';");
    Ok(broken)
}
