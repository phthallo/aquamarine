class ApplicationController < ActionController::Base
  include Authentication

  allow_browser versions: :modern, unless: -> { request.format.json? }

  before_action :require_profile
  before_action :set_current_account

  private

  def require_profile
    return unless authenticated?
    return if Current.user.present?
    redirect_to new_profile_path unless controller_name == "profiles"
  end

  def set_current_account
    return unless params[:account_id] && Current.user
    Current.account = Current.user.accounts.find(params[:account_id])
    Current.membership = Current.user.membership_in(Current.account)
  rescue ActiveRecord::RecordNotFound
    redirect_to accounts_path, alert: "That workspace is not available."
  end

  def require_account
    redirect_to accounts_path unless Current.account
  end
end
