# A page published as a read-only snapshot at /p/:slug. Edits to the page
# stay private until it is published again. Visitors never get the stored
# body: `view` rewrites every wikilink against the publications that are
# live at that moment, so a private page's title never leaves the server.
class Publication < ApplicationRecord
  include AccountScoped

  HOLD = 30.days
  MAX_BODY_BYTES = 1.megabyte
  DISPLAY = %w[author edited published outline counts badge properties].freeze
  DISPLAY_DEFAULTS = DISPLAY.index_with { |key| key != "properties" }.freeze
  LOOK_KEYS = %w[theme accent font density].freeze
  SLUG = /\A[a-z0-9]+(?:-[a-z0-9]+)*\z/
  # Paths the app answers itself, refused so `/p/` can be dropped later.
  RESERVED = %w[p docs api mcp session profile accounts integrations up client assets].freeze

  LINK = /(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/
  # A note's reference to an extension's record; visitors see its label.
  REFERENCE = /\[((?:[^\]\\\n]|\\.)+)\]\(aquamarine:[a-z0-9-]+\/[\w-]+\)/
  # Links and comments inside code are kept as typed, so anything matched as
  # code must also be code to the renderer, or private text is sent raw.
  # Only fences that open a block and close no later than CommonMark's are
  # matched; inline code is not, so comments in it are dropped too.
  FENCE = /(?:\A|(?<=\n\n))(?:(?<tick>`{3,})[^`\n]*\n.*?(?:^ {0,3}\k<tick>[^\n]*$|\z)|(?<tilde>~{3,})[^\n]*\n.*?(?:^ {0,3}\k<tilde>[^\n]*$|\z))/m
  # HTML blocks of these kinds run across blank lines and swallow fences.
  RAW_HTML_BLOCK = /^ {0,3}(?:<(?:pre|script|style|textarea)\b|<[?!])/i
  NO_CODE = /(?!)/
  # An unclosed comment runs to the end, as in Obsidian.
  COMMENT = /%%.*?(?:%%|\z)|<!--.*?(?:-->|\z)/m
  FILE = /\.(?!md\z)[a-z0-9]{1,5}\z/i

  # Raised by an action that would take live publications down before the
  # caller has confirmed it. The API answers 409 with `details`.
  class ConfirmationNeeded < StandardError
    attr_reader :details

    def initialize(publications, action: "takes")
      publications = Array(publications)
      @details = { publications: publications.map { { title: _1.title, path: _1.path, url: _1.url } },
                   linked_from: Publication.linking_to(publications).map { { title: _1.title, path: _1.path, url: _1.url } } }
      pages = publications.size == 1 ? "a published page" : "#{publications.size} published pages"
      super(action == "moves" ? "This moves #{pages} to the main address." : "This takes #{pages} offline.")
    end
  end

  # Publishing with links that will go grey, without `confirm`.
  class LinksNeedConfirming < StandardError
    attr_reader :items

    def initialize(items)
      @items = items
      super("Some links will not work for visitors.")
    end
  end

  # Raises ConfirmationNeeded unless `confirmed` or nothing in `publications`
  # is live.
  def self.guard!(publications, confirmed)
    live = Array(publications).compact.select(&:live?)
    raise ConfirmationNeeded, live if live.any? && !ActiveModel::Type::Boolean.new.cast(confirmed)
  end

  belongs_to :page, optional: true
  belongs_to :author_user, class_name: "User", optional: true
  belongs_to :domain, class_name: "PublishingDomain", optional: true, inverse_of: :publications
  has_many :published_slugs, dependent: :nullify

  has_secure_password validations: false

  validates :slug, presence: true, length: { in: 3..80 }, format: { with: SLUG }, exclusion: { in: RESERVED }
  validates :author_name, presence: true
  validates :password, length: { in: 4..72 }, allow_nil: true
  validate :body_fits
  validate :expiry_ahead, if: :expires_at_changed?
  # Changing or removing the password signs out everyone who entered it.
  before_save -> { self.password_version += 1 }, if: -> { password_digest_changed? && persisted? }

  scope :live, -> { where(taken_down_at: nil).where("expires_at IS NULL OR expires_at > ?", Time.current) }
  # Other live publications whose links lead to any of `publications`.
  scope :linking_to, ->(publications) {
    live.where("linked_page_ids && ARRAY[?]::uuid[]", publications.map(&:page_id).compact.presence || [ nil ])
      .where.not(id: publications.map(&:id))
  }

  # Runs before the slugs are unlinked, so a deleted workspace's URLs stay
  # held for the hold period.
  before_destroy :release_slugs, prepend: true
  after_commit :announce_page_change, on: %i[create update]

  # Publishes `page`, or republishes it with the slug, settings and author it
  # already has. Raises ActiveRecord::RecordInvalid when the page cannot be
  # published.
  def self.publish!(page, by:, display: nil, access: {})
    publication = page.publication || page.build_publication(account: page.account, author_user: by, author_name: by.name)
    publication.check_publishable(page)
    publication.take_snapshot(page)
    publication.display = DISPLAY_DEFAULTS.merge(publication.display.slice(*DISPLAY)).merge(clean_display(display))
    publication.assign_access(access)
    custom = publication.assign_slug(access) | publication.assign_domain(access)
    # A republish puts back a page that had expired.
    publication.expires_at = nil if publication.expires_at&.past? && !access.to_h.key?("expires_at")
    publication.taken_down_at = publication.takedown_reason = nil
    transaction do
      publication.claim_slug!(custom: custom)
      publication.save!
    end
    publication
  end

  # publish! for the API and MCP: links the check finds unreachable need
  # `confirm`, or LinksNeedConfirming is raised with the list.
  # A sealed page this request did not open publishes only with the body the
  # caller decrypted, so its public copy never goes blank.
  def self.publish_checked!(page, by:, confirm:, display: nil, access: {})
    raise ExtensionRecord::Locked, "this page is end-to-end encrypted" unless page.readable? || page.body_changed?
    items = check(page)
    raise LinksNeedConfirming, items if items.any? { _1[:blocking] } && !ActiveModel::Type::Boolean.new.cast(confirm)
    publish!(page, by: by, display: display, access: access)
  end

  def self.clean_display(raw)
    return {} unless raw.respond_to?(:to_h)
    raw.to_h.stringify_keys.slice(*DISPLAY).transform_values { ActiveModel::Type::Boolean.new.cast(_1) == true }
  end

  # Drops Obsidian and HTML comments outside code.
  def self.strip_comments(text)
    text.gsub(Regexp.union(code(text), COMMENT)) { |match| match.match?(/\A[`~]/) ? match : "" }
  end

  def self.code(text)
    text.match?(RAW_HTML_BLOCK) ? NO_CODE : FENCE
  end

  def self.default_slug(title)
    base = title.to_s.parameterize[0, 60].delete_suffix("-").presence || "untitled"
    "#{base}-#{SecureRandom.alphanumeric(6).downcase}"
  end

  # Applies `password` ("" removes it) and `expires_at` ("" clears it) when
  # the keys are present; absent keys leave the setting as it is.
  def assign_access(settings)
    settings = settings.to_h.stringify_keys
    if settings.key?("password")
      settings["password"].present? ? self.password = settings["password"] : self.password_digest = nil
    end
    self.expires_at = settings["expires_at"].presence if settings.key?("expires_at")
  end

  def protected?
    password_digest.present?
  end

  def live?
    taken_down_at.nil? && (expires_at.nil? || expires_at.future?)
  end

  # A sealed title and body the request cannot read are compared by when
  # they changed.
  def stale?
    return false if page.nil?
    return page.updated_at > edited_at unless page.readable?
    page.display_title != title || Publication.strip_comments(page.body) != body
  end

  # "" is the app's own host.
  def host
    domain&.host || ""
  end

  # The address on its own host.
  def path
    domain ? "/#{slug}" : "/p/#{slug}"
  end

  def url
    domain ? "https://#{domain.host}#{path}" : "#{Aquamarine.origin}#{path}"
  end

  # Takes `domain_id` from the settings when present ("" is the main
  # address). Returns whether it changed.
  def assign_domain(settings)
    settings = settings.to_h.stringify_keys
    return false unless settings.key?("domain_id")
    wanted = settings["domain_id"].presence && account.publishing_domains.verified.find(settings["domain_id"])
    return false if wanted == domain
    self.domain = wanted
    true
  end

  # Used when the domain is removed: the main address, keeping the slug
  # unless another page has it there.
  def move_to_main_host!
    self.domain = nil
    claim_slug!
    release_slugs unless live?
    save!
  end

  def takedown!(reason)
    transaction do
      update!(taken_down_at: Time.current, takedown_reason: reason)
      release_slugs
    end
  end

  # Takes the page down. Other live pages linking here need
  # `confirm_takedown`, or ConfirmationNeeded is raised.
  def unpublish!(confirm_takedown)
    return self if taken_down_at
    Publication.guard!(self, confirm_takedown) if Publication.linking_to([ self ]).exists?
    takedown!("unpublished")
    self
  end

  # Settings only; the snapshot stays as it is.
  def update_settings!(display: nil, access: {})
    self.display = self.display.merge(Publication.clean_display(display))
    assign_access(access)
    custom = assign_slug(access) | assign_domain(access)
    transaction do
      if custom
        claim_slug!(custom: true)
        # A page that is down holds its new slug for HOLD, like its old one.
        release_slugs unless live?
      end
      save!
    end
    self
  end

  # Takes `slug` from the settings when present. Returns whether it changed;
  # the old slug then answers with a redirect while this page is live.
  def assign_slug(settings)
    wanted = settings.to_h.stringify_keys["slug"].to_s.strip.downcase
    return false if wanted.empty? || wanted == slug
    self.slug = wanted
    validate!
    true
  end

  # Brings back a publication its page's archive took down, if no one has
  # claimed the slug since. Returns whether it is live again.
  def revive!
    return false unless takedown_reason == "archived"
    held = PublishedSlug.find_by(host: host, slug: slug)
    return false unless held&.publication_id == id
    transaction do
      update!(taken_down_at: nil, takedown_reason: nil)
      held.update!(released_at: nil)
    end
    true
  end

  def check_publishable(page)
    errors.add(:base, "Only pages can be published.") if page.container?
    errors.add(:base, "Restore the page from the trash before publishing it.") if page.archived?
    errors.add(:base, "A conflict copy cannot be published.") if page.title.end_with?("(conflict copy)")
    raise ActiveRecord::RecordInvalid, self if errors.any?
  end

  def take_snapshot(page)
    self.title = page.display_title
    self.body = Publication.strip_comments(page.body)
    self.link_targets = resolve_links(page)
    self.linked_page_ids = link_targets.values.compact.uniq
    self.look = theme_of(page.account)
    self.edited_at = page.updated_at
    self.published_at = Time.current
  end

  # A new publication gets a fresh slug; a taken-down one keeps its old slug
  # while it is still held, and gets a fresh one if someone else took it. A
  # `custom` slug someone else holds is refused instead.
  def claim_slug!(custom: false)
    self.slug = Publication.default_slug(title) if slug.blank?
    held = PublishedSlug.find_by(host: host, slug: slug)
    if held && held.publication_id != id && !held.claimable?
      slug_taken! if custom
      self.slug = Publication.default_slug(title)
      held = nil
    end
    held&.destroy! if held && held.publication_id != id
    save! if new_record?
    PublishedSlug.find_or_initialize_by(host: host, slug: slug).update!(publication: self, released_at: nil)
  rescue ActiveRecord::RecordNotUnique
    slug_taken!
  end

  # What the public page renders: the snapshot with links resolved now.
  def view
    # Links to pages on another host need the whole URL.
    hrefs = Publication.live.where(page_id: linked_page_ids).includes(:domain)
      .to_h { [ _1.page_id, _1.domain_id == domain_id ? _1.path : _1.url ] }
    source = body.sub(Page::FRONTMATTER, "")
    {
      title: title,
      body: view_body(source, hrefs),
      look: look,
      display: display,
      author: display["author"] ? author_name : nil,
      edited_at: display["edited"] ? edited_at : nil,
      published_at: display["published"] ? published_at : nil,
      properties: display["properties"] ? properties : nil,
      counts: display["counts"] ? counts(source) : nil
    }
  end

  # What publishing `page` as it is now would show greyed out or leave out,
  # for the author to confirm first. `blocking` items need confirming; the
  # others are for information.
  def self.check(page)
    draft = new(account: page.account, display: page.publication&.display.presence || DISPLAY_DEFAULTS, body: strip_comments(page.body))
    targets = draft.send(:resolve_links, page)
    pages = page.account.pages.where(id: targets.values.compact).index_by(&:id)
    publications = where(page_id: pages.keys).index_by(&:page_id)
    own_expiry = page.publication&.expires_at
    shown = draft.display["properties"] ? draft.body : draft.body.sub(Page::FRONTMATTER, "")
    items = shown.gsub(code(shown), "").scan(LINK).uniq.filter_map do |embed, title, _label|
      title = title.strip
      target = pages[targets[title.downcase]]
      kind = embed.present? ? "embed" : "link"
      reason = if target == page then nil
      elsif target.nil?
        title.match?(FILE) && embed.present? ? "file" : "missing"
      elsif target.archived? then "archived"
      elsif (published = publications[target.id]).nil? then "private"
      elsif published.taken_down_at then "taken_down"
      elsif !published.live? then "expired"
      elsif published.expires_at && (own_expiry.nil? || published.expires_at < own_expiry) then "expires_first"
      elsif published.password_digest.present? then "password"
      end
      { kind: kind, title: title, reason: reason, blocking: reason != "password" } if reason
    end
    if draft.display["properties"] && (keys = page.properties.keys).any?
      items << { kind: "properties", title: keys.join(", "), reason: "shown", blocking: false }
    end
    items
  end

  private

  # A sealed page's links come resolved from the device; only ids of the
  # account's notes are kept.
  def resolve_links(page)
    account = page.account
    keys = body.scan(LINK).map { |_embed, title, _label| title.strip.downcase }.uniq
    if (sent = page.device_link_targets)
      notes = account.pages.notes.where(id: sent.values_at(*keys).compact).pluck(:id).to_set
      return keys.to_h { [ _1, notes.include?(sent[_1]) ? sent[_1] : nil ] }
    end
    keys.to_h { [ _1, account.pages.notes.by_title_or_alias(_1).order(Arel.sql("archived_at IS NOT NULL")).pick(:id) ] }
  end

  def theme_of(account)
    { "look" => LOOK_KEYS.index_with { account.preference(_1) },
      "tokens" => account.preference(:theme_tokens), "css" => account.preference(:custom_css).to_s }
  end

  def view_body(source, hrefs)
    source.gsub(Regexp.union(Publication.code(source), REFERENCE, LINK)) do |match|
      next match if match.match?(/\A[`~]/)
      if (reference = match.match(/\A#{REFERENCE}\z/))
        next %(<span class="link-off">#{ERB::Util.html_escape(reference[1].gsub(/\\(.)/, '\1'))}</span>)
      end
      embed, target, label = match.match(LINK).captures
      target = target.strip
      text = label.to_s.strip.presence || target
      page_id = link_targets[target.downcase]
      if embed.present? && page_id.nil? && target.match?(FILE)
        %(<span class="embed-off">#{target.match?(/\.(png|jpe?g|gif|webp|svg|avif)\z/i) ? "Image" : "File"} not available</span>)
      elsif (href = hrefs[page_id])
        "[#{text.gsub(/[\[\]\\]/) { "\\#{_1}" }}](#{href})"
      elsif embed.present?
        %(<span class="embed-off">Embedded page not shared</span>)
      else
        %(<span class="link-off">#{ERB::Util.html_escape(text)}</span>)
      end
    end
  end

  def properties
    match = body.match(Page::FRONTMATTER) or return {}
    data = YAML.safe_load(match[1], permitted_classes: Page::PROPERTY_CLASSES)
    return {} unless data.is_a?(Hash)
    # Like a link in the body, an aliased link shows only its alias.
    text = ->(value) { value.to_s.gsub(LINK) { ($3.to_s.strip.presence || $2).strip } }
    data.transform_values { _1.is_a?(Array) ? _1.map(&text) : text.(_1) }
  rescue Psych::Exception
    {}
  end

  def counts(source)
    # Counted as visitors read it, so a hidden title's length stays hidden.
    source = source.gsub(LINK) { ($3.to_s.strip.presence || $2).strip }
    words = source.split(/\s+/).count(&:present?)
    backlinks = page_id ? Publication.live.where.not(id: id).where("? = ANY(linked_page_ids)", page_id).count : 0
    { words: words, characters: source.length, backlinks: backlinks }
  end

  def expiry_ahead
    errors.add(:expires_at, "must be in the future") if expires_at&.past?
  end

  def body_fits
    errors.add(:body, "is #{body.bytesize / 1024} KB; the limit is #{MAX_BODY_BYTES / 1024} KB") if body.bytesize > MAX_BODY_BYTES
  end

  def slug_taken!
    errors.add(:slug, "is already taken")
    raise ActiveRecord::RecordInvalid, self
  end

  def release_slugs
    published_slugs.where(released_at: nil).update_all(released_at: Time.current)
  end

  def announce_page_change
    page&.announce_change
  end
end
