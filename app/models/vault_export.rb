# Writes every page as a Markdown file in a zip that opens as an Obsidian
# vault: subpages live in folders named after their parent, and pages without
# frontmatter get one carrying their tags, aliases, icon and dates.
class VaultExport
  def initialize(account)
    @account = account
  end

  def to_zip
    used = Hash.new(0)
    Zip::OutputStream.write_buffer do |zip|
      @account.pages.active.notes.includes(:tags).find_each do |page|
        raise ExtensionRecord::Locked, "pages are end-to-end encrypted; the desktop app's workspace folder holds them as Markdown" unless page.readable?
        path = path_for(page)
        count = (used[path.downcase] += 1)
        path = path.sub(/\.md\z/, " (#{count}).md") if count > 1
        zip.put_next_entry(path)
        zip.write(markdown_for(page))
      end
    end.string
  end

  private

  def path_for(page)
    (page.ancestors.reject(&:section?).map { |a| file_name(a.display_title) } + [ "#{file_name(page.display_title)}.md" ]).join("/")
  end

  # A title of only dots would be "." or ".." in the archive's paths.
  def file_name(title)
    name = title.gsub(%r{[\\/:*?"<>|]}, "-").strip
    name.match?(/\A\.*\z/) ? "Untitled" : name
  end

  def markdown_for(page)
    return page.body if page.body.match?(Page::FRONTMATTER)
    props = { "tags" => page.tags.map(&:name), "aliases" => page.aliases, "icon" => page.icon,
              "created" => page.created_at.to_date.to_s, "updated" => page.updated_at.to_date.to_s }.compact_blank
    "#{props.to_yaml}---\n#{page.body}"
  end
end
