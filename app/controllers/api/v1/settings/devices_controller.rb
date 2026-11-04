# Every session of the signed-in identity: device tokens and browser
# sessions. The token of a new device is in the create response only.
class Api::V1::Settings::DevicesController < Api::V1::Settings::BaseController
  def index
    render json: Current.identity.sessions.order(created_at: :desc).map { serialize(_1) }
  end

  def create
    device = Current.identity.sessions.create!(kind: "device", name: params[:name].presence || "Device")
    render json: serialize(device).merge(token: device.token), status: :created
  end

  # The session making the request signs out through DELETE /session instead.
  def destroy
    session_record = Current.identity.sessions.find(params[:id])
    return render json: { error: "This device is the one you are using. Sign out instead." }, status: :unprocessable_entity if session_record == Current.session

    session_record.destroy!
    head :no_content
  end
end
