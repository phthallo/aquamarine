# First sign-in: name, timezone, and the personal workspace.
class ProfilesController < ApplicationController
  skip_before_action :set_current_account
  layout "public"

  def new
    redirect_to accounts_path if Current.user
    @user = User.new(name: "", timezone: browser_timezone)
  end

  def create
    redirect_to accounts_path and return if Current.user

    user = User.set_up!(Current.identity, name: user_params[:name].to_s, timezone: user_params[:timezone].to_s)
    Current.user = user
    redirect_to account_onboarding_path(user.accounts.first)
  rescue ActiveRecord::RecordInvalid => e
    @user = e.record.is_a?(User) ? e.record : User.new(user_params)
    render :new, status: :unprocessable_entity
  end

  private

  def user_params
    params.require(:user).permit(:name, :timezone)
  end

  def browser_timezone
    tz = params[:tz].presence
    ActiveSupport::TimeZone[tz] ? tz : "UTC"
  end
end
