class Api::V1::ProjectsController < Api::V1::BaseController
  def index
    render json: account.projects.active.ordered.map { serialize(_1) }
  end
end
