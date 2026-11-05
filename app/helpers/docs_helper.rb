module DocsHelper
  SECTION_TITLES = {
    "servers" => "Server", "sessions" => "Sign-in", "onboardings" => "Onboarding", "profiles" => "Profile", "accounts" => "Workspaces",
    "me" => "Me", "changes" => "Change feed", "todays" => "Today", "searches" => "Search", "reports" => "Week report",
    "asks" => "Ask", "captures" => "Capture", "parses" => "Parse", "publications" => "Publishing", "publishing_domains" => "Custom domains"
  }.freeze

  # A heading with an id; second-level ones also go in the page outline.
  def doc_heading(text, level: 2)
    id = text.parameterize
    (@doc_outline ||= []) << [ id, text ] if level == 2
    content_tag(:"h#{level}", text, id: id)
  end

  # Escapes `text` and renders its `backticked` parts as code.
  def inline_code(text)
    ERB::Util.html_escape(text.to_s).gsub(/`([^`]+)`/, '<code>\1</code>').html_safe
  end

  def api_section_title(controller)
    SECTION_TITLES[controller] || controller.split("/").map { _1.humanize }.join(": ")
  end

  def api_scope_label(scope)
    case scope
    when :full then "Full token"
    when :none then "None"
    when :any_read then "Any read: scope"
    else safe_join(scope.map { tag.code(_1) }, " ")
    end
  end

  def mcp_scope_label(scope)
    scope.equal?(ApiScope::ANY_READ) ? "Any read: scope" : tag.code(scope)
  end

  # "string", "array of string", "integer 0–3", "one of inbox, planned, done".
  def schema_type(schema)
    return "one of #{schema[:enum].join(', ')}" if schema[:enum]
    type = schema[:type].to_s
    type = "array of #{schema.dig(:items, :type)}" if type == "array" && schema.dig(:items, :type)
    type = "#{type} #{schema[:minimum]}–#{schema[:maximum]}" if schema[:minimum] && schema[:maximum]
    type
  end
end
