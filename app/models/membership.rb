class Membership < ApplicationRecord
  belongs_to :user
  belongs_to :account

  enum :role, { member: 0, admin: 1, owner: 2 }

  validates :user_id, uniqueness: { scope: :account_id }

  # A member who leaves keeps any key they already opened; only a re-key
  # of the collection shuts them out of new records, so each collection they
  # held a key for is listed for the next desktop that holds the whole
  # account key to re-key. Runs under the account lock a re-key takes, so it
  # cannot interleave with one.
  before_destroy { account.lock! }
  after_destroy do
    keys = CollectionKey.where(account_id: account_id)
    theirs = keys.where(identity_key_id: IdentityKey.where(identity_id: user.identity_id).select(:id))
      .or(keys.where(session_id: Session.where(identity_id: user.identity_id).select(:id)))
    held = theirs.distinct.pluck(:extension_id, :collection).map { |e, c| { "extension_id" => e, "collection" => c } }
    theirs.delete_all
    account.update_columns(collections_to_rekey: account.collections_to_rekey | held)
  end

  def manager?
    admin? || owner?
  end
end
