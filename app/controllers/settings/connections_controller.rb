class Settings::ConnectionsController < Settings::BaseController
  def index
    @providers = Integrations::PROVIDERS.map do |provider|
      [ provider, Integrations.describe(provider), Current.account.connection_for(provider) ]
    end
  end

  # Starts the OAuth flow for one provider.
  def create
    provider = params.require(:provider)
    return redirect_to account_settings_connections_path(Current.account), alert: "Unknown provider." unless Integrations::PROVIDERS.include?(provider)
    unless Aquamarine.provider_configured?(provider)
      return redirect_to account_settings_connections_path(Current.account), alert: "#{Integrations.describe(provider)[:name]} is not configured on this server."
    end

    state = SecureRandom.hex(16)
    verifier = SecureRandom.urlsafe_base64(48)
    session[:oauth] = { "provider" => provider, "state" => state, "account_id" => Current.account.id, "verifier" => verifier }
    redirect_to Integrations.oauth_for(provider).authorize_url(state: state, verifier: verifier), allow_other_host: true
  end

  def update
    connection = Current.account.connections.find_by!(provider: params[:provider])
    allowed = Integrations.describe(connection.provider)[:settings].keys
    connection.update!(settings: connection.settings.merge(params.fetch(:settings, {}).permit(*allowed).to_h))
    redirect_to account_settings_connections_path(Current.account), notice: "Saved."
  end

  def sync
    connection = Current.account.connections.find_by!(provider: params[:provider])
    Integrations::SyncJob.perform_later(connection)
    redirect_to account_settings_connections_path(Current.account), notice: "Sync started."
  end

  def destroy
    connection = Current.account.connections.find_by!(provider: params[:provider])
    Integrations.oauth_for(connection.provider).revoke(connection) rescue nil
    connection.destroy!
    redirect_to account_settings_connections_path(Current.account), notice: "Disconnected."
  end
end
