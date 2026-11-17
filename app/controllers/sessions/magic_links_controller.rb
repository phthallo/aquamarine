class Sessions::MagicLinksController < ApplicationController
  allow_unauthenticated_access
  skip_before_action :require_profile, :set_current_account
  rate_limit to: 10, within: 3.minutes, only: :create

  layout "public"

  def new
    @email = params[:email]
  end

  # GET /session/magic_link/:code from the email fills in the form instead of
  # signing in, so a mail scanner opening the link does not use up the code
  # and a link from someone else cannot sign this browser into their account.
  def show
    @email = params[:email]
    @code = params[:code]
    render :new
  end

  def create
    if (magic_link = MagicLink.authenticate(params[:code], params[:email]))
      start_new_session_for(magic_link.identity)
      redirect_to after_sign_in_path
    else
      redirect_to new_session_magic_link_path(email: params[:email]), alert: "That code has expired. Request a new one."
    end
  end
end
