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

  def as_json(*)
    { id: id, prompt: prompt, reply: reply, status: status, error: error, actions: ai_actions.map(&:as_json), created_at: created_at }
  end
end
