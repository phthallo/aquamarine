require "test_helper"

class TenantIsolationTest < ActiveSupport::TestCase
  setup do
    _, _, @a = create_workspace("ana@aquamarine.test")
    _, _, @b = create_workspace("ben@aquamarine.test")
  end

  test "records take the current account" do
    task = as_account(@a) { Task.create!(title: "Only in A") }
    assert_equal @a, task.account
    assert_equal [ task ], @a.tasks.to_a
    assert_empty @b.tasks
  end

  test "a task cannot point at another account's project" do
    project = as_account(@b) { Project.create!(name: "B's project") }
    task = as_account(@a) { Task.new(title: "Cross", project: project) }
    assert_not task.valid?
    assert_includes task.errors[:project], "belongs to another account"
  end

  test "a subtask cannot belong to a parent in another account" do
    parent = as_account(@b) { Task.create!(title: "B parent") }
    task = as_account(@a) { Task.new(title: "Child", parent: parent) }
    assert_not task.valid?
  end

  test "pages cannot nest under another account's page" do
    parent = as_account(@b) { Page.create!(title: "B root") }
    page = as_account(@a) { Page.new(title: "A child", parent: parent) }
    assert_not page.valid?
  end

  test "tags are per account" do
    as_account(@a) { Task.create!(title: "One", tag_names: "shared") }
    as_account(@b) { Task.create!(title: "Two", tag_names: "shared") }
    assert_equal 1, @a.tags.count
    assert_equal 1, @b.tags.count
    assert_not_equal @a.tags.first.id, @b.tags.first.id
  end

  test "the change log is per account" do
    task = as_account(@a) { Task.create!(title: "Logged") }
    assert @a.change_entries.exists?(record_id: task.id)
    assert_not @b.change_entries.exists?(record_id: task.id)
  end

  test "deleting one workspace leaves the other intact" do
    as_account(@a) { Task.create!(title: "A task"); Page.create!(title: "A page") }
    b_task = as_account(@b) { Task.create!(title: "B task") }
    @a.destroy!
    assert_equal [ b_task ], Task.all.to_a
    assert Account.exists?(@b.id)
  end

  test "time zone follows the current account" do
    @b.update!(timezone: "Asia/Tokyo")
    as_account(@b) { assert_equal "Asia/Tokyo", Time.zone.name }
    as_account(@a) { assert_equal "UTC", Time.zone.name }
  end
end
