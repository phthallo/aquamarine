# Small markdown renderer for page bodies: headings, lists, checkboxes,
# emphasis, code, links, quotes and [[wikilinks]]. Output is escaped first,
# so page bodies cannot inject markup.
class MarkdownRenderer
  include ERB::Util

  def initialize(text, account:)
    @text = text.to_s
    @account = account
  end

  def to_html
    html = +""
    lines = @text.split("\n")
    i = 0
    while i < lines.size
      line = lines[i]
      if line.start_with?("```")
        code = []
        i += 1
        while i < lines.size && !lines[i].start_with?("```")
          code << lines[i]
          i += 1
        end
        html << "<pre><code>#{h(code.join("\n"))}</code></pre>"
      elsif (m = line.match(/\A(#{'#'}{1,3})\s+(.*)/))
        level = m[1].size
        html << "<h#{level}>#{inline(m[2])}</h#{level}>"
      elsif line.match?(/\A\s*[-*]\s+\[[ xX]\]\s/)
        items = []
        while i < lines.size && (lm = lines[i].match(/\A\s*[-*]\s+\[([ xX])\]\s+(.*)/))
          checked = lm[1] != " "
          items << "<li class=\"todo\"><input type=\"checkbox\" disabled #{'checked' if checked}> #{inline(lm[2])}</li>"
          i += 1
        end
        html << "<ul>#{items.join}</ul>"
        next
      elsif line.match?(/\A\s*[-*]\s+/)
        items = []
        while i < lines.size && (lm = lines[i].match(/\A\s*[-*]\s+(.*)/))
          items << "<li>#{inline(lm[1])}</li>"
          i += 1
        end
        html << "<ul>#{items.join}</ul>"
        next
      elsif line.match?(/\A\s*\d+\.\s+/)
        items = []
        while i < lines.size && (lm = lines[i].match(/\A\s*\d+\.\s+(.*)/))
          items << "<li>#{inline(lm[1])}</li>"
          i += 1
        end
        html << "<ol>#{items.join}</ol>"
        next
      elsif line.start_with?("> ")
        html << "<blockquote>#{inline(line[2..])}</blockquote>"
      elsif line.strip == "---"
        html << "<hr>"
      elsif line.strip.empty?
        # paragraph break
      else
        para = [ line ]
        while i + 1 < lines.size && !lines[i + 1].strip.empty? && !lines[i + 1].match?(/\A(#{'#'}{1,3}\s|\s*[-*]\s|\s*\d+\.\s|>\s|```)/)
          i += 1
          para << lines[i]
        end
        html << "<p>#{inline(para.join(' '))}</p>"
      end
      i += 1
    end
    html.html_safe
  end

  private

  def inline(text)
    out = h(text)
    out = out.gsub(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/) { wikilink($1.strip, $2) }
    out = out.gsub(/`([^`]+)`/, '<code>\1</code>')
    out = out.gsub(/\*\*([^*]+)\*\*/, '<strong>\1</strong>')
    out = out.gsub(/(?<![\w*])\*([^*]+)\*(?!\w)/, '<em>\1</em>')
    out = out.gsub(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/, '<a href="\2" rel="noopener">\1</a>')
    out = out.gsub(/(?<![">])(https?:\/\/[^\s<]+)/, '<a href="\1" rel="noopener">\1</a>')
    out.gsub(/(?:^|(?<=\s))#([\w-]+)/) { "<span class=\"chip tag\">#{$1}</span>" }
  end

  def wikilink(title, label)
    page = @account && @account.pages.active.find_by("LOWER(title) = ?", title.downcase)
    text = h(label.presence || title)
    if page
      path = Rails.application.routes.url_helpers.account_page_path(@account, page)
      "<a class=\"wikilink\" href=\"#{path}\">#{text}</a>"
    else
      path = Rails.application.routes.url_helpers.new_account_page_path(@account, title: title)
      "<a class=\"wikilink missing\" href=\"#{path}\">#{text}</a>"
    end
  end
end
