class Api::V1::CapturesController < Api::V1::BaseController
  def create
    source = params[:source].presence_in(Capture::SOURCES) || "api"
    _capture, tasks = Capture.run!(account, params.require(:text), source: source)
    render json: { tasks: tasks.map { serialize(_1) } }, status: :created
  end
end
