# The signed token a client hands to the browser so the browser session can
# start the OAuth sign-in for one of the user's MCP servers.
module McpOauth
  PURPOSE = "mcp_oauth_start"

  module_function

  # `web` marks a sign-in the web app started; see OauthStart.token_for.
  def token_for(server, account, web: false)
    Rails.application.message_verifier(PURPOSE).generate(
      { "server_id" => server.id, "user_id" => server.user_id, "account_id" => account.id, "web" => web }, expires_in: 10.minutes
    )
  end

  def read_token(token)
    Rails.application.message_verifier(PURPOSE).verified(token.to_s) || {}
  end

  def state_from(url)
    Rack::Utils.parse_query(URI.parse(url).query.to_s)["state"]
  end
end
