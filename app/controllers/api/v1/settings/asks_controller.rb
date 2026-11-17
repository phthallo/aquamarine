class Api::V1::Settings::AsksController < Api::V1::BaseController
  before_action :require_manager, only: :update

  def show
    render json: payload
  end

  # A blank `ai_api_key` leaves the saved key alone; `clear_key` removes it.
  def update
    permitted = params.permit(:ai_enabled, :ai_model, :ai_api_key).to_h
    permitted.delete("ai_api_key") if permitted["ai_api_key"].blank?
    permitted["ai_api_key"] = nil if ActiveModel::Type::Boolean.new.cast(params[:clear_key])
    account.assign_attributes(permitted)
    account.save!
    render json: payload
  end

  private

  # The key never leaves the server; the client sees only its last characters.
  def payload
    key = account.ai_api_key
    { ai_enabled: account.ai_enabled, ai_model: account.ai_model, key_set: key.present?, key_hint: key.present? ? "…#{key.last(4)}" : nil }
  end
end
