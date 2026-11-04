require "test_helper"

class CaptureTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("cap@aquamarine.test")
    Current.account = @account
    @work = @account.projects.create!(name: "Work", keyword: "work")
    @today = Date.new(2026, 11, 3) # a Tuesday
  end

  test "parses duration, priority, tags, project and dates out of one line" do
    parsed = CaptureParser.new("Write the notes 45m !! #work #writing tomorrow", account: @account, today: @today).parse
    assert_equal "Write the notes", parsed[:title]
    assert_equal 45, parsed[:duration_minutes]
    assert_equal 2, parsed[:priority]
    assert_equal @work, parsed[:project]
    assert_equal [ "writing" ], parsed[:tags]
    assert_equal @today + 1, parsed[:due_on]
  end

  test "weekday names go to the next such day" do
    parsed = CaptureParser.new("Gym on friday", account: @account, today: @today).parse
    assert_equal Date.new(2026, 11, 6), parsed[:due_on]
    parsed = CaptureParser.new("Gym on tuesday", account: @account, today: @today).parse
    assert_equal Date.new(2026, 11, 10), parsed[:due_on]
  end

  test "a clock time schedules the task on its day" do
    parsed = CaptureParser.new("Call mum tomorrow at 5pm", account: @account, today: @today).parse
    assert_equal "Call mum", parsed[:title]
    assert_equal @today + 1, parsed[:due_on]
    assert_equal Time.zone.local(2026, 11, 4, 17, 0), parsed[:scheduled_at]
    assert_equal Time.zone.local(2026, 11, 3, 9, 30), CaptureParser.new("Standup at 9:30", account: @account, today: @today).parse[:scheduled_at]
    assert_equal 0, CaptureParser.new("Lunch 12am", account: @account, today: @today).parse[:scheduled_at].hour
  end

  test "every weekday name repeats weekly from the next such day" do
    parsed = CaptureParser.new("Gym every monday", account: @account, today: @today).parse
    assert_equal "Gym", parsed[:title]
    assert_equal "weekly", parsed[:recurrence]
    assert_equal Date.new(2026, 11, 9), parsed[:due_on]
    assert_equal "daily", CaptureParser.new("Stretch every day", account: @account, today: @today).parse[:recurrence]
    assert_equal "weekdays", CaptureParser.new("Standup every weekday", account: @account, today: @today).parse[:recurrence]
    assert_equal "monthly", CaptureParser.new("Rent monthly", account: @account, today: @today).parse[:recurrence]
  end

  test "a place after an at sign runs to the end of the line" do
    parsed = CaptureParser.new("Meet Sam @ the office tomorrow #work", account: @account, today: @today).parse
    assert_equal "Meet Sam", parsed[:title]
    assert_equal "the office", parsed[:location]
    assert_equal @work, parsed[:project]
    assert_equal "home", CaptureParser.new("Tidy @home, then rest", account: @account, today: @today).parse[:location]
    assert_nil CaptureParser.new("Email sam@aquamarine.test", account: @account, today: @today).parse[:location]
  end

  test "priority words and tags" do
    parsed = CaptureParser.new("Fix the build !high #ci", account: @account, today: @today).parse
    assert_equal "Fix the build", parsed[:title]
    assert_equal 3, parsed[:priority]
    assert_equal [ "ci" ], parsed[:tags]
    assert_equal 1, CaptureParser.new("Read !low", account: @account, today: @today).parse[:priority]
    assert_equal 2, CaptureParser.new("Plan !medium", account: @account, today: @today).parse[:priority]
  end

  test "hours become minutes and the title survives" do
    parsed = CaptureParser.new("Deep work 1.5h", account: @account, today: @today).parse
    assert_equal 90, parsed[:duration_minutes]
    assert_equal "Deep work", parsed[:title]
  end

  test "a bulleted paste becomes one task per bullet" do
    text = "Shopping\n- milk\n- eggs 10m\n* bread #home"
    capture, tasks = Capture.run!(@account, text, source: "web")
    assert_equal 3, tasks.size
    assert_equal 3, capture.task_count
    assert_equal 10, tasks[1].duration_minutes
    assert_equal "home", tasks[2].tag_names
  end

  test "a short plain paste becomes one task per line" do
    _, tasks = Capture.run!(@account, "Call mum\nBook the car in", source: "extension")
    assert_equal [ "Call mum", "Book the car in" ], tasks.map(&:title)
  end
end
