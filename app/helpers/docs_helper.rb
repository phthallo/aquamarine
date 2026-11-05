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

  # Renders a repo Markdown file (raw HTML in it is dropped) in the docs
  # styles. Links to other rendered files go to their docs page, and links
  # into community/ go to its copy served at /extensions.
  def markdown_doc(path)
    html = Commonmarker.to_html(Rails.root.join(path).read,
      options: { extension: { header_ids: nil }, render: { unsafe: false, hardbreaks: false } },
      plugins: { syntax_highlighter: nil })
    doc = Nokogiri::HTML5.fragment(html)
    doc.css("h2, h3").each do |heading|
      # GitHub's anchor for the heading, so the files' own #links work in both places.
      heading["id"] = heading.text.strip.downcase.gsub(/[^\p{Word}\- ]/, "").tr(" ", "-")
      (@doc_outline ||= []) << [ heading["id"], heading.text ] if heading.name == "h2"
    end
    doc.css("ul, ol").each { _1["class"] = "docs-list" }
    doc.css("table").each { _1.wrap('<div class="docs-table"></div>') }
    doc.css("a[href]").each { _1["href"] = markdown_link(path, _1["href"]) }
    doc.to_html.html_safe
  end

  def markdown_link(from, href)
    return href if href.match?(%r{\A([a-z]+:|#|/)})
    target, anchor = href.split("#", 2)
    file = Pathname(from).dirname.join(target).cleanpath.to_s
    url = if (page = DocsController::MARKDOWN.key(file))
      doc_path(page)
    elsif file.start_with?("community/")
      "/extensions/#{file.delete_prefix("community/")}"
    else
      return href
    end
    anchor ? "#{url}##{anchor}" : url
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
