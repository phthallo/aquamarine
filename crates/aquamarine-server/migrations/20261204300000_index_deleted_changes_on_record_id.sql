CREATE INDEX index_changes_deleted_on_account_id_and_record_id ON changes (account_id, record_id) WHERE action = 'deleted';
