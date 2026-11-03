class Tag < ApplicationRecord
  include AccountScoped
  include Tracked

  COLORS = %w[gray blue teal green amber rose violet].freeze

  has_many :taggings, dependent: :destroy

  validates :name, presence: true, length: { maximum: 40 }, uniqueness: { scope: :account_id, case_sensitive: false }
  validates :color, inclusion: { in: COLORS }

  normalizes :name, with: -> { _1.strip.downcase.tr(" ", "-") }
end
