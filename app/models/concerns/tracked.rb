# Appends a row to the account change log on every write so API clients can
# pull "everything since cursor N". The web client gets the same changes over
# Turbo Streams, from the same callback.
module Tracked
  extend ActiveSupport::Concern

  included do
    after_create_commit { record_change("created") }
    after_update_commit { record_change("updated") }
    after_destroy_commit { record_change("deleted") }
  end

  private

  def record_change(action)
    # Records removed by an account deletion have no log to append to.
    return if action == "deleted" && !Account.exists?(account_id)
    Change.create!(account_id: account_id, record_type: self.class.name, record_id: id, action: action)
    ChangeBroadcaster.broadcast(self, action)
  end
end
