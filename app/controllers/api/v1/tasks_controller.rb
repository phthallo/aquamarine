class Api::V1::TasksController < Api::V1::BaseController
  def index
    if params[:reference].present?
      tasks = account.tasks.includes(:tags).where("? = ANY(record_refs)", params[:reference].to_s).order(updated_at: :desc).limit(200)
      return render json: tasks.map { serialize(_1) }
    end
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

  def pause
    task = account.tasks.find(params[:id])
    task.pause!
    render json: serialize(task)
  end

  def resume
    task = account.tasks.find(params[:id])
    task.resume!
    render json: serialize(task)
  end

  def unschedule
    task = account.tasks.find(params[:id])
    task.unschedule!
    render json: serialize(task)
  end

  # Receives ids in their new order, optionally with a board column; a move
  # into or out of the done column completes or reopens the task.
  def reorder
    ids = Array(params[:ids]).first(500)
    tasks = account.tasks.where(id: ids).index_by(&:id)
    Task.transaction do
      ids.each_with_index do |id, index|
        task = tasks[id] or next
        attrs = { position: index }
        attrs[:board_column] = params[:board_column].to_i if params.key?(:board_column)
        if attrs[:board_column] == 3 && !task.done?
          task.complete!
        elsif attrs.key?(:board_column) && attrs[:board_column] != 3 && task.done?
          task.reopen!
        end
        task.update!(attrs)
      end
    end
    head :no_content
  end

  # Schedules unscheduled open tasks into the free time of the days from
  # `from` to `to`; answers how many were placed. `date` is the older
  # single-day form.
  def autoplan
    start = params[:from].presence || params[:date].presence
    from = start ? Date.parse(start) : Time.zone.today
    to = params[:to].present? ? Date.parse(params[:to]) : from
    to = to.clamp(from, from + Api::V1::CalendarController::MAX_DAYS - 1)
    planned = Planner.new(account, from, to).plan!
    render json: { date: from, from: from, to: to, planned: planned }
  rescue Date::Error
    render json: { error: "dates must be YYYY-MM-DD" }, status: :bad_request
  end

  private

  def task_params
    permitted = params.permit(:title, :notes, :project_id, :parent_id, :page_id, :priority, :duration_minutes, :due_on, :scheduled_at,
      :recurrence, :board_column, :location, :category, :tag_names, tags: [], record_refs: [])
    permitted[:tag_names] = permitted.delete(:tags).join(",") if permitted[:tags]
    permitted[:record_refs] = RecordRefs.from_param(permitted[:record_refs]) if permitted.key?(:record_refs)
    permitted[:recurrence] = nil if permitted.key?(:recurrence) && permitted[:recurrence].blank?
    permitted[:project_id] = account.projects.find(permitted[:project_id]).id if permitted[:project_id].present?
    permitted[:parent_id] = account.tasks.find(permitted[:parent_id]).id if permitted[:parent_id].present?
    permitted[:page_id] = account.pages.find(permitted[:page_id]).id if permitted[:page_id].present?
    permitted
  end
end
