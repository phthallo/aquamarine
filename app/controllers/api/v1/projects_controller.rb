class Api::V1::ProjectsController < Api::V1::BaseController
  before_action :set_project, only: %i[show update destroy archive restore]

  # Active projects; `archived=1` lists the archived ones with them.
  def index
    scope = params[:archived].present? ? account.projects : account.projects.active
    render json: scope.ordered.map { serialize(_1) }
  end

  def show
    render json: serialize(@project)
  end

  def create
    project = account.projects.create!(project_params.merge(position: account.projects.count))
    render json: serialize(project), status: :created
  end

  def update
    @project.update!(project_params)
    render json: serialize(@project)
  end

  # Its tasks stay, without a project.
  def destroy
    @project.destroy!
    head :no_content
  end

  def archive
    @project.update!(archived_at: Time.current)
    render json: serialize(@project)
  end

  def restore
    @project.update!(archived_at: nil)
    render json: serialize(@project)
  end

  def reorder
    ids = Array(params[:ids])
    account.projects.where(id: ids).each { |p| p.update!(position: ids.index(p.id)) }
    head :no_content
  end

  private

  def set_project
    @project = account.projects.find(params[:id])
  end

  def project_params
    permitted = params.permit(:name, :color, :keyword, :page_id)
    permitted[:page_id] = account.pages.find(permitted[:page_id]).id if permitted[:page_id].present?
    permitted
  end
end
