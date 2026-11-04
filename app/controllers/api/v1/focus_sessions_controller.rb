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
    minutes = params[:planned_minutes].presence&.to_i || task&.effective_duration || account.focus_minutes
    focus = account.focus_sessions.create!(task: task, started_at: client_time(:started_at), planned_minutes: minutes.clamp(1, 240))
    task&.resume! if task&.paused?
    render json: serialize(focus), status: :created
  end

  # Extend or shorten the running session by `delta` minutes.
  def update
    focus = account.focus_sessions.find(params[:id])
    focus.update!(planned_minutes: (focus.planned_minutes + params[:delta].to_i).clamp(1, 240))
    render json: serialize(focus)
  end

  def finish
    focus = account.focus_sessions.find(params[:id])
    focus.finish!(params[:outcome].presence_in(FocusSession::OUTCOMES) || "stopped", at: [ client_time(:ended_at), focus.started_at ].max) if focus.running?
    case params[:then]
    when "done" then focus.task&.complete!
    when "pause" then focus.task&.pause!
    end
    render json: serialize(focus)
  end

  private

  # A time the client sends, never in the future; now when it sends none.
  def client_time(key)
    time = Time.zone.parse(params[key].to_s) if params[key].present?
    time ? [ time, Time.current ].min : Time.current
  end
end
