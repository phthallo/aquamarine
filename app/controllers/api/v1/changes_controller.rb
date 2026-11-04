# Pull everything that changed since a cursor. Deleted records come back with
# `record: null`; the client removes them by type and id. A scoped token
# gets the changes of the families it can read; the cursor still advances
# over the rest.
class Api::V1::ChangesController < Api::V1::BaseController
  LIMIT = 500

  def index
    changes = account.change_entries.since(params[:since]).limit(LIMIT).to_a
    visible = changes.select { can_read?(ApiScope.family_for(_1.record_type)) }
    render json: {
      cursor: changes.last&.id || params[:since].to_i,
      more: changes.size == LIMIT,
      changes: visible.map { |c| { id: c.id, type: c.record_type, record_id: c.record_id, action: c.action, at: c.created_at, record: c.record&.then { serialize(_1) } } }
    }
  end
end
