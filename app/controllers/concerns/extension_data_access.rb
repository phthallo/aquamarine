# Who reaches an extension's records and files: the app's own sessions, the
# extension's own token, and any other scoped token with read:extensions or
# write:extensions. Another extension's token never does.
module ExtensionDataAccess
  extend ActiveSupport::Concern

  included do
    skip_before_action :require_scope
    before_action :require_extension_data_scope
  end

  private

  def require_extension_data_scope
    session_record = Current.session
    return if session_record.nil? || session_record.full?
    return if session_record.kind == "extension" && session_record.extension_id == params[:extension_id]
    return render(json: { error: "an extension's token reaches only its own records and files" }, status: :forbidden) if session_record.kind == "extension"

    scope = request.get? || request.head? ? "read:extensions" : "write:extensions"
    render json: { error: "scope #{scope} required", scopes: [ scope ] }, status: :forbidden unless session_record.allows?(scope)
  end
end
