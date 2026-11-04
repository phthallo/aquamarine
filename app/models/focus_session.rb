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
end
