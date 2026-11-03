# JSON API used by the desktop app, the Android app and the browser extension.
# Bearer tokens come from Settings > Devices; browser sessions work too.
class Api::V1::BaseController < ActionController::API
  include ActionController::Cookies
  include Authentication

  before_action :set_account

  rescue_from ActiveRecord::RecordNotFound do
    render json: { error: "not found" }, status: :not_found
  end

  rescue_from ActiveRecord::RecordInvalid do |e|
    render json: { error: e.record.errors.full_messages.to_sentence }, status: :unprocessable_entity
  end

  private

  def request_authentication
    render json: { error: "unauthenticated" }, status: :unauthorized
  end

  # Account comes from the header or query; a user with one workspace needs neither.
  def set_account
    user = Current.user or return render(json: { error: "profile incomplete" }, status: :forbidden)
    account_id = request.headers["X-Aquamarine-Account"].presence || params[:account_id].presence
    Current.account = account_id ? user.accounts.find(account_id) : user.accounts.order(:created_at).first
    render(json: { error: "no workspace" }, status: :forbidden) unless Current.account
  end

  def serialize(record)
    Api::V1::Serializer.serialize(record)
  end

  def account
    Current.account
  end
end
