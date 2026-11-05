# One request a user made from the AI bar: the prompt, the context they had
# selected, the model's transcript in the provider's own message shape, its
# final reply, and the changes it proposed. Runs that reply to one another
# share a conversation_id, the id of the conversation's first run.
# `question` holds a question the model asked with ask_user, which the next
# run in the conversation answers.
class AiRun < ApplicationRecord
  STATUSES = %w[running done failed].freeze
  MAX_PER_CONVERSATION = 30

  belongs_to :user
  belongs_to :account
  belongs_to :ai_provider, optional: true
  has_many :ai_actions, -> { order(:created_at) }, dependent: :destroy

  validates :prompt, presence: true, length: { maximum: 8_000 }
  validates :status, inclusion: { in: STATUSES }

  before_validation { self.conversation_id ||= (self.id ||= SecureRandom.uuid) }

  scope :conversations, -> { where("ai_runs.id = ai_runs.conversation_id") }

  # A run still "running" this long after it started lost its job (a worker
  # restart, say); it is failed so the client stops waiting on it.
  STALE_AFTER = 15.minutes

  def expire_if_stale!
    return self unless status == "running" && created_at < STALE_AFTER.ago
    update!(status: "failed", error: "The request took too long and was stopped.")
    self
  end

  def conversation
    AiRun.where(conversation_id: conversation_id, user_id: user_id).order(:created_at, :id)
  end

  # The run this one replies to: the last finished run before it.
  def previous
    conversation.where(status: "done").where("created_at < ?", created_at).last
  end

  def as_json(*)
    { id: id, conversation_id: conversation_id, prompt: prompt, reply: reply, status: status, error: error,
      question: question&.slice("text", "options"), actions: ai_actions.map(&:as_json), created_at: created_at }
  end
end
