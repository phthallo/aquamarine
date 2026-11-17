# This file is auto-generated from the current state of the database. Instead
# of editing this file, please use the migrations feature of Active Record to
# incrementally modify your database, and then regenerate this schema definition.
#
# This file is the source Rails uses to define your schema when running `bin/rails
# db:schema:load`. When creating a new database, `bin/rails db:schema:load` tends to
# be faster and is potentially less error prone than running all of your
# migrations from scratch. Old migrations may fail to apply correctly if those
# migrations use external dependencies or application code.
#
# It's strongly recommended that you check this file into your version control system.

ActiveRecord::Schema[8.1].define(version: 2026_11_17_140000) do
  # These are extensions that must be enabled in order to support this database
  enable_extension "pg_catalog.plpgsql"
  enable_extension "pgcrypto"

  create_table "accounts", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.string "name", null: false
    t.jsonb "preferences", default: {}, null: false
    t.datetime "onboarded_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "ai_api_key"
    t.string "onboarding_step"
    t.jsonb "collections_to_rekey", default: [], null: false
  end

  create_table "ai_actions", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "ai_run_id"
    t.uuid "user_id", null: false
    t.uuid "account_id", null: false
    t.uuid "remote_mcp_server_id"
    t.string "tool", null: false
    t.jsonb "arguments", default: {}, null: false
    t.string "summary", null: false
    t.string "status", default: "proposed", null: false
    t.jsonb "result"
    t.jsonb "undo"
    t.string "error"
    t.datetime "applied_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.uuid "session_id"
    t.string "client"
    t.index ["account_id", "created_at"], name: "index_ai_actions_from_mcp_clients", where: "(client IS NOT NULL)"
    t.index ["account_id"], name: "index_ai_actions_on_account_id"
    t.index ["ai_run_id"], name: "index_ai_actions_on_ai_run_id"
    t.index ["remote_mcp_server_id"], name: "index_ai_actions_on_remote_mcp_server_id"
    t.index ["session_id"], name: "index_ai_actions_on_session_id"
    t.index ["user_id"], name: "index_ai_actions_on_user_id"
  end

  create_table "ai_providers", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "user_id", null: false
    t.string "name", null: false
    t.string "kind", null: false
    t.string "base_url"
    t.string "model", null: false
    t.text "api_key"
    t.boolean "selected", default: false, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id"], name: "index_ai_providers_on_user_id"
  end

  create_table "ai_runs", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "user_id", null: false
    t.uuid "account_id", null: false
    t.uuid "ai_provider_id"
    t.text "prompt", null: false
    t.jsonb "context", default: {}, null: false
    t.jsonb "transcript", default: [], null: false
    t.text "reply"
    t.string "status", default: "running", null: false
    t.string "error"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.uuid "conversation_id", null: false
    t.jsonb "question"
    t.index ["account_id"], name: "index_ai_runs_on_account_id"
    t.index ["ai_provider_id"], name: "index_ai_runs_on_ai_provider_id"
    t.index ["conversation_id", "created_at"], name: "index_ai_runs_on_conversation_id_and_created_at"
    t.index ["user_id"], name: "index_ai_runs_on_user_id"
  end

  create_table "calendar_events", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "task_id"
    t.string "title", null: false
    t.datetime "starts_at", null: false
    t.datetime "ends_at", null: false
    t.boolean "all_day", default: false, null: false
    t.string "location"
    t.string "meeting_url"
    t.string "source", default: "aquamarine", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.text "ciphertext"
    t.integer "key_version"
    t.string "extension_id"
    t.string "record_id"
    t.string "recurrence"
    t.text "record_refs", default: "", null: false
    t.index ["account_id", "extension_id", "record_id"], name: "idx_on_account_id_extension_id_record_id_0663e6a37b"
    t.index ["account_id", "recurrence"], name: "index_calendar_events_on_account_id_and_recurrence", where: "(recurrence IS NOT NULL)"
    t.index ["account_id", "starts_at"], name: "index_calendar_events_on_account_id_and_starts_at"
    t.index ["task_id"], name: "index_calendar_events_on_task_id"
  end

  create_table "captures", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.text "text", null: false
    t.string "source", default: "web", null: false
    t.integer "task_count", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
  end

  create_table "changes", force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "record_type", null: false
    t.uuid "record_id", null: false
    t.string "action", null: false
    t.datetime "created_at", null: false
    t.index ["account_id", "id"], name: "index_changes_on_account_id_and_id"
  end

  create_table "collection_keys", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "session_id"
    t.uuid "account_id", null: false
    t.string "extension_id", null: false
    t.string "collection", null: false
    t.integer "key_version", null: false
    t.text "ephemeral_public_key", null: false
    t.text "wrapped_key", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.uuid "identity_key_id"
    t.uuid "signer_id"
    t.text "signature"
    t.index ["account_id"], name: "index_collection_keys_on_account_id"
    t.index ["identity_key_id", "account_id", "extension_id", "collection", "key_version"], name: "index_collection_keys_identity_uniqueness", unique: true
    t.index ["session_id", "account_id", "extension_id", "collection", "key_version"], name: "index_collection_keys_uniqueness", unique: true
    t.index ["signer_id"], name: "index_collection_keys_on_signer_id"
    t.check_constraint "(session_id IS NULL) <> (identity_key_id IS NULL)", name: "collection_keys_one_holder"
  end

  create_table "connections", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "provider", null: false
    t.string "status", default: "connected", null: false
    t.text "access_token"
    t.text "refresh_token"
    t.datetime "expires_at"
    t.string "scopes"
    t.string "external_account_id"
    t.string "external_account_name"
    t.jsonb "settings", default: {}, null: false
    t.string "sync_cursor"
    t.datetime "last_synced_at"
    t.string "last_error"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.text "secondary_token"
    t.index ["account_id", "provider"], name: "index_connections_on_account_id_and_provider", unique: true
  end

  create_table "extension_files", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "extension_id", null: false
    t.text "ciphertext", null: false
    t.integer "byte_size", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_id", "extension_id"], name: "index_extension_files_on_account_id_and_extension_id"
  end

  create_table "extension_installs", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "extension_id", null: false
    t.string "name", null: false
    t.string "version", null: false
    t.jsonb "declaration", default: {}, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.jsonb "encrypted_collections", default: {}, null: false
    t.index ["account_id", "extension_id"], name: "index_extension_installs_on_account_id_and_extension_id", unique: true
    t.index ["account_id"], name: "index_extension_installs_on_account_id"
  end

  create_table "extension_records", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "extension_id", null: false
    t.string "collection", null: false
    t.text "data"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.text "ciphertext"
    t.integer "key_version"
    t.index ["account_id", "extension_id", "collection", "updated_at"], name: "index_extension_records_on_collection"
  end

  create_table "focus_sessions", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "task_id"
    t.datetime "started_at", null: false
    t.datetime "ended_at"
    t.integer "planned_minutes", default: 25, null: false
    t.string "outcome"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.boolean "auto_extend", default: false, null: false
    t.index ["account_id", "started_at"], name: "index_focus_sessions_on_account_id_and_started_at"
    t.index ["task_id"], name: "index_focus_sessions_on_task_id"
  end

  create_table "identities", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.string "email_address", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "github_id"
    t.string "github_login"
    t.index ["email_address"], name: "index_identities_on_email_address", unique: true
    t.index ["github_id"], name: "index_identities_on_github_id", unique: true
  end

  create_table "identity_key_grants", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "identity_key_id", null: false
    t.uuid "session_id"
    t.text "ephemeral_public_key", null: false
    t.text "wrapped_key", null: false
    t.text "wrapped_signing_key"
    t.text "certificate"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["identity_key_id", "session_id"], name: "index_identity_key_grants_on_identity_key_id_and_session_id", unique: true, nulls_not_distinct: true
    t.index ["session_id"], name: "index_identity_key_grants_on_session_id"
  end

  create_table "identity_key_signatures", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "signer_id", null: false
    t.uuid "subject_id", null: false
    t.text "signature", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["signer_id", "subject_id"], name: "index_identity_key_signatures_on_signer_id_and_subject_id", unique: true
    t.index ["subject_id"], name: "index_identity_key_signatures_on_subject_id"
  end

  create_table "identity_keys", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "identity_id", null: false
    t.integer "version", null: false
    t.text "encryption_public_key", null: false
    t.text "signing_public_key", null: false
    t.text "self_signature", null: false
    t.text "recovery_public_key", null: false
    t.text "recovery_check"
    t.text "rotation_signature"
    t.datetime "retired_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["identity_id", "version"], name: "index_identity_keys_on_identity_id_and_version", unique: true
    t.index ["identity_id"], name: "index_identity_keys_current", unique: true, where: "(retired_at IS NULL)"
  end

  create_table "inbound_events", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.string "provider", null: false
    t.string "external_id"
    t.jsonb "payload", default: {}, null: false
    t.datetime "processed_at"
    t.string "error"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["provider", "external_id"], name: "index_inbound_events_on_provider_and_external_id", unique: true, where: "(external_id IS NOT NULL)"
  end

  create_table "invitations", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "email_address", null: false
    t.string "token", null: false
    t.datetime "accepted_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_id"], name: "index_invitations_on_account_id"
    t.index ["token"], name: "index_invitations_on_token", unique: true
  end

  create_table "magic_links", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "identity_id", null: false
    t.string "code", null: false
    t.string "purpose", default: "sign_in", null: false
    t.datetime "expires_at", null: false
    t.datetime "used_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["code"], name: "index_magic_links_on_code", unique: true
    t.index ["identity_id"], name: "index_magic_links_on_identity_id"
  end

  create_table "memberships", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "user_id", null: false
    t.uuid "account_id", null: false
    t.integer "role", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_id"], name: "index_memberships_on_account_id"
    t.index ["user_id", "account_id"], name: "index_memberships_on_user_id_and_account_id", unique: true
    t.index ["user_id"], name: "index_memberships_on_user_id"
  end

  create_table "notifications", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "kind", null: false
    t.string "title", null: false
    t.string "body"
    t.string "path"
    t.datetime "read_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_id", "created_at"], name: "index_notifications_on_account_id_and_created_at"
  end

  create_table "page_links", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "source_page_id", null: false
    t.uuid "target_page_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["source_page_id", "target_page_id"], name: "index_page_links_on_source_page_id_and_target_page_id", unique: true
    t.index ["source_page_id"], name: "index_page_links_on_source_page_id"
    t.index ["target_page_id"], name: "index_page_links_on_target_page_id"
  end

  create_table "pages", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "parent_id"
    t.string "title", default: "", null: false
    t.text "body", default: "", null: false
    t.string "icon"
    t.boolean "template", default: false, null: false
    t.boolean "favorite", default: false, null: false
    t.integer "position", default: 0, null: false
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "aliases", default: [], null: false, array: true
    t.string "kind", default: "page", null: false
    t.string "link_titles", default: [], null: false, array: true
    t.string "category"
    t.string "note_date"
    t.text "ciphertext"
    t.integer "key_version"
    t.string "record_refs", default: [], null: false, array: true
    t.index ["account_id", "parent_id", "position"], name: "index_pages_on_account_id_and_parent_id_and_position"
    t.index ["account_id", "updated_at"], name: "index_pages_on_account_id_and_updated_at"
    t.index ["parent_id"], name: "index_pages_on_parent_id"
    t.index ["record_refs"], name: "index_pages_on_record_refs", using: :gin
  end

  create_table "passkeys", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "identity_id", null: false
    t.string "external_id", null: false
    t.text "public_key", null: false
    t.bigint "sign_count", default: 0, null: false
    t.string "name"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["external_id"], name: "index_passkeys_on_external_id", unique: true
    t.index ["identity_id"], name: "index_passkeys_on_identity_id"
  end

  create_table "pending_sign_ins", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.string "code", null: false
    t.string "device_name"
    t.uuid "session_id"
    t.string "error"
    t.datetime "expires_at", null: false
    t.string "ip_address"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["code"], name: "index_pending_sign_ins_on_code", unique: true
    t.index ["session_id"], name: "index_pending_sign_ins_on_session_id"
  end

  create_table "projects", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "name", null: false
    t.string "color", default: "blue", null: false
    t.string "keyword"
    t.integer "position", default: 0, null: false
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.uuid "page_id"
    t.index ["account_id", "position"], name: "index_projects_on_account_id_and_position"
    t.index ["page_id"], name: "index_projects_on_page_id"
  end

  create_table "publications", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "page_id"
    t.string "slug", null: false
    t.uuid "author_user_id"
    t.string "author_name", null: false
    t.string "title", default: "", null: false
    t.text "body", default: "", null: false
    t.jsonb "link_targets", default: {}, null: false
    t.uuid "linked_page_ids", default: [], null: false, array: true
    t.jsonb "look", default: {}, null: false
    t.jsonb "display", default: {}, null: false
    t.datetime "edited_at", null: false
    t.datetime "published_at", null: false
    t.string "password_digest"
    t.integer "password_version", default: 0, null: false
    t.datetime "expires_at"
    t.datetime "taken_down_at"
    t.string "takedown_reason"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.uuid "domain_id"
    t.index ["account_id"], name: "index_publications_on_account_id"
    t.index ["author_user_id"], name: "index_publications_on_author_user_id"
    t.index ["domain_id"], name: "index_publications_on_domain_id"
    t.index ["linked_page_ids"], name: "index_publications_on_linked_page_ids", using: :gin
    t.index ["page_id"], name: "index_publications_on_page_id", unique: true
  end

  create_table "published_slugs", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.string "host", default: "", null: false
    t.string "slug", null: false
    t.uuid "publication_id"
    t.datetime "released_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["host", "slug"], name: "index_published_slugs_on_host_and_slug", unique: true
    t.index ["publication_id"], name: "index_published_slugs_on_publication_id"
  end

  create_table "publishing_domains", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "host", null: false
    t.string "token", null: false
    t.string "status", default: "pending", null: false
    t.string "failure"
    t.datetime "checked_at"
    t.datetime "verified_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_id", "host"], name: "index_publishing_domains_on_account_id_and_host", unique: true
    t.index ["account_id"], name: "index_publishing_domains_on_account_id"
    t.index ["host"], name: "index_publishing_domains_on_host", unique: true, where: "((status)::text = 'verified'::text)"
  end

  create_table "remote_mcp_servers", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "user_id", null: false
    t.string "name", null: false
    t.string "url", null: false
    t.boolean "enabled", default: true, null: false
    t.string "auth_kind", default: "none", null: false
    t.string "header_name"
    t.text "header_value"
    t.string "oauth_client_id"
    t.text "oauth_client_secret"
    t.text "oauth_client_information"
    t.text "oauth_tokens"
    t.text "oauth_pending"
    t.jsonb "tools", default: [], null: false
    t.datetime "tools_refreshed_at"
    t.string "last_error"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.jsonb "allowed_tools", default: [], null: false
    t.index ["user_id"], name: "index_remote_mcp_servers_on_user_id"
  end

  create_table "routine_runs", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "routine_id", null: false
    t.datetime "started_at", null: false
    t.datetime "finished_at"
    t.datetime "target_finish_at"
    t.string "status", default: "running", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["routine_id", "started_at"], name: "index_routine_runs_on_routine_id_and_started_at"
    t.index ["routine_id"], name: "index_routine_runs_on_routine_id"
  end

  create_table "routine_step_runs", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "routine_run_id", null: false
    t.uuid "routine_step_id", null: false
    t.integer "position", default: 0, null: false
    t.integer "predicted_seconds", default: 0, null: false
    t.datetime "started_at"
    t.datetime "ended_at"
    t.integer "paused_seconds", default: 0, null: false
    t.string "outcome"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["routine_run_id"], name: "index_routine_step_runs_on_routine_run_id"
    t.index ["routine_step_id", "ended_at"], name: "index_routine_step_runs_on_routine_step_id_and_ended_at"
    t.index ["routine_step_id"], name: "index_routine_step_runs_on_routine_step_id"
  end

  create_table "routine_steps", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "routine_id", null: false
    t.string "name", null: false
    t.string "icon"
    t.integer "estimated_seconds", default: 300, null: false
    t.boolean "optional", default: false, null: false
    t.integer "position", default: 0, null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.uuid "page_id"
    t.index ["page_id"], name: "index_routine_steps_on_page_id"
    t.index ["routine_id", "position"], name: "index_routine_steps_on_routine_id_and_position"
    t.index ["routine_id"], name: "index_routine_steps_on_routine_id"
  end

  create_table "routines", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "name", null: false
    t.string "icon"
    t.string "color", default: "blue", null: false
    t.time "finish_by"
    t.string "days", default: [], null: false, array: true
    t.integer "position", default: 0, null: false
    t.boolean "halfway_cue", default: true, null: false
    t.boolean "sound", default: true, null: false
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_id", "position"], name: "index_routines_on_account_id_and_position"
  end

  create_table "sessions", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "identity_id", null: false
    t.string "token", null: false
    t.string "kind", default: "browser", null: false
    t.string "name"
    t.string "user_agent"
    t.string "ip_address"
    t.datetime "last_used_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "scopes", array: true
    t.string "extension_id"
    t.uuid "account_id"
    t.string "secret_digest"
    t.datetime "expires_at"
    t.string "last_used_ip"
    t.text "public_key"
    t.text "encrypted_private_key"
    t.text "token_certificate"
    t.uuid "token_signer_id"
    t.uuid "browser_session_id"
    t.index ["account_id"], name: "index_sessions_on_account_id"
    t.index ["browser_session_id"], name: "index_sessions_on_browser_session_id"
    t.index ["identity_id"], name: "index_sessions_on_identity_id"
    t.index ["token"], name: "index_sessions_on_token", unique: true
  end

  create_table "sync_links", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "connection_id", null: false
    t.string "record_type", null: false
    t.uuid "record_id", null: false
    t.string "external_id", null: false
    t.string "external_version"
    t.datetime "pushed_at"
    t.datetime "pulled_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["connection_id", "external_id"], name: "index_sync_links_on_connection_id_and_external_id", unique: true
    t.index ["connection_id"], name: "index_sync_links_on_connection_id"
    t.index ["record_type", "record_id", "connection_id"], name: "idx_on_record_type_record_id_connection_id_ae46f4ad4c", unique: true
    t.index ["record_type", "record_id"], name: "index_sync_links_on_record"
  end

  create_table "taggings", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "tag_id", null: false
    t.string "taggable_type", null: false
    t.uuid "taggable_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["tag_id", "taggable_type", "taggable_id"], name: "index_taggings_on_tag_id_and_taggable_type_and_taggable_id", unique: true
    t.index ["tag_id"], name: "index_taggings_on_tag_id"
    t.index ["taggable_type", "taggable_id"], name: "index_taggings_on_taggable"
  end

  create_table "tags", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "name", null: false
    t.string "color", default: "gray", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_id", "name"], name: "index_tags_on_account_id_and_name", unique: true
  end

  create_table "tasks", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.uuid "project_id"
    t.uuid "parent_id"
    t.uuid "page_id"
    t.string "title", null: false
    t.text "notes", default: "", null: false
    t.string "status", default: "inbox", null: false
    t.integer "priority", default: 0, null: false
    t.integer "duration_minutes"
    t.date "due_on"
    t.datetime "scheduled_at"
    t.string "recurrence"
    t.integer "position", default: 0, null: false
    t.integer "board_column", default: 0, null: false
    t.datetime "completed_at"
    t.datetime "paused_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.string "location"
    t.string "category"
    t.integer "duration_before_focus"
    t.string "record_refs", default: [], null: false, array: true
    t.index ["account_id", "due_on"], name: "index_tasks_on_account_id_and_due_on"
    t.index ["account_id", "scheduled_at"], name: "index_tasks_on_account_id_and_scheduled_at"
    t.index ["account_id", "status", "position"], name: "index_tasks_on_account_id_and_status_and_position"
    t.index ["page_id"], name: "index_tasks_on_page_id"
    t.index ["parent_id"], name: "index_tasks_on_parent_id"
    t.index ["project_id"], name: "index_tasks_on_project_id"
  end

  create_table "users", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "identity_id", null: false
    t.string "name", null: false
    t.string "timezone", default: "UTC", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.boolean "ai_enabled", default: false, null: false
    t.index ["identity_id"], name: "index_users_on_identity_id", unique: true
  end

  create_table "web_search_providers", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "user_id", null: false
    t.string "kind", null: false
    t.string "base_url"
    t.text "api_key"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id"], name: "index_web_search_providers_on_user_id", unique: true
  end

  create_table "webhooks", id: :uuid, default: -> { "gen_random_uuid()" }, force: :cascade do |t|
    t.uuid "account_id", null: false
    t.string "url", null: false
    t.string "secret", null: false
    t.string "events", default: [], null: false, array: true
    t.boolean "enabled", default: true, null: false
    t.datetime "last_delivered_at"
    t.integer "last_status"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["account_id"], name: "index_webhooks_on_account_id"
  end

  add_foreign_key "ai_actions", "accounts"
  add_foreign_key "ai_actions", "ai_runs", on_delete: :cascade
  add_foreign_key "ai_actions", "remote_mcp_servers", on_delete: :nullify
  add_foreign_key "ai_actions", "sessions", on_delete: :nullify
  add_foreign_key "ai_actions", "users"
  add_foreign_key "ai_providers", "users"
  add_foreign_key "ai_runs", "accounts"
  add_foreign_key "ai_runs", "ai_providers", on_delete: :nullify
  add_foreign_key "ai_runs", "ai_runs", column: "conversation_id", on_delete: :cascade
  add_foreign_key "ai_runs", "users"
  add_foreign_key "collection_keys", "accounts", on_delete: :cascade
  add_foreign_key "collection_keys", "identity_keys", column: "signer_id", on_delete: :nullify
  add_foreign_key "collection_keys", "identity_keys", on_delete: :cascade
  add_foreign_key "collection_keys", "sessions", on_delete: :cascade
  add_foreign_key "extension_files", "accounts"
  add_foreign_key "extension_installs", "accounts"
  add_foreign_key "extension_records", "accounts"
  add_foreign_key "identity_key_grants", "identity_keys", on_delete: :cascade
  add_foreign_key "identity_key_grants", "sessions", on_delete: :cascade
  add_foreign_key "identity_key_signatures", "identity_keys", column: "signer_id", on_delete: :cascade
  add_foreign_key "identity_key_signatures", "identity_keys", column: "subject_id", on_delete: :cascade
  add_foreign_key "identity_keys", "identities", on_delete: :cascade
  add_foreign_key "invitations", "accounts"
  add_foreign_key "magic_links", "identities"
  add_foreign_key "memberships", "accounts"
  add_foreign_key "memberships", "users"
  add_foreign_key "passkeys", "identities"
  add_foreign_key "pending_sign_ins", "sessions", on_delete: :nullify
  add_foreign_key "projects", "pages", on_delete: :nullify
  add_foreign_key "publications", "accounts"
  add_foreign_key "publications", "pages", on_delete: :nullify
  add_foreign_key "publications", "publishing_domains", column: "domain_id", on_delete: :nullify
  add_foreign_key "publications", "users", column: "author_user_id", on_delete: :nullify
  add_foreign_key "published_slugs", "publications", on_delete: :nullify
  add_foreign_key "publishing_domains", "accounts"
  add_foreign_key "remote_mcp_servers", "users"
  add_foreign_key "routine_steps", "pages", on_delete: :nullify
  add_foreign_key "sessions", "accounts", on_delete: :cascade
  add_foreign_key "sessions", "identities"
  add_foreign_key "sessions", "identity_keys", column: "token_signer_id", on_delete: :nullify
  add_foreign_key "sessions", "sessions", column: "browser_session_id", on_delete: :cascade
  add_foreign_key "users", "identities"
  add_foreign_key "web_search_providers", "users"
end
