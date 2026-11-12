class Account < ApplicationRecord
  include Account::Preferences

  has_many :memberships, dependent: :destroy
  has_many :users, through: :memberships
  has_many :invitations, dependent: :destroy

  has_many :pages, dependent: :destroy
  has_many :page_links, dependent: :destroy
  has_many :tags, dependent: :destroy
  has_many :taggings, dependent: :destroy
  has_many :projects, dependent: :destroy
  has_many :tasks, dependent: :destroy
  has_many :calendar_events, dependent: :destroy
  has_many :focus_sessions, dependent: :destroy
  has_many :captures, dependent: :destroy
  has_many :routines, dependent: :destroy
  has_many :routine_steps, dependent: :destroy
  has_many :routine_runs, dependent: :destroy
  has_many :routine_step_runs, dependent: :destroy
  has_many :connections, dependent: :destroy
  has_many :sync_links, dependent: :destroy
  has_many :webhooks, dependent: :destroy
  has_many :change_entries, class_name: "Change", dependent: :delete_all
  has_many :notifications, dependent: :destroy
  has_many :publications, dependent: :destroy
  # After publications, so their slugs are released before the domain goes.
  has_many :publishing_domains, dependent: :destroy
  has_many :extension_installs, dependent: :destroy
  has_many :extension_records, dependent: :delete_all
  has_many :extension_files, dependent: :delete_all
  has_many :ai_runs, dependent: :destroy
  has_many :ai_actions, dependent: :delete_all

  ONBOARDING_STEPS = %w[workday look first].freeze

  validates :name, presence: true, length: { maximum: 100 }
  # The onboarding step last reached, so another device resumes there.
  validates :onboarding_step, inclusion: { in: ONBOARDING_STEPS }, allow_nil: true

  # Clients refetch /me when they see this in the change log, so a theme or
  # onboarding change made on one device reaches the others.
  after_update_commit -> { change_entries.create!(record_type: "Account", record_id: id, action: "updated") },
    if: -> { saved_change_to_name? || saved_change_to_preferences? || saved_change_to_onboarded_at? }

  def member?(user)
    users.exists?(user.id)
  end

  # Locked so no member joins between a re-key's check of who must get the
  # new key and its commit.
  def add_member(user, role: :member)
    with_lock { memberships.find_or_create_by!(user: user) { |m| m.role = role } }
  end

  def owner
    memberships.owner.first&.user
  end

  def onboarded?
    onboarded_at.present?
  end

  # The built-in install whose `encrypted_collections` say whether pages and
  # calendar events are end-to-end encrypted. Absent until a device turns
  # encryption on.
  def core_install
    extension_installs.find_by(extension_id: Sealed::CORE)
  end

  def connection_for(provider)
    connections.find_by(provider: provider.to_s)
  end
end
