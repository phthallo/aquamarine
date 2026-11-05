class Routine < ApplicationRecord
  include AccountScoped
  include Tracked

  DAYS = CaptureParser::WEEKDAYS

  has_many :steps, -> { order(:position, :created_at) }, class_name: "RoutineStep", dependent: :destroy
  has_many :runs, -> { order(started_at: :desc) }, class_name: "RoutineRun", dependent: :destroy

  accepts_nested_attributes_for :steps, allow_destroy: true

  validates :name, presence: true, length: { maximum: 80 }
  validates :color, inclusion: { in: Tag::COLORS }
  validates :icon, length: { maximum: 8 }
  validate :days_are_weekdays

  scope :active, -> { where(archived_at: nil) }
  scope :ordered, -> { order(:position, :created_at) }

  # The routines with their steps and step predictions loaded in two queries.
  def self.with_predictions(routines)
    routines = routines.includes(:steps).to_a
    RoutineStep.preload_actuals(routines.flat_map(&:steps))
    routines
  end

  def archived?
    archived_at.present?
  end

  def predicted_seconds
    steps.sum(&:predicted_seconds)
  end

  def estimated_seconds
    steps.sum(&:estimated_seconds)
  end

  def required_predicted_seconds
    steps.reject(&:optional).sum(&:predicted_seconds)
  end

  def due_today?(date)
    days.include?(date.strftime("%A").downcase)
  end

  def running_run
    runs.find_by(status: "running")
  end

  def streak(today)
    dates = runs.where(status: "finished").pluck(:finished_at).map { |t| t.in_time_zone.to_date }.uniq.sort.reverse
    return 0 if dates.empty? || (today - dates.first) > 1
    count = 0
    expected = dates.first
    dates.each do |date|
      break unless date == expected
      count += 1
      expected -= 1
    end
    count
  end

  # Starts a run. With a finish-by time the per-step predictions are scaled so
  # the required steps end on time; without one it starts now.
  def start!(finish_by: nil, now: Time.current)
    transaction do
      run = runs.create!(started_at: now, target_finish_at: finish_by, status: "running")
      budget = finish_by ? (finish_by - now).to_i : nil
      scale = budget && required_predicted_seconds.positive? ? (budget.to_f / required_predicted_seconds).clamp(0.25, 1.0) : 1.0
      steps.each_with_index do |step, index|
        run.step_runs.create!(routine_step: step, position: index, predicted_seconds: (step.predicted_seconds * scale).round)
      end
      run.step_runs.first&.update!(started_at: now)
      run
    end
  end

  private

  def days_are_weekdays
    errors.add(:days, "must be weekday names") unless (days - DAYS).empty?
  end
end
