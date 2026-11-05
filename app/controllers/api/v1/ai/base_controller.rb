# Everything under /api/v1/ai belongs to the signed-in user, not the
# workspace: other members never see a user's providers, keys, servers or
# runs. ApiScope has no rule for these controllers, so scoped tokens (the
# extension's, an MCP client's) are refused.
class Api::V1::Ai::BaseController < Api::V1::BaseController
  rescue_from OutboundUrl::Refused do |e|
    render json: { error: e.message }, status: :unprocessable_entity
  end

  private

  def require_ai_enabled
    render json: { error: "Turn on AI in Settings > AI first." }, status: :forbidden unless Current.user.ai_enabled
  end
end
