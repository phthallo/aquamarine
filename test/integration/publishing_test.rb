require "test_helper"

class PublishingTest < ActionDispatch::IntegrationTest
  setup do
    @identity, @user, @account = create_workspace("pub@aquamarine.test", name: "Robin")
    @headers = device_headers(@identity, @account)
    @shell = Tempfile.new([ "published", ".html" ])
    @shell.write(%(<!doctype html><html><head><script type="module" src="./assets/published.js"></script></head><body><div id="published"></div></body></html>))
    @shell.flush
    @saved_shell = PublishedPagesController::SHELL
    PublishedPagesController.send(:remove_const, :SHELL)
    PublishedPagesController.const_set(:SHELL, Pathname.new(@shell.path))
  end

  teardown do
    PublishedPagesController.send(:remove_const, :SHELL)
    PublishedPagesController.const_set(:SHELL, @saved_shell)
    @shell.close!
  end

  test "a published page is a snapshot until it is published again" do
    page = @account.pages.create!(title: "Start here", body: "First version")
    publish(page)
    path = json["path"]

    put api_v1_page_path(page), headers: @headers, params: { body: "Second version" }
    get path
    assert_includes view["body"], "First version"
    get api_v1_page_path(page), headers: @headers
    assert json.dig("publication", "stale")

    publish(page)
    assert_equal path, json["path"], "republishing keeps the address"
    get path
    assert_includes view["body"], "Second version"
    assert_includes response.body, %(src="/client/assets/published.js")
  end

  test "private page titles never reach the visitor and links follow what is live now" do
    secret = @account.pages.create!(title: "Secret plan", body: "private")
    open = @account.pages.create!(title: "Open notes", body: "public")
    page = @account.pages.create!(title: "Index", body: <<~MD)
      See [[Secret plan|the plan]] and [[Open notes]] with [@Anna \\[A\\]](aquamarine:people/rec-42).

      ![[Secret plan]]

      ![[photo.png]]
    MD
    publish(open)
    open_path = json["path"]
    publish(page, confirm: true)
    get json["path"]

    assert_includes view["body"], "[Open notes](#{open_path})"
    assert_includes view["body"], %(<span class="link-off">the plan</span>)
    assert_includes view["body"], %(<span class="link-off">@Anna [A]</span>)
    assert_not_includes response.body, "rec-42"
    assert_includes view["body"], "Embedded page not shared"
    assert_includes view["body"], "Image not available"
    assert_not_includes response.body, "Secret plan"
    assert_not_includes response.body, secret.id

    delete api_v1_page_publication_path(open), headers: @headers, params: { confirm_takedown: true }, as: :json
    get published_page_path(slug(page))
    assert_includes view["body"], %(<span class="link-off">Open notes</span>), "an unpublished target goes grey without a republish"
  end

  test "publishing with links that will not work needs confirming" do
    @account.pages.create!(title: "Hiring", body: "private")
    @account.pages.create!(title: "Old", body: "x").archive!
    locked = @account.pages.create!(title: "Locked", body: "x")
    publish(locked)
    locked.publication.update_column(:password_digest, "digest")
    brief = @account.pages.create!(title: "Brief", body: "x")
    publish(brief)
    brief.publication.update_column(:expires_at, 1.day.from_now)
    page = @account.pages.create!(title: "Index", body: <<~MD)
      [[Hiring]] [[Old]] [[Nowhere]] [[Locked]] [[Brief]] [[Index]]
      ![[chart.png]]

      ```
      [[In code]]
      ```
    MD

    put api_v1_page_publication_path(page), headers: @headers, as: :json
    assert_response :conflict
    reasons = json["items"].to_h { [ _1["title"], [ _1["reason"], _1["blocking"] ] ] }
    assert_equal({ "Hiring" => [ "private", true ], "Old" => [ "archived", true ], "Nowhere" => [ "missing", true ],
                   "Locked" => [ "password", false ], "Brief" => [ "expires_first", true ], "chart.png" => [ "file", true ] }, reasons)
    assert_nil page.reload.publication

    get check_api_v1_page_publication_path(page), headers: @headers
    assert_equal 6, json["items"].size
    publish(page, confirm: true)
  end

  test "trashing a published page needs confirming and restoring it brings it back" do
    page = @account.pages.create!(title: "Roadmap", body: "x")
    publish(page)
    path = json["path"]
    linker = @account.pages.create!(title: "Home", body: "[[Roadmap]]")
    publish(linker)

    post archive_api_v1_page_path(page), headers: @headers, as: :json
    assert_response :conflict
    assert_equal [ path ], json["publications"].pluck("path")
    assert_equal [ "Home" ], json["linked_from"].pluck("title")
    assert_not page.reload.archived?

    post archive_api_v1_page_path(page), headers: @headers, params: { confirm_takedown: true }, as: :json
    assert_response :success
    get path
    assert_response :gone
    assert_includes response.body, "This page was removed."
    get published_page_path(slug(linker))
    assert_includes view["body"], %(<span class="link-off">Roadmap</span>)

    post restore_api_v1_page_path(page), headers: @headers, as: :json
    get path
    assert_response :success
  end

  test "restoring after the slug went to another page leaves it offline" do
    page = @account.pages.create!(title: "Roadmap", body: "x")
    publish(page)
    address = slug(page)
    post archive_api_v1_page_path(page), headers: @headers, params: { confirm_takedown: true }, as: :json
    PublishedSlug.find_by!(slug: address).update!(released_at: (Publication::HOLD + 1.day).ago)
    other = @account.pages.create!(title: "Other", body: "y")
    publish(other)
    other.publication.update!(slug: address)
    other.publication.claim_slug!

    post restore_api_v1_page_path(page), headers: @headers, as: :json
    assert_not page.reload.archived?
    assert_not page.publication.live?
    get published_page_path(address)
    assert_includes view["body"], "y"
  end

  test "trashing a folder never takes the pages in it offline" do
    folder = @account.pages.create!(title: "Docs", kind: "folder")
    page = @account.pages.create!(title: "Inside", body: "x", parent: folder)
    publish(page)

    post archive_api_v1_page_path(folder), headers: @headers, as: :json
    assert_response :success
    get published_page_path(slug(page))
    assert_response :success
  end

  test "unpublishing a page other published pages link to needs confirming" do
    page = @account.pages.create!(title: "Roadmap", body: "x")
    publish(page)
    publish(@account.pages.create!(title: "Home", body: "[[Roadmap]]"))

    delete api_v1_page_publication_path(page), headers: @headers
    assert_response :conflict
    assert_equal [ "Home" ], json["linked_from"].pluck("title")
    delete api_v1_page_publication_path(page), headers: @headers, params: { confirm_takedown: true }, as: :json
    assert_response :success
    assert_equal "unpublished", page.reload.publication.takedown_reason
  end

  test "deleting a workspace with published pages needs confirming" do
    publish(@account.pages.create!(title: "Roadmap", body: "x"))

    delete api_v1_account_path(@account), headers: @headers
    assert_response :conflict
    assert Account.exists?(@account.id)
    delete api_v1_account_path(@account), headers: @headers, params: { confirm_takedown: true }, as: :json
    assert_response :no_content
  end

  test "a password keeps the page behind a form until it is entered, and changing it asks again" do
    page = @account.pages.create!(title: "Salaries", body: "the numbers")
    put api_v1_page_publication_path(page), headers: @headers, params: { password: "open sesame" }, as: :json
    assert json["password"]
    path = json["path"]

    get path
    assert_response :unauthorized
    assert_not_includes response.body, "the numbers"
    assert_not_includes response.body, "Salaries"
    assert_equal "noindex", response.headers["X-Robots-Tag"]
    assert_equal %w[locked look], view.keys, "the form gets the author's look and nothing else of the page"

    post path, params: { password: "wrong" }
    assert_response :unauthorized
    assert_includes response.body, "Wrong password."
    post path, params: { password: "open sesame" }
    assert_redirected_to path
    get path
    assert_response :success
    assert_includes view["body"], "the numbers"
    assert_equal "noindex", response.headers["X-Robots-Tag"]

    patch api_v1_page_publication_path(page), headers: @headers, params: { password: "new one" }, as: :json
    get path
    assert_response :unauthorized, "a new password signs everyone out"

    patch api_v1_page_publication_path(page), headers: @headers, params: { password: "" }, as: :json
    assert_not json["password"]
    get path
    assert_response :success
    assert_nil response.headers["X-Robots-Tag"]
  end

  test "an expired page is gone until it is published again" do
    page = @account.pages.create!(title: "Event", body: "x")
    put api_v1_page_publication_path(page), headers: @headers, params: { expires_at: 2.days.from_now.iso8601 }, as: :json
    path = json["path"]
    get path
    assert_response :success
    assert_equal "noindex", response.headers["X-Robots-Tag"]

    patch api_v1_page_publication_path(page), headers: @headers, params: { expires_at: 1.day.ago.iso8601 }, as: :json
    assert_response :unprocessable_entity

    travel 3.days do
      get path
      assert_response :gone
      assert_includes response.body, "no longer shared"
      publish(page)
      assert_nil json["expires_at"]
      get path
      assert_response :success
    end
  end

  test "changing settings keeps the snapshot" do
    page = @account.pages.create!(title: "Notes", body: "First")
    publish(page)
    put api_v1_page_path(page), headers: @headers, params: { body: "Second" }
    patch api_v1_page_publication_path(page), headers: @headers, params: { display: { author: false } }, as: :json
    assert json["stale"]
    get json["path"]
    assert_includes view["body"], "First"
    assert_nil view["author"]
  end

  test "comments are left out of the snapshot and fenced code is kept as typed" do
    page = @account.pages.create!(title: "Notes", body: <<~MD)
      Kept %%hidden one%% text <!-- hidden two -->

      ```
      %%fenced%% stays
      ```

      Press ` to open it

      %%hidden four%% and [[Secret plan|the plan]]

      then \\``code` %%hidden five%% ` and
      - a `b
      - %%hidden six%% `
      # title `
      %%hidden seven%% `
          `x
      %%hidden eight%% [[Secret plan|alias]] `
      ```
      %%hidden nine%% after a paragraph
      ```

      Tail %%hidden three
      to the end
    MD
    @account.pages.create!(title: "Secret plan", body: "")
    publish(page, confirm: true)
    get json["path"]

    hidden = %w[one two three four five six seven eight nine].map { "hidden #{_1}" }
    [ *hidden, "Secret plan", "to the end" ].each { assert_not_includes response.body, _1 }
    [ "%%fenced%% stays", "Kept", "Tail" ].each { assert_includes view["body"], _1 }
  end

  test "an HTML block that spans blank lines turns off code detection" do
    page = @account.pages.create!(title: "Notes", body: "<pre>\n\n```\n%%hidden%% [[Secret plan|alias]]\n```\n</pre>\n")
    @account.pages.create!(title: "Secret plan", body: "")
    publish(page, confirm: true)
    get json["path"]
    [ "hidden", "Secret plan" ].each { assert_not_includes response.body, _1 }
  end

  test "counts, author and toggles" do
    other = @account.pages.create!(title: "Other", body: "[[Notes]]")
    private_linker = @account.pages.create!(title: "Private", body: "[[Notes]]")
    page = @account.pages.create!(title: "Notes", body: "one two three")
    publish(page)
    publish(other)
    get published_page_path(slug(page))
    assert_equal({ "words" => 3, "characters" => 13, "backlinks" => 1 }, view["counts"], "#{private_linker.title} is not counted")
    assert_equal "Robin", view["author"]

    publish(page, display: { author: false, counts: false, properties: true })
    get published_page_path(slug(page))
    assert_nil view["author"]
    assert_nil view["counts"]
    assert view["display"]["outline"]
  end

  test "shown properties hide aliased link titles and their links are checked" do
    @account.pages.create!(title: "Secret plan", body: "x")
    page = @account.pages.create!(title: "Notes", body: "---\nrelated: \"[[Secret plan|the plan]]\"\n---\nhi")
    publish(page, display: { properties: true }, confirm: true)

    get check_api_v1_page_publication_path(page), headers: @headers
    assert_includes json["items"].map { [ _1["title"], _1["reason"] ] }, [ "Secret plan", "private" ]
    get published_page_path(slug(page))
    assert_equal({ "related" => "the plan" }, view["properties"])
    assert_not_includes response.body, "Secret plan"
  end

  test "the first publisher stays credited after leaving the workspace" do
    other_identity, other_user, = create_workspace("sam@aquamarine.test", name: "Sam")
    membership = @account.add_member(other_user, role: :member)
    page = @account.pages.create!(title: "Shared", body: "hi")
    publish(page, headers: device_headers(other_identity, @account))
    membership.destroy!

    publish(page)
    get published_page_path(slug(page))
    assert_equal "Sam", view["author"]
  end

  test "unpublished, removed, unknown and differently cased addresses" do
    page = @account.pages.create!(title: "Gone soon", body: "x")
    publish(page)
    address = slug(page)

    get published_page_path(address.upcase)
    assert_redirected_to "/p/#{address}"
    assert_response :moved_permanently

    delete api_v1_page_publication_path(page), headers: @headers
    get published_page_path(address)
    assert_response :gone
    assert_includes response.body, "no longer shared"

    publish(page)
    assert_equal "/p/#{address}", json["path"], "a held slug comes back on republish"

    get published_page_path("nothing-here")
    assert_response :not_found

    @account.destroy!
    get published_page_path(address)
    assert_response :gone
    assert_includes response.body, "This page was removed."
  end

  test "a custom slug must be free and valid, and the old address redirects to it" do
    page = @account.pages.create!(title: "Notes", body: "x")
    other = @account.pages.create!(title: "Other", body: "y")
    publish(page)
    publish(other)
    old = slug(page)
    rename = ->(value) { patch api_v1_page_publication_path(page), headers: @headers, params: { slug: value }, as: :json }

    [ "No Spaces", "ab", "api", slug(other) ].each do |value|
      rename.(value)
      assert_response :unprocessable_entity, value
      assert_equal old, slug(page), value
    end

    rename.("Field-Notes")
    assert_response :success
    assert_equal "/p/field-notes", json["path"]

    get published_page_path(old)
    assert_redirected_to "/p/field-notes"
    assert_response :moved_permanently
    get published_page_path("field-notes")
    assert_response :success
  end

  test "a custom domain is verified by its TXT record and checks stop after a week" do
    post api_v1_publishing_domains_path, headers: @headers, params: { host: "Notes.Example.org." }, as: :json
    assert_response :created
    domain = PublishingDomain.find(json["id"])
    assert_equal "notes.example.org", domain.host
    assert_enqueued_with(job: CheckPublishingDomainJob)

    check = ->(found) { dns(found) { post check_api_v1_publishing_domain_path(domain), headers: @headers } }
    check.([])
    assert_equal [ "pending", "No TXT record found at _aquamarine.notes.example.org." ], json.values_at("status", "failure")
    check.([ "aquamarine-verify=old" ])
    assert_equal "failed", json["status"]
    assert_includes json["failure"], "aquamarine-verify=old"
    check.([ domain.token ])
    assert_equal "verified", json["status"]

    _, _, rival = create_workspace("rival@aquamarine.test")
    squatter = rival.publishing_domains.create!(host: "notes.example.org")
    dns([ squatter.token ]) { assert_not squatter.check! }
    assert_equal "failed", squatter.reload.status

    late = @account.publishing_domains.create!(host: "late.example.org", created_at: 8.days.ago)
    dns([]) { assert_not late.check! }
    assert_equal "failed", late.reload.status
  end

  test "a page on a verified domain is served there and its old address redirects" do
    page = @account.pages.create!(title: "Garden", body: "x")
    index = @account.pages.create!(title: "Index", body: "See [[Garden]].")
    publish(page)
    publish(index)
    domain = @account.publishing_domains.create!(host: "notes.example.org")
    move = -> { patch api_v1_page_publication_path(page), headers: @headers, params: { domain_id: domain.id }, as: :json }

    move.()
    assert_response :not_found, "an unverified domain cannot be chosen"
    domain.update!(status: "verified")
    move.()
    assert_response :success
    address = slug(page)
    assert_equal "/#{address}", json["path"]

    get published_page_path(address)
    assert_redirected_to "https://notes.example.org/#{address}"
    assert_response :moved_permanently

    host! "notes.example.org"
    get "/#{address}"
    assert_response :success
    assert_equal "Garden", view["title"]
    get "/"
    assert_select "a[href=?]", "/#{address}", text: "Garden"
    get "/#{slug(index)}"
    assert_response :not_found, "the main address's pages are not on the domain"
    get "/api/v1/server"
    assert_response :not_found

    host! "www.example.com"
    get "/p/#{slug(index)}"
    assert_includes view["body"], "(https://notes.example.org/#{address})"
    get "/domains/tls_allowed", params: { domain: "notes.example.org" }
    assert_response :ok
    get "/domains/tls_allowed", params: { domain: "other.example.org" }
    assert_response :not_found
  end

  test "removing a domain needs confirming and moves its pages to the main address" do
    domain = @account.publishing_domains.create!(host: "notes.example.org", status: "verified")
    page = @account.pages.create!(title: "Garden", body: "x")
    put api_v1_page_publication_path(page), headers: @headers, params: { domain_id: domain.id }, as: :json
    address = slug(page)

    _, _, rival = create_workspace("rival@aquamarine.test")
    rival.publishing_domains.create!(host: "notes.example.org").remove!(false)
    host! "notes.example.org"
    get "/#{address}"
    assert_response :success
    host! "www.example.com"

    delete api_v1_publishing_domain_path(domain), headers: @headers
    assert_response :conflict
    assert_equal [ "https://notes.example.org/#{address}" ], json["publications"].map { _1["url"] }
    assert PublishingDomain.exists?(domain.id)

    delete api_v1_publishing_domain_path(domain), headers: @headers, params: { confirm: true }, as: :json
    assert_response :success
    assert_equal [ "/p/#{address}" ], json["moved"].map { _1["path"] }
    assert_not PublishingDomain.exists?(domain.id)
    get published_page_path(address)
    assert_response :success
  end

  test "only pages can be published and publishing needs its own scope" do
    folder = @account.pages.create!(title: "Folder", kind: "folder")
    put api_v1_page_publication_path(folder), headers: @headers
    assert_response :unprocessable_entity

    page = @account.pages.create!(title: "Page", body: "x")
    writer = @identity.sessions.create!(kind: "device", name: "Writer", scopes: %w[read:notes write:notes]).token
    scoped = { "Authorization" => "Bearer #{writer}", "X-Aquamarine-Account" => @account.id }
    put api_v1_page_publication_path(page), headers: scoped
    assert_response :forbidden
    assert_equal [ "publish:notes" ], json["scopes"]
  end

  private

  def publish(page, headers: @headers, display: nil, confirm: nil)
    put api_v1_page_publication_path(page), headers: headers, params: { display: display, confirm: confirm }.compact, as: :json
    assert_response :success
  end

  # The TXT records the DNS lookup finds inside the block.
  def dns(found)
    real = PublishingDomain.method(:txt_records)
    PublishingDomain.define_singleton_method(:txt_records) { |_name| found }
    yield
  ensure
    PublishingDomain.define_singleton_method(:txt_records, real)
  end

  def slug(page)
    page.reload.publication.slug
  end

  def view
    JSON.parse(response.body[%r{<script type="application/json" id="publication">(.*?)</script>}m, 1])
  end
end
