# Appends a row to the account change log on every write so clients can pull
# "everything since cursor N"; webhooks go out from the same callback.
module Tracked
  extend ActiveSupport::Concern

  included do
    after_create_commit { record_change("created") }
    after_update_commit { record_change("updated") }
    after_destroy_commit { record_change("deleted") }
  end

  # Tells clients to fetch the record again when something they show about
  # it changed without the record itself being saved.
  def announce_change
    record_change("updated")
  end

  private

  def record_change(action)
    # Records removed by an account deletion have no log to append to.
    return if action == "deleted" && !Account.exists?(account_id)
    Change.create!(account_id: account_id, record_type: self.class.name, record_id: id, action: action)
    ChangeBroadcaster.broadcast(self, action)
  end
end
