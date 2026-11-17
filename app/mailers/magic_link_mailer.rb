class MagicLinkMailer < ApplicationMailer
  def sign_in(magic_link)
    @magic_link = magic_link
    @url = magic_link_code_session_url(code: magic_link.code, email: magic_link.identity.email_address)
    mail to: magic_link.identity.email_address, subject: "Your Aquamarine sign-in code: #{magic_link.code}"
  end
end
