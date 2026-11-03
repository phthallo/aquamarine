class Page < ApplicationRecord
  include AccountScoped
  include Tracked
  include Taggable

  WIKILINK = /\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/

  belongs_to :parent, class_name: "Page", optional: true
  has_many :children, -> { active.order(:position, :created_at) }, class_name: "Page", foreign_key: :parent_id, dependent: :nullify
  has_many :outgoing_links, class_name: "PageLink", foreign_key: :source_page_id, dependent: :destroy
  has_many :incoming_links, class_name: "PageLink", foreign_key: :target_page_id, dependent: :destroy
  has_many :linked_pages, through: :outgoing_links, source: :target_page
  has_many :backlinks, through: :incoming_links, source: :source_page
  has_many :tasks, dependent: :nullify

  validates :title, length: { maximum: 200 }
  validates :icon, length: { maximum: 8 }
  validate :parent_is_not_self_or_descendant

  scope :active, -> { where(archived_at: nil) }
  scope :archived, -> { where.not(archived_at: nil) }
  scope :roots, -> { where(parent_id: nil) }
  scope :templates, -> { where(template: true) }
  scope :favorites, -> { where(favorite: true) }
  scope :recent, -> { order(updated_at: :desc) }
  scope :search, ->(query) {
    q = "%#{sanitize_sql_like(query.to_s.strip)}%"
    where("title ILIKE :q OR body ILIKE :q", q: q)
  }

  after_save :refresh_links, if: :saved_change_to_body?

  def display_title
    title.presence || "Untitled"
  end

  def archived?
    archived_at.present?
  end

  def archive!
    update!(archived_at: Time.current)
  end

  def restore!
    update!(archived_at: nil)
  end

  def ancestors
    chain = []
    node = parent
    while node && chain.size < 50
      chain.unshift(node)
      node = node.parent
    end
    chain
  end

  def wikilink_titles
    body.scan(WIKILINK).flatten.map(&:strip).uniq
  end

  def duplicate_from_template
    account.pages.create!(title: title, body: body, icon: icon, template: false, tag_names: tag_names)
  end

  # Expands the local date placeholders a template uses.
  def rendered_body
    body.gsub("{{date}}", Time.zone.today.to_s).gsub("{{title}}", display_title)
  end

  private

  def refresh_links
    targets = wikilink_titles.filter_map { |t| account.pages.active.find_by("LOWER(title) = ?", t.downcase) }
    outgoing_links.where.not(target_page_id: targets.map(&:id)).destroy_all
    targets.each { |target| outgoing_links.find_or_create_by!(target_page: target, account: account) }
  end

  def parent_is_not_self_or_descendant
    return if parent.nil?
    errors.add(:parent, "cannot be the page itself") if parent_id == id
    errors.add(:parent, "cannot be one of its own subpages") if parent.ancestors.map(&:id).include?(id)
  end
end
