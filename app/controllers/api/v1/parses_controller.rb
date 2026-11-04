# Parses one line the way capture does, without creating anything, so a
# task editor can fill its fields while the title is typed.
class Api::V1::ParsesController < Api::V1::BaseController
  def create
    parsed = CaptureParser.new(params[:text].to_s, account: account).parse
    render json: parsed.except(:project).merge(project_id: parsed[:project]&.id)
  end
end
