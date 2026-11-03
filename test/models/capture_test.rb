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
