# The browser extension calls the API from its own origin with a device
# token. Credentials stay off, so browser session cookies are never sent
# cross-origin.
Rails.application.config.middleware.insert_before 0, Rack::Cors do
  allow do
    origins "*"
    resource "/api/*", headers: :any, methods: %i[get post patch put delete options], expose: %w[X-Aquamarine-Cursor Content-Disposition], credentials: false
    # The desktop app reads the extension index and extension files from
    # its own origin; browser-based MCP clients post to /mcp the same way.
    resource "/extensions/*", headers: :any, methods: %i[get options], credentials: false
    resource "/mcp", headers: :any, methods: %i[get post delete options], credentials: false
  end
end
