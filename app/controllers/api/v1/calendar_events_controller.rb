class Api::V1::CalendarEventsController < Api::V1::BaseController
  def create
    event = account.calendar_events.create!(event_params.merge(source: "aquamarine"))
    render json: serialize(event), status: :created
  end

  def update
    event = account.calendar_events.find(params[:id])
    event.update!(event_params)
    render json: serialize(event)
  end

  def destroy
    account.calendar_events.find(params[:id]).destroy!
    head :no_content
  end

  private

  def event_params
    permitted = params.permit(:title, :starts_at, :ends_at, :all_day, :location, :meeting_url)
    permitted[:starts_at] = Time.zone.parse(permitted[:starts_at]) if permitted[:starts_at].present?
    permitted[:ends_at] = Time.zone.parse(permitted[:ends_at]) if permitted[:ends_at].present?
    permitted
  end
end
