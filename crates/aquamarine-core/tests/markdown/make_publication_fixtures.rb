# Runs the server's publish transform (app/models/publication.rb) over
# corpus.json and writes publication.json, without Rails or a database.
# Run from the repository root: ruby crates/aquamarine-core/tests/markdown/make_publication_fixtures.rb
require "json"
require "active_support/all"
require "erb"

class ApplicationRecord
  def self.method_missing(*) = nil
  def self.respond_to_missing?(*) = true
end

module AccountScoped; end

root = File.expand_path("../../../..", __dir__)
page_source = File.read(File.join(root, "app/models/page.rb"))
Page = Class.new
Page.const_set(:FRONTMATTER, Regexp.new(page_source[%r{^\s*FRONTMATTER = /(.*)/m$}, 1], Regexp::MULTILINE))

load File.join(root, "app/models/publication.rb")

# Must match `resolve` in tests/markdown.rs.
def fake_page(title)
  key = title.downcase
  return nil if key.include?("missing") || key.include?("nowhere")
  key
end

def fake_href(page_id)
  page_id.start_with?("pub") ? "/p/#{page_id.gsub(/[^a-z0-9]+/, "-")}" : nil
end

class Publication
  def link_targets
    Hash.new { |_, title| fake_page(title) }
  end
end

corpus = JSON.parse(File.read(File.join(__dir__, "corpus.json")))
hrefs = Hash.new { |_, page_id| page_id && fake_href(page_id) }
out = corpus.map do |item|
  snapshot = Publication.strip_comments(item["source"])
  view = Publication.allocate.send(:view_body, snapshot.sub(Page::FRONTMATTER, ""), hrefs)
  { name: item["name"], snapshot: snapshot, view: view }
end
File.write(File.join(__dir__, "publication.json"), JSON.pretty_generate(out) + "\n")
