require "test_helper"

class RoutineTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("rae@aquamarine.test")
    Current.account = @account
    @routine = @account.routines.create!(name: "Morning", days: %w[monday tuesday], steps_attributes: [
      { name: "Shower", estimated_seconds: 600, position: 0 },
      { name: "Breakfast", estimated_seconds: 900, position: 1 },
      { name: "Stretch", estimated_seconds: 300, position: 2, optional: true }
    ])
    @shower, @breakfast, @stretch = @routine.steps.to_a
  end

  def record_run(actuals, days_ago:)
    start = days_ago.days.ago.change(hour: 7)
    run = @routine.runs.create!(started_at: start, status: "finished", finished_at: start + actuals.sum.seconds)
    cursor = start
    @routine.steps.each_with_index do |step, i|
      run.step_runs.create!(routine_step: step, position: i, predicted_seconds: step.estimated_seconds,
        started_at: cursor, ended_at: cursor + actuals[i].seconds, outcome: "done")
      cursor += actuals[i].seconds
    end
    run
  end

  test "prediction uses the estimate until there are two runs" do
    assert_equal 600, @shower.predicted_seconds
    record_run([ 400, 800, 200 ], days_ago: 2)
    assert_equal 600, @shower.predicted_seconds
    record_run([ 500, 1000, 250 ], days_ago: 1)
    assert_equal 450, @shower.predicted_seconds
    assert @shower.learned?
  end

  test "prediction is the median of recent runs so one slow morning is ignored" do
    [ 400, 420, 3000, 410, 430 ].each_with_index { |s, i| record_run([ s, 900, 300 ], days_ago: 5 - i) }
    assert_equal 420, @shower.predicted_seconds
    preloaded = Routine.with_predictions(Routine.where(id: @routine.id)).first.steps
    assert_equal [ 420, 900, 300 ], preloaded.map(&:predicted_seconds)
  end

  test "start now runs the first step immediately" do
    now = Time.zone.parse("2026-11-03 07:00")
    run = @routine.start!(now: now)
    assert run.running?
    assert_equal 3, run.step_runs.size
    assert_equal now, run.current_step_run.started_at
    assert_equal now + 1500.seconds, run.predicted_finish_at(now), "optional steps are not promised"
  end

  test "finish by scales the required steps into the time left" do
    now = Time.zone.parse("2026-11-03 07:00")
    run = @routine.start!(finish_by: now + 15.minutes, now: now)
    predicted = run.step_runs.map(&:predicted_seconds)
    assert_equal [ 360, 540, 180 ], predicted
    assert_equal now + 15.minutes, run.target_finish_at
    assert_equal 0, run.behind_seconds(now)
  end

  test "behind seconds grows when a step overruns" do
    now = Time.zone.parse("2026-11-03 07:00")
    run = @routine.start!(finish_by: now + 30.minutes, now: now)
    assert_equal [ 600, 900, 300 ], run.step_runs.map(&:predicted_seconds), "spare time does not stretch predictions"
    assert_equal -300, run.behind_seconds(now + 10.minutes)
    assert_equal 300, run.behind_seconds(now + 20.minutes)
  end

  test "done, skip and later move through the steps" do
    now = Time.zone.parse("2026-11-03 07:00")
    run = @routine.start!(now: now)
    run.complete_current!("done", now: now + 5.minutes)
    assert_equal @breakfast, run.current_step_run.routine_step
    run.defer_current!(now: now + 6.minutes)
    assert_equal @stretch, run.reload.current_step_run.routine_step
    run.complete_current!("skipped", now: now + 7.minutes)
    assert_equal @breakfast, run.reload.current_step_run.routine_step
    run.complete_current!("done", now: now + 20.minutes)
    assert_equal "finished", run.reload.status
    assert_equal %w[done skipped done], run.step_runs.order(:position).pluck(:outcome)
  end

  test "abandon closes the run" do
    run = @routine.start!
    run.abandon!
    assert_equal "abandoned", run.status
    assert_nil run.current_step_run
  end

  test "streak counts consecutive days" do
    today = Date.new(2026, 11, 3)
    [ 0, 1, 2, 4 ].each do |d|
      at = Time.zone.parse((today - d).to_s) + 8.hours
      @routine.runs.create!(started_at: at, finished_at: at + 1.hour, status: "finished")
    end
    assert_equal 3, @routine.streak(today)
  end

  test "due today follows the chosen days" do
    assert @routine.due_today?(Date.new(2026, 11, 3))
    assert_not @routine.due_today?(Date.new(2026, 11, 4))
  end
end
