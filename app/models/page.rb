class Page < ApplicationRecord
  include AccountScoped
  include Tracked
  include Taggable
  include Sealed

  seals :pages, :title, :body

  WIKILINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/
  # A reference to an extension's record, kept as "<extension>/<record id>".
  RECORD_REF = /\]\(aquamarine:([a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64})\)/
  RECORD_REFS_LIMIT = 500
  # Obsidian tags: letters, digits, _, - and / with at least one non-digit.
  TAG = %r{(?<![\w/&#])#(?=[\w/-]*[^\d\W])([\p{L}\p{N}_][\p{L}\p{N}_/-]*)}
  FRONTMATTER = /\A---[ \t]*\n(.*?)\n---[ \t]*(?:\n|\z)/m
  PROPERTY_CLASSES = [ Date, Time ].freeze
  # A folder holds pages and folders; a section groups them at the top level
  # and is never inside anything.
  KINDS = %w[page folder section].freeze

  belongs_to :parent, class_name: "Page", optional: true
  has_many :children, -> { active.order(:position, :created_at) }, class_name: "Page", foreign_key: :parent_id, dependent: :nullify
  has_many :outgoing_links, class_name: "PageLink", foreign_key: :source_page_id, dependent: :destroy
  has_many :incoming_links, class_name: "PageLink", foreign_key: :target_page_id, dependent: :destroy
  has_many :linked_pages, through: :outgoing_links, source: :target_page
  has_many :backlinks, through: :incoming_links, source: :source_page
  has_many :tasks, dependent: :nullify
  has_many :projects, dependent: :nullify
  has_many :routine_steps, dependent: :nullify
  has_one :publication

  # Where a sealed page's [[links]] go, as the device that decrypted it
  # resolved them for publishing: lowercased link text => page id. Not saved.
  attr_accessor :device_link_targets

  validates :title, length: { maximum: 200 }
  validates :icon, length: { maximum: 8 }
  validates :kind, inclusion: { in: KINDS }
  validate :parent_is_not_self_or_descendant
  validate :parent_fits_kind

  scope :active, -> { where(archived_at: nil) }
  scope :notes, -> { where(kind: "page") }
  scope :archived, -> { where.not(archived_at: nil) }
  scope :roots, -> { where(parent_id: nil) }
  scope :templates, -> { where(template: true) }
  scope :favorites, -> { where(favorite: true) }
  scope :recent, -> { order(updated_at: :desc) }
  scope :search, ->(query) {
    q = "%#{sanitize_sql_like(query.to_s.strip)}%"
    where("title ILIKE :q OR body ILIKE :q", q: q)
  }
  scope :tagged, ->(name) { joins(:tags).where(tags: { name: name }).distinct }
  scope :by_title_or_alias, ->(name) {
    where("LOWER(title) = :n OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE LOWER(a) = :n)", n: name.to_s.downcase)
  }
  # Ranks pages by how well the whole text matches a question.
  scope :relevant_to, ->(question) {
    vector = "to_tsvector('english', title || ' ' || body)"
    where("#{vector} @@ plainto_tsquery('english', :q)", q: question)
      .order(Arel.sql(sanitize_sql_array([ "ts_rank(#{vector}, plainto_tsquery('english', ?)) DESC", question ])))
  }

  # A device that seals the body parses it itself and sends what these
  # columns hold.
  before_validation :apply_frontmatter, if: -> { body_changed? && !client_sealed? }
  # A sealed body keeps none, so the server never learns which notes share
  # a reference; devices find them in the bodies they decrypt.
  before_validation -> { self.record_refs = sealed? || sealing? ? [] : Page.record_refs_in(body) }, if: -> { body_changed? || ciphertext_changed? }

  # Containment, so the GIN index on record_refs is used.
  scope :referring_to, ->(ref) { where("record_refs @> ARRAY[?]::varchar[]", ref) }

  def self.record_refs_in(text)
    text.to_s.scan(RECORD_REF).flatten.uniq.first(RECORD_REFS_LIMIT)
  end
  after_save :refresh_links, if: -> { saved_change_to_body? || saved_change_to_link_titles? }

  DAILY_FOLDER = "Daily notes"
  DAILY_TEMPLATE = "Daily note"

  # The note for a day, titled like Obsidian's default (2026-11-03), kept
  # under a "Daily notes" page and started from a "Daily note" template if
  # the workspace has one. Returns [page, created].
  def self.daily_note(account, date)
    title = date.iso8601
    existing = titled(account.pages.active.notes.where(template: false), title)
    return [ existing, false ] if existing
    folder = titled(account.pages.active.roots.where(template: false, kind: %w[page folder]), DAILY_FOLDER) ||
      account.pages.create!(title: DAILY_FOLDER, kind: "folder")
    template = titled(account.pages.active.templates, DAILY_TEMPLATE)
    page = account.pages.create!(title: title, parent: folder, body: template ? template.rendered_body(title) : "")
    [ page, true ]
  end

  # The first page of `scope` titled `title`. Sealed titles are compared
  # after they are decrypted, which needs the request's key ring.
  def self.titled(scope, title)
    scope.find_by(title: title) ||
      (Current.key_ring && scope.where.not(ciphertext: [ nil, "" ]).order(:created_at).find { _1.title == title })
  end

  # The newest `limit` pages of `scope` whose title or body holds `query`.
  # Sealed pages are searched after they are decrypted, which needs the
  # request's key ring.
  def self.matching(scope, query, limit)
    found = scope.search(query).recent.limit(limit).to_a
    return found unless Current.key_ring
    needle = query.to_s.strip.downcase
    sealed = scope.where.not(ciphertext: [ nil, "" ]).recent.select { _1.readable? && "#{_1.title}\n#{_1.body}".downcase.include?(needle) }
    (found + sealed).uniq.sort_by(&:updated_at).reverse.first(limit)
  end

  def display_title
    title.presence || "Untitled"
  end

  def archived?
    archived_at.present?
  end

  def container?
    kind != "page"
  end

  # What a folder or section held moves up to where it was, so archiving it
  # never hides a page.
  # A published page goes offline with it, which needs `confirm_takedown`.
  def archive!(confirm_takedown: false)
    Publication.guard!(publication, confirm_takedown)
    transaction do
      children.each { |child| child.update!(parent_id: parent_id) } if container?
      update!(archived_at: Time.current)
      publication.takedown!("archived") if publication && publication.taken_down_at.nil?
    end
  end

  def section?
    kind == "section"
  end

  def restore!
    transaction do
      update!(archived_at: nil)
      publication&.revive!
    end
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
    return link_titles unless readable?
    body.scan(WIKILINK).flatten.map(&:strip).uniq
  end

  # Links and aliases name other notes, so a sealed page keeps none;
  # devices resolve them from the titles they decrypt.
  def assign_ciphertext(value, version)
    super
    self.link_titles = []
    self.aliases = []
  end

  # Keeps the derived columns of a body a device sealed: the device parsed
  # the frontmatter and inline tags before encrypting it.
  def assign_sealed_body(ciphertext, version, category: nil, date: nil, tag_names: nil)
    assign_ciphertext(ciphertext, version)
    self.category = category.to_s.presence
    self.note_date = date.to_s.presence
    self.tag_names = tag_names unless tag_names.nil?
  end

  # The YAML block Obsidian keeps at the top of a note, as a hash.
  def properties
    match = body.match(FRONTMATTER) or return {}
    data = YAML.safe_load(match[1], permitted_classes: PROPERTY_CLASSES)
    data.is_a?(Hash) ? data : {}
  rescue Psych::Exception
    {}
  end

  def body_without_frontmatter
    body.sub(FRONTMATTER, "")
  end

  def inline_tag_names
    body_without_frontmatter.gsub(/```.*?```|`[^`]*`/m, "").scan(TAG).flatten.uniq
  end

  def duplicate_from_template
    account.pages.create!(title: title, body: body, icon: icon, template: false, tag_names: tag_names)
  end

  # Rebuilds the link rows for this page; imports call it once every note exists.
  # A sealed page links nothing on the server, which cannot read titles.
  def refresh_links
    titles = sealed? ? [] : wikilink_titles
    targets = titles.filter_map { |t| account.pages.active.notes.by_title_or_alias(t).first }
    outgoing_links.where.not(target_page_id: targets.map(&:id)).destroy_all
    targets.each { |target| outgoing_links.find_or_create_by!(target_page: target, account: account) }
  end

  # Expands the local date placeholders a template uses.
  def rendered_body(title = display_title)
    body.gsub("{{date}}", Time.zone.today.to_s).gsub("{{title}}", title)
  end

  private

  # Tags and aliases named in the frontmatter or inline join the page's own.
  # Links, category and date are kept in columns so listing pages parses no bodies.
  def apply_frontmatter
    props = properties
    named = !sealing?
    self.link_titles = named ? wikilink_titles : []
    self.category = props["category"].to_s.presence
    self.note_date = props["date"].to_s.presence
    self.aliases = named ? Array(props["aliases"] || props["alias"]).map(&:to_s).map(&:strip).reject(&:blank?).uniq : []
    listed = props["tags"] || props["tag"]
    listed = listed.to_s.split(",") unless listed.is_a?(Array)
    names = (listed.map { _1.to_s.strip.delete_prefix("#") } + inline_tag_names).reject(&:blank?).uniq
    return if names.empty?
    owner = account || Current.account or return
    self.tags = (tags.to_a + names.map { |name| owner.tags.find_or_create_by!(name: name) }).uniq
  end

  def parent_is_not_self_or_descendant
    return if parent.nil?
    errors.add(:parent, "cannot be the page itself") if parent_id == id
    errors.add(:parent, "cannot be one of its own subpages") if parent.ancestors.map(&:id).include?(id)
  end

  def parent_fits_kind
    return if parent.nil?
    if section?
      errors.add(:parent, "must be empty for a section")
    elsif kind == "folder" && parent.kind == "page"
      errors.add(:parent, "of a folder must be a folder or section")
    end
  end
end
