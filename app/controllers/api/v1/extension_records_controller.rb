# REST endpoints for the collections an extension declares:
# /api/v1/extensions/<extension>/records/<collection>[/<id>]. An extension's
# own token reaches only its own records and needs no scope for them; any
# other scoped token needs read:extensions or write:extensions.
class Api::V1::ExtensionRecordsController < Api::V1::BaseController
  skip_before_action :require_scope
  before_action :require_record_scope, :set_install

  def index
    filter = params[:filter].present? ? JSON.parse(params[:filter]) : nil
    return render(json: { error: "filter must be a JSON object" }, status: :bad_request) unless filter.nil? || filter.is_a?(Hash)
    render json: ExtensionRecord.search(records, query: params[:query], filter: filter, limit: params[:limit], offset: params[:offset]).map { serialize(_1) }
  rescue JSON::ParserError
    render json: { error: "filter must be a JSON object" }, status: :bad_request
  end

  def show
    render json: serialize(records.find(params[:id]))
  end

  def create
    record = records.create!(payload: data)
    render json: serialize(record), status: :created
  end

  # Merges the given fields into the record; a field sent as null is removed.
  def update
    record = records.find(params[:id])
    record.update!(payload: record.payload.merge(data).compact)
    render json: serialize(record)
  end

  def destroy
    records.find(params[:id]).destroy!
    head :no_content
  end

  private

  def require_record_scope
    session_record = Current.session
    return if session_record.nil? || session_record.full?
    return if session_record.kind == "extension" && session_record.extension_id == params[:extension_id]
    return render(json: { error: "an extension's token reaches only its own records" }, status: :forbidden) if session_record.kind == "extension"

    scope = request.get? || request.head? ? "read:extensions" : "write:extensions"
    render json: { error: "scope #{scope} required", scopes: [ scope ] }, status: :forbidden unless session_record.allows?(scope)
  end

  def set_install
    @install = account.extension_installs.find_by!(extension_id: params[:extension_id])
    raise ActiveRecord::RecordNotFound unless @install.collection?(params[:collection])
  end

  def records
    @install.records(params[:collection])
  end

  def data
    raw = params.to_unsafe_h[:data]
    raise ActionController::BadRequest, "data must be an object" unless raw.is_a?(Hash)
    raw.to_h.as_json
  end
end
