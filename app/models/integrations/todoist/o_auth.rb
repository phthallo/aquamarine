class Integrations::Todoist::OAuth < Integrations::OAuthBase
  AUTHORIZE_URL = "https://app.todoist.com/oauth/authorize"
  TOKEN_URL = "https://api.todoist.com/oauth/access_token"
  REVOKE_URL = "https://api.todoist.com/api/v1/revoke"
  SCOPES = "data:read_write,data:delete,project:delete"

  def authorize_url(state:, verifier:)
    query = { client_id: credentials[:client_id], scope: SCOPES, state: state,
              code_challenge: pkce_challenge(verifier), code_challenge_method: "S256" }
    "#{AUTHORIZE_URL}?#{query.to_query}"
  end

  def complete(account, code:, verifier:)
    response = Integrations.http.post(TOKEN_URL, { client_id: credentials[:client_id], client_secret: credentials[:client_secret],
      code: code, code_verifier: verifier })
    body = response.body
    raise Integrations::Error, "Todoist returned #{body['error']}." unless response.success? && body["access_token"]

    connection = account.connections.find_or_initialize_by(provider: "todoist")
    store!(connection, body)
  end

  def refresh(connection)
    response = Integrations.http.post(TOKEN_URL, { client_id: credentials[:client_id], client_secret: credentials[:client_secret],
      grant_type: "refresh_token", refresh_token: connection.refresh_token })
    body = response.body
    unless response.success?
      connection.update!(status: "expired", last_error: body["error"].to_s)
      raise Integrations::Error, "Todoist refresh failed: #{body['error']}."
    end
    store!(connection, body)
  end

  def revoke(connection)
    Integrations.http.post(REVOKE_URL, { client_id: credentials[:client_id], client_secret: credentials[:client_secret], token: connection.access_token })
  end
end
