class FocusSessionsController < ApplicationController
  before_action :require_account

  def new
    @running = Current.account.focus_sessions.running.first
    return redirect_to account_focus_session_path(Current.account, @running) if @running

    @task = params[:task_id].present? ? Current.account.tasks.find(params[:task_id]) : Day.new(Current.account, Time.zone.today).next_task
    @queue = queue
  end

  def create
    task = params[:task_id].present? ? Current.account.tasks.find(params[:task_id]) : nil
    minutes = params[:minutes].presence&.to_i || task&.effective_duration || Current.account.focus_minutes
    focus = Current.account.focus_sessions.create!(task: task, started_at: Time.current, planned_minutes: minutes.clamp(1, 240))
    task&.resume! if task&.paused?
    redirect_to account_focus_session_path(Current.account, focus)
  end

  def show
    @focus = Current.account.focus_sessions.find(params[:id])
    @task = @focus.task
    @queue = queue.reject { |t| t == @task }
    @subtask = Task.new if @task
  end

  # Extend or shorten the running session.
  def update
    focus = Current.account.focus_sessions.find(params[:id])
    focus.update!(planned_minutes: (focus.planned_minutes + params[:delta].to_i).clamp(1, 240))
    redirect_to account_focus_session_path(Current.account, focus)
  end

  def finish
    focus = Current.account.focus_sessions.find(params[:id])
    focus.finish!(params[:outcome].presence_in(FocusSession::OUTCOMES) || "stopped") if focus.running?
    case params[:then]
    when "done" then focus.task&.complete!
    when "pause" then focus.task&.pause!
    end
    redirect_to new_account_focus_session_path(Current.account)
  end

  private

  def queue
    day = Day.new(Current.account, Time.zone.today)
    (day.scheduled_tasks.open.to_a + day.due_tasks.to_a + day.overdue_tasks.to_a).uniq.first(5)
  end
end
