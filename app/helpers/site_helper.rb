module SiteHelper
  CLIENT_SITE = Rails.root.join("clients/app/dist/site.html")
  THEME_KEY = "aquamarine.site-theme".freeze

  # The script and module preload tags of the client's site.html, pointed at
  # /client/ where Rails serves the build. Its stylesheet links are dropped:
  # site.ts brings no styles, and the design system comes from app/assets.
  def site_script_tags
    return "" unless CLIENT_SITE.exist?
    html = CLIENT_SITE.read
    tags = html.scan(%r{<script\b[^>]*></script>|<link\b[^>]*rel="modulepreload"[^>]*>})
    tags.map { _1.gsub(%r{(src|href)="\./}, '\1="/client/') }.join("\n").html_safe
  end

  # The app icon, coloured by the theme through the .logo classes. Same
  # shapes as public/icon.svg and clients/app/src/logo.ts.
  def logo_tag(size: 20)
    tag.svg(class: "logo", viewBox: "0 0 512 512", width: size, height: size, "aria-hidden": "true") do
      safe_join([
        tag.rect(class: "logo-tile", width: 512, height: 512, rx: 112),
        tag.path(class: "logo-wave", d: "M96 300c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36"),
        tag.path(class: "logo-wave back", d: "M96 196c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36")
      ])
    end
  end

  # Applies the theme saved by site.ts before the page paints.
  def saved_theme_script
    javascript_tag(nonce: true) do
      <<~JS.html_safe
        try {
          var s = JSON.parse(localStorage.getItem(#{THEME_KEY.to_json}) || "null");
          if (s && s.theme) {
            document.documentElement.dataset.theme = s.theme;
            var t = document.createElement("style");
            t.id = "theme-tokens";
            t.textContent = s.css || "";
            document.head.append(t);
          }
        } catch (e) {}
      JS
    end
  end
end
