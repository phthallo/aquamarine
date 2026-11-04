require "test_helper"

class MarkdownRendererTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("md@aquamarine.test")
    Current.account = @account
    @target = @account.pages.create!(title: "Target", body: "---\naliases: [tgt]\n---\nhi")
  end

  def render(text) = MarkdownRenderer.new(text, account: @account).to_html

  test "wikilinks resolve by title, alias and heading" do
    html = render("[[target]] [[tgt|the alias]] [[Target#Part two]] [[Nope]]")
    path = "/#{@account.id}/pages/#{@target.id}"
    assert_includes html, %(<a href="#{path}" class="wikilink">target</a>)
    assert_includes html, %(<a href="#{path}" class="wikilink">the alias</a>)
    assert_includes html, %(href="#{path}#part-two")
    assert_includes html, %(href="/#{@account.id}/pages/new?title=Nope" class="wikilink missing")
  end

  test "embeds, highlights and nested tags" do
    html = render("![[Target]] ==important== #work/deep and `#not-a-tag` and x#no")
    assert_includes html, %(class="wikilink embed")
    assert_includes html, "<mark>important</mark>"
    assert_includes html, %(<a class="chip tag" href="/#{@account.id}/pages?tag=work%2Fdeep">work/deep</a>)
    assert_includes html, "<code>#not-a-tag</code>"
    assert_includes html, "x#no"
  end

  test "callouts of any type keep their title and body" do
    html = render("> [!question]- Why?\n> because\n\n> [!warning]\n> careful\n\n> plain")
    assert_includes html, %(<div class="callout" data-callout="question"><p class="callout-title">Why?</p>)
    assert_includes html, "because"
    assert_includes html, %(data-callout="warning"><p class="callout-title">Warning</p>)
    assert_includes html, "<blockquote>\n<p>plain</p>"
  end

  test "frontmatter is not rendered and raw html is dropped" do
    html = render("---\ntags: [a]\n---\n# Title\n<script>alert(1)</script>\n\n| a |\n|---|\n| 1 |\n\n~~gone~~ text[^1]\n\n[^1]: note")
    assert_not_includes html, "tags:"
    assert_not_includes html, "<script"
    assert_includes html, %(<h1 id="title">Title</h1>)
    assert_includes html, "<table>"
    assert_includes html, "<del>gone</del>"
    assert_includes html, %(class="footnotes")
  end

  test "task lists and fenced code" do
    html = render("- [x] done\n- [ ] todo\n\n```ruby\nputs 1\n```")
    assert_includes html, %(<li class="todo"><input type="checkbox" checked="" disabled="">)
    assert_includes html, %(<pre lang="ruby"><code>puts 1)
  end
end
