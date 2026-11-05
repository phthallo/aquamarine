# The user's one web search API. Saving creates or replaces it; the key is
# write-only. A blank key keeps the saved one unless the kind changes, so one
# service's key is never sent to another.
class Api::V1::Ai::WebSearchesController < Api::V1::Ai::BaseController
  before_action :require_ai_enabled, only: :test

  def update
    search = Current.user.web_search_provider || Current.user.build_web_search_provider
    attrs = params.permit(:kind, :base_url, :api_key).to_h.symbolize_keys
    attrs.delete(:api_key) if attrs[:api_key].blank?
    search.api_key = nil if attrs[:kind].present? && attrs[:kind] != search.kind
    search.update!(attrs)
    render json: search.as_json
  end

  def destroy
    Current.user.web_search_provider&.destroy!
    head :no_content
  end

  def test
    search = Current.user.web_search_provider or return head(:not_found)
    results = search.search("Aquamarine gemstone", count: 3)
    render json: { ok: true, count: results.size }
  rescue WebSearchProvider::Error => e
    render json: { ok: false, error: e.message }, status: :unprocessable_entity
  end
end
