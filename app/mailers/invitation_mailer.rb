class InvitationMailer < ApplicationMailer
  def invite(invitation)
    @invitation = invitation
    @url = new_session_url(email: invitation.email_address)
    mail to: invitation.email_address, subject: "You're invited to #{invitation.account.name} on Aquamarine"
  end
end
