module Authentication
  extend ActiveSupport::Concern

  included do
    before_action :set_request_context
    before_action :refuse_token_in_query
    before_action :require_authentication
  end

  class_methods do
    # Signed-in people are still recognised, so these actions can tell a visitor
    # from someone already signed in.
    def allow_unauthenticated_access(**options)
      skip_before_action :require_authentication, **options
      before_action :resume_session, **options
    end
  end

  private

  def set_request_context
    Current.user_agent = request.user_agent
    Current.ip_address = request.remote_ip
  end

  # A key-carrying token in a URL ends up in proxy and browser history logs,
  # so it is refused there even before it is checked.
  def refuse_token_in_query
    return unless request.query_string.include?("aqm_")
    render json: { error: "send the token in the Authorization header, not the URL" }, status: :bad_request
  end

  def require_authentication
    resume_session || request_authentication
  end

  def resume_session
    # An explicit token wins over the cookie the browser sends along, so a
    # scoped or extension token is never widened to the browser's session.
    session_record = bearer_token.present? ? resume_bearer : Session.resume(cookies.signed[:session_token])
    return false unless session_record

    Current.session = session_record
    Current.identity = session_record.identity
    Current.user = session_record.identity.user
    Current.key_ring = session_record.key_ring
    true
  end

  # aqm_ token checks are counted per address, and an address over the
  # limit is refused before its token is looked at.
  def resume_bearer
    token = bearer_token or return
    return Session.resume(token) unless Session.key_token?(token)
    return unless key_tokens_allowed?
    if TokenThrottle.blocked?(request.remote_ip)
      @throttled = true
      return
    end
    session_record = Session.resume(token)
    TokenThrottle.failed!(request.remote_ip) unless session_record
    session_record
  end

  def bearer_token
    request.authorization.to_s[/\ABearer (.+)\z/, 1]
  end

  # Key-carrying tokens are for the JSON API and /mcp, not the web pages.
  def key_tokens_allowed?
    false
  end

  def request_authentication
    return render(json: { error: "too many failed token checks; try again later" }, status: :too_many_requests) if @throttled
    if request.format.json? || bearer_token.present?
      render json: { error: "unauthenticated" }, status: :unauthorized
    else
      session[:return_to] = request.fullpath if request.get?
      redirect_to new_session_path
    end
  end

  def authenticated?
    Current.identity.present?
  end

  def start_new_session_for(identity)
    # A fresh Rails session, so nothing planted in it before sign-in carries over.
    return_to = session[:return_to]
    reset_session
    session[:return_to] = return_to if return_to
    session_record = identity.sessions.create!(kind: "browser")
    cookies.signed.permanent[:session_token] = {
      value: session_record.token, httponly: true, same_site: :lax, secure: Rails.env.production?
    }
    Current.session = session_record
    Current.identity = identity
    Current.user = identity.user
  end

  def terminate_session
    Current.session&.destroy
    cookies.delete(:session_token)
    Current.reset
  end

  def after_sign_in_path
    session.delete(:return_to).presence || accounts_path
  end
end
