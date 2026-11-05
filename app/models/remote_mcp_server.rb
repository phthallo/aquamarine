# A third-party MCP server one user connected for their AI (Slack, Notion,
# Linear, GitHub or any streamable HTTP server). It signs in with nothing, a
# static header, or the MCP OAuth flow; OAuth state and tokens are encrypted
# here and nowhere else. The tool list is cached so the agent and settings do
# not have to reach the server on every request.
class RemoteMcpServer < ApplicationRecord
  AUTH_KINDS = %w[none header oauth].freeze
  TOOL_LIMIT = 100
  HEADER_NAME = /\A[A-Za-z0-9-]{1,64}\z/

  belongs_to :user
  has_many :ai_actions, dependent: :nullify

  encrypts :header_value, :oauth_client_secret, :oauth_client_information, :oauth_tokens, :oauth_pending

  validates :name, presence: true, length: { maximum: 80 }
  validates :url, presence: true, length: { maximum: 500 }
  validates :auth_kind, inclusion: { in: AUTH_KINDS }
  validates :header_name, format: { with: HEADER_NAME }, if: -> { auth_kind == "header" }
  validates :header_value, presence: true, length: { maximum: 4_000 }, if: -> { auth_kind == "header" }
  validates :oauth_client_id, length: { maximum: 300 }
  validate :url_is_reachable_from_here
  validate :allowed_tools_are_listed

  before_validation { self.url = url.to_s.strip }
  # Another URL can be another server with tools of the same names.
  before_save { self.allowed_tools = [] if will_save_change_to_url? && persisted? }
  before_save :reset_oauth, if: -> { %i[url auth_kind oauth_client_id oauth_client_secret].any? { will_save_change_to_attribute?(_1) } }

  scope :ordered, -> { order(:created_at) }
  scope :enabled, -> { where(enabled: true) }

  # A short prefix that keeps this server's tool names apart from the
  # workspace's and other servers' when the model sees them together.
  def slug
    base = name.downcase.gsub(/[^a-z0-9]+/, "_").gsub(/\A_+|_+\z/, "").first(16).presence || "mcp"
    "#{base}_#{id.to_s.delete('-').first(4)}"
  end

  def authorized?
    case auth_kind
    when "oauth" then oauth_token_hash&.dig("access_token").present?
    else true
    end
  end

  def status
    return "disabled" unless enabled
    return "needs_sign_in" unless authorized?
    last_error.present? ? "error" : "ready"
  end

  def tool_list
    Array(tools).map { _1.slice("name", "description", "input_schema", "read_only") }
  end

  # Tools the user chose to run without asking. Every other tool is proposed
  # first, whatever the server claims about it.
  def allowed_tool?(name)
    Array(allowed_tools).include?(name)
  end

  def as_json(*)
    { id: id, name: name, url: url, enabled: enabled, auth_kind: auth_kind, header_name: header_name,
      header_set: header_value.present?, oauth_client_id: oauth_client_id, oauth_client_secret_set: oauth_client_secret.present?,
      status: status, last_error: last_error, tools: tool_list.map { _1.slice("name", "description", "read_only").merge("allowed" => allowed_tool?(_1["name"])) },
      tools_refreshed_at: tools_refreshed_at, created_at: created_at }
  end

  # The callback the authorization server sends the browser back to. The MCP
  # spec requires https or a loopback address, which Aquamarine.origin is in
  # every deployment the OAuth flow can work from.
  def self.callback_url
    Rails.application.routes.url_helpers.integrations_mcp_callback_url
  end

  def oauth_provider
    MCP::Client::OAuth::Provider.new(
      client_metadata: { client_name: "Aquamarine", redirect_uris: [ self.class.callback_url ], grant_types: %w[authorization_code refresh_token],
        response_types: %w[code], token_endpoint_auth_method: oauth_client_secret.present? ? "client_secret_post" : "none" },
      redirect_uri: self.class.callback_url,
      redirect_handler: ->(_url) { },
      storage: OauthStorage.new(self),
      http_client_customizer: ->(faraday) { OutboundUrl.faraday(faraday) }
    )
  end

  def oauth_token_hash
    oauth_tokens.present? ? JSON.parse(oauth_tokens) : nil
  end

  private

  def url_is_reachable_from_here
    problem = OutboundUrl.problem(url) and errors.add(:url, problem)
  end

  def allowed_tools_are_listed
    return if allowed_tools.is_a?(Array) && (allowed_tools - tool_list.map { _1["name"] }).empty?
    errors.add(:allowed_tools, "can only name tools this server lists")
  end

  def reset_oauth
    self.oauth_tokens = nil
    self.oauth_pending = nil
    self.oauth_client_information = oauth_client_id.present? ? { "client_id" => oauth_client_id, "client_secret" => oauth_client_secret.presence }.compact.to_json : nil
  end

  # The storage MCP::Client::OAuth reads and writes, kept on the record so a
  # sign-in started in one request finishes in the callback request. Holds one
  # pending authorization at a time; starting again replaces it.
  class OauthStorage
    MAX_AGE = MCP::Client::OAuth::Provider::DEFAULT_PENDING_AUTHORIZATION_MAX_AGE

    def initialize(server)
      @server = server
    end

    def tokens = read(:oauth_tokens)
    def client_information = read(:oauth_client_information)

    def save_tokens(tokens)
      write(oauth_tokens: tokens&.to_json)
    end

    def save_client_information(info)
      write(oauth_client_information: info&.to_json)
    end

    def save_pending_authorization(state, pending)
      write(oauth_pending: { "state" => state, "pending" => pending }.to_json)
    end

    def pending_authorization(state)
      entry = read(:oauth_pending) or return nil
      return nil unless ActiveSupport::SecurityUtils.secure_compare(entry["state"].to_s, state.to_s)
      created = entry.dig("pending", "created_at")
      return nil if created.is_a?(Integer) && Time.now.to_i - created > MAX_AGE
      entry["pending"]
    end

    # Atomic against a second callback with the same state: the row is locked
    # while the entry is read and cleared.
    def delete_pending_authorization(state)
      @server.with_lock do
        found = pending_authorization(state)
        @server.update_columns(oauth_pending: nil, updated_at: Time.current) if found
        found
      end
    end

    private

    def read(column)
      value = @server.public_send(column)
      value.present? ? JSON.parse(value) : nil
    end

    def write(attrs)
      @server.assign_attributes(attrs)
      @server.save!(validate: false) if @server.persisted?
    end
  end
end
