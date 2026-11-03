class Tagging < ApplicationRecord
  include AccountScoped

  belongs_to :tag
  belongs_to :taggable, polymorphic: true

  validates :tag_id, uniqueness: { scope: [ :taggable_type, :taggable_id ] }

  private

  def set_account_from_current
    self.account ||= tag&.account || Current.account
  end
end
