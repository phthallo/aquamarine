require "test_helper"

class TaskTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("tess@aquamarine.test")
    Current.account = @account
  end

  test "status follows the schedule" do
    task = Task.create!(title: "Plan")
    assert_equal "inbox", task.status
    task.schedule!(Time.zone.parse("2026-11-03 10:00"))
    assert_equal "planned", task.status
    task.unschedule!
    assert_equal "inbox", task.status
  end

  test "complete and reopen" do
    task = Task.create!(title: "Ship", scheduled_at: Time.zone.parse("2026-11-03 10:00"))
    task.complete!
    assert task.done?
    assert_equal 3, task.board_column
    task.reopen!
    assert_equal "planned", task.status
    assert_nil task.completed_at
  end

  test "completing a recurring task spawns the next occurrence" do
    task = Task.create!(title: "Water plants", recurrence: "weekly", due_on: Date.new(2026, 11, 3), tag_names: "home")
    assert_difference "@account.tasks.count", 1 do
      task.complete!
    end
    nxt = @account.tasks.open.find_by(title: "Water plants")
    assert_equal Date.new(2026, 11, 10), nxt.due_on
    assert_equal [ "home" ], nxt.tags.pluck(:name)
  end

  test "weekdays recurrence skips the weekend" do
    task = Task.new(recurrence: "weekdays")
    assert_equal Date.new(2026, 11, 9), task.next_occurrence_date(Date.new(2026, 11, 6))
  end

  test "effective duration falls back to the workspace default" do
    @account.update!(default_task_minutes: 45)
    assert_equal 45, Task.create!(title: "Default").effective_duration
    assert_equal 10, Task.create!(title: "Short", duration_minutes: 10).effective_duration
  end

  test "writes append to the change log" do
    task = Task.create!(title: "Tracked")
    task.update!(title: "Tracked twice")
    task.destroy!
    assert_equal %w[created updated deleted], @account.change_entries.where(record_id: task.id).order(:id).pluck(:action)
  end

  test "writes do not enqueue a push without a connected provider" do
    assert_no_enqueued_jobs only: Integrations::PushJob do
      Task.create!(title: "Local only")
    end
  end

  test "writes enqueue a push to connected providers" do
    @account.connections.create!(provider: "todoist", access_token: "t")
    assert_enqueued_with job: Integrations::PushJob do
      Task.create!(title: "Pushed")
    end
  end

  test "search matches title and notes" do
    Task.create!(title: "Call the vet", notes: "about Biscuit")
    assert_equal 1, @account.tasks.search("biscuit").count
    assert_equal 0, @account.tasks.search("dentist").count
  end
end
