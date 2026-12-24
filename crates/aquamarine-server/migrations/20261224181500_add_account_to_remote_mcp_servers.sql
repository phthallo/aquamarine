-- What GitHub says of the member's sign-in: {"name": username, "installed":
-- whether the app is installed on any repository}. A missing key is unknown.
ALTER TABLE remote_mcp_servers ADD COLUMN account jsonb;
