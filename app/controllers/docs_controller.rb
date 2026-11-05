class DocsController < SiteController
  PAGES = {
    "api" => "REST API", "mcp" => "MCP server", "publishing" => "Publishing", "self-hosting" => "Self-hosting",
    "extensions" => "Writing extensions", "extension-components" => "Extension components", "extension-api" => "Extension API",
    "sharing-extensions" => "Sharing extensions"
  }.freeze

  # Pages rendered from Markdown files in the repo, which stay the source.
  MARKDOWN = {
    "extensions" => "docs/extensions/guide.md",
    "extension-components" => "docs/extensions/components.md",
    "extension-api" => "docs/extensions/api.md",
    "sharing-extensions" => "community/CONTRIBUTING.md"
  }.freeze

  layout "docs"

  def index
  end

  def show
    @page = PAGES.keys.find { _1 == params[:page] } or raise ActionController::RoutingError, "Not found"
    if MARKDOWN.key?(@page)
      render "markdown"
    else
      render @page
    end
  end
end
