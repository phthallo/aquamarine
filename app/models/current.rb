class Current < ActiveSupport::CurrentAttributes
  attribute :session, :identity, :user, :account, :membership
  attribute :user_agent, :ip_address
  # The collection keys the request's token carries; see KeyRing.
  attribute :key_ring

  delegate :admin?, :owner?, to: :membership, allow_nil: true, prefix: true

  def account=(account)
    super
    Time.zone = account&.timezone || "UTC"
  end

  resets { Time.zone = "UTC" }
end
