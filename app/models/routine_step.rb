class RoutineStep < ApplicationRecord
  include AccountScoped
  include Tracked

  HISTORY = 7

  belongs_to :routine
  belongs_to :page, optional: true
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

  # Set by preload_actuals for a list about to be serialized; otherwise each
  # call reads the runs again, so a run just recorded counts.
  attr_writer :recent_actuals

  def recent_actuals
    @recent_actuals || step_runs.completed.order(ended_at: :desc).limit(HISTORY).map(&:actual_seconds)
  end

  # One query for the recent runs of every step instead of one per step.
  def self.preload_actuals(steps)
    return if steps.empty?
    ranked = RoutineStepRun.completed.where(routine_step_id: steps.map(&:id))
      .select("routine_step_runs.*, ROW_NUMBER() OVER (PARTITION BY routine_step_id ORDER BY ended_at DESC) AS history_rank")
    runs = RoutineStepRun.from(ranked, :routine_step_runs).where("history_rank <= ?", HISTORY).order(ended_at: :desc).group_by(&:routine_step_id)
    steps.each { |step| step.recent_actuals = (runs[step.id] || []).map(&:actual_seconds) }
  end

  def learned?
    recent_actuals.size >= 2
  end

  private

  def set_account_from_current
    self.account ||= routine&.account || Current.account
  end
end
