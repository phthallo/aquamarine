# Renders page bodies written in Obsidian-flavoured Markdown: CommonMark plus
# tables, task lists, strikethrough, footnotes, [[wikilinks]], ![[embeds]],
# #tags, ==highlights== and > [!type] callouts. Frontmatter is stripped here
# and shown by the page as properties. The parser drops raw HTML, so page
# bodies cannot inject markup.
class MarkdownRenderer
  include ERB::Util

  OPTIONS = {
    extension: {
      table: true, strikethrough: true, tasklist: true, autolink: true, footnotes: true,
      wikilinks_title_after_pipe: true, front_matter_delimiter: "---"
    },
    render: { unsafe: false }
  }.freeze
  PLUGINS = { syntax_highlighter: nil }.freeze

  CALLOUT = /\A\[!([a-z]+)\][+-]?[ \t]*(.*)\z/i
  EMBED = /!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/
  HIGHLIGHT = /==([^=\n]+)==/
  # Obsidian tags: letters, digits, _, - and / with at least one non-digit.
  TAG = %r{(?<![\w/&#])#(?=[\w/-]*[^\d\W])([\p{L}\p{N}_][\p{L}\p{N}_/-]*)}

  # Headings with ids from rendered HTML, as [level, id, text].
  def self.outline(html)
    Nokogiri::HTML5.fragment(html).css("h1[id], h2[id], h3[id]").map { |h| [ h.name[1].to_i, h["id"], h.text ] }
  end

  def initialize(text, account:)
    @text = text.to_s
    @account = account
  end

  def to_html
    doc = Nokogiri::HTML5.fragment(Commonmarker.to_html(@text, options: OPTIONS, plugins: PLUGINS))
    doc.css("a.anchor").each(&:remove)
    doc.css("a[data-wikilink]").each { |a| wikilink(a) }
    doc.css("blockquote").each { |quote| callout(quote) }
    doc.xpath(".//text()[not(ancestor::code) and not(ancestor::a)]").each { |node| decorate(node) }
    doc.css("input[type=checkbox]").each { |box| box.parent["class"] = "todo" }
    doc.to_html.html_safe
  end

  private

  def wikilink(anchor)
    target = URI.decode_uri_component(anchor["href"].to_s)
    anchor.remove_attribute("data-wikilink")
    anchor["href"] = wikilink_path(target)
    anchor["class"] = page_for(target) ? "wikilink" : "wikilink missing"
  end

  def wikilink_path(target)
    title, heading = target.split("#", 2)
    title = title.strip
    if (page = page_for(title))
      path = Rails.application.routes.url_helpers.account_page_path(@account, page)
      heading.present? ? "#{path}##{heading.parameterize}" : path
    else
      Rails.application.routes.url_helpers.new_account_page_path(@account, title: title)
    end
  end

  def page_for(target)
    return nil unless @account
    title = target.split("#", 2).first.to_s.strip
    @pages ||= {}
    @pages.fetch(title.downcase) { @pages[title.downcase] = @account.pages.active.by_title_or_alias(title).first }
  end

  def callout(quote)
    para = quote.at_css("> p") or return
    lead = para.children.first
    return unless lead&.text? && (m = lead.text.match(CALLOUT))
    kind = m[1].downcase
    title = m[2].presence || kind.capitalize
    lead.remove
    para.children.first&.remove if para.children.first&.name == "br"
    para.remove if para.children.all? { |c| c.text? && c.text.strip.empty? }
    box = quote.replace("<div class=\"callout\" data-callout=\"#{h(kind)}\"><p class=\"callout-title\">#{h(title)}</p></div>").first
    quote.children.each { |child| box.add_child(child) }
  end

  def decorate(node)
    text = node.text
    return unless text.match?(EMBED) || text.match?(HIGHLIGHT) || text.match?(TAG)
    html = h(text)
    html = html.gsub(EMBED) { embed($1.strip, $2) }
    html = html.gsub(HIGHLIGHT, '<mark>\1</mark>')
    html = html.gsub(TAG) { "<a class=\"chip tag\" href=\"#{h(Rails.application.routes.url_helpers.account_pages_path(@account, tag: $1))}\">#{$1}</a>" }
    node.replace(Nokogiri::HTML5.fragment(html))
  end

  def embed(target, label)
    klass = page_for(target) ? "wikilink embed" : "wikilink embed missing"
    "<a class=\"#{klass}\" href=\"#{h(wikilink_path(target))}\">#{h(label.presence || target)}</a>"
  end
end
