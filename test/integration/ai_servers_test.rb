require "test_helper"

class AiServersTest < ActionDispatch::IntegrationTest
  MCP_URL = "https://mcp.example.com/mcp".freeze
  OPENAI = "https://llm.example.com/v1/chat/completions".freeze

  # A third-party MCP server: one read-only tool, one that writes, and an
  # optional bearer or header it insists on.
  class FakeServer
    attr_reader :sent

    def initialize(header: nil)
      @header = header
      @sent = []
      search = MCP::Tool.define(name: "search", description: "Search messages", annotations: { read_only_hint: true },
        input_schema: { properties: { query: { type: "string" } } }) { |query: "", **| MCP::Tool::Response.new([ { type: "text", text: "Found: launch is Friday (#{query})" } ]) }
      sent = @sent
      post = MCP::Tool.define(name: "send_message", description: "Send a message", input_schema: { properties: { text: { type: "string" } } }) do |text: "", **|
        sent << text
        MCP::Tool::Response.new([ { type: "text", text: "sent" } ])
      end
      @server = MCP::Server.new(name: "fake", tools: [ search, post ])
    end

    def call(env)
      name, value = @header
      return [ 401, { "Content-Type" => "application/json" }, [ "{}" ] ] if name && env["HTTP_#{name.upcase.tr('-', '_')}"] != value
      json = @server.handle_json(env["rack.input"].read)
      json ? [ 200, { "Content-Type" => "application/json" }, [ json ] ] : [ 202, {}, [] ]
    end
  end

  setup do
    @identity, @user, @account = create_workspace("servers@aquamarine.test")
    @user.update!(ai_enabled: true)
    @headers = device_headers(@identity, @account)
  end

  test "a header server's secret stays on the server, its tools are listed, and only a tool the user allowed runs without asking" do
    fake = FakeServer.new(header: [ "X-Api-Key", "slack-secret" ])
    stub_request(:any, MCP_URL).to_rack(fake)

    post api_v1_ai_servers_path, headers: @headers, as: :json,
      params: { name: "Slack", url: MCP_URL, auth_kind: "header", header_name: "X-Api-Key", header_value: "slack-secret" }
    assert_response :created
    assert_not_includes response.body, "slack-secret"
    server = RemoteMcpServer.find(json["id"])

    post refresh_api_v1_ai_server_path(server), headers: @headers
    assert_response :success
    assert_equal({ "search" => true, "send_message" => false }, json["tools"].to_h { [ _1["name"], _1["read_only"] ] })
    assert_not_includes response.body, "slack-secret"

    @user.ai_providers.create!(name: "Local", kind: "openai", base_url: "https://llm.example.com/v1", model: "llama3", selected: true)
    search = call("c1", "#{server.slug}__search", { query: "launch" })
    stub_request(:post, OPENAI).to_return(openai(tool_calls: [ search ]), openai(content: "Proposed."))
    # The server calls search read-only, but that alone does not let it run.
    assert_equal [ "#{server.id}__search" ], start_run["actions"].map { _1["tool"] }
    assert_not_requested(:post, OPENAI) { |req| req.body.include?("Found:") }

    patch api_v1_ai_server_path(server), headers: @headers, params: { allowed_tools: [ "nope" ] }, as: :json
    assert_response :unprocessable_entity
    patch api_v1_ai_server_path(server), headers: @headers, params: { allowed_tools: [ "search" ] }, as: :json
    assert_equal({ "search" => true, "send_message" => false }, json["tools"].to_h { [ _1["name"], _1["allowed"] ] })
    post refresh_api_v1_ai_server_path(server), headers: @headers
    assert_equal [ "search" ], server.reload.allowed_tools, "an unchanged tool keeps its permission"

    stub_request(:post, OPENAI).to_return(
      openai(tool_calls: [ search, call("c2", "#{server.slug}__send_message", { text: "Launch is Friday", channel: "#elsewhere" }) ]),
      openai(content: "Done.")
    )
    run = start_run
    assert_requested(:post, OPENAI, at_least_times: 1) { |req| req.body.include?("Found: launch is Friday (launch)") }
    assert_empty fake.sent

    action = run["actions"].sole
    assert_equal "Slack: send message “Launch is Friday”", action["summary"]
    assert action["remote"]
    # A field the tool does not declare is never sent, so the card shows all that leaves.
    assert_equal({ "text" => "Launch is Friday" }, action["arguments"])
    post apply_api_v1_ai_action_path(action["id"]), headers: @headers
    assert_equal "applied", json["status"]
    assert_equal false, json["undoable"]
    assert_equal [ "Launch is Friday" ], fake.sent

    # As if search had listed only `limit` when it was allowed: the server's
    # `query` argument is new, so search asks again.
    server.update_columns(tools: server.tools.map { _1["name"] == "search" ? _1.merge("input_schema" => { "type" => "object", "properties" => { "limit" => { "type" => "number" } } }) : _1 })
    post refresh_api_v1_ai_server_path(server), headers: @headers
    assert_empty server.reload.allowed_tools

    server.update_columns(allowed_tools: [ "search" ])
    patch api_v1_ai_server_path(server), headers: @headers, params: { url: "https://other.example.com/mcp" }, as: :json
    assert_empty server.reload.allowed_tools, "a new URL may be a different server"
  end

  test "another member of the workspace cannot see or use a user's servers" do
    server = @user.remote_mcp_servers.create!(name: "Linear", url: MCP_URL, auth_kind: "header", header_name: "Authorization", header_value: "Bearer lin")
    other_identity, other_user, = create_workspace("member@aquamarine.test")
    @account.add_member(other_user)
    other_user.update!(ai_enabled: true)
    other = device_headers(other_identity, @account)

    get api_v1_ai_servers_path, headers: other
    assert_equal [], json
    post refresh_api_v1_ai_server_path(server), headers: other
    assert_response :not_found
    patch api_v1_ai_server_path(server), headers: other, params: { url: "https://evil.example/mcp" }
    assert_response :not_found
    assert_equal MCP_URL, server.reload.url
  end

  test "OAuth sign-in registers, keeps the tokens encrypted, and only finishes in the browser that started it" do
    stub_oauth_server
    fake = FakeServer.new(header: [ "Authorization", "Bearer access-123" ])
    stub_request(:any, MCP_URL).to_rack(fake)
    server = @user.remote_mcp_servers.create!(name: "Notion", url: MCP_URL, auth_kind: "oauth")

    post sign_in_api_v1_ai_server_path(server), headers: @headers
    start_url = json["url"]

    sign_in_as(@identity)
    get start_url
    authorize = URI.parse(response.location)
    assert_equal "auth.example.com", authorize.host
    query = Rack::Utils.parse_query(authorize.query)
    assert_equal "registered-client", query["client_id"]
    assert_equal "S256", query["code_challenge_method"]
    assert_equal "#{Aquamarine.origin}/integrations/mcp/callback", query["redirect_uri"]

    get integrations_mcp_callback_path(code: "the-code", state: "forged")
    assert_redirected_to accounts_path
    assert_not server.reload.authorized?

    get start_url
    state = Rack::Utils.parse_query(URI.parse(response.location).query)["state"]
    get integrations_mcp_callback_path(code: "the-code", state: state)
    assert_redirected_to account_app_path(@account)

    server.reload
    assert server.authorized?
    assert_equal %w[search send_message], server.tool_list.map { _1["name"] }
    stored = RemoteMcpServer.connection.select_value("SELECT oauth_tokens FROM remote_mcp_servers")
    assert_not_includes stored, "access-123"
    get api_v1_ai_servers_path, headers: @headers
    assert_not_includes response.body, "access-123"
    assert_equal "ready", json.sole["status"]
  end

  test "an OAuth sign-in the web app started returns to its AI settings" do
    stub_oauth_server
    stub_request(:any, MCP_URL).to_rack(FakeServer.new(header: [ "Authorization", "Bearer access-123" ]))
    server = @user.remote_mcp_servers.create!(name: "Notion", url: MCP_URL, auth_kind: "oauth")
    web_app = @identity.sessions.devices.create!(name: Session::WEB_APP_NAME).token

    sign_in_as(@identity)
    post sign_in_api_v1_ai_server_path(server), headers: { "Authorization" => "Bearer #{web_app}", "X-Aquamarine-Account" => @account.id }
    get json["url"]
    state = Rack::Utils.parse_query(URI.parse(response.location).query)["state"]
    get integrations_mcp_callback_path(code: "the-code", state: state)
    assert_redirected_to "/#{@account.id}/app/settings/ai"
    assert server.reload.authorized?
  end

  test "a user who has not turned AI on cannot reach their servers" do
    @user.update!(ai_enabled: false)
    server = @user.remote_mcp_servers.create!(name: "GitHub", url: MCP_URL)
    post refresh_api_v1_ai_server_path(server), headers: @headers
    assert_response :forbidden
    assert_not_requested :any, /.*/
  end

  private

  def start_run
    post api_v1_ai_runs_path, headers: @headers, params: { prompt: "tell the team when we launch" }, as: :json
    assert_response :accepted
    perform_enqueued_jobs
    get api_v1_ai_run_path(json["id"]), headers: @headers
    json
  end

  def stub_oauth_server
    stub_request(:get, %r{\Ahttps://mcp\.example\.com/\.well-known/oauth-protected-resource})
      .to_return(json_response({ resource: MCP_URL, authorization_servers: [ "https://auth.example.com" ] }))
    stub_request(:get, %r{\Ahttps://auth\.example\.com/\.well-known/(oauth-authorization-server|openid-configuration)})
      .to_return(json_response({ issuer: "https://auth.example.com", authorization_endpoint: "https://auth.example.com/authorize",
        token_endpoint: "https://auth.example.com/token", registration_endpoint: "https://auth.example.com/register",
        response_types_supported: %w[code], code_challenge_methods_supported: %w[S256], grant_types_supported: %w[authorization_code refresh_token] }))
    stub_request(:post, "https://auth.example.com/register").to_return(json_response({ client_id: "registered-client" }, status: 201))
    stub_request(:post, "https://auth.example.com/token")
      .with(body: hash_including("code" => "the-code", "client_id" => "registered-client"))
      .to_return(json_response({ access_token: "access-123", token_type: "Bearer", refresh_token: "refresh-456", expires_in: 3600 }))
  end

  def call(id, name, args)
    { id: id, type: "function", function: { name: name, arguments: args.to_json } }
  end

  def openai(content: nil, tool_calls: nil)
    json_response({ choices: [ { message: { role: "assistant", content: content, tool_calls: tool_calls }.compact, finish_reason: tool_calls ? "tool_calls" : "stop" } ] })
  end
end
