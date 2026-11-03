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

    user = User.new(user_params.merge(identity: Current.identity))
    account = Account.new(name: "#{user.name}'s workspace", timezone: user.timezone)
    User.transaction do
      user.save!
      account.save!
      account.add_member(user, role: :owner)
      accept_pending_invitations(user)
    end
    Current.user = user
    redirect_to account_onboarding_path(account)
  rescue ActiveRecord::RecordInvalid
    @user = user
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

  def accept_pending_invitations(user)
    Invitation.pending.where(email_address: Current.identity.email_address).find_each { _1.accept!(user) }
  end
end
