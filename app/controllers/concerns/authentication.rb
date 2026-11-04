module Authentication
  extend ActiveSupport::Concern

  included do
    before_action :set_request_context
    before_action :require_authentication
    helper_method :authenticated?, :current_identity, :current_user, :current_session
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

  def require_authentication
    resume_session || request_authentication
  end

  def resume_session
    session_record = Session.resume(cookies.signed[:session_token]) || Session.resume(bearer_token)
    return false unless session_record

    Current.session = session_record
    Current.identity = session_record.identity
    Current.user = session_record.identity.user
    true
  end

  def bearer_token
    request.authorization.to_s[/\ABearer (.+)\z/, 1]
  end

  def request_authentication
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

  def current_identity = Current.identity
  def current_user = Current.user
  def current_session = Current.session

  def start_new_session_for(identity)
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
