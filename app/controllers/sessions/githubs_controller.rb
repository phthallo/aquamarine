class Sessions::GithubsController < ApplicationController
  allow_unauthenticated_access
  skip_before_action :require_profile, :set_current_account
  rate_limit to: 10, within: 3.minutes

  # POST /session/github sends the person to GitHub.
  def create
    return redirect_to new_session_path, alert: "GitHub sign-in is not set up on this server." unless GithubSignIn.configured?

    session[:github_state] = SecureRandom.hex(16)
    redirect_to GithubSignIn.authorize_url(state: session[:github_state], redirect_uri: session_github_url), allow_other_host: true
  end

  # GET /session/github is the callback GitHub redirects back to.
  def show
    state = session.delete(:github_state).to_s
    unless params[:code].present? && state.present? && ActiveSupport::SecurityUtils.secure_compare(state, params[:state].to_s)
      return redirect_to new_session_path, alert: "GitHub sign-in did not complete. Try again."
    end

    token = GithubSignIn.exchange(params[:code], redirect_uri: session_github_url)
    start_new_session_for(GithubSignIn.identity_for(token))
    redirect_to after_sign_in_path
  rescue GithubSignIn::Error => e
    redirect_to new_session_path, alert: e.message
  end
end
