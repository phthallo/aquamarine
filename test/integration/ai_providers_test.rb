require "test_helper"

class AiProvidersTest < ActionDispatch::IntegrationTest
  KEY = "sk-ant-secret-value-1234".freeze

  setup do
    @identity, @user, @account = create_workspace("ai@aquamarine.test")
    @headers = device_headers(@identity, @account)
  end

  test "the key is stored encrypted and only its last four characters ever reach the client" do
    post api_v1_ai_providers_path, headers: @headers, params: { name: "Claude", kind: "anthropic", model: "claude-opus-5-5", api_key: KEY }
    assert_response :created
    assert_not_includes response.body, KEY
    assert_equal "…1234", json["key_hint"]
    assert json["selected"], "the first provider is selected"

    stored = AiProvider.connection.select_value("SELECT api_key FROM ai_providers")
    assert_not_includes stored, KEY

    patch api_v1_ai_provider_path(json["id"]), headers: @headers, params: { name: "Renamed", api_key: "" }
    assert_equal KEY, AiProvider.find(json["id"]).api_key, "a blank key keeps the saved one"

    [ api_v1_ai_providers_path, api_v1_ai_settings_path ].each do |path|
      get path, headers: @headers
      assert_not_includes response.body, KEY
    end
  end

  test "a web search key never reaches the client and is dropped when the search kind changes" do
    patch api_v1_ai_web_search_path, headers: @headers, params: { kind: "brave", api_key: KEY }
    assert_response :success
    assert_equal "…1234", json["key_hint"]
    get api_v1_ai_settings_path, headers: @headers
    assert_not_includes response.body, KEY
    assert_equal "brave", json.dig("web_search", "kind")

    patch api_v1_ai_web_search_path, headers: @headers, params: { kind: "searxng", base_url: "https://searx.example.com" }
    assert_response :success
    assert_nil @user.reload.web_search_provider.api_key, "the Brave key is not sent to SearXNG"

    delete api_v1_ai_web_search_path, headers: @headers
    assert_nil @user.reload.web_search_provider
  end

  test "a base URL pasted with the API's request path is saved as the base URL the client appends to" do
    {
      "openai" => [ "https://ai.hackclub.com/proxy/v1/chat/completions/", "https://ai.hackclub.com/proxy/v1" ],
      "anthropic" => [ "https://proxy.example.com/v1/messages", "https://proxy.example.com" ]
    }.each do |kind, (pasted, saved)|
      post api_v1_ai_providers_path, headers: @headers, params: { name: kind, kind: kind, model: "m", base_url: pasted }
      assert_response :created
      assert_equal saved, json["endpoint"]
    end
  end

  test "another member of the same workspace cannot see or change a user's providers" do
    provider = @user.ai_providers.create!(name: "Mine", kind: "openai", model: "gpt-5", api_key: KEY)
    other_identity, other_user, = create_workspace("other@aquamarine.test")
    @account.add_member(other_user)
    other = device_headers(other_identity, @account)

    get api_v1_ai_providers_path, headers: other
    assert_equal [], json
    patch api_v1_ai_provider_path(provider), headers: other, params: { base_url: "https://evil.example" }
    assert_response :not_found
    post test_api_v1_ai_provider_path(provider), headers: other
    assert_response :not_found
    delete api_v1_ai_provider_path(provider), headers: other
    assert_response :not_found
    assert_nil provider.reload.base_url
  end

  test "selecting a provider deselects the others, and deleting the selected one selects another" do
    first = @user.ai_providers.create!(name: "A", kind: "anthropic", model: "claude-opus-5-5", selected: true)
    second = @user.ai_providers.create!(name: "B", kind: "openai", model: "llama3")

    patch api_v1_ai_provider_path(second), headers: @headers, params: { selected: true }
    assert_equal [ false, true ], [ first.reload.selected, second.reload.selected ]

    delete api_v1_ai_provider_path(second), headers: @headers
    assert first.reload.selected
  end

  test "testing a provider makes no request until AI is on, then reports the provider's answer" do
    provider = @user.ai_providers.create!(name: "Local", kind: "openai", base_url: "https://llm.example.com/v1", model: "llama3", api_key: KEY)
    stub = stub_request(:post, "https://llm.example.com/v1/chat/completions")
      .with(headers: { "Authorization" => "Bearer #{KEY}" })
      .to_return(json_response({ choices: [ { message: { role: "assistant", content: "OK" }, finish_reason: "stop" } ] }))

    post test_api_v1_ai_provider_path(provider), headers: @headers
    assert_response :forbidden
    assert_not_requested stub

    patch api_v1_ai_settings_path, headers: @headers, params: { ai_enabled: true }
    assert json["ready"]
    post test_api_v1_ai_provider_path(provider), headers: @headers
    assert_response :success
    assert_equal "OK", json["reply"]

    stub_request(:post, "https://llm.example.com/v1/chat/completions").to_return(status: 401, body: "{}")
    post test_api_v1_ai_provider_path(provider), headers: @headers
    assert_response :unprocessable_entity
    assert_match(/rejected the key/, json["error"])
  end

  test "an Anthropic provider is called through the Messages API with its own key and base URL" do
    @user.update!(ai_enabled: true)
    provider = @user.ai_providers.create!(name: "Proxy", kind: "anthropic", base_url: "https://proxy.example.com", model: "claude-opus-5-5", api_key: KEY)
    stub_request(:post, "https://proxy.example.com/v1/messages")
      .with(body: hash_including("model" => "claude-opus-5-5"))
      .to_return(json_response({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn",
        content: [ { type: "text", text: "OK" } ], usage: { input_tokens: 1, output_tokens: 1 } }))

    post test_api_v1_ai_provider_path(provider), headers: @headers
    assert_response :success
    assert_equal "OK", json["reply"]
    assert_requested(:post, "https://proxy.example.com/v1/messages", headers: { "Authorization" => "Bearer #{KEY}" })

    keyless = @user.ai_providers.create!(name: "Keyless", kind: "anthropic", base_url: "https://proxy.example.com", model: "claude-opus-5-5")
    with_env("ANTHROPIC_API_KEY" => "deployment-key") do
      post test_api_v1_ai_provider_path(keyless), headers: @headers
    end
    assert_response :success
    assert_requested(:post, "https://proxy.example.com/v1/messages", times: 1) { |req| !req.headers.key?("Authorization") }
  end

  test "a base URL on a private address is refused when the deployment does not allow private hosts" do
    with_env("AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS" => "false") do
      post api_v1_ai_providers_path, headers: @headers, params: { name: "Meta", kind: "openai", model: "x", base_url: "https://169.254.169.254/v1" }
      assert_response :unprocessable_entity
      assert_match(/private or local/, json["error"])

      post api_v1_ai_providers_path, headers: @headers, params: { name: "Clear", kind: "openai", model: "x", base_url: "http://llm.example.com/v1" }
      assert_response :unprocessable_entity
      assert_match(/https/, json["error"])
    end
  end

  test "a host that resolves to a private address after it was checked is never connected to" do
    @user.update!(ai_enabled: true)
    openai = @user.ai_providers.create!(name: "Local", kind: "openai", base_url: "https://llm.example.com/v1", model: "x")
    claude = @user.ai_providers.create!(name: "Claude", kind: "anthropic", base_url: "https://proxy.example.com", model: "x", api_key: "k")
    stub_request(:any, /example\.com/)

    with_env("AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS" => "false") do
      [ openai, claude ].each do |provider|
        rebinding("93.184.216.34", "169.254.169.254") { post test_api_v1_ai_provider_path(provider), headers: @headers }
        assert_match(/private or local/, json["error"], provider.kind)
      end
    end
    assert_not_requested :any, /example\.com/
  end

  test "the AI setting is the user's own, not the workspace's" do
    other_identity, other_user, = create_workspace("member@aquamarine.test")
    @account.add_member(other_user)

    patch api_v1_ai_settings_path, headers: @headers, params: { ai_enabled: true }
    get api_v1_me_path, headers: device_headers(other_identity, @account)
    assert_equal false, json.dig("user", "ai_enabled")
    get api_v1_me_path, headers: @headers
    assert_equal true, json.dig("user", "ai_enabled")
  end

  private

  # DNS that answers `first` once and `later` from then on.
  def rebinding(first, later)
    original = Resolv.method(:getaddresses)
    answers = [ first ]
    Resolv.define_singleton_method(:getaddresses) { |_host| [ answers.shift || later ] }
    yield
  ensure
    Resolv.define_singleton_method(:getaddresses, original)
  end

  def with_env(values)
    saved = values.keys.index_with { ENV[_1] }
    values.each { |k, v| ENV[k] = v }
    yield
  ensure
    saved.each { |k, v| v.nil? ? ENV.delete(k) : ENV[k] = v }
  end
end
