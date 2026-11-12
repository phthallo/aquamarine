# A change the AI proposed during a run. Nothing is written until the user
# accepts it; an applied workspace change keeps what is needed to undo it.
# A change an MCP client made has no run: it is applied as it arrives and
# kept only so the user can undo it.
class AiAction < ApplicationRecord
  STATUSES = %w[proposed applied rejected undone failed].freeze

  belongs_to :ai_run, optional: true
  belongs_to :user
  belongs_to :account
  belongs_to :remote_mcp_server, optional: true
  belongs_to :session, optional: true

  validates :tool, presence: true
  validates :status, inclusion: { in: STATUSES }
  validates :ai_run, presence: true, unless: :client

  scope :from_mcp_clients, -> { where.not(client: nil).where(status: %w[applied undone]).order(created_at: :desc) }

  def remote?
    remote_mcp_server_id.present? || tool.include?("__")
  end

  def undoable?
    status == "applied" && undo.present?
  end

  # A decided events_create on an end-to-end encrypted calendar keeps no
  # event text, like an MCP client's encrypted write.
  def forget_sealed_text!
    update!(arguments: arguments.except(*CalendarEvent.sealed_fields), result: result&.slice("id"),
      summary: "Create event (end-to-end encrypted)")
  end

  def as_json(*)
    { id: id, tool: tool, summary: summary, arguments: arguments, status: status, error: error, result: result,
      remote: remote?, server: remote_mcp_server&.name, undoable: undoable?, applied_at: applied_at, client: client, created_at: created_at }
  end
end
