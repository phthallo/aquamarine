class PageLink < ApplicationRecord
  include AccountScoped

  belongs_to :source_page, class_name: "Page"
  belongs_to :target_page, class_name: "Page"

  validates :target_page_id, uniqueness: { scope: :source_page_id }
end
