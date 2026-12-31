//! The jobs the queue runs, by the Rails class name each replaces, and the
//! recurring ones from config/recurring.yml.
use std::time::Duration;

use serde_json::Value;
use sqlx::PgPool;

use crate::queue::{Failure, GaveUp, boxed};
use crate::routes::{self, ai};
use crate::{integrations, mailer, reports, webhooks};

pub(crate) const DELIVER_WEBHOOK: &str = "DeliverWebhookJob";
pub(crate) const PUSH: &str = "Integrations::PushJob";
pub(crate) const SYNC: &str = "Integrations::SyncJob";
pub(crate) const SYNC_ALL: &str = "Integrations::SyncAllJob";
pub(crate) const PROCESS_INBOUND: &str = "Integrations::ProcessInboundEventJob";
/// Not from Rails: fetches one calendar feed.
pub(crate) const FEED_SYNC: &str = "CalendarFeedSyncJob";
pub(crate) const AI_RUN: &str = "Ai::RunJob";
pub(crate) const DAILY_REPORT: &str = "DailyReportJob";
pub(crate) const WEEKLY_REPORT: &str = "WeeklyReportJob";
pub(crate) const SESSION_CLEANUP: &str = "SessionCleanupJob";
pub(crate) const CHECK_PUBLISHING_DOMAIN: &str = "CheckPublishingDomainJob";
/// Not from Rails: starts the workflows whose time has come.
pub(crate) const WORKFLOWS_DUE: &str = "WorkflowsDueJob";
/// Not from Rails: runs a workflow run that failed on a provider error that
/// may pass, or because the server stopped, once more, 5 minutes later.
pub(crate) const WORKFLOW_RETRY: &str = "WorkflowRetryJob";
/// [`WORKFLOW_RETRY`] of a run with finished steps, which a server that can't
/// go on after them would do again: it fails a kind it doesn't know.
pub(crate) const WORKFLOW_GO_ON: &str = "WorkflowGoOnJob";
/// Not from Rails: sends the task reminders whose time has come.
pub(crate) const REMINDERS_DUE: &str = "RemindersDueJob";
/// Not from Rails: sends one notification to one device.
pub(crate) const PUSH_NOTIFICATION: &str = "PushDeliveryJob";
/// Not from Rails: auto-extends focus sessions whose time ran out.
pub(crate) const FOCUS_EXTEND_DUE: &str = "FocusExtendDueJob";
/// Not from Rails: saves agents' changes held while their record was in use.
pub(crate) const HELD_DUE: &str = "AgentPendingJob";
/// Not from Rails: writes the agents' weekly report on Sunday evening.
pub(crate) const AGENTS_WEEKLY: &str = "AgentsWeeklyJob";
/// Not from Rails: asks the Reviewer's model whether two overlapping
/// change sets should be decided together.
pub(crate) const REVIEW_OVERLAP: &str = "ReviewOverlapJob";
/// Not from Rails: proposes new instructions for a workflow whose changes
/// the member keeps dismissing.
pub(crate) const SELF_TUNE: &str = "SelfTuneJob";
/// Not from Rails: offers Auto for an agent whose changes the member
/// accepts every time.
pub(crate) const AUTO_OFFER: &str = "AutoOfferJob";
/// Not from Rails: offers to always allow a service's tool whose changes the
/// member accepts every time.
pub(crate) const TOOL_OFFER: &str = "ToolOfferJob";
/// Not from Rails: corrects the unread notifications of a workflow whose
/// changes were decided. Migration 20261224090000 also queues it by name.
pub(crate) const WORKFLOW_NOTICES: &str = "WorkflowNoticesJob";
/// Not from Rails: the server stats page's daily counts.
pub(crate) const INSTANCE_STATS: &str = "InstanceStatsJob";
/// Not from Rails: asks the model for a browser task's next actions.
pub(crate) const BROWSER_TURN: &str = "BrowserTurnJob";
/// Not from Rails: ends the browser tasks whose time is up.
pub(crate) const BROWSER_DUE: &str = "BrowserDueJob";
/// Not from Rails: queues a look for moments to ask each member about.
pub(crate) const ASKS_DUE: &str = "AsksDueJob";
/// Not from Rails: looks for moments to ask one member about.
pub(crate) const ASK_LOOK: &str = "AskLookJob";
/// Not from Rails: queues a look for a question about each member who is due.
pub(crate) const MEMBER_QUESTIONS_DUE: &str = "MemberQuestionsDueJob";
/// Not from Rails: looks for one question about a member.
pub(crate) const MEMBER_QUESTION: &str = "MemberQuestionJob";
/// Not from Rails: queues a pass over the Memory note of each member who has
/// tidy-ups on.
pub(crate) const MEMORY_TIDY_DUE: &str = "MemoryTidyDueJob";
/// Not from Rails: looks for lines of one Memory note to tidy up.
pub(crate) const MEMORY_TIDY: &str = "MemoryTidyJob";
/// Not from Rails: queues a look for notes that contradict each other for each
/// member who has that on.
pub(crate) const NOTE_CONFLICTS_DUE: &str = "NoteConflictsDueJob";
/// Not from Rails: looks for lines that a newer note of one member contradicts.
pub(crate) const NOTE_CONFLICTS: &str = "NoteConflictsJob";
/// Not from Rails: queues a look for facts for each member who has that on.
pub(crate) const FACT_LOOK_DUE: &str = "FactLookDueJob";
/// Not from Rails: asks one member's model for facts in their notes.
pub(crate) const FACT_LOOK: &str = "FactLookJob";
/// Not from Rails: reads what the lines of edited notes state.
pub(crate) const FACTS: &str = "FactsJob";
/// Not from Rails: what follows once an agent's change of a collection made
/// without an extension, or its Undo, is saved.
pub(crate) const COLLECTION_CHANGED: &str = "CollectionChangedJob";
/// `deliver_later` of each mailer method.
pub(crate) const MAGIC_LINK_MAIL: &str = "MagicLinkMailer#sign_in";
pub(crate) const INVITATION_MAIL: &str = "InvitationMailer#invite";
pub(crate) const DAILY_REPORT_MAIL: &str = "ReportMailer#daily";
pub(crate) const WEEKLY_REPORT_MAIL: &str = "ReportMailer#weekly";

/// How long a job of `kind` may run before the queue stops it.
pub(crate) fn timeout(kind: &str) -> Duration {
    let minutes = match kind {
        MAGIC_LINK_MAIL | INVITATION_MAIL | DAILY_REPORT_MAIL | WEEKLY_REPORT_MAIL => 2,
        CHECK_PUBLISHING_DOMAIN => 2,
        // Four HTTP phases of up to a minute each.
        DELIVER_WEBHOOK => 5,
        PUSH | SYNC | PROCESS_INBOUND => 5,
        // The run page calls a run stale after `STALE_AFTER_MINUTES` (15).
        AI_RUN => 15,
        BROWSER_TURN => 10,
        SYNC_ALL | DAILY_REPORT | WEEKLY_REPORT | SESSION_CLEANUP => 15,
        _ => 5,
    };
    Duration::from_secs(minutes * 60)
}

/// Runs one job.
pub(crate) async fn perform(pool: &PgPool, kind: &str, args: Value) -> Result<(), Failure> {
    let args = &args;
    let job = match kind {
        DELIVER_WEBHOOK => boxed(|| webhooks::deliver(pool, args)),
        PUSH => boxed(|| integrations::push(pool, args)),
        SYNC => boxed(|| integrations::sync(pool, args)),
        SYNC_ALL => boxed(|| integrations::sync_all(pool)),
        PROCESS_INBOUND => boxed(|| integrations::process_inbound(pool, args)),
        FEED_SYNC => boxed(|| integrations::feeds::perform(pool, args)),
        AI_RUN => boxed(|| ai::agent::perform_job(pool, args)),
        DAILY_REPORT => boxed(|| reports::daily(pool, args)),
        WEEKLY_REPORT => boxed(|| reports::weekly(pool, args)),
        SESSION_CLEANUP => boxed(|| session_cleanup(pool)),
        CHECK_PUBLISHING_DOMAIN => boxed(|| routes::publishing_domains::perform_check(pool, args)),
        WORKFLOWS_DUE => boxed(|| routes::workflows::run_due(pool, args)),
        WORKFLOW_RETRY | WORKFLOW_GO_ON => boxed(|| routes::workflows::retry(pool, args)),
        REMINDERS_DUE => boxed(|| crate::reminders::send_due(pool)),
        PUSH_NOTIFICATION => boxed(|| crate::push::deliver(pool, args)),
        FOCUS_EXTEND_DUE => boxed(|| routes::focus::extend_due(pool)),
        HELD_DUE => boxed(|| ai::etiquette::save_held(pool)),
        AGENTS_WEEKLY => boxed(|| routes::agent_report::write_due(pool)),
        REVIEW_OVERLAP => boxed(|| ai::reviewer::merge_overlap(pool, args)),
        SELF_TUNE => boxed(|| ai::self_tuning::tune(pool, args)),
        AUTO_OFFER => boxed(|| ai::auto_offer::offer(pool, args)),
        COLLECTION_CHANGED => boxed(|| routes::collections::tidy(pool, args)),
        TOOL_OFFER => boxed(|| ai::tool_offer::offer(pool, args)),
        WORKFLOW_NOTICES => boxed(|| routes::workflow_notices::perform(pool, args)),
        INSTANCE_STATS => boxed(|| crate::instance_stats::nightly(pool)),
        BROWSER_TURN => boxed(|| ai::browser::perform(pool, args)),
        BROWSER_DUE => boxed(|| ai::browser::sweep(pool)),
        ASKS_DUE => boxed(|| routes::asks::look::queue_due(pool)),
        ASK_LOOK => boxed(|| routes::asks::look::look(pool, args)),
        MEMBER_QUESTIONS_DUE => boxed(|| ai::member_questions::queue_due(pool)),
        MEMBER_QUESTION => boxed(|| ai::member_questions::ask(pool, args)),
        MEMORY_TIDY_DUE => boxed(|| ai::memory_tidy::queue_due(pool)),
        MEMORY_TIDY => boxed(|| ai::memory_tidy::tidy(pool, args)),
        NOTE_CONFLICTS_DUE => boxed(|| ai::note_conflicts::queue_due(pool)),
        NOTE_CONFLICTS => boxed(|| ai::note_conflicts::look(pool, args)),
        FACT_LOOK_DUE => boxed(|| ai::fact_look::queue_due(pool)),
        FACT_LOOK => boxed(|| ai::fact_look::look(pool, args)),
        FACTS => boxed(|| routes::facts::read_due(pool)),
        MAGIC_LINK_MAIL | INVITATION_MAIL | DAILY_REPORT_MAIL | WEEKLY_REPORT_MAIL => {
            boxed(|| mailer::deliver(pool, kind, args))
        }
        _ => return Err(Failure::Fail(format!("unknown job {kind}"))),
    };
    job.await
}

/// What a job that failed for good leaves behind (Solid Queue's failed
/// execution, plus the job's own clean-up).
pub(crate) async fn discarded(pool: &PgPool, kind: &str, args: &Value, why: GaveUp) {
    match kind {
        AI_RUN => ai::agent::discarded(pool, args, why).await,
        BROWSER_TURN => ai::browser::discarded(pool, args).await,
        _ => {}
    }
}

/// `SessionCleanupJob`, plus the tokens of outside agents left unused, the queue's failed jobs after 30 days, a
/// notification 30 days after every member it is for has read it, every
/// notification after 90, the record of a sent report after 30, an
/// invitation mail, which only counts for an hour, after a day, the
/// record of a journal entry once it can't be sent again, what AI runs left
/// off after 14, what Undo of a delete needed of merged records after a day,
/// the key of an `aq wait` after 7 without use, a deleted task or event after 30,
/// and what was removed from
/// collections made without an extension after 30.
async fn session_cleanup(pool: &PgPool) -> Result<(), Failure> {
    crate::routes::ai::sources::clean_up(pool).await?;
    let now = crate::time::now();
    let day = chrono::TimeDelta::days(1);
    let browser = now - crate::auth::BROWSER_LIFETIME;
    let idle = &format!("DELETE FROM sessions WHERE {}", crate::auth::IDLE_SQL);
    let statements: [(&str, chrono::NaiveDateTime); 20] = [
        // The words of the cards, once no Undo needs them.
        (
            "UPDATE asks SET card = NULL WHERE card IS NOT NULL AND created_at < $1",
            now - day * 30,
        ),
        ("DELETE FROM invitation_mails WHERE sent_at < $1", now - day),
        (
            "DELETE FROM sessions WHERE kind = 'browser' AND created_at < $1",
            browser,
        ),
        (idle, now),
        ("DELETE FROM magic_links WHERE expires_at < $1", now - day),
        (
            "DELETE FROM pending_sign_ins WHERE expires_at < $1",
            now - day,
        ),
        (
            "DELETE FROM inbound_events WHERE created_at < $1",
            now - day * 30,
        ),
        ("DELETE FROM changes WHERE created_at < $1", now - day * 90),
        (
            "DELETE FROM deleted_outside WHERE created_at < $1",
            now - day * 90,
        ),
        (
            "DELETE FROM event_reminder_choices c WHERE c.updated_at < $1 \
             AND NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.id = c.event_id) \
             AND NOT EXISTS (SELECT 1 FROM changes d WHERE d.account_id = c.account_id \
               AND d.record_id = c.event_id AND d.action = 'deleted' AND d.created_at >= $1)",
            now - day * 90,
        ),
        (
            "DELETE FROM report_deliveries WHERE created_at < $1",
            now - day * 30,
        ),
        (
            "DELETE FROM queue_jobs WHERE failed_at < $1",
            now - day * 30,
        ),
        (
            "DELETE FROM notifications n WHERE NOT EXISTS (SELECT 1 FROM memberships m \
             WHERE m.account_id = n.account_id AND (n.user_id IS NULL OR m.user_id = n.user_id) \
             AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id \
             AND r.user_id = m.user_id AND r.read_at < $1))",
            now - day * 30,
        ),
        (
            "DELETE FROM notifications WHERE created_at < $1",
            now - day * 90,
        ),
        (
            "DELETE FROM journal_entries WHERE created_at < $1",
            now - crate::routes::journal::KEPT,
        ),
        (
            "DELETE FROM left_off_items WHERE created_at < $1",
            now - ai::left_off::KEPT,
        ),
        (
            crate::routes::identity::deleted::CLEAN_UP,
            now - crate::routes::identity::deleted::KEPT,
        ),
        (
            "DELETE FROM deleted_items WHERE deleted_at < $1",
            now - crate::routes::deleted_items::KEPT,
        ),
        // A day late, as a day starts up to 12 hours after UTC's.
        ("DELETE FROM need_snoozes WHERE back_on < $1", now - day),
        (
            "DELETE FROM channel_waiters WHERE used_at < $1",
            now - day * 7,
        ),
    ];
    for (sql, before) in statements {
        sqlx::query(sql).bind(before).execute(pool).await?;
    }
    crate::routes::channels::waiters::clear_subagents(pool).await?;
    crate::routes::pages::publications::clear_expired(pool).await?;
    crate::signups::clean_up(pool).await?;
    crate::routes::collections::clean_up(pool).await?;
    Ok(())
}
