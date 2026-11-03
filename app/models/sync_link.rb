class SyncLink < ApplicationRecord
  include AccountScoped

  belongs_to :connection
  belongs_to :record, polymorphic: true

  validates :external_id, presence: true, uniqueness: { scope: :connection_id }

  private

  def set_account_from_current
    self.account ||= connection&.account || Current.account
  end
end
