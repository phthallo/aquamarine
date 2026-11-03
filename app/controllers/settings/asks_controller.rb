class Settings::AsksController < Settings::BaseController
  def show
    @account = Current.account
  end

  def update
    @account = Current.account
    permitted = params.fetch(:account, {}).permit(:ai_enabled, :ai_model, :ai_api_key)
    permitted.delete(:ai_api_key) if permitted[:ai_api_key].blank?
    permitted[:ai_api_key] = nil if params[:clear_key] == "1"
    save_preferences(permitted)
  end
end
