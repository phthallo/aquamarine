-- The primary database's schema as Rails left it at its last migration,
-- 20261111210000 (db/schema.rb). Generated from a pg_dump --schema-only of a
-- database Rails built, without Rails' ar_internal_metadata, the
-- schema_migrations table migrate.rs creates, and the queue tables of the
-- next migration. Constraint names, including Rails' fk_rails_* ones, match
-- that dump.
--
-- migrate.rs runs this only on a database without these tables. On a
-- database Rails built, it records the version and runs nothing.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying NOT NULL,
    preferences jsonb DEFAULT '{}'::jsonb NOT NULL,
    onboarded_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    ai_api_key character varying,
    onboarding_step character varying,
    collections_to_rekey jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT accounts_pkey PRIMARY KEY (id)
);

CREATE TABLE ai_actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ai_run_id uuid,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    remote_mcp_server_id uuid,
    tool character varying NOT NULL,
    arguments jsonb DEFAULT '{}'::jsonb NOT NULL,
    summary character varying NOT NULL,
    status character varying DEFAULT 'proposed'::character varying NOT NULL,
    result jsonb,
    undo jsonb,
    error character varying,
    applied_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    session_id uuid,
    client character varying,
    CONSTRAINT ai_actions_pkey PRIMARY KEY (id)
);
CREATE INDEX index_ai_actions_from_mcp_clients ON ai_actions (account_id, created_at) WHERE (client IS NOT NULL);
CREATE INDEX index_ai_actions_on_account_id ON ai_actions (account_id);
CREATE INDEX index_ai_actions_on_ai_run_id ON ai_actions (ai_run_id);
CREATE INDEX index_ai_actions_on_remote_mcp_server_id ON ai_actions (remote_mcp_server_id);
CREATE INDEX index_ai_actions_on_session_id ON ai_actions (session_id);
CREATE INDEX index_ai_actions_on_user_id ON ai_actions (user_id);

CREATE TABLE ai_providers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name character varying NOT NULL,
    kind character varying NOT NULL,
    base_url character varying,
    model character varying NOT NULL,
    api_key text,
    selected boolean DEFAULT false NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT ai_providers_pkey PRIMARY KEY (id)
);
CREATE INDEX index_ai_providers_on_user_id ON ai_providers (user_id);

CREATE TABLE ai_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    ai_provider_id uuid,
    prompt text NOT NULL,
    context jsonb DEFAULT '{}'::jsonb NOT NULL,
    transcript jsonb DEFAULT '[]'::jsonb NOT NULL,
    reply text,
    status character varying DEFAULT 'running'::character varying NOT NULL,
    error character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    conversation_id uuid NOT NULL,
    question jsonb,
    CONSTRAINT ai_runs_pkey PRIMARY KEY (id)
);
CREATE INDEX index_ai_runs_on_account_id ON ai_runs (account_id);
CREATE INDEX index_ai_runs_on_ai_provider_id ON ai_runs (ai_provider_id);
CREATE INDEX index_ai_runs_on_conversation_id_and_created_at ON ai_runs (conversation_id, created_at);
CREATE INDEX index_ai_runs_on_user_id ON ai_runs (user_id);

CREATE TABLE calendar_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    task_id uuid,
    title character varying NOT NULL,
    starts_at timestamp(6) without time zone NOT NULL,
    ends_at timestamp(6) without time zone NOT NULL,
    all_day boolean DEFAULT false NOT NULL,
    location character varying,
    meeting_url character varying,
    source character varying DEFAULT 'aquamarine'::character varying NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    ciphertext text,
    key_version integer,
    extension_id character varying,
    record_id character varying,
    recurrence character varying,
    record_refs text DEFAULT ''::text NOT NULL,
    CONSTRAINT calendar_events_pkey PRIMARY KEY (id)
);
CREATE INDEX idx_on_account_id_extension_id_record_id_0663e6a37b ON calendar_events (account_id, extension_id, record_id);
CREATE INDEX index_calendar_events_on_account_id_and_recurrence ON calendar_events (account_id, recurrence) WHERE (recurrence IS NOT NULL);
CREATE INDEX index_calendar_events_on_account_id_and_starts_at ON calendar_events (account_id, starts_at);
CREATE INDEX index_calendar_events_on_task_id ON calendar_events (task_id);

CREATE TABLE captures (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    text text NOT NULL,
    source character varying DEFAULT 'web'::character varying NOT NULL,
    task_count integer DEFAULT 0 NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT captures_pkey PRIMARY KEY (id)
);

CREATE TABLE changes (
    id bigserial NOT NULL,
    account_id uuid NOT NULL,
    record_type character varying NOT NULL,
    record_id uuid NOT NULL,
    action character varying NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT changes_pkey PRIMARY KEY (id)
);
CREATE INDEX index_changes_on_account_id_and_id ON changes (account_id, id);

CREATE TABLE collection_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid,
    account_id uuid NOT NULL,
    extension_id character varying NOT NULL,
    collection character varying NOT NULL,
    key_version integer NOT NULL,
    ephemeral_public_key text NOT NULL,
    wrapped_key text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    identity_key_id uuid,
    signer_id uuid,
    signature text,
    CONSTRAINT collection_keys_one_holder CHECK (((session_id IS NULL) <> (identity_key_id IS NULL))),
    CONSTRAINT collection_keys_pkey PRIMARY KEY (id)
);
CREATE INDEX index_collection_keys_on_account_id ON collection_keys (account_id);
CREATE INDEX index_collection_keys_on_signer_id ON collection_keys (signer_id);
CREATE UNIQUE INDEX index_collection_keys_identity_uniqueness ON collection_keys (identity_key_id, account_id, extension_id, collection, key_version);
CREATE UNIQUE INDEX index_collection_keys_uniqueness ON collection_keys (session_id, account_id, extension_id, collection, key_version);

CREATE TABLE connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    provider character varying NOT NULL,
    status character varying DEFAULT 'connected'::character varying NOT NULL,
    access_token text,
    refresh_token text,
    expires_at timestamp(6) without time zone,
    scopes character varying,
    external_account_id character varying,
    external_account_name character varying,
    settings jsonb DEFAULT '{}'::jsonb NOT NULL,
    sync_cursor character varying,
    last_synced_at timestamp(6) without time zone,
    last_error character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    secondary_token text,
    CONSTRAINT connections_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_connections_on_account_id_and_provider ON connections (account_id, provider);

CREATE TABLE extension_files (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    extension_id character varying NOT NULL,
    ciphertext text NOT NULL,
    byte_size integer NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT extension_files_pkey PRIMARY KEY (id)
);
CREATE INDEX index_extension_files_on_account_id_and_extension_id ON extension_files (account_id, extension_id);

CREATE TABLE extension_installs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    extension_id character varying NOT NULL,
    name character varying NOT NULL,
    version character varying NOT NULL,
    declaration jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    encrypted_collections jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT extension_installs_pkey PRIMARY KEY (id)
);
CREATE INDEX index_extension_installs_on_account_id ON extension_installs (account_id);
CREATE UNIQUE INDEX index_extension_installs_on_account_id_and_extension_id ON extension_installs (account_id, extension_id);

CREATE TABLE extension_records (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    extension_id character varying NOT NULL,
    collection character varying NOT NULL,
    data text,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    ciphertext text,
    key_version integer,
    CONSTRAINT extension_records_pkey PRIMARY KEY (id)
);
CREATE INDEX index_extension_records_on_collection ON extension_records (account_id, extension_id, collection, updated_at);

CREATE TABLE focus_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    task_id uuid,
    started_at timestamp(6) without time zone NOT NULL,
    ended_at timestamp(6) without time zone,
    planned_minutes integer DEFAULT 25 NOT NULL,
    outcome character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    auto_extend boolean DEFAULT false NOT NULL,
    CONSTRAINT focus_sessions_pkey PRIMARY KEY (id)
);
CREATE INDEX index_focus_sessions_on_account_id_and_started_at ON focus_sessions (account_id, started_at);
CREATE INDEX index_focus_sessions_on_task_id ON focus_sessions (task_id);

CREATE TABLE identities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email_address character varying NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    github_id character varying,
    github_login character varying,
    CONSTRAINT identities_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_identities_on_email_address ON identities (email_address);
CREATE UNIQUE INDEX index_identities_on_github_id ON identities (github_id);

CREATE TABLE identity_key_grants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    identity_key_id uuid NOT NULL,
    session_id uuid,
    ephemeral_public_key text NOT NULL,
    wrapped_key text NOT NULL,
    wrapped_signing_key text,
    certificate text,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT identity_key_grants_pkey PRIMARY KEY (id)
);
CREATE INDEX index_identity_key_grants_on_session_id ON identity_key_grants (session_id);
CREATE UNIQUE INDEX index_identity_key_grants_on_identity_key_id_and_session_id ON identity_key_grants (identity_key_id, session_id) NULLS NOT DISTINCT;

CREATE TABLE identity_key_signatures (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    signer_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    signature text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT identity_key_signatures_pkey PRIMARY KEY (id)
);
CREATE INDEX index_identity_key_signatures_on_subject_id ON identity_key_signatures (subject_id);
CREATE UNIQUE INDEX index_identity_key_signatures_on_signer_id_and_subject_id ON identity_key_signatures (signer_id, subject_id);

CREATE TABLE identity_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    identity_id uuid NOT NULL,
    version integer NOT NULL,
    encryption_public_key text NOT NULL,
    signing_public_key text NOT NULL,
    self_signature text NOT NULL,
    recovery_public_key text NOT NULL,
    recovery_check text,
    rotation_signature text,
    retired_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT identity_keys_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_identity_keys_current ON identity_keys (identity_id) WHERE (retired_at IS NULL);
CREATE UNIQUE INDEX index_identity_keys_on_identity_id_and_version ON identity_keys (identity_id, version);

CREATE TABLE inbound_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider character varying NOT NULL,
    external_id character varying,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    processed_at timestamp(6) without time zone,
    error character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT inbound_events_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_inbound_events_on_provider_and_external_id ON inbound_events (provider, external_id) WHERE (external_id IS NOT NULL);

CREATE TABLE invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    email_address character varying NOT NULL,
    token character varying NOT NULL,
    accepted_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT invitations_pkey PRIMARY KEY (id)
);
CREATE INDEX index_invitations_on_account_id ON invitations (account_id);
CREATE UNIQUE INDEX index_invitations_on_token ON invitations (token);

CREATE TABLE magic_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    identity_id uuid NOT NULL,
    code character varying NOT NULL,
    purpose character varying DEFAULT 'sign_in'::character varying NOT NULL,
    expires_at timestamp(6) without time zone NOT NULL,
    used_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT magic_links_pkey PRIMARY KEY (id)
);
CREATE INDEX index_magic_links_on_identity_id ON magic_links (identity_id);
CREATE UNIQUE INDEX index_magic_links_on_code ON magic_links (code);

CREATE TABLE memberships (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    role integer DEFAULT 0 NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT memberships_pkey PRIMARY KEY (id)
);
CREATE INDEX index_memberships_on_account_id ON memberships (account_id);
CREATE INDEX index_memberships_on_user_id ON memberships (user_id);
CREATE UNIQUE INDEX index_memberships_on_user_id_and_account_id ON memberships (user_id, account_id);

CREATE TABLE notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    kind character varying NOT NULL,
    title character varying NOT NULL,
    body character varying,
    path character varying,
    -- The member it is for; null for every member of the workspace.
    user_id uuid,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT notifications_pkey PRIMARY KEY (id)
);
CREATE INDEX index_notifications_on_account_id_and_created_at ON notifications (account_id, created_at);

CREATE TABLE notification_reads (
    notification_id uuid NOT NULL,
    user_id uuid NOT NULL,
    read_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT notification_reads_pkey PRIMARY KEY (notification_id, user_id)
);

CREATE TABLE page_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    source_page_id uuid NOT NULL,
    target_page_id uuid NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT page_links_pkey PRIMARY KEY (id)
);
CREATE INDEX index_page_links_on_source_page_id ON page_links (source_page_id);
CREATE INDEX index_page_links_on_target_page_id ON page_links (target_page_id);
CREATE UNIQUE INDEX index_page_links_on_source_page_id_and_target_page_id ON page_links (source_page_id, target_page_id);

CREATE TABLE pages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    parent_id uuid,
    title character varying DEFAULT ''::character varying NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    icon character varying,
    template boolean DEFAULT false NOT NULL,
    favorite boolean DEFAULT false NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    archived_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    aliases character varying[] DEFAULT '{}'::character varying[] NOT NULL,
    kind character varying DEFAULT 'page'::character varying NOT NULL,
    link_titles character varying[] DEFAULT '{}'::character varying[] NOT NULL,
    category character varying,
    note_date character varying,
    ciphertext text,
    key_version integer,
    record_refs character varying[] DEFAULT '{}'::character varying[] NOT NULL,
    CONSTRAINT pages_pkey PRIMARY KEY (id)
);
CREATE INDEX index_pages_on_account_id_and_parent_id_and_position ON pages (account_id, parent_id, "position");
CREATE INDEX index_pages_on_account_id_and_updated_at ON pages (account_id, updated_at);
CREATE INDEX index_pages_on_parent_id ON pages (parent_id);
CREATE INDEX index_pages_on_record_refs ON pages USING gin (record_refs);

CREATE TABLE passkeys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    identity_id uuid NOT NULL,
    external_id character varying NOT NULL,
    public_key text NOT NULL,
    sign_count bigint DEFAULT 0 NOT NULL,
    name character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT passkeys_pkey PRIMARY KEY (id)
);
CREATE INDEX index_passkeys_on_identity_id ON passkeys (identity_id);
CREATE UNIQUE INDEX index_passkeys_on_external_id ON passkeys (external_id);

CREATE TABLE pending_sign_ins (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code character varying NOT NULL,
    device_name character varying,
    session_id uuid,
    error character varying,
    expires_at timestamp(6) without time zone NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT pending_sign_ins_pkey PRIMARY KEY (id)
);
CREATE INDEX index_pending_sign_ins_on_session_id ON pending_sign_ins (session_id);
CREATE UNIQUE INDEX index_pending_sign_ins_on_code ON pending_sign_ins (code);

CREATE TABLE projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    name character varying NOT NULL,
    color character varying DEFAULT 'blue'::character varying NOT NULL,
    keyword character varying,
    "position" integer DEFAULT 0 NOT NULL,
    archived_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    page_id uuid,
    CONSTRAINT projects_pkey PRIMARY KEY (id)
);
CREATE INDEX index_projects_on_account_id_and_position ON projects (account_id, "position");
CREATE INDEX index_projects_on_page_id ON projects (page_id);

CREATE TABLE publications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    page_id uuid,
    slug character varying NOT NULL,
    author_user_id uuid,
    author_name character varying NOT NULL,
    title character varying DEFAULT ''::character varying NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    link_targets jsonb DEFAULT '{}'::jsonb NOT NULL,
    linked_page_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    look jsonb DEFAULT '{}'::jsonb NOT NULL,
    display jsonb DEFAULT '{}'::jsonb NOT NULL,
    edited_at timestamp(6) without time zone NOT NULL,
    published_at timestamp(6) without time zone NOT NULL,
    password_digest character varying,
    password_version integer DEFAULT 0 NOT NULL,
    expires_at timestamp(6) without time zone,
    taken_down_at timestamp(6) without time zone,
    takedown_reason character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    domain_id uuid,
    CONSTRAINT publications_pkey PRIMARY KEY (id)
);
CREATE INDEX index_publications_on_account_id ON publications (account_id);
CREATE INDEX index_publications_on_author_user_id ON publications (author_user_id);
CREATE INDEX index_publications_on_domain_id ON publications (domain_id);
CREATE INDEX index_publications_on_linked_page_ids ON publications USING gin (linked_page_ids);
CREATE UNIQUE INDEX index_publications_on_page_id ON publications (page_id);

CREATE TABLE published_slugs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    host character varying DEFAULT ''::character varying NOT NULL,
    slug character varying NOT NULL,
    publication_id uuid,
    released_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT published_slugs_pkey PRIMARY KEY (id)
);
CREATE INDEX index_published_slugs_on_publication_id ON published_slugs (publication_id);
CREATE UNIQUE INDEX index_published_slugs_on_host_and_slug ON published_slugs (host, slug);

CREATE TABLE publishing_domains (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    host character varying NOT NULL,
    token character varying NOT NULL,
    status character varying DEFAULT 'pending'::character varying NOT NULL,
    failure character varying,
    checked_at timestamp(6) without time zone,
    verified_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT publishing_domains_pkey PRIMARY KEY (id)
);
CREATE INDEX index_publishing_domains_on_account_id ON publishing_domains (account_id);
CREATE UNIQUE INDEX index_publishing_domains_on_account_id_and_host ON publishing_domains (account_id, host);
CREATE UNIQUE INDEX index_publishing_domains_on_host ON publishing_domains (host) WHERE ((status)::text = 'verified'::text);

CREATE TABLE remote_mcp_servers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name character varying NOT NULL,
    url character varying NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    auth_kind character varying DEFAULT 'none'::character varying NOT NULL,
    header_name character varying,
    header_value text,
    oauth_client_id character varying,
    oauth_client_secret text,
    oauth_client_information text,
    oauth_tokens text,
    oauth_pending text,
    tools jsonb DEFAULT '[]'::jsonb NOT NULL,
    tools_refreshed_at timestamp(6) without time zone,
    last_error character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    allowed_tools jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT remote_mcp_servers_pkey PRIMARY KEY (id)
);
CREATE INDEX index_remote_mcp_servers_on_user_id ON remote_mcp_servers (user_id);

CREATE TABLE routine_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    routine_id uuid NOT NULL,
    started_at timestamp(6) without time zone NOT NULL,
    finished_at timestamp(6) without time zone,
    target_finish_at timestamp(6) without time zone,
    status character varying DEFAULT 'running'::character varying NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT routine_runs_pkey PRIMARY KEY (id)
);
CREATE INDEX index_routine_runs_on_routine_id ON routine_runs (routine_id);
CREATE INDEX index_routine_runs_on_routine_id_and_started_at ON routine_runs (routine_id, started_at);

CREATE TABLE routine_step_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    routine_run_id uuid NOT NULL,
    routine_step_id uuid NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    predicted_seconds integer DEFAULT 0 NOT NULL,
    started_at timestamp(6) without time zone,
    ended_at timestamp(6) without time zone,
    paused_seconds integer DEFAULT 0 NOT NULL,
    outcome character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT routine_step_runs_pkey PRIMARY KEY (id)
);
CREATE INDEX index_routine_step_runs_on_routine_run_id ON routine_step_runs (routine_run_id);
CREATE INDEX index_routine_step_runs_on_routine_step_id ON routine_step_runs (routine_step_id);
CREATE INDEX index_routine_step_runs_on_routine_step_id_and_ended_at ON routine_step_runs (routine_step_id, ended_at);

CREATE TABLE routine_steps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    routine_id uuid NOT NULL,
    name character varying NOT NULL,
    icon character varying,
    estimated_seconds integer DEFAULT 300 NOT NULL,
    optional boolean DEFAULT false NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    page_id uuid,
    CONSTRAINT routine_steps_pkey PRIMARY KEY (id)
);
CREATE INDEX index_routine_steps_on_page_id ON routine_steps (page_id);
CREATE INDEX index_routine_steps_on_routine_id ON routine_steps (routine_id);
CREATE INDEX index_routine_steps_on_routine_id_and_position ON routine_steps (routine_id, "position");

CREATE TABLE routines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    name character varying NOT NULL,
    icon character varying,
    color character varying DEFAULT 'blue'::character varying NOT NULL,
    finish_by time without time zone,
    days character varying[] DEFAULT '{}'::character varying[] NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    halfway_cue boolean DEFAULT true NOT NULL,
    sound boolean DEFAULT true NOT NULL,
    archived_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT routines_pkey PRIMARY KEY (id)
);
CREATE INDEX index_routines_on_account_id_and_position ON routines (account_id, "position");

CREATE TABLE sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    identity_id uuid NOT NULL,
    token character varying NOT NULL,
    kind character varying DEFAULT 'browser'::character varying NOT NULL,
    name character varying,
    user_agent character varying,
    ip_address character varying,
    last_used_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    scopes character varying[],
    extension_id character varying,
    account_id uuid,
    secret_digest character varying,
    expires_at timestamp(6) without time zone,
    last_used_ip character varying,
    public_key text,
    encrypted_private_key text,
    token_certificate text,
    token_signer_id uuid,
    CONSTRAINT sessions_pkey PRIMARY KEY (id)
);
CREATE INDEX index_sessions_on_account_id ON sessions (account_id);
CREATE INDEX index_sessions_on_identity_id ON sessions (identity_id);
CREATE UNIQUE INDEX index_sessions_on_token ON sessions (token);

CREATE TABLE sync_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    record_type character varying NOT NULL,
    record_id uuid NOT NULL,
    external_id character varying NOT NULL,
    external_version character varying,
    pushed_at timestamp(6) without time zone,
    pulled_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT sync_links_pkey PRIMARY KEY (id)
);
CREATE INDEX index_sync_links_on_connection_id ON sync_links (connection_id);
CREATE INDEX index_sync_links_on_record ON sync_links (record_type, record_id);
CREATE UNIQUE INDEX idx_on_record_type_record_id_connection_id_ae46f4ad4c ON sync_links (record_type, record_id, connection_id);
CREATE UNIQUE INDEX index_sync_links_on_connection_id_and_external_id ON sync_links (connection_id, external_id);

CREATE TABLE taggings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    taggable_type character varying NOT NULL,
    taggable_id uuid NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT taggings_pkey PRIMARY KEY (id)
);
CREATE INDEX index_taggings_on_tag_id ON taggings (tag_id);
CREATE INDEX index_taggings_on_taggable ON taggings (taggable_type, taggable_id);
CREATE UNIQUE INDEX index_taggings_on_tag_id_and_taggable_type_and_taggable_id ON taggings (tag_id, taggable_type, taggable_id);

CREATE TABLE tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    name character varying NOT NULL,
    color character varying DEFAULT 'gray'::character varying NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT tags_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_tags_on_account_id_and_name ON tags (account_id, name);

CREATE TABLE tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    project_id uuid,
    parent_id uuid,
    page_id uuid,
    title character varying NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    status character varying DEFAULT 'inbox'::character varying NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    duration_minutes integer,
    due_on date,
    scheduled_at timestamp(6) without time zone,
    recurrence character varying,
    -- The day of the month a monthly repeat falls on, kept so a repeat
    -- that started on the 31st returns to it after a shorter month.
    repeat_day smallint,
    "position" integer DEFAULT 0 NOT NULL,
    board_column integer DEFAULT 0 NOT NULL,
    completed_at timestamp(6) without time zone,
    paused_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    location character varying,
    category character varying,
    duration_before_focus integer,
    record_refs character varying[] DEFAULT '{}'::character varying[] NOT NULL,
    CONSTRAINT tasks_pkey PRIMARY KEY (id)
);
CREATE INDEX index_tasks_on_account_id_and_due_on ON tasks (account_id, due_on);
CREATE INDEX index_tasks_on_account_id_and_scheduled_at ON tasks (account_id, scheduled_at);
CREATE INDEX index_tasks_on_account_id_and_status_and_position ON tasks (account_id, status, "position");
CREATE INDEX index_tasks_on_page_id ON tasks (page_id);
CREATE INDEX index_tasks_on_parent_id ON tasks (parent_id);
CREATE INDEX index_tasks_on_project_id ON tasks (project_id);

CREATE TABLE users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    identity_id uuid NOT NULL,
    name character varying NOT NULL,
    timezone character varying DEFAULT 'UTC'::character varying NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    ai_enabled boolean DEFAULT false NOT NULL,
    CONSTRAINT users_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_users_on_identity_id ON users (identity_id);

CREATE TABLE web_search_providers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    kind character varying NOT NULL,
    base_url character varying,
    api_key text,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT web_search_providers_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_web_search_providers_on_user_id ON web_search_providers (user_id);

CREATE TABLE webhooks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    url character varying NOT NULL,
    secret character varying NOT NULL,
    events character varying[] DEFAULT '{}'::character varying[] NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    last_delivered_at timestamp(6) without time zone,
    last_status integer,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT webhooks_pkey PRIMARY KEY (id)
);
CREATE INDEX index_webhooks_on_account_id ON webhooks (account_id);

ALTER TABLE ai_actions ADD CONSTRAINT fk_rails_003fc41ecf FOREIGN KEY (account_id) REFERENCES accounts(id);
ALTER TABLE ai_actions ADD CONSTRAINT fk_rails_0787203401 FOREIGN KEY (ai_run_id) REFERENCES ai_runs(id) ON DELETE CASCADE;
ALTER TABLE ai_actions ADD CONSTRAINT fk_rails_286c28a587 FOREIGN KEY (remote_mcp_server_id) REFERENCES remote_mcp_servers(id) ON DELETE SET NULL;
ALTER TABLE ai_actions ADD CONSTRAINT fk_rails_53224fb75e FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE ai_actions ADD CONSTRAINT fk_rails_c67186adb3 FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE ai_providers ADD CONSTRAINT fk_rails_6f75b6e83c FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE ai_runs ADD CONSTRAINT fk_rails_1368d01df0 FOREIGN KEY (conversation_id) REFERENCES ai_runs(id) ON DELETE CASCADE;
ALTER TABLE ai_runs ADD CONSTRAINT fk_rails_3580866131 FOREIGN KEY (account_id) REFERENCES accounts(id);
ALTER TABLE ai_runs ADD CONSTRAINT fk_rails_af21baac03 FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE ai_runs ADD CONSTRAINT fk_rails_af9569f711 FOREIGN KEY (ai_provider_id) REFERENCES ai_providers(id) ON DELETE SET NULL;
ALTER TABLE collection_keys ADD CONSTRAINT fk_rails_3133009867 FOREIGN KEY (signer_id) REFERENCES identity_keys(id) ON DELETE SET NULL;
ALTER TABLE collection_keys ADD CONSTRAINT fk_rails_34749aa8e7 FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE collection_keys ADD CONSTRAINT fk_rails_89824add0a FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE collection_keys ADD CONSTRAINT fk_rails_ab6e67f41f FOREIGN KEY (identity_key_id) REFERENCES identity_keys(id) ON DELETE CASCADE;
ALTER TABLE extension_files ADD CONSTRAINT fk_rails_20180ff9ee FOREIGN KEY (account_id) REFERENCES accounts(id);
ALTER TABLE extension_installs ADD CONSTRAINT fk_rails_1ea0c439ef FOREIGN KEY (account_id) REFERENCES accounts(id);
ALTER TABLE extension_records ADD CONSTRAINT fk_rails_394d166c3a FOREIGN KEY (account_id) REFERENCES accounts(id);
ALTER TABLE identity_key_grants ADD CONSTRAINT fk_rails_1eef20b50d FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE identity_key_grants ADD CONSTRAINT fk_rails_d1ff949b36 FOREIGN KEY (identity_key_id) REFERENCES identity_keys(id) ON DELETE CASCADE;
ALTER TABLE identity_key_signatures ADD CONSTRAINT fk_rails_5b7d3a8912 FOREIGN KEY (subject_id) REFERENCES identity_keys(id) ON DELETE CASCADE;
ALTER TABLE identity_key_signatures ADD CONSTRAINT fk_rails_6be6a5c718 FOREIGN KEY (signer_id) REFERENCES identity_keys(id) ON DELETE CASCADE;
ALTER TABLE identity_keys ADD CONSTRAINT fk_rails_d0218c6ee8 FOREIGN KEY (identity_id) REFERENCES identities(id) ON DELETE CASCADE;
ALTER TABLE invitations ADD CONSTRAINT fk_rails_efd7f68691 FOREIGN KEY (account_id) REFERENCES accounts(id);


--
-- PostgreSQL database dump complete
--
ALTER TABLE magic_links ADD CONSTRAINT fk_rails_1a96f2e287 FOREIGN KEY (identity_id) REFERENCES identities(id);
ALTER TABLE memberships ADD CONSTRAINT fk_rails_99326fb65d FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE notification_reads ADD CONSTRAINT fk_notification_reads_notification FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE;
ALTER TABLE notification_reads ADD CONSTRAINT fk_notification_reads_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE notifications ADD CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE memberships ADD CONSTRAINT fk_rails_edbc202c67 FOREIGN KEY (account_id) REFERENCES accounts(id);
ALTER TABLE passkeys ADD CONSTRAINT fk_rails_24b1efc2b5 FOREIGN KEY (identity_id) REFERENCES identities(id);
ALTER TABLE pending_sign_ins ADD CONSTRAINT fk_rails_e726a15211 FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE projects ADD CONSTRAINT fk_rails_2f0408551d FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE SET NULL;
ALTER TABLE publications ADD CONSTRAINT fk_rails_04b45d73dc FOREIGN KEY (account_id) REFERENCES accounts(id);
ALTER TABLE publications ADD CONSTRAINT fk_rails_6f9033866e FOREIGN KEY (domain_id) REFERENCES publishing_domains(id) ON DELETE SET NULL;
ALTER TABLE publications ADD CONSTRAINT fk_rails_8c8110b30e FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE SET NULL;
ALTER TABLE publications ADD CONSTRAINT fk_rails_e5d79865da FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE published_slugs ADD CONSTRAINT fk_rails_7bfd31483e FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE SET NULL;
ALTER TABLE publishing_domains ADD CONSTRAINT fk_rails_46831a1f1e FOREIGN KEY (account_id) REFERENCES accounts(id);
ALTER TABLE remote_mcp_servers ADD CONSTRAINT fk_rails_ad2dfcab00 FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE routine_steps ADD CONSTRAINT fk_rails_be5b8480b0 FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD CONSTRAINT fk_rails_03f2f61b83 FOREIGN KEY (identity_id) REFERENCES identities(id);
ALTER TABLE sessions ADD CONSTRAINT fk_rails_3ca26af314 FOREIGN KEY (token_signer_id) REFERENCES identity_keys(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD CONSTRAINT fk_rails_5599381559 FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE users ADD CONSTRAINT fk_rails_2f296ee649 FOREIGN KEY (identity_id) REFERENCES identities(id);
ALTER TABLE web_search_providers ADD CONSTRAINT fk_rails_2043188030 FOREIGN KEY (user_id) REFERENCES users(id);
