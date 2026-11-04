class Api::V1::Settings::MembersController < Api::V1::Settings::BaseController
  before_action :require_manager, only: :destroy

  def index
    render json: members_payload
  end

  def destroy
    membership = account.memberships.find(params[:id])
    return render json: { error: "The owner cannot be removed." }, status: :unprocessable_entity if membership.owner?

    membership.destroy!
    head :no_content
  end
end
