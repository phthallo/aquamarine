# Deploy-time configuration. Every value here is platform-level; nothing a user
# chooses belongs in this file.
module Aquatic
  def self.host
    ENV.fetch("AQUATIC_HOST") { "localhost" }
  end

  def self.port
    ENV.fetch("AQUATIC_PORT") { Rails.env.production? ? nil : "3000" }
  end

  def self.scheme
    ENV.fetch("AQUATIC_SCHEME") { Rails.env.production? ? "https" : "http" }
  end

  def self.origin
    default_port = (scheme == "https" && port == "443") || (scheme == "http" && port == "80")
    port.present? && !default_port ? "#{scheme}://#{host}:#{port}" : "#{scheme}://#{host}"
  end

  def self.url_options
    { host: host, port: port.presence, protocol: scheme }.compact
  end

  def self.mail_from
    ENV.fetch("AQUATIC_MAIL_FROM") { "Aquatic <no-reply@#{host}>" }
  end

  # Provider app credentials. A provider with no credentials shows as "not
  # configured on this server" in settings instead of a broken connect button.
  def self.provider(name)
    prefix = "AQUATIC_#{name.to_s.upcase}"
    client_id = ENV["#{prefix}_CLIENT_ID"].presence
    client_secret = ENV["#{prefix}_CLIENT_SECRET"].presence
    return nil unless client_id && client_secret

    {
      client_id: client_id,
      client_secret: client_secret,
      signing_secret: ENV["#{prefix}_SIGNING_SECRET"].presence
    }
  end

  def self.provider_configured?(name)
    provider(name).present?
  end
end
