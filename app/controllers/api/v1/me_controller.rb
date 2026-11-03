class Api::V1::MeController < Api::V1::BaseController
  def show
    render json: payload
  end

  # Appearance and time preferences are the ones a native client shows on its
  # own screens; the rest are edited in the web settings.
  def update
    prefs = params.fetch(:preferences, {}).permit(:theme, :accent, :font, :density, :time_format, :start_page)
    prefs.each { |key, value| account.write_preference(key, value) }
    account.save!
    render json: payload
  end

  private

  def payload
    {
      user: { id: Current.user.id, name: Current.user.name, email_address: Current.identity.email_address },
      account: { id: account.id, name: account.name, preferences: Account::Preferences::DEFAULTS.keys.index_with { |k| account.preference(k) } },
      accounts: Current.user.accounts.map { |a| { id: a.id, name: a.name } },
      cursor: account.change_entries.maximum(:id) || 0
    }
  end
end
