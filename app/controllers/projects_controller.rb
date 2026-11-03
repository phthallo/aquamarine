class ProjectsController < ApplicationController
  before_action :require_account
  before_action :set_project, only: %i[show edit update destroy archive restore]

  def index
    @projects = Current.account.projects.active.ordered.includes(:tasks)
    @archived = Current.account.projects.where.not(archived_at: nil).ordered
    @project = Project.new
  end

  def show
    @columns = Task::BOARD_COLUMNS.map { |n, name| [ n, name, @project.tasks.roots.where(board_column: n).includes(:tags, :subtasks).ordered ] }
  end

  def new
    @project = Project.new
  end

  def create
    @project = Current.account.projects.new(project_params.merge(position: Current.account.projects.count))
    if @project.save
      redirect_to account_project_path(Current.account, @project)
    else
      @projects = Current.account.projects.active.ordered
      @archived = Current.account.projects.where.not(archived_at: nil)
      render :index, status: :unprocessable_entity
    end
  end

  def edit; end

  def update
    if @project.update(project_params)
      redirect_to account_project_path(Current.account, @project)
    else
      render :edit, status: :unprocessable_entity
    end
  end

  def destroy
    @project.destroy!
    redirect_to account_projects_path(Current.account), notice: "Project deleted. Its tasks are still in the inbox."
  end

  def archive
    @project.update!(archived_at: Time.current)
    redirect_to account_projects_path(Current.account)
  end

  def restore
    @project.update!(archived_at: nil)
    redirect_to account_projects_path(Current.account)
  end

  def reorder
    ids = Array(params[:ids])
    Current.account.projects.where(id: ids).each { |p| p.update!(position: ids.index(p.id)) }
    head :no_content
  end

  private

  def set_project
    @project = Current.account.projects.find(params[:id])
  end

  def project_params
    params.require(:project).permit(:name, :color, :keyword)
  end
end
