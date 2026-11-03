class SettingsController < ApplicationController
  before_action :require_account

  def show
    redirect_to account_settings_profile_path(Current.account)
  end
end
