# Talks to an Anthropic Messages endpoint (the API or a compatible proxy at a
# custom base URL). The transcript holds messages in the API's own shape, and
# assistant turns are kept exactly as returned so thinking blocks go back
# unchanged on the next request.
class Ai::AnthropicClient
  MAX_TOKENS = 16_000

  def initialize(provider)
    @provider = provider
  end

  def user_message(text)
    { "role" => "user", "content" => text }
  end

  def tool_result_messages(results)
    [ { "role" => "user", "content" => results.map { |r| { "type" => "tool_result", "tool_use_id" => r[:id], "content" => r[:content], "is_error" => r[:error] } } } ]
  end

  def turn(system:, transcript:, tools:, max_tokens: MAX_TOKENS)
    OutboundUrl.check!(@provider.endpoint)
    request = { model: @provider.model, max_tokens: max_tokens, system_: system, messages: transcript }
    request[:tools] = tools.map { |t| { name: t[:name], description: t[:description], input_schema: t[:input_schema] } } if tools.any?
    message = client.messages.create(**request)
    raise Ai::ProviderError, "The model declined to do that." if message.stop_reason == :refusal

    content = message.content.map { |block| JSON.parse(block.to_h.compact.to_json) }
    calls = content.select { _1["type"] == "tool_use" }.map { |b| { id: b["id"], name: b["name"], input: b["input"] || {} } }
    text = content.select { _1["type"] == "text" }.map { _1["text"] }.join("\n")
    Ai::Turn.new(text: text, tool_calls: calls, message: { "role" => "assistant", "content" => content }, truncated: message.stop_reason == :max_tokens)
  rescue Anthropic::Errors::AuthenticationError, Anthropic::Errors::PermissionDeniedError
    raise Ai::ProviderError, "#{@provider.name} rejected the key. Check it in Settings > AI."
  rescue Anthropic::Errors::NotFoundError
    raise Ai::ProviderError, "#{@provider.name} does not know the model #{@provider.model}."
  rescue Anthropic::Errors::RateLimitError
    raise Ai::ProviderError, "#{@provider.name} is rate limiting requests. Try again in a minute."
  rescue Anthropic::Errors::APIStatusError => e
    raise Ai::ProviderError, "#{@provider.name} returned an error (#{e.status})."
  rescue Anthropic::Errors::APIConnectionError, Anthropic::Errors::APITimeoutError
    raise Ai::ProviderError, "Could not reach #{@provider.name}."
  rescue OutboundUrl::Refused => e
    raise Ai::ProviderError, e.message
  end

  private

  def client
    # An empty string, not nil, so the SDK never falls back to the
    # deployment's ANTHROPIC_API_KEY for a user who saved no key.
    @client ||= Anthropic::Client.new(api_key: @provider.api_key.to_s, base_url: @provider.endpoint, max_retries: 1, timeout: 120)
  end
end
