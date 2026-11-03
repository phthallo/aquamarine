class Integrations::Slack::OAuth < Integrations::OAuthBase
  AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize"
  TOKEN_URL = "https://slack.com/api/oauth.v2.access"
  BOT_SCOPES = %w[chat:write chat:write.public commands reactions:read channels:history channels:read im:history].freeze
  USER_SCOPES = %w[reactions:read].freeze

  def authorize_url(state:, verifier: nil)
    query = { client_id: credentials[:client_id], scope: BOT_SCOPES.join(","), user_scope: USER_SCOPES.join(","),
              redirect_uri: redirect_uri, state: state }
    "#{AUTHORIZE_URL}?#{query.to_query}"
  end

  def complete(account, code:, verifier: nil)
    response = Integrations.http.post(TOKEN_URL, { client_id: credentials[:client_id], client_secret: credentials[:client_secret],
      code: code, redirect_uri: redirect_uri }).body
    raise Integrations::Error, "Slack returned #{response['error']}." unless response["ok"]

    connection = account.connections.find_or_initialize_by(provider: "slack")
    store!(connection, response,
      secondary_token: response.dig("authed_user", "access_token"),
      external_account_id: response.dig("team", "id"),
      external_account_name: response.dig("team", "name"))
    connection.update_setting!("bot_user_id", response["bot_user_id"])
    connection.update_setting!("user_id", response.dig("authed_user", "id"))
    connection
  end

  def refresh(connection)
    response = Integrations.http.post(TOKEN_URL, { client_id: credentials[:client_id], client_secret: credentials[:client_secret],
      grant_type: "refresh_token", refresh_token: connection.refresh_token }).body
    raise Integrations::Error, "Slack refresh failed: #{response['error']}." unless response["ok"]
    store!(connection, response)
  end

  def revoke(connection)
    Integrations.http.post("https://slack.com/api/auth.revoke", {}, { "Authorization" => "Bearer #{connection.access_token}" })
  end
end
