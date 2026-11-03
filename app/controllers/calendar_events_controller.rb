class CalendarEventsController < ApplicationController
  before_action :require_account

  def create
    event = Current.account.calendar_events.create!(event_params.merge(source: "aquamarine"))
    redirect_to account_calendar_path(Current.account, date: event.starts_at.to_date)
  rescue ActiveRecord::RecordInvalid => e
    redirect_to account_calendar_path(Current.account), alert: e.record.errors.full_messages.to_sentence
  end

  def update
    event = Current.account.calendar_events.find(params[:id])
    event.update!(event_params)
    head :no_content
  rescue ActiveRecord::RecordInvalid => e
    render json: { error: e.record.errors.full_messages.to_sentence }, status: :unprocessable_entity
  end

  def destroy
    event = Current.account.calendar_events.find(params[:id])
    event.destroy!
    redirect_to account_calendar_path(Current.account, date: event.starts_at.to_date)
  end

  private

  def event_params
    p = params.require(:calendar_event).permit(:title, :starts_at, :ends_at, :all_day, :location, :meeting_url)
    p[:starts_at] = Time.zone.parse(p[:starts_at]) if p[:starts_at].present?
    p[:ends_at] = Time.zone.parse(p[:ends_at]) if p[:ends_at].present?
    p
  end
end
