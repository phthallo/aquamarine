class Api::V1::MeController < Api::V1::BaseController
  def show
    render json: payload
  end

  # Every preference the web settings edit, so native clients can edit them too.
  def update
    scalars = Account::Preferences::DEFAULTS.keys - Account::Preferences::LISTS - Account::Preferences::HASHES.keys
    prefs = params.fetch(:preferences, {}).permit(*scalars, Account::Preferences::LISTS.index_with { [] }, Account::Preferences::HASHES)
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
