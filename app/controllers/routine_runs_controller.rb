class RoutineRunsController < ApplicationController
  before_action :require_account
  before_action :set_routine
  before_action :set_run, only: %i[show advance defer abandon]

  def new
    if (running = @routine.running_run)
      return redirect_to account_routine_run_path(Current.account, @routine, running)
    end
    @default_finish = @routine.finish_by && Time.zone.now.change(hour: @routine.finish_by.hour, min: @routine.finish_by.min)
    @default_finish = nil if @default_finish && @default_finish < Time.zone.now
  end

  def create
    finish_by = params[:finish_by].present? && params[:mode] == "finish_by" ? parse_finish_by(params[:finish_by]) : nil
    if finish_by && finish_by <= Time.current
      return redirect_to new_account_routine_run_path(Current.account, @routine), alert: "Pick a time later than now."
    end
    run = @routine.running_run || @routine.start!(finish_by: finish_by)
    redirect_to account_routine_run_path(Current.account, @routine, run)
  end

  def show
    @current = @run.current_step_run
    @next = @run.remaining_step_runs.second
  end

  def advance
    @run.complete_current!(params[:outcome].presence_in(RoutineStepRun::OUTCOMES) || "done")
    redirect_to account_routine_run_path(Current.account, @routine, @run)
  end

  def defer
    @run.defer_current!
    redirect_to account_routine_run_path(Current.account, @routine, @run)
  end

  def abandon
    @run.abandon! if @run.running?
    redirect_to account_routine_path(Current.account, @routine)
  end

  private

  def set_routine
    @routine = Current.account.routines.find(params[:routine_id])
  end

  def set_run
    @run = @routine.runs.find(params[:id])
  end

  def parse_finish_by(value)
    hour, minute = value.split(":").map(&:to_i)
    Time.zone.now.change(hour: hour, min: minute, sec: 0)
  end
end
