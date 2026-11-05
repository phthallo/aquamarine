class RoutineStepRun < ApplicationRecord
  include AccountScoped

  OUTCOMES = %w[done skipped].freeze

  belongs_to :routine_run
  belongs_to :routine_step

  validates :outcome, inclusion: { in: OUTCOMES }, allow_nil: true

  scope :completed, -> { where(outcome: "done").where.not(started_at: nil) }

  delegate :name, :icon, :optional, to: :routine_step

  def elapsed_seconds(now = Time.current)
    return 0 unless started_at
    ((ended_at || now) - started_at).to_i - paused_seconds
  end

  def actual_seconds
    elapsed_seconds(ended_at || Time.current)
  end

  def remaining_seconds(now = Time.current)
    predicted_seconds - elapsed_seconds(now)
  end

  def over_by
    [ actual_seconds - predicted_seconds, 0 ].max
  end

  private

  def set_account_from_current
    self.account ||= routine_run&.account || Current.account
  end
end
