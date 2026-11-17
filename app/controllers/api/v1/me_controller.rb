class Api::V1::MeController < Api::V1::BaseController
  def show
    render json: payload
  end

  # Every preference the web settings edit, so native clients can edit them too.
  def update
    raw = params.fetch(:preferences, {})
    scalars = Account::Preferences::DEFAULTS.keys - Account::Preferences::LISTS - Account::Preferences::HASHES.keys
    prefs = raw.permit(*scalars, Account::Preferences::LISTS.index_with { [] }).to_h
    # Custom CSS styles every member's app, so only an admin sets it.
    prefs.except!("custom_css", "custom_css_in_extensions") unless membership&.manager?
    # Hash preferences are the workspace's own data with a client-defined
    # shape (nested arrays for the layout), so they pass through whole and
    # the model trims them.
    Account::Preferences::HASHES.each_key { |key| prefs[key] = raw[key].to_unsafe_h if raw[key].respond_to?(:to_unsafe_h) }
    prefs.each { |key, value| account.write_preference(key, value) }
    account.save!
    render json: payload
  end

  private

  def payload
    {
      user: { id: Current.user.id, name: Current.user.name, email_address: Current.identity.email_address, ai_enabled: Current.user.ai_enabled },
      account: { id: account.id, name: account.name, onboarded: account.onboarded?, preferences: Account::Preferences::DEFAULTS.keys.index_with { |k| account.preference(k) } },
      accounts: Current.user.accounts.map { |a| { id: a.id, name: a.name } },
      invitations: Invitation.pending.where(email_address: Current.identity.email_address).where.not(account: Current.user.accounts)
        .includes(:account).map { |i| { id: i.id, account_name: i.account.name } },
      cursor: account.change_entries.maximum(:id) || 0,
      # Gray is the default, so only the tags given a colour are listed.
      tag_colors: can_read?("tags") ? account.tags.where.not(color: "gray").pluck(:name, :color).to_h : {}
    }
  end
end
