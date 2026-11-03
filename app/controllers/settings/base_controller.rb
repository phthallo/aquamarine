class Settings::BaseController < ApplicationController
  before_action :require_account
  layout "settings"

  private

  def save_preferences(permitted)
    account = Current.account
    account.assign_attributes(permitted)
    if account.save
      redirect_to url_for(action: :show), notice: "Saved."
    else
      flash.now[:alert] = account.errors.full_messages.to_sentence
      render :show, status: :unprocessable_entity
    end
  end
end
