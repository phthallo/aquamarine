# JSON API used by the desktop app, the Android app and the browser extension.
# Bearer tokens come from Settings > Devices; browser sessions work too.
# A token with a scope list (an extension's or an MCP client's) only reaches
# the controllers ApiScope::RULES grants it.
class Api::V1::BaseController < ActionController::API
  include ActionController::Cookies
  include Authentication

  before_action :set_account
  before_action :require_scope
  before_action :refuse_plain_note_copy, if: -> { request.post? || request.put? || request.patch? }

  rescue_from ActiveRecord::RecordNotFound do
    render json: { error: "not found" }, status: :not_found
  end

  rescue_from ExtensionRecord::Locked do |e|
    render json: { error: e.message, locked: true }, status: :forbidden
  end

  rescue_from Publication::ConfirmationNeeded do |e|
    render json: { error: e.message, **e.details }, status: :conflict
  end

  rescue_from ActiveRecord::RecordInvalid do |e|
    render json: { error: e.record.errors.full_messages.to_sentence }, status: :unprocessable_entity
  end

  private

  def key_tokens_allowed?
    true
  end

  def request_authentication
    return render(json: { error: "too many failed token checks; try again later" }, status: :too_many_requests) if @throttled
    render json: { error: "unauthenticated" }, status: :unauthorized
  end

  # Account comes from the header or query; a user with one workspace needs
  # neither, and a scoped token only reaches the workspace it was made in.
  def set_account
    user = Current.user or return render(json: { error: "profile incomplete" }, status: :forbidden)
    Current.account = Current.session.workspace_for(user, request.headers["X-Aquamarine-Account"].presence || params[:account_id].presence)
    render(json: { error: "no workspace" }, status: :forbidden) unless Current.account
  end

  def require_scope
    session_record = Current.session
    return if session_record.nil? || session_record.full?
    if session_record.key_token? && !Session::KEY_TOKEN_CONTROLLERS.include?(controller_path)
      return render(json: { error: "a token that carries keys reaches only pages, calendar events and extension records" }, status: :forbidden)
    end

    required = ApiScope.required(controller_path, read: request.get? || request.head?)
    if required.nil?
      render json: { error: "this token cannot use #{controller_path.delete_prefix('api/v1/')}" }, status: :forbidden
    elsif required.equal?(ApiScope::ANY_READ)
      render json: { error: "a read scope is required", scopes: ApiScope::READ }, status: :forbidden unless session_record.allows_any?(ApiScope::READ)
    else
      missing = required.reject { session_record.allows?(_1) }
      render json: { error: "scope #{missing.join(' ')} required", scopes: missing }, status: :forbidden if missing.any?
    end
  end

  # Stores that keep note text end-to-end encrypted, or send it on by an
  # explicit grant (publishing). Extension records check their collection.
  SEALED_WRITES = %w[api/v1/pages api/v1/publications api/v1/sessions api/v1/extension_records].freeze

  # The app hands decrypted notes to an extension with read:notes, and a token
  # that carries keys reads them on the server. Neither may then write into a
  # store the server holds as plain text.
  def refuse_plain_note_copy
    return if SEALED_WRITES.include?(controller_path) || !reads_decrypted_notes?
    return if controller_path == "api/v1/calendar_events" && account.core_install&.encrypted?("calendar_events")
    render json: { error: "notes are end-to-end encrypted, so this token writes only to encrypted data" }, status: :forbidden
  end

  def reads_decrypted_notes?
    session_record = Current.session
    return false if session_record.nil? || session_record.full?
    return false unless session_record.kind == "extension" || session_record.key_token?
    session_record.allows?("read:notes") && account&.core_install&.encrypted?("pages") == true
  end

  def membership
    Current.membership ||= Current.user.membership_in(account)
  end

  def require_manager
    render json: { error: "Only workspace admins can do that." }, status: :forbidden unless membership&.manager?
  end

  # Signing in and other devices are for the person, not a token they gave
  # an extension or an MCP client.
  def require_full_session
    render json: { error: "this needs a signed-in device, not a scoped token" }, status: :forbidden unless Current.session.nil? || Current.session.full?
  end

  # Whether the token may read records of a family; a browser session may.
  def can_read?(family)
    Current.session.nil? || Current.session.allows?("read:#{family}")
  end

  def serialize(record)
    Api::V1::Serializer.serialize(record)
  end

  def account
    Current.account
  end
end
