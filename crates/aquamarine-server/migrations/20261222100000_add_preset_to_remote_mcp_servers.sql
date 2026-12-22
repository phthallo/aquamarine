-- The key of the listed service this server is, null for a custom URL.
ALTER TABLE remote_mcp_servers ADD COLUMN preset character varying;
CREATE UNIQUE INDEX index_remote_mcp_servers_on_user_id_and_preset ON remote_mcp_servers (user_id, preset) WHERE (preset IS NOT NULL);
