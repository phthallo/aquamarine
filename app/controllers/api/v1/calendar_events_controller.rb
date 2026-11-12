class Api::V1::CalendarEventsController < Api::V1::BaseController
  LIMIT = 200

  # The events carrying a tag, newest first. Without a tag there is nothing
  # to list; the calendar endpoint covers date ranges.
  def index
    if (extension_id = token_extension_id || params[:extension_id].presence)
      events = account.calendar_events.where(extension_id: extension_id).includes(:tags).order(starts_at: :desc)
      events = events.where(record_id: params[:record_id].to_s) if params[:record_id].present?
      events = events.where(id: params[:id].to_s) if params[:id].to_s.match?(Api::V1::ExtensionRecordsController::UUID)
      return render json: events.limit(LIMIT).map { serialize(_1) }
    end
    return render json: referring_events(params[:reference].to_s) if params[:reference].present?
    return render json: { error: "tag or extension_id is required" }, status: :bad_request if params[:tag].blank?
    tag = account.tags.find_by(name: Tag.normalize_value_for(:name, params[:tag].to_s))
    return render json: [] unless tag
    tagged = tag.taggings.where(taggable_type: "CalendarEvent").select(:taggable_id)
    events = account.calendar_events.where(id: tagged).includes(:tags).order(starts_at: :desc).limit(LIMIT)
    render json: events.map { serialize(_1) }
  end

  def show
    render json: serialize(writable_events.find(params[:id]))
  end

  def create
    event = account.calendar_events.new(event_params.merge(source: "aquamarine"))
    event.extension_id = token_extension_id || params[:extension_id].presence
    event.record_id = params[:record_id].presence
    if params[:ciphertext].present?
      raise ActionController::BadRequest, "id must be a UUID" unless params[:id].to_s.match?(Api::V1::ExtensionRecordsController::UUID)
      event.id = params[:id]
    end
    assign_sealed(event)
    event.save!
    render json: serialize(event), status: :created
  end

  def update
    event = writable_events.find(params[:id])
    event.assign_attributes(event_params)
    event.record_id = params[:record_id].presence if params.key?(:record_id)
    assign_sealed(event)
    event.save!
    render json: serialize(event)
  end

  def destroy
    writable_events.find(params[:id]).destroy!
    head :no_content
  end

  private

  # An extension's own token makes events as that extension and changes
  # only those.
  def token_extension_id
    Current.session&.kind == "extension" ? Current.session.extension_id : nil
  end

  def writable_events
    token_extension_id ? account.calendar_events.where(extension_id: token_extension_id) : account.calendar_events
  end

  # The plain events linking `ref`. A device finds the encrypted ones in its
  # own index (see SealedRows).
  def referring_events(ref)
    account.calendar_events.where(ciphertext: [ nil, "" ])
      .where("(',' || record_refs || ',') LIKE ?", "%,#{CalendarEvent.sanitize_sql_like(ref)},%")
      .includes(:tags).order(starts_at: :desc).limit(LIMIT).map { serialize(_1) }
  end

  # Title, location, meeting link and linked records the device encrypted together.
  def assign_sealed(event)
    return if params[:ciphertext].blank?
    raise ActionController::BadRequest, "send the text or ciphertext, not both" if (params.keys & CalendarEvent.sealed_fields).any?
    event.assign_ciphertext(params[:ciphertext], params.require(:key_version))
  end

  def event_params
    permitted = params.permit(:title, :starts_at, :ends_at, :all_day, :location, :meeting_url, :tag_names, :recurrence, tags: [], record_refs: [])
    permitted[:recurrence] = permitted[:recurrence].presence if permitted.key?(:recurrence)
    permitted[:record_refs] = RecordRefs.from_param(permitted[:record_refs]).join(",") if permitted.key?(:record_refs)
    permitted[:tag_names] = permitted.delete(:tags).join(",") if permitted[:tags]
    permitted[:starts_at] = Time.zone.parse(permitted[:starts_at]) if permitted[:starts_at].present?
    permitted[:ends_at] = Time.zone.parse(permitted[:ends_at]) if permitted[:ends_at].present?
    permitted
  end
end
