class AsksController < ApplicationController
  before_action :require_account
  before_action :require_ask

  def show
    @question = params[:q].to_s
    @answer = NoteQuery.new(Current.account).ask(@question) if @question.present?
  end

  private

  def require_ask
    redirect_to account_settings_ask_path(Current.account) unless Current.account.ai_ready?
  end
end
