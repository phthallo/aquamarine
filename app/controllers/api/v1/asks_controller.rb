class Api::V1::AsksController < Api::V1::BaseController
  def create
    return render json: { error: "ask not set up" }, status: :forbidden unless account.ai_ready?

    answer = NoteQuery.new(account).ask(params[:question])
    sources = (answer.pages || []).map { |page| page.slice(:id, :title, :icon) }
    if answer.error
      render json: { error: answer.error, sources: sources }, status: :unprocessable_entity
    else
      render json: { answer: answer.text, sources: sources }
    end
  end
end
