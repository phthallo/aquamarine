class Integrations::OAuthBase
  def provider
    self.class.name.split("::")[1].underscore
  end

  def credentials
    Aquamarine.provider(provider) or raise Integrations::Error, "#{provider} is not configured on this server."
  end

  def redirect_uri
    Rails.application.routes.url_helpers.integrations_callback_url(provider: provider, **Aquamarine.url_options)
  end

  def pkce_challenge(verifier)
    Base64.urlsafe_encode64(Digest::SHA256.digest(verifier), padding: false)
  end

  # Refreshes when the provider gave a refresh token and the access token is
  # about to expire. Providers without expiry return the connection untouched.
  def ensure_fresh(connection)
    return connection unless connection.expired? && connection.refresh_token.present?
    refresh(connection)
  end

  def revoke(_connection)
  end

  private

  def store!(connection, token_response, extra = {})
    expires_in = token_response["expires_in"]
    connection.assign_attributes(
      access_token: token_response["access_token"],
      refresh_token: token_response["refresh_token"].presence || connection.refresh_token,
      expires_at: expires_in ? Time.current + expires_in.to_i.seconds : nil,
      scopes: token_response["scope"].presence || connection.scopes,
      status: "connected", last_error: nil, **extra
    )
    connection.save!
    connection
  end
end
