class FocusSession < ApplicationRecord
  include AccountScoped
  include Tracked

  OUTCOMES = %w[finished stopped].freeze
  FLOW_MINIMUM = 25.minutes

  belongs_to :task, optional: true

  validates :planned_minutes, numericality: { in: 1..240 }
  validates :outcome, inclusion: { in: OUTCOMES }, allow_nil: true

  scope :between, ->(from, to) { where(started_at: from..to) }
  scope :finished, -> { where.not(ended_at: nil) }
  scope :running, -> { where(ended_at: nil) }

  def running?
    ended_at.nil?
  end

  def elapsed
    (ended_at || Time.current) - started_at
  end

  def flow?
    !running? && elapsed >= FLOW_MINIMUM
  end

  def finish!(outcome, at: Time.current)
    update!(ended_at: at, outcome: outcome)
  end

  # Extends or shortens the session, and the task's calendar block with it
  # when that block has started, so the two keep the same end.
  def stretch!(delta)
    transaction do
      before = planned_minutes
      update!(planned_minutes: (planned_minutes + delta).clamp(1, 240))
      applied = planned_minutes - before
      if applied != 0 && block_started?
        task.resize_for_focus!((task.effective_duration + applied).clamp(1, 1440))
      end
    end
  end

  # Ends the block at `at`, for a task finished before its block was over.
  def trim_block!(at)
    return unless block_started? && at > task.scheduled_at
    task.resize_for_focus!(((at - task.scheduled_at) / 60).ceil.clamp(1, 1440))
  end

  private

  # The task's block has started and had not ended when the session began.
  def block_started?
    task && !task.done? && task.scheduled_at && task.scheduled_at <= Time.current && task.scheduled_end >= started_at
  end
end
