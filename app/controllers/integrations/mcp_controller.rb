# OAuth sign-in to a user's third-party MCP server, carried by the browser.
# The start binds the attempt to this browser session, and the callback only
# finishes an attempt this session started, for a server this user owns. A
# sign-in the web app started lands on its AI settings.
class Integrations::McpController < ApplicationController
  OAUTH_ERRORS = [ MCP::Client::OAuth::Flow::AuthorizationError, OutboundUrl::Refused, Faraday::Error, JSON::ParserError, ArgumentError ].freeze

  def start
    pending = McpOauth.read_token(params[:token])
    server = Current.user.remote_mcp_servers.find_by(id: pending["server_id"])
    account = Current.user.accounts.find_by(id: pending["account_id"])
    unless server && account && pending["user_id"] == Current.user.id && server.auth_kind == "oauth" && Current.user.ai_enabled
      return redirect_to accounts_path, alert: "The sign-in link has expired. Start again from the app."
    end

    web = pending["web"] == true
    flow = MCP::Client::OAuth::Flow.new(provider: server.oauth_provider)
    flow.run!(server_url: server.url)
    session[:mcp_oauth] = { "server_id" => server.id, "account_id" => account.id, "state" => McpOauth.state_from(flow.authorization_url), "web" => web }
    redirect_to flow.authorization_url, allow_other_host: true
  rescue *OAUTH_ERRORS => e
    server&.update_columns(last_error: "Sign-in could not start: #{e.message.first(200)}", updated_at: Time.current)
    redirect_to account ? back_to_app(account, web) : accounts_path, alert: "#{server&.name || 'The server'} sign-in could not start."
  end

  def callback
    pending = session.delete(:mcp_oauth) || {}
    server = Current.user.remote_mcp_servers.find_by(id: pending["server_id"])
    account = Current.user.accounts.find_by(id: pending["account_id"])
    unless server && account && Current.user.ai_enabled && pending["state"].present? && ActiveSupport::SecurityUtils.secure_compare(pending["state"], params[:state].to_s)
      return redirect_to accounts_path, alert: "The sign-in attempt did not match. Try again."
    end
    back = back_to_app(account, pending["web"] == true)

    MCP::Client::OAuth::Flow.new(provider: server.oauth_provider).finish!(server_url: server.url, callback_params: request.query_parameters)
    begin
      ::Ai::RemoteSession.new(server.reload).refresh_tools!
    rescue ::Ai::RemoteSession::Error
      nil
    end
    redirect_to back, notice: "Signed in to #{server.name}."
  rescue *OAUTH_ERRORS => e
    server&.update_columns(last_error: "Sign-in failed: #{e.message.first(200)}", updated_at: Time.current)
    redirect_to back, alert: "Signing in to #{server.name} failed."
  end

  private

  def back_to_app(account, web)
    web ? account_app_route_path(account, path: "settings/ai") : account_app_path(account)
  end
end
