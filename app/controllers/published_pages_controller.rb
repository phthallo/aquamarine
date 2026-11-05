# Serves published pages to anyone, signed in or not. The page is the client
# build's published.html with the publication's view as JSON; the browser
# renders it with the app's own Markdown renderer.
class PublishedPagesController < ActionController::Base
  SHELL = Rails.root.join("clients/app/dist/published.html")

  layout "public"

  content_security_policy do |policy|
    policy.default_src :self
    policy.script_src :self
    # Custom CSS is the author's own and goes in a style tag.
    policy.style_src :self, :unsafe_inline
    policy.img_src :self, :data, :https
    policy.font_src :self, :data
    policy.connect_src :self
    policy.object_src :none
    policy.base_uri :none
    policy.form_action :self
    policy.frame_ancestors :none
  end

  UNLOCKED_FOR = 30.days

  before_action :find_publication, only: %i[show unlock]
  rate_limit to: 10, within: 5.minutes, only: :unlock, by: -> { "#{request.remote_ip}:#{@publication.id}" },
    with: -> { password_form(:too_many_requests, "Too many tries. Try again in a few minutes.") }

  def show
    return password_form(:unauthorized) if @publication.protected? && !unlocked?
    return head(:service_unavailable) unless SHELL.exist?

    response.headers["X-Robots-Tag"] = "noindex" if @publication.protected? || @publication.expires_at
    view = @publication.view
    render html: shell(view, head: meta_tags(view), content: noscript(view)).html_safe, layout: false
  end

  # `/` on a custom domain: the pages published on it.
  def index
    domain = PublishingDomain.verified.find_by!(host: request.host)
    @publications = domain.publications.live.where(password_digest: nil).order(published_at: :desc)
    @title = domain.host
    response.headers["X-Robots-Tag"] = "noindex" if @publications.empty?
  end

  def missing
    status_page(:not_found, "There’s no page at this address.")
  end

  def unlock
    return redirect_to(@publication.path, status: :see_other) unless @publication.protected?
    return password_form(:unauthorized, "Wrong password.") unless @publication.authenticate(params[:password].to_s)

    cookies.encrypted[cookie_name] = { value: @publication.password_version, expires: UNLOCKED_FOR, path: @publication.path,
                                       httponly: true, same_site: :lax, secure: request.ssl? }
    redirect_to @publication.path, status: :see_other
  end

  private

  def find_publication
    host = PublishingDomain.matches?(request) ? request.host : ""
    held = PublishedSlug.find_by(host: host, slug: params[:slug].to_s.downcase)
    @publication = held&.publication
    return status_page(:not_found, "There’s no page at this address.") unless held
    return status_page(:gone, "This page was removed.") if @publication.nil? || @publication.takedown_reason == "archived"
    return status_page(:gone, "This page is no longer shared.") unless @publication.live?
    if @publication.host != host
      redirect_to(@publication.url, status: :moved_permanently, allow_other_host: true)
    elsif @publication.slug != params[:slug]
      redirect_to(@publication.path, status: :moved_permanently)
    end
  end

  def unlocked?
    cookies.encrypted[cookie_name] == @publication.password_version
  end

  def cookie_name
    "aquamarine_unlock_#{@publication.id}"
  end

  # In the author's theme, with nothing of the page but its look. The field
  # never gets a value attribute, so the custom CSS's attribute selectors
  # cannot read what is typed.
  def password_form(status, error = nil)
    response.headers["X-Robots-Tag"] = "noindex"
    return head(:service_unavailable) unless SHELL.exist?
    form = render_to_string(partial: "published_pages/password_form", locals: { publication: @publication, error: error })
    render html: shell({ locked: true, look: @publication.look }, head: "<title>Password required</title>", content: form).html_safe,
      status: status, layout: false
  end

  def status_page(status, message)
    response.headers["X-Robots-Tag"] = "noindex"
    @message = message
    render :status, status: status
  end

  # The client build's page with `data` as JSON for published.ts. `content`
  # goes inside the mount point, for browsers without JavaScript.
  def shell(data, head:, content:)
    json = %(<script type="application/json" id="publication">#{ERB::Util.json_escape(data.to_json)}</script>)
    SHELL.read
      .gsub(%r{(src|href)="\./}, '\1="/client/')
      .sub("<head>") { "<head>#{head}" }
      .sub(%(<div id="published"></div>)) { %(<div id="published">#{content}</div>#{json}) }
  end

  def meta_tags(view)
    title = ERB::Util.html_escape(view[:title])
    return "<title>#{title}</title>" if @publication.protected? || @publication.expires_at
    summary = ERB::Util.html_escape(description(view[:body]))
    <<~HTML
      <title>#{title}</title>
      <meta name="description" content="#{summary}">
      <meta property="og:title" content="#{title}">
      <meta property="og:description" content="#{summary}">
      <meta property="og:type" content="article">
    HTML
  end

  def noscript(view)
    %(<noscript><pre class="noscript">#{ERB::Util.html_escape(view[:body])}</pre></noscript>)
  end

  def description(body)
    body.gsub(/<[^>]+>|\]\([^)]*\)|[#*_`>\[\]!=|~-]/, " ").squish.truncate(160)
  end
end
