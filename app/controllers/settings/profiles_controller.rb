class Settings::ProfilesController < Settings::BaseController
  def show
    @user = Current.user
    @account = Current.account
  end

  def update
    @user = Current.user
    @account = Current.account
    User.transaction do
      @user.update!(params.fetch(:user, {}).permit(:name, :timezone))
      @account.update!(params.fetch(:account, {}).permit(:name)) if Current.membership.manager?
    end
    redirect_to account_settings_profile_path(@account), notice: "Saved."
  rescue ActiveRecord::RecordInvalid => e
    flash.now[:alert] = e.record.errors.full_messages.to_sentence
    render :show, status: :unprocessable_entity
  end
end
