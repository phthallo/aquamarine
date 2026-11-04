# Sign-in with a GitHub account. The web uses the authorization code flow;
# native clients use the device flow, so the client secret never leaves the
# server. Needs AQUAMARINE_GITHUB_CLIENT_ID and _CLIENT_SECRET, and the OAuth
# app must have "Enable Device Flow" switched on.
#
# An identity is still keyed by email address. GitHub is a way of proving
# that address (its primary verified email), plus a github_id link so a later
# change of email on GitHub keeps signing in to the same identity.
class GithubSignIn
  class Error < StandardError; end

  SCOPE = "read:user user:email"
  DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"

  def self.configured?
    Aquamarine.provider_configured?(:github)
  end

  def self.authorize_url(state:, redirect_uri:)
    query = { client_id: credentials[:client_id], redirect_uri: redirect_uri, scope: SCOPE, state: state }
    "https://github.com/login/oauth/authorize?#{query.to_query}"
  end

  def self.exchange(code, redirect_uri:)
    body = post("https://github.com/login/oauth/access_token",
      client_id: credentials[:client_id], client_secret: credentials[:client_secret], code: code, redirect_uri: redirect_uri)
    body["access_token"].presence || raise(Error, failure(body))
  end

  # Device flow, step one: a code the person types in at github.com/login/device.
  def self.device_code
    body = post("https://github.com/login/device/code", client_id: credentials[:client_id], scope: SCOPE)
    raise Error, failure(body) unless body["device_code"]
    body.slice("device_code", "user_code", "verification_uri", "expires_in", "interval")
  end

  # Device flow, step two: polled until the person has approved. Returns the
  # token, :pending, or :slow_down (the client must wait 5 more seconds between
  # polls, or GitHub never hands the token over).
  def self.device_token(device_code)
    body = post("https://github.com/login/oauth/access_token",
      client_id: credentials[:client_id], device_code: device_code, grant_type: DEVICE_GRANT)
    return body["access_token"] if body["access_token"].present?
    return :pending if body["error"] == "authorization_pending"
    return :slow_down if body["error"] == "slow_down"
    raise Error, failure(body)
  end

  # The identity already linked to this GitHub account, else the one with its
  # primary verified email, else a new one.
  def self.identity_for(access_token)
    account = github_account(access_token)
    identity = Identity.find_by(github_id: account[:id]) || Identity.find_or_initialize_by(email_address: account[:email])
    if identity.github_id.present? && identity.github_id != account[:id]
      raise Error, "#{identity.email_address} is already linked to another GitHub account. Disconnect it in Settings > Profile first."
    end
    identity.update!(github_id: account[:id], github_login: account[:login])
    identity
  end

  # Connects a GitHub account to a signed-in identity from Settings > Profile.
  def self.link!(identity, access_token)
    account = github_account(access_token)
    taken = Identity.where(github_id: account[:id]).where.not(id: identity.id).exists?
    raise Error, "That GitHub account already signs in to a different Aquamarine account." if taken
    identity.update!(github_id: account[:id], github_login: account[:login])
  end

  def self.unlink!(identity)
    identity.update!(github_id: nil, github_login: nil)
  end

  def self.github_account(access_token)
    user = get("https://api.github.com/user", access_token)
    email = primary_email(access_token)
    raise Error, "Your GitHub account needs a verified primary email address." if email.blank?
    { id: user["id"].to_s, login: user["login"], email: email }
  end

  def self.primary_email(access_token)
    emails = get("https://api.github.com/user/emails", access_token)
    emails.find { |e| e["primary"] && e["verified"] }&.dig("email")
  end

  def self.credentials
    Aquamarine.provider(:github) || raise(Error, "GitHub sign-in is not set up on this server.")
  end

  def self.failure(body)
    "GitHub sign-in failed: #{body["error_description"].presence || body["error"].presence || "no response"}."
  end

  def self.post(url, params)
    Integrations.http.post(url, params, { "Accept" => "application/json" }).body.to_h
  rescue Faraday::Error => e
    raise Error, "Could not reach GitHub: #{e.message}"
  end

  def self.get(url, access_token)
    response = Integrations.http.get(url, nil, { "Accept" => "application/vnd.github+json", "Authorization" => "Bearer #{access_token}" })
    raise Error, "GitHub did not accept the sign-in." unless response.success?
    response.body
  rescue Faraday::Error => e
    raise Error, "Could not reach GitHub: #{e.message}"
  end

  private_class_method :github_account, :primary_email, :credentials, :failure, :post, :get
end
