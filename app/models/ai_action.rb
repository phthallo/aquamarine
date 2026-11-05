# A change the AI proposed during a run. Nothing is written until the user
# accepts it; an applied workspace change keeps what is needed to undo it.
class AiAction < ApplicationRecord
  STATUSES = %w[proposed applied rejected undone failed].freeze

  belongs_to :ai_run
  belongs_to :user
  belongs_to :account
  belongs_to :remote_mcp_server, optional: true

  validates :tool, presence: true
  validates :status, inclusion: { in: STATUSES }

  def remote?
    remote_mcp_server_id.present? || tool.include?("__")
  end

  def undoable?
    status == "applied" && undo.present?
  end

  def as_json(*)
    { id: id, tool: tool, summary: summary, arguments: arguments, status: status, error: error, result: result,
      remote: remote?, server: remote_mcp_server&.name, undoable: undoable?, applied_at: applied_at }
  end
end
