class RoutinesController < ApplicationController
  before_action :require_account
  before_action :set_routine, only: %i[show edit update destroy archive restore]

  def index
    @routines = Current.account.routines.active.ordered.includes(:steps)
    @archived = Current.account.routines.where.not(archived_at: nil).ordered
    @today = Time.zone.today
  end

  def show
    @runs = @routine.runs.includes(step_runs: :routine_step).limit(10)
    @running = @routine.running_run
  end

  def new
    @routine = Current.account.routines.new(days: Routine::DAYS.first(5))
    3.times { @routine.steps.build }
  end

  def create
    @routine = Current.account.routines.new(routine_params.merge(position: Current.account.routines.count))
    if @routine.save
      redirect_to account_routine_path(Current.account, @routine)
    else
      render :new, status: :unprocessable_entity
    end
  end

  def edit; end

  def update
    if @routine.update(routine_params)
      redirect_to account_routine_path(Current.account, @routine)
    else
      render :edit, status: :unprocessable_entity
    end
  end

  def destroy
    @routine.destroy!
    redirect_to account_routines_path(Current.account), notice: "Routine deleted."
  end

  def archive
    @routine.update!(archived_at: Time.current)
    redirect_to account_routines_path(Current.account)
  end

  def restore
    @routine.update!(archived_at: nil)
    redirect_to account_routines_path(Current.account)
  end

  private

  def set_routine
    @routine = Current.account.routines.find(params[:id])
  end

  def routine_params
    p = params.require(:routine).permit(:name, :icon, :color, :finish_by, :halfway_cue, :sound, days: [],
      steps_attributes: %i[id name icon estimated_minutes optional position _destroy])
    p[:finish_by] = nil if p[:finish_by].blank?
    (p[:steps_attributes] || {}).each_value do |step|
      minutes = step.delete(:estimated_minutes)
      step[:estimated_seconds] = (minutes.to_f * 60).round if minutes.present?
    end
    p
  end
end
