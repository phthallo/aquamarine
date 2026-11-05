class Api::V1::FocusSessionsController < Api::V1::BaseController
  def index
    render json: account.focus_sessions.includes(:task).order(started_at: :desc).limit(50).map { serialize(_1) }
  end

  def show
    render json: serialize(account.focus_sessions.find(params[:id]))
  end

  # One session runs at a time: starting while one runs answers the running one.
  # A client that ran the session offline sends its own `started_at`.
  def create
    running = account.focus_sessions.running.first
    return render json: serialize(running) if running

    task = params[:task_id].present? ? account.tasks.find(params[:task_id]) : nil
    minutes = params[:planned_minutes].presence&.to_i || block_minutes_left(task) || task&.effective_duration || account.focus_minutes
    focus = account.focus_sessions.create!(task: task, started_at: client_time(:started_at), planned_minutes: minutes.clamp(1, 240))
    task&.resume! if task&.paused?
    render json: serialize(focus), status: :created
  end

  # Extend or shorten the running session by `delta` minutes, and turn
  # auto-extend on or off.
  def update
    focus = account.focus_sessions.find(params[:id])
    focus.stretch!(params[:delta].to_i) if params[:delta].present?
    focus.update!(auto_extend: ActiveModel::Type::Boolean.new.cast(params[:auto_extend])) if params.key?(:auto_extend)
    render json: serialize(focus)
  end

  # `then`: "done" completes the task, "done_now" also ends its calendar
  # block at the session's end, "pause" pauses it.
  def finish
    focus = account.focus_sessions.find(params[:id])
    focus.finish!(params[:outcome].presence_in(FocusSession::OUTCOMES) || "stopped", at: [ client_time(:ended_at), focus.started_at ].max) if focus.running?
    case params[:then]
    when "done" then focus.task&.complete!
    when "done_now"
      focus.trim_block!(focus.ended_at)
      focus.task&.complete!
    when "pause" then focus.task&.pause!
    end
    render json: serialize(focus)
  end

  private

  # Minutes until the task's calendar block ends, when the block is under way.
  def block_minutes_left(task)
    return unless task&.scheduled_at && task.scheduled_at <= Time.current && task.scheduled_end > Time.current
    ((task.scheduled_end - Time.current) / 60).ceil
  end

  # A time the client sends, never in the future; now when it sends none.
  def client_time(key)
    time = Time.zone.parse(params[key].to_s) if params[key].present?
    time ? [ time, Time.current ].min : Time.current
  end
end
