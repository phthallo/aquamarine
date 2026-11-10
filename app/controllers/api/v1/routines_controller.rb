class Api::V1::RoutinesController < Api::V1::BaseController
  before_action :set_routine, only: %i[show update destroy archive restore]

  # Active routines; `archived=1` lists the archived ones with them.
  def index
    scope = params[:archived].present? ? account.routines : account.routines.active
    render json: Routine.with_predictions(scope.ordered).map { serialize(_1) }
  end

  def show
    render json: serialize(@routine).merge(running_run_id: @routine.running_run&.id)
  end

  def create
    routine = account.routines.create!(routine_params.merge(position: account.routines.count))
    render json: serialize(routine), status: :created
  end

  def update
    @routine.update!(routine_params)
    render json: serialize(@routine.reload)
  end

  # Its runs go with it.
  def destroy
    @routine.destroy!
    head :no_content
  end

  def archive
    @routine.update!(archived_at: Time.current)
    render json: serialize(@routine)
  end

  def restore
    @routine.update!(archived_at: nil)
    render json: serialize(@routine)
  end

  private

  def set_routine
    @routine = account.routines.find(params[:id])
  end

  # Steps come as `steps_attributes`, like the HTML form: an id updates a
  # step, `_destroy` removes it, and a step without an id is added. Steps
  # take `estimated_seconds` or the form's `estimated_minutes`.
  def routine_params
    permitted = params.permit(:name, :icon, :color, :finish_by, :halfway_cue, :sound, days: [],
      steps_attributes: %i[id name icon estimated_seconds estimated_minutes optional position page_id _destroy])
    permitted[:finish_by] = nil if permitted.key?(:finish_by) && permitted[:finish_by].blank?
    Array(permitted[:steps_attributes]).each do |step|
      minutes = step.delete(:estimated_minutes)
      step[:estimated_seconds] = (minutes.to_f * 60).round if minutes.present? && step[:estimated_seconds].blank?
      step[:page_id] = account.pages.find(step[:page_id]).id if step[:page_id].present?
    end
    permitted
  end
end
