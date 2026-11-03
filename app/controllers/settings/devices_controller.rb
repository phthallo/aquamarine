# Device tokens sign in the desktop app, the Android app and the browser
# extension. The token is shown once.
class Settings::DevicesController < Settings::BaseController
  def index
    @devices = Current.identity.sessions.devices.order(created_at: :desc)
    @browsers = Current.identity.sessions.where(kind: "browser").order(last_used_at: :desc, created_at: :desc)
    @new_token = flash[:new_token]
  end

  def create
    device = Current.identity.sessions.create!(kind: "device", name: params[:name].presence || "Device")
    flash[:new_token] = device.token
    redirect_to account_settings_devices_path(Current.account)
  end

  def destroy
    session_record = Current.identity.sessions.find(params[:id])
    session_record.destroy!
    redirect_to account_settings_devices_path(Current.account), notice: "Signed out."
  end
end
