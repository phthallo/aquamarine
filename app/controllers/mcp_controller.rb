# The MCP endpoint, streamable HTTP without a server-to-client stream: each
# POST carries one JSON-RPC message and is answered in full. Only a bearer
# token signs in, never the browser cookie, so a page cannot be made to post
# here. The scope check runs before the message reaches the server, so a
# missing scope is an HTTP 403 with the same body as the REST API.
class McpController < ActionController::API
  include Authentication

  before_action :set_account, :read_message, :require_scope, only: :create

  def create
    json = McpWorkspace.new(Current.account, Current.session).server.handle_json(request.raw_post)
    return head :accepted if json.nil?
    render body: json, content_type: "application/json"
  end

  def unsupported
    render json: { error: "only POST is supported" }, status: :method_not_allowed
  end

  private

  def resume_session
    session_record = Session.resume(bearer_token) or return false
    Current.session = session_record
    Current.identity = session_record.identity
    Current.user = session_record.identity.user
    true
  end

  def request_authentication
    render json: { error: "unauthenticated" }, status: :unauthorized
  end

  def set_account
    user = Current.user or return render(json: { error: "profile incomplete" }, status: :forbidden)
    account_id = request.headers["X-Aquamarine-Account"].presence || params[:account_id].presence
    Current.account = account_id ? user.accounts.find(account_id) : user.accounts.order(:created_at).first
    render(json: { error: "no workspace" }, status: :forbidden) unless Current.account
  rescue ActiveRecord::RecordNotFound
    render json: { error: "no workspace" }, status: :forbidden
  end

  def read_message
    @message = JSON.parse(request.raw_post, symbolize_names: true)
    render json: { error: "one JSON-RPC message per request" }, status: :bad_request unless @message.is_a?(Hash)
  rescue JSON::ParserError
    render json: { error: "invalid JSON" }, status: :bad_request
  end

  def require_scope
    denial = McpWorkspace.denial(@message, Current.session)
    render json: denial, status: :forbidden if denial
  end
end
