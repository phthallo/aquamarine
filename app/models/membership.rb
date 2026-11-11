class Membership < ApplicationRecord
  belongs_to :user
  belongs_to :account

  enum :role, { member: 0, admin: 1, owner: 2 }

  validates :user_id, uniqueness: { scope: :account_id }

  # A member who leaves keeps any key they already opened; only a re-key
  # of the collection shuts them out of new records. Runs under the
  # account lock a re-key takes, so it cannot interleave with one.
  before_destroy { account.lock! }
  after_destroy do
    held = CollectionKey.where(account_id: account_id)
    held.where(identity_key_id: IdentityKey.where(identity_id: user.identity_id).select(:id))
      .or(held.where(session_id: Session.where(identity_id: user.identity_id).select(:id))).delete_all
  end

  def manager?
    admin? || owner?
  end
end
