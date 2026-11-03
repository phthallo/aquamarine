class RoutineRun < ApplicationRecord
  include AccountScoped
  include Tracked

  STATUSES = %w[running finished abandoned].freeze

  belongs_to :routine
  has_many :step_runs, -> { order(:position) }, class_name: "RoutineStepRun", dependent: :destroy

  validates :status, inclusion: { in: STATUSES }

  def running?
    status == "running"
  end

  def current_step_run
    return unless running?
    step_runs.detect { |s| s.ended_at.nil? && s.outcome.nil? }
  end

  def remaining_step_runs
    step_runs.select { |s| s.ended_at.nil? && s.outcome.nil? }
  end

  def done_step_runs
    step_runs.select { |s| s.outcome.present? }
  end

  # Finish time if every remaining required step takes its prediction from now
  # on. Optional steps that have not started are the first thing to drop when
  # time is short, so they do not count against a "finish by" target.
  def predicted_finish_at(now = Time.current)
    current = current_step_run
    remaining = remaining_step_runs.sum { |s| s == current || !s.optional ? s.predicted_seconds : 0 }
    remaining -= [ current.elapsed_seconds(now), current.predicted_seconds ].min if current
    now + remaining.seconds
  end

  def behind_seconds(now = Time.current)
    return 0 unless target_finish_at
    (predicted_finish_at(now) - target_finish_at).to_i
  end

  def complete_current!(outcome, now: Time.current)
    transaction do
      current = current_step_run or return finish!(now: now)
      current.update!(ended_at: now, outcome: outcome)
      if (next_step = current_step_run)
        next_step.update!(started_at: now)
      else
        finish!(now: now)
      end
    end
  end

  def defer_current!(now: Time.current)
    transaction do
      current = current_step_run or return
      last = step_runs.maximum(:position) + 1
      current.update!(position: last, started_at: nil, paused_seconds: 0)
      step_runs.reload
      current_step_run&.update!(started_at: now)
    end
  end

  def finish!(now: Time.current)
    update!(status: "finished", finished_at: now)
  end

  def abandon!(now: Time.current)
    transaction do
      current_step_run&.update!(ended_at: now, outcome: "skipped")
      update!(status: "abandoned", finished_at: now)
    end
  end

  def actual_seconds
    ((finished_at || Time.current) - started_at).to_i
  end

  def planned_seconds
    step_runs.sum(&:predicted_seconds)
  end

  private

  def set_account_from_current
    self.account ||= routine&.account || Current.account
  end
end
