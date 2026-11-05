require "resolv"
require "ipaddr"

# Checks a URL a user typed (a model endpoint or an MCP server) before the
# server sends anything to it. Loopback, private and link-local addresses are
# refused unless the deployment allows them (AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS,
# on by default outside production), so a user cannot make the server reach
# its own network or the cloud metadata address. Plain http is accepted only
# where private hosts are, since keys and tokens would cross the wire in clear.
module OutboundUrl
  class Refused < StandardError; end

  BLOCKED = %w[0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16
    198.18.0.0/15 224.0.0.0/3 ::/128 ::1/128 fc00::/7 fe80::/10 ff00::/8].map { IPAddr.new(_1) }.freeze

  module_function

  def private_hosts_allowed?
    ActiveModel::Type::Boolean.new.cast(ENV.fetch("AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS") { (!Rails.env.production?).to_s })
  end

  # The problem with `url` as a sentence, or nil when it may be used.
  def problem(url)
    uri = URI.parse(url.to_s)
    return "must be an http or https URL" unless uri.is_a?(URI::HTTP) && uri.host.present?
    return "must use https" if uri.scheme == "http" && !private_hosts_allowed?
    return "must not contain a user name or password" if uri.userinfo.present?
    return if private_hosts_allowed?
    addresses = Resolv.getaddresses(uri.hostname)
    return "has a host that does not resolve" if addresses.empty?
    "points at a private or local address" if addresses.any? { |a| blocked?(a) }
  rescue URI::InvalidURIError
    "is not a valid URL"
  end

  def check!(url)
    message = problem(url) and raise Refused, "The URL #{message}."
  end

  # Resolves the connection's host once, refuses it when any address is
  # private, and makes Net::HTTP connect to the checked address, so the name
  # cannot resolve somewhere else between the check and the connection (DNS
  # rebinding). TLS still verifies the certificate against the host name.
  def pin!(http)
    return http if private_hosts_allowed? || http.proxy?
    addresses = Resolv.getaddresses(http.address)
    raise Refused, "The URL has a host that does not resolve." if addresses.empty?
    raise Refused, "The URL points at a private or local address." if addresses.any? { blocked?(_1) }
    http.ipaddr = addresses.first
    http
  end

  # Sets up a Faraday connection to a user's URL: every request is checked
  # and connects to the address that passed the check.
  def faraday(connection)
    connection.use Guard
    connection.adapter(:net_http) { |http| pin!(http) }
  end

  def blocked?(address)
    ip = IPAddr.new(address)
    ip = ip.native if ip.ipv4_mapped?
    BLOCKED.any? { _1.include?(ip) }
  rescue IPAddr::InvalidAddressError
    true
  end

  # Faraday middleware that re-checks every request, redirects included, so a
  # host that resolved to a public address when saved cannot later be pointed
  # inward by the same name.
  class Guard < Faraday::Middleware
    def on_request(env)
      OutboundUrl.check!(env.url.to_s)
    end
  end
end
