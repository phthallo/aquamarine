class Api::V1::TasksController < Api::V1::BaseController
  def index
    scope = account.tasks.roots.includes(:tags)
    scope = scope.where(status: params[:status]) if params[:status].present?
    scope = scope.scheduled_on(Date.parse(params[:date])) if params[:date].present?
    render json: scope.ordered.limit(500).map { serialize(_1) }
  end

  def show
    task = account.tasks.find(params[:id])
    render json: serialize(task).merge(subtasks: task.subtasks.map { serialize(_1) })
  end

  def create
    task = account.tasks.create!(task_params)
    render json: serialize(task), status: :created
  end

  def update
    task = account.tasks.find(params[:id])
    task.update!(task_params)
    render json: serialize(task)
  end

  def destroy
    account.tasks.find(params[:id]).destroy!
    head :no_content
  end

  def complete
    task = account.tasks.find(params[:id])
    task.complete!
    render json: serialize(task)
  end

  def reopen
    task = account.tasks.find(params[:id])
    task.reopen!
    render json: serialize(task)
  end

  private

  def task_params
    permitted = params.permit(:title, :notes, :project_id, :parent_id, :page_id, :priority, :duration_minutes, :due_on, :scheduled_at,
      :recurrence, :board_column, :location, :category, :tag_names, tags: [])
    permitted[:tag_names] = permitted.delete(:tags).join(",") if permitted[:tags]
    permitted[:recurrence] = nil if permitted.key?(:recurrence) && permitted[:recurrence].blank?
    permitted[:project_id] = account.projects.find(permitted[:project_id]).id if permitted[:project_id].present?
    permitted[:parent_id] = account.tasks.find(permitted[:parent_id]).id if permitted[:parent_id].present?
    permitted[:page_id] = account.pages.find(permitted[:page_id]).id if permitted[:page_id].present?
    permitted
  end
end
