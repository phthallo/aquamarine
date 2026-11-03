# Base for provider-to-Aquamarine deliveries. No session, no CSRF, verified
# against the raw body, stored and answered within the provider's deadline.
class Integrations::InboundController < ActionController::API
  before_action :verify_signature

  private

  def raw_body
    @raw_body ||= request.raw_post.to_s
  end

  def reject
    head :unauthorized
  end
end
