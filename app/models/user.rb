class User < ApplicationRecord
  belongs_to :identity
  has_many :memberships, dependent: :destroy
  has_many :accounts, through: :memberships

  validates :name, presence: true, length: { maximum: 80 }
  validates :timezone, inclusion: { in: ActiveSupport::TimeZone.all.map(&:name) + ActiveSupport::TimeZone::MAPPING.values }

  delegate :email_address, to: :identity

  def member_of?(account)
    accounts.exists?(account.id)
  end

  def membership_in(account)
    memberships.find_by(account: account)
  end
end
