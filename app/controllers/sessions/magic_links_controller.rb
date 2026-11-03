class Sessions::MagicLinksController < ApplicationController
  allow_unauthenticated_access
  skip_before_action :require_profile, :set_current_account
  rate_limit to: 10, within: 3.minutes, only: :create

  layout "public"

  def new
    @email = params[:email]
  end

  # GET /session/magic_link/:code from the email, or POST with a typed code.
  def show
    authenticate(params[:code])
  end

  def create
    authenticate(params[:code])
  end

  private

  def authenticate(code)
    if (magic_link = MagicLink.authenticate(code))
      start_new_session_for(magic_link.identity)
      redirect_to after_sign_in_path
    else
      redirect_to new_session_magic_link_path(email: params[:email]), alert: "That code has expired. Request a new one."
    end
  end
end
