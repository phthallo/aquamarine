# Finishes the OAuth round trip the browser carried and lands in the web app;
# the client re-reads its connections when it gets focus back. A flow the
# web app started lands on its Integrations settings.
class Integrations::CallbacksController < ApplicationController
  skip_before_action :set_current_account

  def show
    pending = session.delete(:oauth) || {}
    provider = params[:provider]
    account = Current.user.accounts.find_by(id: pending["account_id"])

    unless account && pending["provider"] == provider && pending["state"].present? && ActiveSupport::SecurityUtils.secure_compare(pending["state"], params[:state].to_s)
      return redirect_to accounts_path, alert: "The connection attempt did not match. Try again."
    end
    back = pending["web"] == true ? account_app_route_path(account, path: "settings/integrations") : account_app_path(account)
    if params[:error].present?
      return redirect_to back, alert: "#{Integrations.describe(provider)[:name]} declined the connection."
    end

    Current.account = account
    connection = Integrations.oauth_for(provider).complete(account, code: params[:code], verifier: pending["verifier"])
    Integrations::SyncJob.perform_later(connection)
    redirect_to back, notice: "#{Integrations.describe(provider)[:name]} connected."
  rescue Integrations::Error => e
    redirect_to back, alert: e.message
  end
end
