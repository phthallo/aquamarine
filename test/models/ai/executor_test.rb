require "test_helper"

# Each workspace change the AI can make, applied and then undone: the
# workspace must end where it started.
class Ai::ExecutorTest < ActiveSupport::TestCase
  setup do
    _, @user, @account = create_workspace("executor@aquamarine.test")
    @run = @user.ai_runs.create!(account: @account, prompt: "x", status: "done")
  end

  test "moving a page to the top level and back" do
    folder, page = as_account(@account) do
      folder = @account.pages.create!(title: "Folder", kind: "folder")
      [ folder, @account.pages.create!(title: "Inside", parent_id: folder.id) ]
    end
    round_trip("notes_move", { "id" => page.id, "parent_id" => nil }) { assert_nil page.reload.parent_id }
    assert_equal folder.id, page.reload.parent_id
  end

  test "archiving a folder and restoring it puts its pages back inside" do
    folder, page = as_account(@account) do
      folder = @account.pages.create!(title: "Folder", kind: "folder")
      [ folder, @account.pages.create!(title: "Inside", parent_id: folder.id) ]
    end
    round_trip("notes_archive", { "id" => folder.id }) { assert folder.reload.archived? }
    assert_not folder.reload.archived?
    assert_equal folder.id, page.reload.parent_id
  end

  test "completing a task and reopening it" do
    task = as_account(@account) { @account.tasks.create!(title: "Call") }
    round_trip("tasks_complete", { "id" => task.id }) { assert_equal "done", task.reload.status }
    assert_equal "inbox", task.reload.status
    assert_nil task.completed_at
  end

  test "rescheduling an event and putting it back" do
    starts = Time.zone.parse("2026-11-10 09:00")
    event = as_account(@account) { @account.calendar_events.create!(title: "Standup", starts_at: starts, ends_at: starts + 15.minutes, source: "aquamarine", tag_names: "work") }
    round_trip("events_update", { "id" => event.id, "starts_at" => "2026-11-11T10:00:00Z", "ends_at" => "2026-11-11T10:30:00Z" }) do
      assert_equal Time.utc(2026, 11, 11, 10), event.reload.starts_at
    end
    assert_equal starts, event.reload.starts_at
    assert_equal "work", event.tag_names
  end

  test "deleting an event and recreating it" do
    starts = Time.zone.parse("2026-11-10 09:00")
    as_account(@account) { @account.calendar_events.create!(title: "Dentist", starts_at: starts, ends_at: starts + 1.hour, source: "aquamarine") }
    id = @account.calendar_events.sole.id
    round_trip("events_delete", { "id" => id }) { assert_equal 0, @account.calendar_events.count }
    assert_equal [ [ "Dentist", starts ] ], @account.calendar_events.pluck(:title, :starts_at)
  end

  test "creating an event and removing it" do
    round_trip("events_create", { "title" => "Lunch", "starts_at" => "2026-11-10T12:00:00Z", "ends_at" => "2026-11-10T13:00:00Z" }) do
      assert_equal [ "Lunch" ], @account.calendar_events.pluck(:title)
    end
    assert_equal 0, @account.calendar_events.count
  end

  test "undo is refused once someone edited the record after the change" do
    page = as_account(@account) { @account.pages.create!(title: "Draft", body: "one") }
    action = propose("notes_update", { "id" => page.id, "body" => "two" })
    Ai::Executor.new(action).apply!
    travel 1.minute do
      as_account(@account) { page.reload.update!(body: "three") }
    end
    assert_raises(Ai::Executor::Refused) { Ai::Executor.new(action).undo! }
    assert_equal "three", page.reload.body
    assert_equal "applied", action.reload.status
  end

  test "a change that fails is marked failed and writes nothing" do
    action = propose("tasks_update", { "id" => SecureRandom.uuid, "title" => "Nope" })
    Ai::Executor.new(action).apply!
    assert_equal "failed", action.reload.status
    assert_equal "not found", action.error
  end

  private

  def propose(tool, args)
    @run.ai_actions.create!(user: @user, account: @account, tool: tool, arguments: args, summary: tool)
  end

  def round_trip(tool, args)
    action = propose(tool, args)
    Ai::Executor.new(action).apply!
    assert_equal "applied", action.reload.status, action.error
    yield
    Ai::Executor.new(action).undo!
    assert_equal "undone", action.reload.status
  end
end
