class SessionCleanupJob < ApplicationJob
  def perform
    Session.where(kind: "browser").where("created_at < ?", Session::BROWSER_LIFETIME.ago).delete_all
    MagicLink.where("expires_at < ?", 1.day.ago).delete_all
    PendingSignIn.where("expires_at < ?", 1.day.ago).delete_all
    InboundEvent.where("created_at < ?", 30.days.ago).delete_all
    Change.where("created_at < ?", 90.days.ago).delete_all
  end
end
