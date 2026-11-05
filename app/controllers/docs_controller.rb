class DocsController < SiteController
  PAGES = { "api" => "REST API", "mcp" => "MCP server", "publishing" => "Publishing", "self-hosting" => "Self-hosting" }.freeze

  layout "docs"

  def index
  end

  def show
    @page = PAGES.keys.find { _1 == params[:page] } or raise ActionController::RoutingError, "Not found"
    render @page
  end
end
