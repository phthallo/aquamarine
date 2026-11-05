class Api::V1::Ai::SettingsController < Api::V1::Ai::BaseController
  def show
    render json: payload
  end

  def update
    Current.user.update!(params.permit(:ai_enabled))
    render json: payload
  end

  private

  def payload
    user = Current.user
    { ai_enabled: user.ai_enabled, ready: user.ai_ready?, providers: user.ai_providers.ordered.map(&:as_json),
      servers: user.remote_mcp_servers.ordered.map(&:as_json), web_search: user.web_search_provider&.as_json }
  end
end
