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

  def show
    held = PublishedSlug.find_by(host: "", slug: params[:slug].to_s.downcase)
    publication = held&.publication
    return status_page(:not_found, "There’s no page at this address.") unless held
    return status_page(:gone, "This page was removed.") if publication.nil? || publication.takedown_reason == "archived"
    return status_page(:gone, "This page is no longer shared.") unless publication.live?
    return redirect_to(publication.path, status: :moved_permanently) if publication.slug != params[:slug]
    return head(:service_unavailable) unless SHELL.exist?

    render html: shell(publication.view).html_safe, layout: false
  end

  private

  def status_page(status, message)
    response.headers["X-Robots-Tag"] = "noindex"
    @message = message
    render :status, status: status
  end

  def shell(view)
    title = ERB::Util.html_escape(view[:title])
    summary = ERB::Util.html_escape(description(view[:body]))
    head = <<~HTML
      <title>#{title}</title>
      <meta name="description" content="#{summary}">
      <meta property="og:title" content="#{title}">
      <meta property="og:description" content="#{summary}">
      <meta property="og:type" content="article">
    HTML
    data = %(<script type="application/json" id="publication">#{ERB::Util.json_escape(view.to_json)}</script>)
    noscript = %(<noscript><pre class="noscript">#{ERB::Util.html_escape(view[:body])}</pre></noscript>)
    SHELL.read
      .gsub(%r{(src|href)="\./}, '\1="/client/')
      .sub("<head>", "<head>#{head}")
      .sub(%(<div id="published"></div>), %(<div id="published"></div>#{data}#{noscript}))
  end

  def description(body)
    body.gsub(/<[^>]+>|\]\([^)]*\)|[#*_`>\[\]!=|~-]/, " ").squish.truncate(160)
  end
end
