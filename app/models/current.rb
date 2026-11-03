class Current < ActiveSupport::CurrentAttributes
  attribute :session, :identity, :user, :account, :membership
  attribute :user_agent, :ip_address

  delegate :admin?, :owner?, to: :membership, allow_nil: true, prefix: true

  def account=(account)
    super
    Time.zone = account&.timezone || "UTC"
  end

  resets { Time.zone = "UTC" }
end
