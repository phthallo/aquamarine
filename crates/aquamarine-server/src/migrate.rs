//! The server's schema, applied at start. Each file's version goes into
//! `schema_migrations` once it has run, so it runs once per database.
use sqlx::{PgPool, Postgres, Transaction};

/// Versioned SQL files in `migrations/`, oldest first.
const MIGRATIONS: &[(&str, &str)] = &[
    (
        "20261114110000",
        include_str!("../migrations/20261114110000_create_baseline.sql"),
    ),
    (
        "20261114120000",
        include_str!("../migrations/20261114120000_create_queue_jobs.sql"),
    ),
    (
        "20261115100000",
        include_str!("../migrations/20261115100000_add_ai_instructions_to_users.sql"),
    ),
    (
        "20261115110000",
        include_str!("../migrations/20261115110000_add_loaded_tools_to_ai_runs.sql"),
    ),
    (
        "20261115120000",
        include_str!("../migrations/20261115120000_add_onboarding_answers_to_accounts.sql"),
    ),
    (
        "20261115130000",
        include_str!("../migrations/20261115130000_add_jev_api_key_to_users.sql"),
    ),
    (
        "20261115140000",
        include_str!("../migrations/20261115140000_add_decision_model_to_users.sql"),
    ),
    (
        "20261116153000",
        include_str!("../migrations/20261116153000_add_blocks_to_ai_runs.sql"),
    ),
    (
        "20261116170000",
        include_str!("../migrations/20261116170000_create_suggestion_decisions.sql"),
    ),
    (
        "20261116190000",
        include_str!("../migrations/20261116190000_create_page_ai_comments.sql"),
    ),
    (
        "20261117070000",
        include_str!("../migrations/20261117070000_allow_check_suggestion_decisions.sql"),
    ),
    (
        "20261117150000",
        include_str!("../migrations/20261117150000_digest_session_tokens.sql"),
    ),
    (
        "20261117160000",
        include_str!("../migrations/20261117160000_add_ip_address_to_pending_sign_ins.sql"),
    ),
    (
        "20261118120000",
        include_str!("../migrations/20261118120000_add_timezone_to_calendar_events.sql"),
    ),
    (
        "20261118230000",
        include_str!("../migrations/20261118230000_add_description_to_calendar_events.sql"),
    ),
    (
        "20261127100000",
        include_str!("../migrations/20261127100000_add_source_anchor_to_tasks.sql"),
    ),
    (
        "20261127110000",
        include_str!("../migrations/20261127110000_add_created_by_to_tasks.sql"),
    ),
    (
        "20261203100000",
        include_str!("../migrations/20261203100000_drop_halfway_cue_and_sound_from_routines.sql"),
    ),
    (
        "20261203110000",
        include_str!("../migrations/20261203110000_add_preferences_to_memberships.sql"),
    ),
    (
        "20261203120000",
        include_str!("../migrations/20261203120000_add_repeat_from_completion_to_tasks.sql"),
    ),
    (
        "20261203130000",
        include_str!("../migrations/20261203130000_add_use_custom_css_to_publications.sql"),
    ),
    (
        "20261204100000",
        include_str!("../migrations/20261204100000_add_user_id_to_notifications.sql"),
    ),
    (
        "20261204110000",
        include_str!("../migrations/20261204110000_create_notification_reads.sql"),
    ),
    (
        "20261204120000",
        include_str!("../migrations/20261204120000_add_repeat_day_to_tasks.sql"),
    ),
    (
        "20261204200000",
        include_str!("../migrations/20261204200000_add_page_updated_at_to_ai_actions.sql"),
    ),
    (
        "20261204300000",
        include_str!("../migrations/20261204300000_index_deleted_changes_on_record_id.sql"),
    ),
    (
        "20261205100000",
        include_str!("../migrations/20261205100000_add_spawned_from_id_to_tasks.sql"),
    ),
    (
        "20261205120000",
        include_str!("../migrations/20261205120000_create_attachments.sql"),
    ),
    (
        "20261205130000",
        include_str!("../migrations/20261205130000_add_files_to_publications.sql"),
    ),
    (
        "20261206100000",
        include_str!("../migrations/20261206100000_add_series_to_calendar_events.sql"),
    ),
    (
        "20261206110000",
        include_str!("../migrations/20261206110000_index_changes_on_created_at.sql"),
    ),
    (
        "20261207100000",
        include_str!("../migrations/20261207100000_create_workflows.sql"),
    ),
    (
        "20261207110000",
        include_str!("../migrations/20261207110000_add_schedule_to_workflows.sql"),
    ),
    (
        "20261207120000",
        include_str!("../migrations/20261207120000_add_change_trigger_to_workflows.sql"),
    ),
    (
        "20261207130000",
        include_str!("../migrations/20261207130000_index_ai_actions_for_the_workflows_job.sql"),
    ),
    (
        "20261207140000",
        include_str!("../migrations/20261207140000_add_fixed_step_to_workflows.sql"),
    ),
    (
        "20261207150000",
        include_str!("../migrations/20261207150000_add_change_trigger_state_to_workflows.sql"),
    ),
    (
        "20261207160000",
        include_str!("../migrations/20261207160000_create_workflow_keys.sql"),
    ),
    (
        "20261207170000",
        include_str!("../migrations/20261207170000_bind_workflow_keys.sql"),
    ),
    (
        "20261208100000",
        include_str!("../migrations/20261208100000_seal_workflow_key_search.sql"),
    ),
    (
        "20261208120000",
        include_str!("../migrations/20261208120000_add_after_read_to_workflow_keys.sql"),
    ),
    (
        "20261208143000",
        include_str!("../migrations/20261208143000_add_ai_about_me_to_users.sql"),
    ),
    (
        "20261208190000",
        include_str!("../migrations/20261208190000_add_extension_and_device_to_workflows.sql"),
    ),
    (
        "20261208200000",
        include_str!("../migrations/20261208200000_add_read_on_device_to_ai_actions.sql"),
    ),
    (
        "20261208200100",
        include_str!("../migrations/20261208200100_add_extension_scopes_to_workflows.sql"),
    ),
    (
        "20261208210000",
        include_str!("../migrations/20261208210000_create_workflow_starts.sql"),
    ),
    (
        "20261208220000",
        include_str!("../migrations/20261208220000_add_conditions_to_workflows.sql"),
    ),
    (
        "20261208230000",
        include_str!(
            "../migrations/20261208230000_add_extension_collections_to_workflow_starts.sql"
        ),
    ),
    (
        "20261208235000",
        include_str!("../migrations/20261208235000_add_proposals_to_workflows.sql"),
    ),
    (
        "20261209000000",
        include_str!("../migrations/20261209000000_add_workflow_proposals_made.sql"),
    ),
    (
        "20261209010000",
        include_str!("../migrations/20261209010000_widen_workflow_change_start_index.sql"),
    ),
    (
        "20261209020000",
        include_str!("../migrations/20261209020000_create_report_deliveries.sql"),
    ),
    (
        "20261209030000",
        include_str!("../migrations/20261209030000_add_created_by_kind_to_tasks.sql"),
    ),
    (
        "20261209040000",
        include_str!("../migrations/20261209040000_add_wrong_guesses_to_magic_links.sql"),
    ),
    (
        "20261209050000",
        include_str!("../migrations/20261209050000_backfill_created_by_kind_on_tasks.sql"),
    ),
    (
        "20261209060000",
        include_str!("../migrations/20261209060000_add_mail_columns_to_invitations.sql"),
    ),
    (
        "20261209070000",
        include_str!("../migrations/20261209070000_add_state_to_report_deliveries.sql"),
    ),
    (
        "20261209083000",
        include_str!("../migrations/20261209083000_add_wait_reason_to_ai_actions.sql"),
    ),
    (
        "20261209090000",
        include_str!("../migrations/20261209090000_create_invitation_mails.sql"),
    ),
    (
        "20261209091000",
        include_str!("../migrations/20261209091000_add_pending_digest_to_magic_links.sql"),
    ),
    (
        "20261209092000",
        include_str!("../migrations/20261209092000_add_writer_to_changes.sql"),
    ),
    (
        "20261209093000",
        include_str!("../migrations/20261209093000_create_workflow_clients.sql"),
    ),
    (
        "20261209094000",
        include_str!("../migrations/20261209094000_create_workflow_integrations.sql"),
    ),
    (
        "20261209095000",
        include_str!("../migrations/20261209095000_keep_invitation_mails_of_deleted_users.sql"),
    ),
    (
        "20261209096000",
        include_str!("../migrations/20261209096000_add_limited_budget_to_workflows.sql"),
    ),
    (
        "20261209100000",
        include_str!("../migrations/20261209100000_add_capabilities_to_sessions.sql"),
    ),
    (
        "20261209120000",
        include_str!(
            "../migrations/20261209120000_add_workflow_fallback_notified_at_to_memberships.sql"
        ),
    ),
    (
        "20261209140000",
        include_str!("../migrations/20261209140000_add_save_after_read_to_workflows.sql"),
    ),
    (
        "20261209150000",
        include_str!("../migrations/20261209150000_add_link_wrong_guesses_to_magic_links.sql"),
    ),
    (
        "20261209160000",
        include_str!("../migrations/20261209160000_add_interactive_to_sessions.sql"),
    ),
    (
        "20261211100000",
        include_str!("../migrations/20261211100000_add_reminders_to_tasks.sql"),
    ),
    (
        "20261211110000",
        include_str!("../migrations/20261211110000_create_page_versions.sql"),
    ),
    (
        "20261211130000",
        include_str!("../migrations/20261211130000_create_calendar_feeds.sql"),
    ),
    (
        "20261211140000",
        include_str!("../migrations/20261211140000_allow_value_suggestion_decisions.sql"),
    ),
    (
        "20261211170000",
        include_str!("../migrations/20261211170000_add_extension_id_to_tasks.sql"),
    ),
    (
        "20261212150000",
        include_str!("../migrations/20261212150000_add_edited_at_to_pages.sql"),
    ),
    (
        "20261213120000",
        include_str!("../migrations/20261213120000_add_fields_to_changes.sql"),
    ),
    (
        "20261213130000",
        include_str!("../migrations/20261213130000_allow_file_suggestion_decisions.sql"),
    ),
    (
        "20261214100000",
        include_str!("../migrations/20261214100000_drop_ai_api_key_from_accounts.sql"),
    ),
    (
        "20261214120000",
        include_str!("../migrations/20261214120000_create_instance_stats.sql"),
    ),
    (
        "20261214180000",
        include_str!("../migrations/20261214180000_add_setup_to_memberships.sql"),
    ),
    (
        "20261215120000",
        include_str!("../migrations/20261215120000_add_edited_by_to_pages.sql"),
    ),
    (
        "20261215140000",
        include_str!("../migrations/20261215140000_add_assignee_id_to_tasks.sql"),
    ),
    (
        "20261215200000",
        include_str!("../migrations/20261215200000_add_kind_to_publications.sql"),
    ),
    (
        "20261216120000",
        include_str!("../migrations/20261216120000_add_google_to_identities.sql"),
    ),
    (
        "20261216180000",
        include_str!("../migrations/20261216180000_create_access_requests.sql"),
    ),
    (
        "20261216200000",
        include_str!("../migrations/20261216200000_create_launch_signups.sql"),
    ),
    (
        "20261218170000",
        include_str!("../migrations/20261218170000_add_send_rules_to_workflows.sql"),
    ),
    (
        "20261218170100",
        include_str!("../migrations/20261218170100_add_depends_on_to_ai_actions.sql"),
    ),
    (
        "20261218170200",
        include_str!("../migrations/20261218170200_create_live_notify_triggers.sql"),
    ),
    (
        "20261218170300",
        include_str!("../migrations/20261218170300_add_local_to_ai_providers.sql"),
    ),
    (
        "20261218180000",
        include_str!("../migrations/20261218180000_add_snooze_and_blocked_by_to_tasks.sql"),
    ),
    (
        "20261218180100",
        include_str!("../migrations/20261218180100_create_notification_holds.sql"),
    ),
    (
        "20261218190000",
        include_str!("../migrations/20261218190000_add_agent_columns_to_users.sql"),
    ),
    (
        "20261218190100",
        include_str!("../migrations/20261218190100_add_sessions_to_workflow_runs.sql"),
    ),
    (
        "20261218200000",
        include_str!("../migrations/20261218200000_create_ink.sql"),
    ),
    (
        "20261218220000",
        include_str!("../migrations/20261218220000_create_attachment_versions.sql"),
    ),
    (
        "20261219041000",
        include_str!("../migrations/20261219041000_create_view_feeds.sql"),
    ),
    (
        "20261219041100",
        include_str!("../migrations/20261219041100_add_options_to_publications.sql"),
    ),
    (
        "20261219041200",
        include_str!("../migrations/20261219041200_add_untrusted_to_extension_records.sql"),
    ),
    (
        "20261219041300",
        include_str!("../migrations/20261219041300_add_ink_targets.sql"),
    ),
    (
        "20261219050000",
        include_str!("../migrations/20261219050000_add_pages_draft.sql"),
    ),
    (
        "20261219060000",
        include_str!("../migrations/20261219060000_create_member_presence.sql"),
    ),
    (
        "20261219090000",
        include_str!("../migrations/20261219090000_add_workflow_steps.sql"),
    ),
    (
        "20261219100000",
        include_str!("../migrations/20261219100000_create_workflow_versions.sql"),
    ),
    (
        "20261219110000",
        include_str!("../migrations/20261219110000_create_change_marks.sql"),
    ),
    (
        "20261219120000",
        include_str!("../migrations/20261219120000_add_context_to_presence.sql"),
    ),
    (
        "20261219130000",
        include_str!("../migrations/20261219130000_add_presence_starts.sql"),
    ),
    (
        "20261219140000",
        include_str!("../migrations/20261219140000_add_away_seen_at.sql"),
    ),
    (
        "20261219160000",
        include_str!("../migrations/20261219160000_add_workflow_runs_on_auto.sql"),
    ),
    (
        "20261219170000",
        include_str!("../migrations/20261219170000_create_interruptions.sql"),
    ),
    (
        "20261219180000",
        include_str!("../migrations/20261219180000_add_agent_tier_to_users.sql"),
    ),
    (
        "20261219190000",
        include_str!("../migrations/20261219190000_create_web_watches.sql"),
    ),
    (
        "20261219200000",
        include_str!("../migrations/20261219200000_create_review_holds.sql"),
    ),
    (
        "20261219210000",
        include_str!("../migrations/20261219210000_add_margin_only_to_ai_actions.sql"),
    ),
    (
        "20261219220000",
        include_str!("../migrations/20261219220000_create_task_agents.sql"),
    ),
    (
        "20261219250000",
        include_str!("../migrations/20261219250000_create_people_mention_lines.sql"),
    ),
    (
        "20261221100000",
        include_str!("../migrations/20261221100000_add_agent_auto_since_to_users.sql"),
    ),
    (
        "20261221300000",
        include_str!("../migrations/20261221300000_add_estimated_and_actual_minutes_to_tasks.sql"),
    ),
    (
        "20261221410000",
        include_str!("../migrations/20261221410000_add_wont_do_to_tasks.sql"),
    ),
    (
        "20261222034700",
        include_str!("../migrations/20261222034700_create_push_subscriptions.sql"),
    ),
    (
        "20261222100000",
        include_str!("../migrations/20261222100000_add_preset_to_remote_mcp_servers.sql"),
    ),
    (
        "20261222140000",
        include_str!("../migrations/20261222140000_create_calendar_pushes.sql"),
    ),
    (
        "20261222150000",
        include_str!("../migrations/20261222150000_add_tasks_to_calendar_pushes.sql"),
    ),
    (
        "20261222160000",
        include_str!("../migrations/20261222160000_create_browser_tasks.sql"),
    ),
    (
        "20261222170000",
        include_str!("../migrations/20261222170000_add_off_edits_to_calendar_pushes.sql"),
    ),
    (
        "20261222180000",
        include_str!("../migrations/20261222180000_add_service_messages.sql"),
    ),
    (
        "20261222190000",
        include_str!("../migrations/20261222190000_create_live_notify_working_triggers.sql"),
    ),
    (
        "20261223090000",
        include_str!("../migrations/20261223090000_add_workflow_levels.sql"),
    ),
    (
        "20261223100000",
        include_str!("../migrations/20261223100000_backfill_note_date_on_daily_notes.sql"),
    ),
];

/// Any key for `pg_advisory_xact_lock`, so two processes starting together
/// apply a migration once.
const LOCK: i64 = 0x6171_6d5f_6d69_6772;

/// The versions of the migrations this server has, oldest first.
pub(crate) fn versions() -> impl Iterator<Item = &'static str> {
    MIGRATIONS.iter().map(|(version, _)| *version)
}

/// Applies the migrations this database has not run, each in its own
/// transaction. Answers how many ran.
pub async fn run(pool: &PgPool) -> Result<usize, sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version character varying NOT NULL PRIMARY KEY)",
    )
    .execute(pool)
    .await?;
    let mut applied = 0;
    for (version, sql) in MIGRATIONS {
        let Some(mut tx) = begin_unless_recorded(pool, version).await? else {
            continue;
        };
        sqlx::raw_sql(sql).execute(&mut *tx).await?;
        record(&mut tx, version).await?;
        tx.commit().await?;
        applied += 1;
    }
    Ok(applied)
}

/// Takes the migration lock in a new transaction, or answers `None` when
/// `version` has already run.
async fn begin_unless_recorded(
    pool: &PgPool,
    version: &str,
) -> Result<Option<Transaction<'static, Postgres>>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(LOCK)
        .execute(&mut *tx)
        .await?;
    Ok((!recorded(&mut tx, version).await?).then_some(tx))
}

async fn recorded(
    tx: &mut Transaction<'static, Postgres>,
    version: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = $1)")
        .bind(version)
        .fetch_one(&mut **tx)
        .await
}

async fn record(tx: &mut Transaction<'static, Postgres>, version: &str) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO schema_migrations (version) VALUES ($1)")
        .bind(version)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // A file left out of the list never runs in production.
    #[test]
    fn every_migration_file_is_applied_in_order() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/migrations");
        let mut files: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.ends_with(".sql"))
            .map(|name| name.split('_').next().unwrap().to_owned())
            .collect();
        files.sort();
        let listed: Vec<String> = MIGRATIONS
            .iter()
            .map(|(version, _)| (*version).to_owned())
            .collect();
        assert_eq!(listed, files);
    }
}
