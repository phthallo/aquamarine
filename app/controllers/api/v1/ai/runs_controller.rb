class Api::V1::Ai::RunsController < Api::V1::Ai::BaseController
  before_action :require_ai_enabled

  def index
    render json: runs.order(created_at: :desc).limit(20).includes(ai_actions: :remote_mcp_server).map(&:as_json)
  end

  def show
    render json: runs.find(params[:id]).expire_if_stale!.as_json
  end

  def create
    return render(json: { error: "Add an AI provider in Settings > AI first." }, status: :unprocessable_entity) unless Current.user.ai_provider
    prompt = params[:prompt].to_s.strip
    return render(json: { error: "Ask something first." }, status: :unprocessable_entity) if prompt.blank?

    context = params.fetch(:context, {}).permit(:selection, :page_id, :screen, task_ids: [], event_ids: [], page_ids: []).to_h
    run = ::Ai::Agent.start(user: Current.user, account: account, prompt: prompt, context: context)
    render json: run.as_json, status: :accepted
  end

  private

  def runs
    Current.user.ai_runs.where(account: account)
  end
end
