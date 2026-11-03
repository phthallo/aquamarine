class CalendarController < ApplicationController
  before_action :require_account

  def show
    anchor = params[:date].present? ? Date.parse(params[:date]) : Time.zone.today
    @week = Week.new(Current.account, anchor)
  end
end
