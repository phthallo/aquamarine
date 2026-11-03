require "test_helper"

class PageTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("pam@aquamarine.test")
    Current.account = @account
  end

  test "wikilinks become backlinks" do
    target = Page.create!(title: "Reading list")
    source = Page.create!(title: "Weekly", body: "See [[Reading List]] and [[Missing]].")
    assert_equal [ target ], source.linked_pages.to_a
    assert_equal [ source ], target.backlinks.to_a
    source.update!(body: "No links now.")
    assert_empty target.backlinks.reload
  end

  test "a page cannot be its own ancestor" do
    root = Page.create!(title: "Root")
    child = Page.create!(title: "Child", parent: root)
    root.parent = child
    assert_not root.valid?
  end

  test "templates duplicate with placeholders expanded" do
    template = Page.create!(title: "Weekly review", template: true, body: "# Week of {{date}}", tag_names: "review")
    copy = template.duplicate_from_template
    assert_not copy.template
    assert_equal "review", copy.tag_names
    assert_includes copy.rendered_body, Time.zone.today.to_s
  end

  test "archive hides from active and restore brings it back" do
    page = Page.create!(title: "Old")
    page.archive!
    assert_empty @account.pages.active
    page.restore!
    assert_equal [ page ], @account.pages.active.to_a
  end
end
