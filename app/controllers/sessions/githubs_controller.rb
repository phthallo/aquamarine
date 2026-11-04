# Sign in with GitHub, or connect GitHub to the signed-in identity when the
# round trip starts from Settings > Profile.
class Sessions::GithubsController < ApplicationController
  allow_unauthenticated_access only: %i[create show]
  skip_before_action :require_profile, :set_current_account
  rate_limit to: 10, within: 3.minutes

  # POST /session/github sends the person to GitHub.
  def create
    return redirect_to new_session_path, alert: "GitHub sign-in is not set up on this server." unless GithubSignIn.configured?

    session[:return_to] = params[:return_to] if local_path?(params[:return_to])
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
    if authenticated?
      GithubSignIn.link!(Current.identity, token)
      redirect_to after_sign_in_path, notice: "GitHub connected."
    else
      start_new_session_for(GithubSignIn.identity_for(token))
      redirect_to after_sign_in_path
    end
  rescue GithubSignIn::Error => e
    redirect_to authenticated? ? after_sign_in_path : new_session_path, alert: e.message
  end

  # DELETE /session/github disconnects GitHub, as long as another way in remains.
  def destroy
    back = local_path?(params[:return_to]) ? params[:return_to] : accounts_path
    unless Aquamarine.mail_configured? || Current.identity.passkeys.any?
      return redirect_to back, alert: "Add a passkey first, or you would have no way to sign in."
    end

    GithubSignIn.unlink!(Current.identity)
    redirect_to back, notice: "GitHub disconnected."
  end

  private

  def local_path?(path)
    path.present? && path.start_with?("/") && !path.start_with?("//")
  end
end
