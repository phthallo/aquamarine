class OnboardingsController < ApplicationController
  before_action :require_account
  layout "public"

  def show
    @account = Current.account
    @step = params[:step].presence_in(%w[workday look first]) || "workday"
  end

  def update
    @account = Current.account
    case params[:step]
    when "workday"
      @account.assign_attributes(params.fetch(:account, {}).permit(:timezone, :work_start, :work_end, :time_format, :week_start, work_days: []))
      @account.save!
      redirect_to account_onboarding_path(@account, step: "look")
    when "look"
      @account.assign_attributes(params.fetch(:account, {}).permit(:theme, :accent, :font))
      @account.save!
      redirect_to account_onboarding_path(@account, step: "first")
    else
      finish
    end
  rescue ActiveRecord::RecordInvalid
    @step = params[:step]
    render :show, status: :unprocessable_entity
  end

  private

  def finish
    Account.transaction do
      names = Array(params[:projects]).map(&:strip).reject(&:blank?).first(5)
      names.each_with_index { |name, i| @account.projects.create!(name: name, position: i) }
      @account.update!(onboarded_at: Time.current)
      Seed.starter_content(@account) if params[:starter] == "1"
    end
    redirect_to account_start_path(@account)
  end
end
