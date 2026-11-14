# Serves the Slint web build's hashed files (clients/web/dist/app-assets) at
# /app-assets. Rails' public file server sends the .br and .gz copies only for
# text and JavaScript, not for the wasm module or the fonts.
class WebClientAssets
  PREFIX = "/app-assets/"
  ROOT = Rails.root.join("clients/web/dist").to_s

  def initialize(app)
    @app = app
    @files = ActionDispatch::FileHandler.new(
      ROOT,
      headers: { "cache-control" => "public, max-age=#{1.year.to_i}, immutable" },
      compressible_content_types: %r{\A(?:application/wasm|text/javascript|application/javascript|font/ttf)}
    )
  end

  def call(env)
    (env["PATH_INFO"].start_with?(PREFIX) && @files.attempt(env)) || @app.call(env)
  end
end

Rails.application.config.middleware.use WebClientAssets
