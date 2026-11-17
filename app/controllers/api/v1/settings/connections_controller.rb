class Api::V1::Settings::ConnectionsController < Api::V1::BaseController
  before_action :require_manager, except: :index
  before_action :set_connection, only: %i[update sync destroy]

  def index
    render json: Integrations::PROVIDERS.map { entry(_1) }
  end

  # OAuth has to run in the browser, so this answers the URL the client opens
  # there; the callback finishes the connection and the client re-fetches.
  def create
    provider = params.require(:provider)
    return render json: { error: "Unknown provider." }, status: :unprocessable_entity unless Integrations::PROVIDERS.include?(provider)
    unless Aquamarine.provider_configured?(provider)
      return render json: { error: "#{Integrations.describe(provider)[:name]} is not configured on this server." }, status: :unprocessable_entity
    end

    token = OauthStart.token_for(provider, account, Current.user)
    render json: { url: integrations_start_url(provider: provider, token: token) }
  end

  def update
    allowed = Integrations.describe(@connection.provider)[:settings].keys
    @connection.update!(settings: @connection.settings.merge(params.fetch(:settings, {}).permit(*allowed).to_h))
    render json: entry(@connection.provider)
  end

  def sync
    Integrations::SyncJob.perform_later(@connection)
    head :accepted
  end

  def destroy
    Integrations.oauth_for(@connection.provider).revoke(@connection) rescue nil
    @connection.destroy!
    head :no_content
  end

  private

  def set_connection
    @connection = account.connections.find_by!(provider: params[:provider])
  end

  def entry(provider)
    description = Integrations.describe(provider)
    connection = account.connection_for(provider)
    {
      provider: provider,
      name: description[:name],
      summary: description[:summary],
      configured: Aquamarine.provider_configured?(provider),
      settings: description[:settings].map { |key, spec| { key: key, label: spec[:label], type: spec[:type], default: spec[:default] } },
      connection: connection && {
        status: connection.status,
        connected: connection.connected?,
        team_name: connection.setting("team_name"),
        last_synced_at: connection.last_synced_at,
        last_error: connection.last_error,
        settings: description[:settings].keys.index_with { |key| Integrations.setting(connection, key) }
      }
    }
  end
end
