class TasksController < ApplicationController
  before_action :require_account
  before_action :set_task, except: %i[index create reorder autoplan]

  # Every root task in one of the shared views. The chosen view is kept as a
  # preference so the desktop app opens the same one.
  def index
    account = Current.account
    @view = Account::Preferences::TASK_VIEWS.include?(params[:view]) ? params[:view] : account.task_view
    account.update(task_view: @view) if @view != account.task_view
    @tasks = account.tasks.roots.includes(:tags).where("status <> 'done' OR completed_at > ?", 30.days.ago).ordered
    @projects = account.projects.active.ordered
  end

  def show
    @projects = Current.account.projects.active.ordered
  end

  def create
    @task = Current.account.tasks.new(task_params)
    @task.save!
    respond_to do |format|
      format.turbo_stream
      format.html { redirect_back fallback_location: account_inbox_path(Current.account) }
    end
  rescue ActiveRecord::RecordInvalid
    redirect_back fallback_location: account_inbox_path(Current.account), alert: @task.errors.full_messages.to_sentence
  end

  def edit
    @projects = Current.account.projects.active.ordered
  end

  def update
    if @task.update(task_params)
      respond_to do |format|
        format.turbo_stream { render :create }
        format.html { redirect_to return_path, notice: nil }
      end
    else
      @projects = Current.account.projects.active.ordered
      render :edit, status: :unprocessable_entity
    end
  end

  def destroy
    @task.destroy!
    respond_to do |format|
      format.turbo_stream
      format.html { redirect_to return_path }
    end
  end

  def complete
    @task.complete!
    respond_to do |format|
      format.turbo_stream { render :create }
      format.html { redirect_to return_path }
    end
  end

  def reopen
    @task.reopen!
    redirect_to return_path
  end

  def pause
    @task.pause!
    redirect_to return_path
  end

  def resume
    @task.resume!
    redirect_to return_path
  end

  def unschedule
    @task.unschedule!
    redirect_to return_path
  end

  # Receives ids in their new order, optionally with a board column.
  def reorder
    ids = Array(params[:ids]).first(500)
    tasks = Current.account.tasks.where(id: ids).index_by(&:id)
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

  def autoplan
    date = params[:date].present? ? Date.parse(params[:date]) : Time.zone.today
    planned = Planner.new(Current.account, date).plan!
    redirect_to account_today_path(Current.account, date: date), notice: (planned.zero? ? "Nothing left to plan." : nil)
  end

  private

  def set_task
    @task = Current.account.tasks.find(params[:id])
  end

  def task_params
    permitted = params.require(:task).permit(:title, :notes, :project_id, :parent_id, :page_id, :priority, :duration_minutes,
      :due_on, :scheduled_at, :recurrence, :board_column, :location, :category, :tag_names, :status)
    permitted[:project_id] = Current.account.projects.find(permitted[:project_id]).id if permitted[:project_id].present?
    permitted[:parent_id] = Current.account.tasks.find(permitted[:parent_id]).id if permitted[:parent_id].present?
    permitted[:page_id] = Current.account.pages.find(permitted[:page_id]).id if permitted[:page_id].present?
    permitted[:recurrence] = nil if permitted[:recurrence].blank?
    permitted[:scheduled_at] = Time.zone.parse(permitted[:scheduled_at]) if permitted[:scheduled_at].present?
    permitted
  end

  def return_path
    params[:return_to].presence&.then { |p| p.start_with?("/") ? p : nil } || account_inbox_path(Current.account)
  end
end
