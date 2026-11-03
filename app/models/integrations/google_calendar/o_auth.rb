class Integrations::GoogleCalendar::OAuth < Integrations::OAuthBase
  AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
  TOKEN_URL = "https://oauth2.googleapis.com/token"
  REVOKE_URL = "https://oauth2.googleapis.com/revoke"
  SCOPE = "https://www.googleapis.com/auth/calendar.events"

  def authorize_url(state:, verifier:)
    query = { client_id: credentials[:client_id], redirect_uri: redirect_uri, response_type: "code", scope: SCOPE,
              access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: state,
              code_challenge: pkce_challenge(verifier), code_challenge_method: "S256" }
    "#{AUTHORIZE_URL}?#{query.to_query}"
  end

  def complete(account, code:, verifier:)
    response = Integrations.http.post(TOKEN_URL, { client_id: credentials[:client_id], client_secret: credentials[:client_secret],
      code: code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirect_uri })
    body = response.body
    raise Integrations::Error, "Google returned #{body['error']}." unless response.success? && body["access_token"]

    connection = account.connections.find_or_initialize_by(provider: "google_calendar")
    store!(connection, body)
  end

  def refresh(connection)
    response = Integrations.http.post(TOKEN_URL, { client_id: credentials[:client_id], client_secret: credentials[:client_secret],
      grant_type: "refresh_token", refresh_token: connection.refresh_token })
    body = response.body
    unless response.success?
      connection.update!(status: "expired", last_error: body["error"].to_s)
      raise Integrations::Error, "Google refresh failed: #{body['error']}."
    end
    store!(connection, body)
  end

  def revoke(connection)
    Integrations.http.post(REVOKE_URL, { token: connection.refresh_token.presence || connection.access_token })
  end
end
