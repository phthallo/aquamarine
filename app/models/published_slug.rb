class PublishedSlug < ApplicationRecord
  belongs_to :publication, optional: true

  # A slug can go to someone else once its publication has been gone for the
  # hold period.
  def claimable?
    released_at.present? && released_at <= Publication::HOLD.ago
  end
end
