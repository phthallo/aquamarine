class Api::V1::CalendarEventsController < Api::V1::BaseController
  LIMIT = 200

  # The events carrying a tag, newest first. Without a tag there is nothing
  # to list; the calendar endpoint covers date ranges.
  def index
    return render json: { error: "tag is required" }, status: :bad_request if params[:tag].blank?
    tag = account.tags.find_by(name: Tag.normalize_value_for(:name, params[:tag].to_s))
    return render json: [] unless tag
    tagged = tag.taggings.where(taggable_type: "CalendarEvent").select(:taggable_id)
    events = account.calendar_events.where(id: tagged).includes(:tags).order(starts_at: :desc).limit(LIMIT)
    render json: events.map { serialize(_1) }
  end

  def create
    event = account.calendar_events.new(event_params.merge(source: "aquamarine"))
    if params[:ciphertext].present?
      raise ActionController::BadRequest, "id must be a UUID" unless params[:id].to_s.match?(Api::V1::ExtensionRecordsController::UUID)
      event.id = params[:id]
    end
    assign_sealed(event)
    event.save!
    render json: serialize(event), status: :created
  end

  def update
    event = account.calendar_events.find(params[:id])
    event.assign_attributes(event_params)
    assign_sealed(event)
    event.save!
    render json: serialize(event)
  end

  def destroy
    account.calendar_events.find(params[:id]).destroy!
    head :no_content
  end

  private

  # Title, location and meeting link the device encrypted together.
  def assign_sealed(event)
    return if params[:ciphertext].blank?
    raise ActionController::BadRequest, "send the text or ciphertext, not both" if (params.keys & %w[title location meeting_url]).any?
    event.assign_ciphertext(params[:ciphertext], params.require(:key_version))
  end

  def event_params
    permitted = params.permit(:title, :starts_at, :ends_at, :all_day, :location, :meeting_url, :tag_names, tags: [])
    permitted[:tag_names] = permitted.delete(:tags).join(",") if permitted[:tags]
    permitted[:starts_at] = Time.zone.parse(permitted[:starts_at]) if permitted[:starts_at].present?
    permitted[:ends_at] = Time.zone.parse(permitted[:ends_at]) if permitted[:ends_at].present?
    permitted
  end
end
