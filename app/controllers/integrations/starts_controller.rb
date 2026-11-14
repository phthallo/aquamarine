# Native clients cannot run OAuth inside the app, so they open this URL in the
# browser with a short-lived token from the API; the browser session then
# carries the flow through the provider and the callback.
class Integrations::StartsController < ApplicationController
  include OauthStart

  def show
    pending = OauthStart.read_token(params[:token])
    provider = params[:provider]
    account = Current.user.accounts.find_by(id: pending["account_id"])

    unless account && pending["provider"] == provider && pending["user_id"] == Current.user.id && Integrations::PROVIDERS.include?(provider)
      return redirect_to accounts_path, alert: "The connection link has expired. Start again from the app."
    end
    unless Aquamarine.provider_configured?(provider)
      return redirect_to account_app_path(account), alert: "#{Integrations.describe(provider)[:name]} is not configured on this server."
    end

    start_oauth(provider, account, web: pending["web"] == true)
  end
end
