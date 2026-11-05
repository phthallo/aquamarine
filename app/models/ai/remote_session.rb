# One conversation with a user's third-party MCP server: connect, list tools,
# call a tool. Every request goes through OutboundUrl.faraday, and an OAuth
# server that needs the user to sign in again raises NeedsSignIn instead of
# starting a sign-in nobody is there to finish.
class Ai::RemoteSession
  class Error < StandardError; end
  class NeedsSignIn < Error; end

  TIMEOUT = 30
  CLIENT_ERRORS = [ MCP::Client::RequestHandlerError, MCP::Client::ServerError, MCP::Client::ValidationError, MCP::Client::PaginationLimitError,
    MCP::Client::InputRequiredError, MCP::Client::HTTP::InsecureURLError, Faraday::Error, JSON::ParserError ].freeze

  def initialize(server)
    @server = server
  end

  # Fetches the tool list and caches it on the server record.
  def refresh_tools!
    tools = guarded { client.tools }.first(RemoteMcpServer::TOOL_LIMIT).map do |tool|
      annotations = tool.annotations || {}
      { "name" => tool.name, "description" => tool.description.to_s.first(1_000), "input_schema" => tool.input_schema.presence || { "type" => "object" },
        "read_only" => (annotations["readOnlyHint"] || annotations[:readOnlyHint]) == true }
    end
    # A tool keeps its permission only while it is listed with the same
    # arguments, so new fields cannot start sending data without asking.
    before = @server.tool_list.to_h { [ _1["name"], _1["input_schema"] ] }
    allowed = @server.allowed_tools.select { |name| tools.any? { _1["name"] == name && _1["input_schema"].as_json == before[name] } }
    @server.update!(tools: tools, allowed_tools: allowed, tools_refreshed_at: Time.current, last_error: nil)
    tools
  rescue Error => e
    @server.update_columns(last_error: e.message.first(250), updated_at: Time.current)
    raise
  end

  # The tool's text content, and whether the server marked it an error.
  def call(name, arguments)
    response = guarded { client.call_tool(name: name, arguments: arguments) }
    result = response["result"] || {}
    text = Array(result["content"]).filter_map { |c| c["text"] if c["type"] == "text" }.join("\n")
    text = result["structuredContent"].to_json if text.blank? && result["structuredContent"]
    [ text.presence || "(no content)", result["isError"] == true ]
  end

  private

  def client
    @client ||= begin
      raise NeedsSignIn, "Sign in to #{@server.name} first." if @server.auth_kind == "oauth" && !@server.authorized?
      OutboundUrl.check!(@server.url)
      headers = @server.auth_kind == "header" ? { @server.header_name => @server.header_value } : {}
      oauth = @server.auth_kind == "oauth" ? @server.oauth_provider : nil
      transport = MCP::Client::HTTP.new(url: @server.url, headers: headers, oauth: oauth) do |faraday|
        OutboundUrl.faraday(faraday)
        faraday.options.timeout = TIMEOUT
        faraday.options.open_timeout = 10
      end
      MCP::Client.new(transport: transport).tap(&:connect)
    end
  end

  def guarded
    yield
  rescue MCP::Client::OAuth::Flow::AuthorizationPendingError, MCP::Client::OAuth::Flow::AuthorizationError
    @client = nil
    raise NeedsSignIn, "#{@server.name} needs you to sign in again."
  rescue OutboundUrl::Refused => e
    raise Error, e.message
  rescue *CLIENT_ERRORS => e
    raise Error, "#{@server.name} answered with an error: #{e.message.to_s.first(200)}"
  end
end
