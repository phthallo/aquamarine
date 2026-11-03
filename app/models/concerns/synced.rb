# Pushes local changes to every connected provider that cares about this
# record type. Changes that arrived from a provider set skip_sync so they are
# not sent straight back.
module Synced
  extend ActiveSupport::Concern

  included do
    attr_accessor :skip_sync
    after_create_commit { enqueue_push("created") }
    after_update_commit { enqueue_push("updated") }
    after_destroy_commit { enqueue_push("deleted") }
  end

  private

  def enqueue_push(action)
    return if skip_sync
    return unless account.connections.connected.exists?
    Integrations::PushJob.perform_later(account_id, self.class.name, id, action, saved_changes.keys)
  end
end
