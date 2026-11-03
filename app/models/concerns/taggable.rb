module Taggable
  extend ActiveSupport::Concern

  included do
    has_many :taggings, as: :taggable, dependent: :destroy
    has_many :tags, through: :taggings
    before_validation :apply_pending_tag_names
  end

  def tag_names
    return @pending_tag_names.join(", ") if @pending_tag_names
    tags.map(&:name).join(", ")
  end

  # Accepts "work, home" and replaces the tag set. Unknown tags are created.
  # Applied at validation time because the account may be assigned after the
  # tags when attributes arrive as a hash.
  def tag_names=(value)
    @pending_tag_names = value.to_s.split(",").map { _1.strip.delete_prefix("#") }.reject(&:blank?).uniq
    apply_pending_tag_names if account
  end

  private

  def apply_pending_tag_names
    return unless @pending_tag_names
    owner = account || Current.account or return
    self.tags = @pending_tag_names.map { |name| owner.tags.find_or_create_by!(name: name) }
    @pending_tag_names = nil
  end
end
