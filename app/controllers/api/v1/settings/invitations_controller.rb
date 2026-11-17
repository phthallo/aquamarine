# Everyone gets an emailed invitation, people with a profile too: they join
# only when they accept it in the app.
class Api::V1::Settings::InvitationsController < Api::V1::Settings::BaseController
  before_action :require_manager

  def create
    email = params.require(:email_address).to_s.strip.downcase
    unless Identity.find_by(email_address: email)&.user&.member_of?(account)
      invitation = account.invitations.pending.find_or_create_by!(email_address: email)
      InvitationMailer.invite(invitation).deliver_later
    end
    render json: members_payload, status: :created
  rescue ActiveRecord::RecordInvalid
    render json: { error: "That email address does not look right." }, status: :unprocessable_entity
  end

  def destroy
    account.invitations.pending.find(params[:id]).destroy!
    head :no_content
  end
end
