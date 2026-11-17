# Invitations to other workspaces waiting for the signed-in person. ApiScope
# has no rule for this controller, so no scoped token joins a workspace.
class Api::V1::InvitationsController < Api::V1::BaseController
  skip_before_action :set_account
  before_action { render(json: { error: "profile incomplete" }, status: :forbidden) unless Current.user }

  def accept
    invitation.accept!(Current.user)
    render json: { id: invitation.account.id, name: invitation.account.name }
  end

  def destroy
    invitation.destroy!
    head :no_content
  end

  private

  def invitation
    @invitation ||= Invitation.pending.find_by!(id: params[:id], email_address: Current.identity.email_address)
  end
end
