class Api::V1::AccountsController < Api::V1::BaseController
  skip_before_action :set_account

  def create
    user = Current.user or return render(json: { error: "profile incomplete" }, status: :forbidden)
    account = Account.new(name: params[:name].to_s, timezone: user.timezone)
    Account.transaction do
      account.save!
      account.add_member(user, role: :owner)
    end
    render json: { id: account.id, name: account.name }, status: :created
  end

  def destroy
    account = Current.user.accounts.find(params[:id])
    return render(json: { error: "Only the owner can delete a workspace." }, status: :forbidden) unless account.owner == Current.user
    Publication.guard!(account.publications.to_a, params[:confirm_takedown])
    account.destroy!
    head :no_content
  end
end
