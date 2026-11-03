class Api::V1::MeController < Api::V1::BaseController
  def show
    render json: {
      user: { id: Current.user.id, name: Current.user.name, email_address: Current.identity.email_address },
      account: { id: account.id, name: account.name, preferences: Account::Preferences::DEFAULTS.keys.index_with { |k| account.preference(k) } },
      accounts: Current.user.accounts.map { |a| { id: a.id, name: a.name } },
      cursor: account.change_entries.maximum(:id) || 0
    }
  end
end
