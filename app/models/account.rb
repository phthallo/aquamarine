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

  validates :name, presence: true, length: { maximum: 100 }

  def member?(user)
    users.exists?(user.id)
  end

  def add_member(user, role: :member)
    memberships.find_or_create_by!(user: user) { |m| m.role = role }
  end

  def owner
    memberships.owner.first&.user
  end

  def onboarded?
    onboarded_at.present?
  end

  def connection_for(provider)
    connections.find_by(provider: provider.to_s)
  end
end
