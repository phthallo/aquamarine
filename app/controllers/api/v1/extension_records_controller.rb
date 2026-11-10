# REST endpoints for the collections an extension declares:
# /api/v1/extensions/<extension>/records/<collection>[/<id>]. An extension's
# own token reaches only its own records and needs no scope for them; any
# other scoped token needs read:extensions or write:extensions.
#
# An end-to-end encrypted collection answers a token that carries its key
# as above. Any other client gets and sends `ciphertext` and `key_version`
# instead of `data`, names the id of a record it creates (the id is part of
# what the ciphertext is bound to), and searches on its own device. A
# key-carrying token without this collection's key is refused.
class Api::V1::ExtensionRecordsController < Api::V1::BaseController
  skip_before_action :require_scope
  before_action :require_record_scope, :set_install, :require_collection_key

  rescue_from ExtensionRecord::Locked do |e|
    render json: { error: e.message }, status: :forbidden
  end

  rescue_from ActiveRecord::RecordNotUnique do
    render json: { error: "a record with that id already exists" }, status: :conflict
  end

  def index
    filter = params[:filter].present? ? JSON.parse(params[:filter]) : nil
    return render(json: { error: "filter must be a JSON object" }, status: :bad_request) unless filter.nil? || filter.is_a?(Hash)
    if ciphertext_only?
      return render(json: { error: "an end-to-end encrypted collection is searched on the device" }, status: :unprocessable_entity) if filter || params[:query].present?
      return render json: ExtensionRecord.search(records, limit: params[:limit], offset: params[:offset]).map { serialize(_1) }
    end
    render json: ExtensionRecord.search(records, query: params[:query], filter: filter, limit: params[:limit], offset: params[:offset]).map { serialize(_1) }
  rescue JSON::ParserError
    render json: { error: "filter must be a JSON object" }, status: :bad_request
  end

  def show
    render json: serialize(records.find(params[:id]))
  end

  def create
    record = if params.key?(:ciphertext)
      raise ActionController::BadRequest, "id must be a UUID" unless params[:id].to_s.match?(UUID)
      records.new(id: params[:id]).tap { _1.assign_ciphertext(params[:ciphertext], params[:key_version]) }
    else
      records.new(payload: data)
    end
    record.save!
    render json: serialize(record), status: :created
  end

  # Merges the given fields into the record; a field sent as null is removed.
  # Ciphertext replaces the whole record.
  def update
    record = records.find(params[:id])
    if params.key?(:ciphertext)
      record.assign_ciphertext(params[:ciphertext], params[:key_version])
      record.save!
    else
      record.update!(payload: record.payload.merge(data).compact)
    end
    render json: serialize(record)
  end

  def destroy
    records.find(params[:id]).destroy!
    head :no_content
  end

  private

  UUID = /\A\h{8}-\h{4}-\h{4}-\h{4}-\h{12}\z/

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

  # A token that carries keys reaches only the collections it has keys for,
  # plain ones included.
  def require_collection_key
    return unless Current.key_ring
    return if @install.encrypted?(params[:collection]) && Current.key_ring.holds?(@install.extension_id, params[:collection], @install.key_version(params[:collection]))
    render json: { error: "this token does not carry the key for #{@install.extension_id}'s #{params[:collection]}" }, status: :forbidden
  end

  # A client without the key: it gets ciphertext and searches on its device.
  def ciphertext_only?
    @install.encrypted?(params[:collection]) && Current.key_ring.nil?
  end

  def data
    raw = params.to_unsafe_h[:data]
    raise ActionController::BadRequest, "data must be an object" unless raw.is_a?(Hash)
    raw.to_h.as_json
  end
end
