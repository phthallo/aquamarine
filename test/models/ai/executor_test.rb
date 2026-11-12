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
    event = as_account(@account) { @account.calendar_events.create!(title: "Standup", starts_at: starts, ends_at: starts + 15.minutes, source: "aquamarine", tag_names: "work", record_refs: "people/ann-1") }
    round_trip("events_update", { "id" => event.id, "starts_at" => "2026-11-11T10:00:00Z", "ends_at" => "2026-11-11T10:30:00Z", "record_refs" => [ "people/bo-2" ] }) do
      assert_equal Time.utc(2026, 11, 11, 10), event.reload.starts_at
      assert_equal [ "people/bo-2" ], event.ref_list
    end
    assert_equal starts, event.reload.starts_at
    assert_equal [ "people/ann-1" ], event.ref_list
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

  test "editing and deleting an extension record, each undone, leaves it as it was under the same id" do
    schema = { "type" => "object", "required" => %w[name], "properties" => { "name" => { "type" => "string" }, "phone" => { "type" => "string" } } }
    install = @account.extension_installs.create!(extension_id: "people", name: "People", version: "1.0.0", declaration: {
      "collections" => { "people" => { "schema" => schema } },
      "tools" => %w[update delete].map { { "name" => _1, "collection" => "people", "action" => _1, "description" => _1 } }
    })
    person = as_account(@account) { install.records("people").create!(payload: { name: "Ben Dixon", phone: "+44 831923" }) }

    round_trip("people_update", { "id" => person.id, "name" => "Ben Dickson" }) { assert_equal "Ben Dickson", person.reload.payload["name"] }
    assert_equal({ "name" => "Ben Dixon", "phone" => "+44 831923" }, person.reload.payload)
    round_trip("people_delete", { "id" => person.id }) { assert_not ExtensionRecord.exists?(person.id) }
    assert_equal({ "name" => "Ben Dixon", "phone" => "+44 831923" }, ExtensionRecord.find(person.id).payload)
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

  test "a tag-only edit after the change also refuses undo" do
    task = as_account(@account) { @account.tasks.create!(title: "Call", tag_names: "home") }
    action = propose("tasks_update", { "id" => task.id, "title" => "Call mum" })
    Ai::Executor.new(action).apply!
    as_account(@account) { task.reload.update!(tag_names: "family") }
    assert_raises(Ai::Executor::Refused) { Ai::Executor.new(action).undo! }
    assert_equal "family", task.reload.tag_names
  end

  test "moving a page out of an archived folder refuses undoing the archive" do
    folder, page, other = as_account(@account) do
      folder = @account.pages.create!(title: "Folder", kind: "folder")
      [ folder, @account.pages.create!(title: "Inside", parent_id: folder.id), @account.pages.create!(title: "Other", kind: "folder") ]
    end
    action = propose("notes_archive", { "id" => folder.id })
    Ai::Executor.new(action).apply!
    travel 1.minute do
      as_account(@account) { page.reload.update!(parent_id: other.id) }
    end
    assert_raises(Ai::Executor::Refused) { Ai::Executor.new(action).undo! }
    assert_equal other.id, page.reload.parent_id
  end

  test "undoing a repeating task's completion removes the occurrence it made" do
    task = as_account(@account) { @account.tasks.create!(title: "Water plants", recurrence: "weekly", due_on: Date.new(2026, 11, 3)) }
    round_trip("tasks_complete", { "id" => task.id }) { assert_equal 2, @account.tasks.count }
    assert_equal [ task.id ], @account.tasks.pluck(:id)
    assert_equal "inbox", task.reload.status
  end

  test "undoing the delete of a synced event links it back to the provider's copy" do
    connection, event = as_account(@account) do
      connection = @account.connections.create!(provider: "google_calendar", access_token: "t")
      starts = Time.zone.parse("2026-11-10 09:00")
      event = @account.calendar_events.create!(title: "Dentist", starts_at: starts, ends_at: starts + 1.hour, source: "google")
      connection.sync_links.create!(record: event, external_id: "g-1")
      [ connection, event ]
    end
    action = propose("events_delete", { "id" => event.id })
    Ai::Executor.new(action).apply!
    perform_enqueued_jobs(only: Integrations::PushJob)
    assert_not SyncLink.exists?(external_id: "g-1")

    Ai::Executor.new(action).undo!
    restored = @account.calendar_events.sole
    assert_equal "Dentist", restored.title
    assert_equal restored, connection.sync_links.find_by!(external_id: "g-1").record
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
