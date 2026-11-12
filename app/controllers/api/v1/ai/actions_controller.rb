# Accepting, rejecting and undoing what the AI proposed, and listing and
# undoing what MCP clients changed. Only the user who ran the request sees
# its changes, and only in the workspace it ran in. MCP changes are not
# behind the AI setting, since an MCP client does not need it.
class Api::V1::Ai::ActionsController < Api::V1::Ai::BaseController
  before_action :require_ai_enabled, except: %i[index undo]
  before_action :set_action, except: :index

  def index
    render json: actions.from_mcp_clients.limit(100).includes(:remote_mcp_server)
  end

  rescue_from ::Ai::Executor::Refused do |e|
    render json: { error: e.message, action: @action.reload.as_json }, status: :conflict
  end

  def apply
    render json: ::Ai::Executor.new(@action).apply!(sealed: sealed_event).as_json
  end

  def reject
    @action.with_lock do
      raise ::Ai::Executor::Refused, "This change was already #{@action.status}." unless @action.status == "proposed"
      @action.update!(status: "rejected")
      @action.forget_sealed_text! if @action.tool == "events_create" && account.core_install&.encrypted?("calendar_events")
    end
    render json: @action.as_json
  end

  def undo
    render json: ::Ai::Executor.new(@action).undo!.as_json
  end

  private

  def actions
    AiAction.where(user: Current.user, account: account)
  end

  # An event the app encrypted when accepting it; its id is bound into the ciphertext.
  def sealed_event
    sealed = params[:sealed] or return
    sealed = sealed.permit(:id, :ciphertext, :key_version)
    raise ActionController::BadRequest, "sealed.id must be a UUID" unless sealed[:id].to_s.match?(Api::V1::ExtensionRecordsController::UUID)
    raise ActionController::BadRequest, "sealed needs ciphertext and key_version" if sealed[:ciphertext].blank? || sealed[:key_version].blank?
    sealed.to_h.symbolize_keys
  end

  def set_action
    @action = actions.find(params[:id])
  end
end
