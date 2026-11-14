# Starts a provider's OAuth flow in the browser. The pending state lives in
# the browser session, which is what Integrations::CallbacksController checks
# when the provider sends the user back.
module OauthStart
  extend ActiveSupport::Concern

  TOKEN_PURPOSE = "oauth_start"
  TOKEN_LIFETIME = 10.minutes

  # A signed token a native client hands to the browser start URL, so the
  # browser session can begin the flow for the right workspace and user.
  # `web` marks a flow the web app started, which the callback sends back to
  # the web app's settings.
  def self.token_for(provider, account, user, web: false)
    Rails.application.message_verifier(TOKEN_PURPOSE).generate(
      { "provider" => provider, "account_id" => account.id, "user_id" => user.id, "web" => web }, expires_in: TOKEN_LIFETIME
    )
  end

  def self.read_token(token)
    Rails.application.message_verifier(TOKEN_PURPOSE).verified(token.to_s) || {}
  end

  private

  def start_oauth(provider, account, web: false)
    state = SecureRandom.hex(16)
    verifier = SecureRandom.urlsafe_base64(48)
    session[:oauth] = { "provider" => provider, "state" => state, "account_id" => account.id, "verifier" => verifier, "web" => web }
    redirect_to Integrations.oauth_for(provider).authorize_url(state: state, verifier: verifier), allow_other_host: true
  end
end
