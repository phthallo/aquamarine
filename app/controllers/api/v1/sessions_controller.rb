# Sign-in for native clients. GitHub's device flow, GitHub in the system
# browser, or an emailed code turns into a device token. All share the
# identities the web sign-in makes.
class Api::V1::SessionsController < Api::V1::BaseController
  allow_unauthenticated_access only: %i[code create github_device github_token github_web github_web_token]
  skip_before_action :set_account
  # Each limit needs its own name or they share one counter.
  rate_limit to: 10, within: 3.minutes, only: %i[code create github_device github_web], name: "sign_in"
  rate_limit to: 30, within: 1.minute, only: %i[github_token github_web_token], name: "github_poll"

  def code
    return render json: { error: "Emailed codes are not set up on this server." }, status: :unprocessable_entity unless Aquamarine.mail_configured?

    identity = Identity.find_or_create_by!(email_address: params.require(:email_address).to_s)
    identity.send_magic_link
    head :accepted
  rescue ActiveRecord::RecordInvalid
    render json: { error: "That email address does not look right." }, status: :unprocessable_entity
  end

  def create
    magic_link = MagicLink.authenticate(params[:code], params[:email_address])
    return render json: { error: "That code has expired. Request a new one." }, status: :unauthorized unless magic_link

    issue_device_token(magic_link.identity)
  end

  def github_device
    render json: GithubSignIn.device_code
  rescue GithubSignIn::Error => e
    render json: { error: e.message }, status: :unprocessable_entity
  end

  # 202 while the person has not approved on GitHub yet; the client polls.
  def github_token
    token = GithubSignIn.device_token(params.require(:device_code))
    return render json: { status: token }, status: :accepted if token.is_a?(Symbol)

    issue_device_token(GithubSignIn.identity_for(token))
  rescue GithubSignIn::Error => e
    render json: { error: e.message }, status: :unauthorized
  end

  # GitHub in the system browser: the client opens `url`, the browser signs in
  # with GitHub, and the client polls github_web_token with `code`.
  def github_web
    return render json: { error: "GitHub sign-in is not set up on this server." }, status: :unprocessable_entity unless GithubSignIn.configured?

    pending = PendingSignIn.create!(device_name: params[:device_name].presence, ip_address: request.remote_ip)
    render json: { code: pending.code, url: start_session_github_url(code: pending.code) }, status: :created
  end

  # 202 until the browser finished; the token is handed over once.
  def github_web_token
    pending = PendingSignIn.find_active(params.require(:code))
    return render json: { error: "That sign-in has expired. Try again." }, status: :unauthorized unless pending

    if pending.error.present?
      pending.destroy!
      render json: { error: pending.error }, status: :unauthorized
    elsif pending.session.nil?
      render json: { status: "pending" }, status: :accepted
    else
      pending.destroy!
      render_device_token(pending.session)
    end
  end

  def destroy
    Current.session.destroy!
    # Signing out of the web app also ends the browser session it came from.
    Current.session.browser_session&.destroy!
    head :no_content
  end

  private

  def issue_device_token(identity)
    render_device_token(identity.sessions.create!(kind: "device", name: params[:device_name].presence || "Device"))
  end

  def render_device_token(device)
    user = device.identity.user
    render json: {
      token: device.token,
      user: user && { id: user.id, name: user.name },
      accounts: user ? user.accounts.order(:created_at).map { |a| { id: a.id, name: a.name } } : []
    }, status: :created
  end
end
