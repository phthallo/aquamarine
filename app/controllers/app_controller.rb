# Serves the desktop client's build as the web app so both run the same
# code. The browser session gets a device token the client keeps in local
# storage, the same way the desktop app signs in. The build's assets are
# served from public/client, a symlink to clients/app/dist.
class AppController < ApplicationController
  INDEX = Rails.root.join("clients/app/dist/index.html")
  # The script of the hidden frame extension workers start from
  # (clients/app/src/extensions/sandbox.ts), allowed by hash.
  RELAY_HASH = "'sha256-#{Digest::SHA256.base64digest(Rails.root.join('clients/app/src/extensions/relay.js').read.strip)}'"

  # The same policy as the desktop app's (tauri.conf.json), except that the
  # web app only talks to its own server and an extension index over https,
  # and allows inline styles for the custom CSS preference.
  content_security_policy do |policy|
    policy.default_src :self
    policy.script_src :self, :blob, RELAY_HASH
    policy.worker_src :blob
    policy.connect_src :self, :https
    policy.img_src :self, :data, :blob, :http, :https
    policy.style_src :self, :unsafe_inline
    policy.font_src :self, :data
    policy.object_src :none
    policy.base_uri :self
    policy.form_action :self
    policy.frame_ancestors :none
  end

  def show
    unless INDEX.exist?
      return render plain: "The client is not built. Run pnpm build in clients/app.", status: :service_unavailable
    end
    device = Current.session.web_app_token ||
      Current.session.create_web_app_token!(identity: Current.identity, kind: "device", name: "Web app",
        expires_at: Current.session.created_at + Session::BROWSER_LIFETIME)
    boot = { server: request.base_url, token: device.token, account: Current.account.id }
    head_tags = %(<base href="/client/">#{helpers.javascript_tag(bootstrap(boot), nonce: true)})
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
