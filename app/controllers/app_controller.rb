# Serves the desktop client's build as the web app so both run the same
# code. The browser session gets a device token the client keeps in local
# storage, the same way the desktop app signs in. The build's assets are
# served from public/client, a symlink to clients/app/dist.
class AppController < ApplicationController
  INDEX = Rails.root.join("clients/app/dist/index.html")

  def show
    unless INDEX.exist?
      return render plain: "The client is not built. Run pnpm build in clients/app.", status: :service_unavailable
    end
    device = Current.identity.sessions.devices.find_or_create_by!(name: "Web app")
    boot = { server: request.base_url, token: device.token, account: Current.account.id }
    head_tags = %(<base href="/client/">#{helpers.javascript_tag(bootstrap(boot))})
    render html: INDEX.read.sub("<head>", "<head>#{head_tags}").html_safe, layout: false
  end

  private

  # Keeps the cached snapshot when the same person reopens the same
  # workspace; anything else starts the client fresh.
  def bootstrap(boot)
    <<~JS
      (function () {
        var boot = #{boot.to_json};
        var ls = window.localStorage;
        if (ls.getItem("server") !== boot.server || ls.getItem("token") !== boot.token) ls.clear();
        ls.setItem("server", boot.server);
        ls.setItem("token", boot.token);
        ls.setItem("needs_profile", "false");
        if (ls.getItem("account") !== boot.account) {
          ls.removeItem("snapshot");
          ls.setItem("cursor", "0");
          ls.setItem("account", boot.account);
        }
      })();
    JS
  end
end
