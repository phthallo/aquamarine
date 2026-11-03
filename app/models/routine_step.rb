class RoutineStep < ApplicationRecord
  include AccountScoped
  include Tracked

  HISTORY = 7

  belongs_to :routine
  has_many :step_runs, class_name: "RoutineStepRun", dependent: :destroy

  validates :name, presence: true, length: { maximum: 120 }
  validates :estimated_seconds, numericality: { in: 10..(8 * 3600) }
  validates :icon, length: { maximum: 8 }

  # The median of the last few completed runs beats the estimate once there is
  # history; the median shrugs off one unusually slow morning.
  def predicted_seconds
    samples = recent_actuals
    return estimated_seconds if samples.size < 2
    sorted = samples.sort
    mid = sorted.size / 2
    sorted.size.odd? ? sorted[mid] : ((sorted[mid - 1] + sorted[mid]) / 2.0).round
  end

  def recent_actuals
    step_runs.where(outcome: "done").where.not(started_at: nil).order(ended_at: :desc).limit(HISTORY).map(&:actual_seconds)
  end

  def learned?
    recent_actuals.size >= 2
  end

  private

  def set_account_from_current
    self.account ||= routine&.account || Current.account
  end
end
