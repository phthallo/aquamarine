# One request a user made from the AI bar: the prompt, the context they had
# selected, the model's transcript in the provider's own message shape, its
# final reply, and the changes it proposed.
class AiRun < ApplicationRecord
  STATUSES = %w[running done failed].freeze

  belongs_to :user
  belongs_to :account
  belongs_to :ai_provider, optional: true
  has_many :ai_actions, -> { order(:created_at) }, dependent: :destroy

  validates :prompt, presence: true, length: { maximum: 8_000 }
  validates :status, inclusion: { in: STATUSES }

  # A run still "running" this long after it started lost its job (a worker
  # restart, say); it is failed so the client stops waiting on it.
  STALE_AFTER = 15.minutes

  def expire_if_stale!
    return self unless status == "running" && created_at < STALE_AFTER.ago
    update!(status: "failed", error: "The request took too long and was stopped.")
    self
  end

  def as_json(*)
    { id: id, prompt: prompt, reply: reply, status: status, error: error, actions: ai_actions.map(&:as_json), created_at: created_at }
  end
end
