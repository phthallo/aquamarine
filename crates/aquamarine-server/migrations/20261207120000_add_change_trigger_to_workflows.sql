ALTER TABLE changes
    ADD COLUMN origin text,
    ADD COLUMN client text;
CREATE INDEX index_changes_on_trigger ON changes (account_id, record_type, action, id)
    WHERE origin IS DISTINCT FROM 'agent';
CREATE INDEX index_changes_on_account_id_and_record_id_and_id ON changes (account_id, record_id, id);
ALTER TABLE workflows
    ADD COLUMN on_record text,
    ADD COLUMN on_action text,
    ADD COLUMN last_change_id bigint,
    ADD COLUMN may_loop_client text;
CREATE INDEX index_workflows_on_change_trigger ON workflows (id) WHERE enabled AND trigger = 'change';
ALTER TABLE ai_runs
    ADD COLUMN started_by text,
    ADD COLUMN started_soon boolean;
