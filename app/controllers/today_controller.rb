class TodayController < ApplicationController
  before_action :require_account

  def show
    @date = params[:date].present? ? Date.parse(params[:date]) : Time.zone.today
    @day = Day.new(Current.account, @date)
  end
end
