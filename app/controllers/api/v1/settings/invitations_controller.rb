# Inviting an address that already has a profile adds that person straight
# away; anyone else gets an emailed invitation.
class Api::V1::Settings::InvitationsController < Api::V1::Settings::BaseController
  before_action :require_manager

  def create
    email = params.require(:email_address).to_s
    identity = Identity.find_by(email_address: email.strip.downcase)
    if identity&.user
      account.add_member(identity.user)
    else
      invitation = account.invitations.create!(email_address: email)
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
