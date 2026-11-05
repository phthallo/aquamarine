# The TLS proxy's on-demand check (Caddy `on_demand_tls { ask ... }`): 200
# lets it get a certificate for `domain`, anything else refuses.
class PublishingDomainsController < ActionController::API
  def tls_allowed
    host = params[:domain].to_s.downcase
    head(PublishingDomain.verified.exists?(host: host) ? :ok : :not_found)
  end
end
