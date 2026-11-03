class Api::V1::RoutinesController < Api::V1::BaseController
  def index
    render json: account.routines.active.ordered.includes(:steps).map { serialize(_1) }
  end

  def show
    routine = account.routines.find(params[:id])
    render json: serialize(routine).merge(running_run_id: routine.running_run&.id)
  end
end
