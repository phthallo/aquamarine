class InvitationMailer < ApplicationMailer
  def invite(invitation)
    @invitation = invitation
    @url = new_session_url(email: invitation.email_address)
    mail to: invitation.email_address, subject: "You were added to #{invitation.account.name} on Aquamarine"
  end
end
