class AccountsController < ApplicationController
  skip_before_action :set_current_account, only: %i[index new create]
  layout "public", only: %i[index new create]

  def index
    accounts = Current.user.accounts.order(:created_at)
    if accounts.one?
      redirect_to account_start_path(accounts.first)
    else
      @accounts = accounts
    end
  end

  def new
    @account = Account.new
  end

  def create
    @account = Account.new(name: params.dig(:account, :name), timezone: Current.user.timezone)
    if @account.save
      @account.add_member(Current.user, role: :owner)
      redirect_to account_onboarding_path(@account)
    else
      render :new, status: :unprocessable_entity
    end
  end

  def destroy
    account = Current.user.accounts.find(params[:account_id])
    return redirect_to account_settings_path(account), alert: "Only the owner can delete a workspace." unless account.owner == Current.user
    account.destroy!
    redirect_to accounts_path, notice: "Workspace deleted."
  end
end
