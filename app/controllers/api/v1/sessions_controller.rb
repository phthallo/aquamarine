# Sign-in for native clients: an email gets a code, the code becomes a device
# token. The same magic links as the web sign-in, so a new address signs up.
class Api::V1::SessionsController < Api::V1::BaseController
  allow_unauthenticated_access only: %i[code create]
  skip_before_action :set_account
  rate_limit to: 10, within: 3.minutes, only: %i[code create]

  def code
    identity = Identity.find_or_create_by!(email_address: params.require(:email_address).to_s)
    identity.send_magic_link
    head :accepted
  rescue ActiveRecord::RecordInvalid
    render json: { error: "That email address does not look right." }, status: :unprocessable_entity
  end

  def create
    magic_link = MagicLink.authenticate(params[:code])
    return render json: { error: "That code has expired. Request a new one." }, status: :unauthorized unless magic_link

    device = magic_link.identity.sessions.create!(kind: "device", name: params[:device_name].presence || "Device")
    user = magic_link.identity.user
    render json: {
      token: device.token,
      user: user && { id: user.id, name: user.name },
      accounts: user ? user.accounts.order(:created_at).map { |a| { id: a.id, name: a.name } } : []
    }, status: :created
  end

  def destroy
    Current.session.destroy!
    head :no_content
  end
end
