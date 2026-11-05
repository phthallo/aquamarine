class Api::V1::Ai::ProvidersController < Api::V1::Ai::BaseController
  before_action :set_provider, only: %i[update destroy test]
  before_action :require_ai_enabled, only: :test

  def index
    render json: Current.user.ai_providers.ordered.map(&:as_json)
  end

  def create
    provider = Current.user.ai_providers.new(provider_params)
    provider.selected = true unless Current.user.ai_providers.exists?
    provider.save!
    render json: provider.as_json, status: :created
  end

  # A blank `api_key` leaves the saved key alone; `clear_key` removes it.
  def update
    attrs = provider_params
    attrs.delete(:api_key) if attrs[:api_key].blank?
    attrs[:api_key] = nil if ActiveModel::Type::Boolean.new.cast(params[:clear_key])
    @provider.update!(attrs)
    render json: @provider.as_json
  end

  def destroy
    was_selected = @provider.selected
    @provider.destroy!
    Current.user.ai_providers.ordered.first&.update!(selected: true) if was_selected
    head :no_content
  end

  # One short request with the saved settings, so a wrong key, model or base
  # URL shows up in settings rather than on the first real question.
  def test
    turn = @provider.client.turn(system: "Reply with the single word OK.", transcript: [ @provider.client.user_message("ping") ], tools: [], max_tokens: 16)
    render json: { ok: true, reply: turn.text.to_s.first(100) }
  rescue ::Ai::ProviderError => e
    render json: { ok: false, error: e.message }, status: :unprocessable_entity
  end

  private

  def set_provider
    @provider = Current.user.ai_providers.find(params[:id])
  end

  def provider_params
    params.permit(:name, :kind, :base_url, :model, :api_key, :selected).to_h.symbolize_keys
  end
end
