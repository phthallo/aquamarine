class Connection < ApplicationRecord
  include AccountScoped

  PROVIDERS = %w[slack google_calendar todoist].freeze
  STATUSES = %w[connected expired error disconnected].freeze

  encrypts :access_token, :refresh_token, :secondary_token

  has_many :sync_links, dependent: :destroy

  validates :provider, inclusion: { in: PROVIDERS }, uniqueness: { scope: :account_id }
  validates :status, inclusion: { in: STATUSES }

  scope :connected, -> { where(status: "connected") }

  def connected?
    status == "connected"
  end

  def expired?
    expires_at.present? && expires_at < 1.minute.from_now
  end

  def client
    Integrations.client_for(self)
  end

  def setting(key)
    settings[key.to_s]
  end

  def update_setting!(key, value)
    update!(settings: settings.merge(key.to_s => value))
  end

  def mark_error!(message)
    update!(status: "error", last_error: message.to_s.truncate(500))
  end

  def mark_synced!(cursor: sync_cursor)
    update!(status: "connected", last_error: nil, last_synced_at: Time.current, sync_cursor: cursor)
  end

  def link_for(record)
    sync_links.find_by(record: record)
  end

  def record_for(external_id)
    sync_links.find_by(external_id: external_id)&.record
  end
end
