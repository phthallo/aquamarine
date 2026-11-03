class Api::V1::RoutineRunsController < Api::V1::BaseController
  before_action :set_routine

  def create
    finish_by = params[:finish_by].present? ? Time.zone.parse(params[:finish_by]) : nil
    run = @routine.running_run || @routine.start!(finish_by: finish_by)
    render json: serialize(run), status: :created
  end

  def show
    render json: serialize(@routine.runs.find(params[:id]))
  end

  def advance
    run = @routine.runs.find(params[:id])
    run.complete_current!(params[:outcome].presence_in(RoutineStepRun::OUTCOMES) || "done")
    render json: serialize(run.reload)
  end

  def defer
    run = @routine.runs.find(params[:id])
    run.defer_current!
    render json: serialize(run.reload)
  end

  def abandon
    run = @routine.runs.find(params[:id])
    run.abandon! if run.running?
    render json: serialize(run)
  end

  private

  def set_routine
    @routine = account.routines.find(params[:routine_id])
  end
end
