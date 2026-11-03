class Settings::AppearancesController < Settings::BaseController
  def show
    @account = Current.account
  end

  def update
    @account = Current.account
    save_preferences(params.fetch(:account, {}).permit(:theme, :accent, :font, :density, :start_page, :custom_css, sidebar_sections: []))
  end
end
