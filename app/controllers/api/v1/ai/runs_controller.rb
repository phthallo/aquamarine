class Api::V1::Ai::RunsController < Api::V1::Ai::BaseController
  before_action :require_ai_enabled, except: %i[index conversation destroy]

  # Past conversations, newest first, each as its first run with the
  # number of runs in it.
  def index
    roots = runs.conversations.order(created_at: :desc).limit(50).to_a
    counts = runs.where(conversation_id: roots.map(&:id)).group(:conversation_id).count
    render json: roots.map { |run| run.as_json.except(:actions).merge(runs: counts[run.id]) }
  end

  def show
    render json: runs.find(params[:id]).expire_if_stale!.as_json
  end

  def conversation
    run = runs.find(params[:id])
    render json: runs.where(conversation_id: run.conversation_id).order(:created_at, :id).includes(ai_actions: :remote_mcp_server).map(&:as_json)
  end

  def create
    return render(json: { error: "Add an AI provider in Settings > AI first." }, status: :unprocessable_entity) unless Current.user.ai_provider
    prompt = params[:prompt].to_s.strip
    return render(json: { error: "Ask something first." }, status: :unprocessable_entity) if prompt.blank?

    conversation = runs.find(params[:conversation_id]) if params[:conversation_id].present?
    context = params.fetch(:context, {}).permit(:selection, :page_id, :screen, :extension_id, task_ids: [], event_ids: [], page_ids: []).to_h
    run = ::Ai::Agent.start(user: Current.user, account: account, prompt: prompt, context: context, conversation: conversation)
    render json: run.as_json, status: :accepted
  rescue ::Ai::Agent::Refused => e
    render json: { error: e.message }, status: :conflict
  end

  # Deletes a whole conversation and the record of its changes; changes
  # already applied stay.
  def destroy
    run = runs.find(params[:id])
    runs.find(run.conversation_id).destroy!
    head :no_content
  end

  private

  def runs
    Current.user.ai_runs.where(account: account)
  end
end
