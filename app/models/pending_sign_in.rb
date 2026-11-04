# A sign-in a native client started in the system browser. The client keeps
# the code and polls; the GitHub callback leaves the device session (or what
# went wrong) here until the client collects it.
class PendingSignIn < ApplicationRecord
  LIFETIME = 10.minutes

  belongs_to :session, optional: true

  before_create { self.code = SecureRandom.urlsafe_base64(32) }
  before_create { self.expires_at = LIFETIME.from_now }

  scope :active, -> { where("expires_at > ?", Time.current) }

  def self.find_active(code)
    return if code.blank?
    active.find_by(code: code.to_s)
  end

  def complete!(identity)
    update!(session: identity.sessions.create!(kind: "device", name: device_name.presence || "Device"))
  end

  def fail!(message)
    update!(error: message)
  end
end
