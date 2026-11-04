# Opens the workspace in the web app, which shows onboarding when the
# workspace has not finished it and the chosen start page after.
class StartsController < ApplicationController
  before_action :require_account

  def show
    redirect_to account_app_path(Current.account)
  end
end
