# A user's own third-party MCP servers. Secrets (the header value, an OAuth
# client secret, tokens) are write-only: the client sees whether they are set.
class Api::V1::Ai::ServersController < Api::V1::Ai::BaseController
  before_action :set_server, only: %i[update destroy refresh sign_in]
  before_action :require_ai_enabled, only: %i[refresh sign_in]

  def index
    render json: servers.ordered.map(&:as_json)
  end

  def create
    server = servers.create!(server_params)
    render json: server.as_json, status: :created
  end

  # A blank secret leaves the saved one alone.
  def update
    attrs = server_params
    %i[header_value oauth_client_secret].each { |key| attrs.delete(key) if attrs[key].blank? }
    @server.update!(attrs)
    render json: @server.as_json
  end

  def destroy
    @server.destroy!
    head :no_content
  end

  def refresh
    ::Ai::RemoteSession.new(@server).refresh_tools!
    render json: @server.reload.as_json
  rescue ::Ai::RemoteSession::Error => e
    render json: { error: e.message, server: @server.reload.as_json }, status: :unprocessable_entity
  end

  # The browser URL that starts the server's OAuth sign-in. The client opens
  # it in a browser signed in as the same user.
  def sign_in
    return render(json: { error: "This server does not use OAuth." }, status: :unprocessable_entity) unless @server.auth_kind == "oauth"
    render json: { url: integrations_mcp_start_url(token: McpOauth.token_for(@server, account, web: Current.session.web_app?)) }
  end

  private

  def servers
    Current.user.remote_mcp_servers
  end

  def set_server
    @server = servers.find(params[:id])
  end

  def server_params
    params.permit(:name, :url, :enabled, :auth_kind, :header_name, :header_value, :oauth_client_id, :oauth_client_secret, allowed_tools: []).to_h.symbolize_keys
  end
end
