# Talks to any endpoint that implements the OpenAI chat completions API with
# function calling: OpenAI, Ollama, LM Studio, vLLM, OpenRouter and the like.
# The transcript holds messages in that API's shape.
class Ai::OpenaiClient
  MAX_TOKENS = 16_000

  def initialize(provider)
    @provider = provider
  end

  def user_message(text)
    { "role" => "user", "content" => text }
  end

  def tool_result_messages(results)
    results.map { |r| { "role" => "tool", "tool_call_id" => r[:id], "content" => r[:error] ? "Error: #{r[:content]}" : r[:content] } }
  end

  def turn(system:, transcript:, tools:, max_tokens: MAX_TOKENS)
    body = { model: @provider.model, max_tokens: max_tokens, messages: [ { role: "system", content: system } ] + transcript }
    body[:tools] = tools.map { |t| { type: "function", function: { name: t[:name], description: t[:description], parameters: t[:input_schema] } } } if tools.any?
    response = connection.post("chat/completions", body.to_json)
    raise Ai::ProviderError, failure(response.status) unless response.success?

    choice = JSON.parse(response.body).dig("choices", 0) or raise Ai::ProviderError, "#{@provider.name} sent an empty answer."
    message = choice["message"] || {}
    calls = Array(message["tool_calls"]).map do |call|
      args = call.dig("function", "arguments")
      input = args.is_a?(String) ? (JSON.parse(args.presence || "{}") rescue { "_unparsed" => args }) : (args || {})
      { id: call["id"], name: call.dig("function", "name"), input: input }
    end
    kept = message.slice("role", "content", "tool_calls").merge("role" => "assistant")
    Ai::Turn.new(text: message["content"].to_s, tool_calls: calls, message: kept, truncated: choice["finish_reason"] == "length")
  rescue Faraday::Error
    raise Ai::ProviderError, "Could not reach #{@provider.name}."
  rescue JSON::ParserError
    raise Ai::ProviderError, "#{@provider.name} sent an answer that is not JSON."
  rescue OutboundUrl::Refused => e
    raise Ai::ProviderError, e.message
  end

  private

  def failure(status)
    case status
    when 401, 403 then "#{@provider.name} rejected the key. Check it in Settings > AI."
    when 404 then "#{@provider.name} does not know the model #{@provider.model}, or the base URL is wrong."
    when 429 then "#{@provider.name} is rate limiting requests. Try again in a minute."
    else "#{@provider.name} returned an error (#{status})."
    end
  end

  def connection
    headers = { "Content-Type" => "application/json" }
    headers["Authorization"] = "Bearer #{@provider.api_key}" if @provider.api_key.present?
    Faraday.new(url: "#{@provider.endpoint}/", headers: headers) do |f|
      f.use OutboundUrl::Guard
      f.options.timeout = 120
      f.options.open_timeout = 10
    end
  end
end
