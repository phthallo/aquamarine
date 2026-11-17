# Sign in with GitHub, connect GitHub to the signed-in identity when the
# round trip starts from Settings > Profile, or sign a native client in when
# it opened the round trip in the system browser.
class Sessions::GithubsController < ApplicationController
  allow_unauthenticated_access only: %i[create start show confirm]
  skip_before_action :require_profile, :set_current_account
  rate_limit to: 10, within: 3.minutes

  # POST /session/github sends the person to GitHub.
  def create
    return redirect_to new_session_path, alert: "GitHub sign-in is not set up on this server." unless GithubSignIn.configured?

    session[:return_to] = params[:return_to] if local_path?(params[:return_to])
    send_to_github
  end

  # GET /session/github/start?code= is what a native client opens in the
  # browser. The callback then hands a device token to that client's pending
  # sign-in instead of starting a browser session.
  def start
    return redirect_to new_session_path, alert: "That sign-in has expired. Start again from the app." unless PendingSignIn.find_active(params[:code])
    return redirect_to new_session_path, alert: "GitHub sign-in is not set up on this server." unless GithubSignIn.configured?

    session[:github_pending] = params[:code]
    send_to_github
  end

  # GET /session/github is the callback GitHub redirects back to.
  def show
    state = session.delete(:github_state).to_s
    @pending = PendingSignIn.find_active(session.delete(:github_pending))
    unless params[:code].present? && state.present? && ActiveSupport::SecurityUtils.secure_compare(state, params[:state].to_s)
      raise GithubSignIn::Error, "GitHub sign-in did not complete. Try again."
    end

    token = GithubSignIn.exchange(params[:code], redirect_uri: session_github_url)
    if @pending
      # Anyone can start a pending sign-in and send its link to someone else,
      # so the person approves the named device before it gets a token.
      session[:github_confirm] = { "code" => @pending.code, "identity_id" => GithubSignIn.identity_for(token).id }
      render :confirm, layout: "public"
    elsif authenticated?
      GithubSignIn.link!(Current.identity, token)
      redirect_to after_sign_in_path, notice: "GitHub connected."
    else
      start_new_session_for(GithubSignIn.identity_for(token))
      redirect_to after_sign_in_path
    end
  rescue GithubSignIn::Error => e
    if @pending
      @pending.fail!(e.message)
      render :handoff, layout: "public", status: :unprocessable_entity
    else
      redirect_to authenticated? ? after_sign_in_path : new_session_path, alert: e.message
    end
  end

  # POST /session/github/confirm approves or cancels the device sign-in shown
  # by the callback.
  def confirm
    pending_confirm = session.delete(:github_confirm) || {}
    @pending = PendingSignIn.find_active(pending_confirm["code"])
    identity = Identity.find_by(id: pending_confirm["identity_id"])
    return redirect_to new_session_path, alert: "That sign-in has expired. Start again from the app." unless @pending && identity && @pending.session.nil?

    if params[:approve] == "1"
      @pending.complete!(identity)
    else
      @pending.fail!("The sign-in was cancelled in the browser.")
    end
    render :handoff, layout: "public"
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

  def send_to_github
    session[:github_state] = SecureRandom.hex(16)
    redirect_to GithubSignIn.authorize_url(state: session[:github_state], redirect_uri: session_github_url), allow_other_host: true
  end

  def local_path?(path)
    path.present? && path.start_with?("/") && !path.start_with?("//")
  end
end
