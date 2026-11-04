class SessionsController < ApplicationController
  allow_unauthenticated_access only: %i[new create]
  skip_before_action :require_profile, :set_current_account
  rate_limit to: 10, within: 3.minutes, only: :create

  layout "public"

  def new
    redirect_to after_sign_in_path if authenticated?
  end

  # Sends a magic link to any address. A new address becomes a new identity so
  # sign-up and sign-in are the same screen.
  def create
    return redirect_to new_session_path, alert: "Emailed codes are not set up on this server." unless Aquamarine.mail_configured?

    email = params[:email_address].to_s
    identity = Identity.find_or_create_by!(email_address: email)
    identity.send_magic_link
    redirect_to new_session_magic_link_path(email: identity.email_address)
  rescue ActiveRecord::RecordInvalid
    redirect_to new_session_path, alert: "That email address does not look right."
  end

  def destroy
    terminate_session
    redirect_to new_session_path
  end
end
