# Accepting, rejecting and undoing what the AI proposed. Only the user who
# ran the request sees its changes, and only in the workspace it ran in.
class Api::V1::Ai::ActionsController < Api::V1::Ai::BaseController
  before_action :require_ai_enabled
  before_action :set_action

  rescue_from ::Ai::Executor::Refused do |e|
    render json: { error: e.message, action: @action.reload.as_json }, status: :conflict
  end

  def apply
    render json: ::Ai::Executor.new(@action).apply!.as_json
  end

  def reject
    @action.with_lock do
      raise ::Ai::Executor::Refused, "This change was already #{@action.status}." unless @action.status == "proposed"
      @action.update!(status: "rejected")
    end
    render json: @action.as_json
  end

  def undo
    render json: ::Ai::Executor.new(@action).undo!.as_json
  end

  private

  def set_action
    @action = AiAction.where(user: Current.user, account: account).find(params[:id])
  end
end
