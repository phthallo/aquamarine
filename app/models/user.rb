class User < ApplicationRecord
  belongs_to :identity
  has_many :memberships, dependent: :destroy
  has_many :accounts, through: :memberships
  has_many :ai_providers, dependent: :destroy
  has_many :remote_mcp_servers, dependent: :destroy
  has_one :web_search_provider, dependent: :destroy
  has_many :ai_runs, dependent: :destroy
  has_many :ai_actions, dependent: :delete_all

  def ai_provider
    ai_providers.find_by(selected: true) || ai_providers.ordered.first
  end

  def ai_ready?
    ai_enabled && ai_provider.present?
  end

  validates :name, presence: true, length: { maximum: 80 }
  validates :timezone, inclusion: { in: ActiveSupport::TimeZone.all.map(&:name) + ActiveSupport::TimeZone::MAPPING.values }

  delegate :email_address, to: :identity

  # First sign-in: the user, their personal workspace, and any invitations
  # waiting for the email address. A timezone the server does not know
  # (native clients send an abbreviation) falls back to UTC.
  def self.set_up!(identity, name:, timezone:)
    timezone = "UTC" unless ActiveSupport::TimeZone[timezone.to_s]
    user = new(identity: identity, name: name, timezone: timezone)
    account = Account.new(name: "#{name}'s workspace", timezone: timezone)
    transaction do
      user.save!
      account.save!
      account.add_member(user, role: :owner)
      Invitation.pending.where(email_address: identity.email_address).find_each { _1.accept!(user) }
    end
    user
  end

  def member_of?(account)
    accounts.exists?(account.id)
  end

  def membership_in(account)
    memberships.find_by(account: account)
  end
end
