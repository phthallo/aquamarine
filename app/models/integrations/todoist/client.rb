# Todoist API v1. There is no official Ruby SDK, so this is plain HTTP.
class Integrations::Todoist::Client
  BASE = "https://api.todoist.com/api/v1"

  def initialize(connection)
    @connection = Integrations.oauth_for("todoist").ensure_fresh(connection)
  end

  def sync(sync_token: "*", resource_types: %w[items projects], commands: [])
    body = { sync_token: sync_token, resource_types: resource_types.to_json }
    body[:commands] = commands.to_json if commands.any?
    response = http.post("#{BASE}/sync", body)
    handle(response)
  end

  def commands(list)
    sync(sync_token: @connection.sync_cursor.presence || "*", resource_types: [], commands: list)
  end

  private

  def http
    Integrations.http.tap { |f| f.headers["Authorization"] = "Bearer #{@connection.access_token}" }
  end

  def handle(response)
    body = response.body
    return body if response.success?
    retry_after = body.is_a?(Hash) ? body.dig("error_extra", "retry_after") : nil
    message = body.is_a?(Hash) ? body["error"] : response.status
    raise Integrations::Error, "Todoist: #{message}#{" (retry after #{retry_after}s)" if retry_after}"
  end
end
