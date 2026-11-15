# Serves the web app with a browser session: the Slint wasm build from
# clients/web/dist (assets at /app-assets, see config/initializers/web_client.rb)
# or the Solid build from clients/app/dist (assets at /client, a symlink),
# chosen by Aquamarine.web_client. Either gets a device token for the
# workspace; the Solid client keeps it in local storage, the Slint client
# reads it from the page each load.
class AppController < ApplicationController
  INDEX = Rails.root.join("clients/app/dist/index.html")
  SLINT_INDEX = Rails.root.join("clients/web/dist/index.html")
  # The script of the hidden frame extension workers start from
  # (clients/app/src/extensions/sandbox.ts), allowed by hash.
  RELAY_HASH = "'sha256-#{Digest::SHA256.base64digest(Rails.root.join('clients/app/src/extensions/relay.js').read.strip)}'"
  SLINT_MODULE_SCRIPT = '<script type="module">'

  content_security_policy do |policy|
    if slint?
      # The page's one <style>, allowed by hash so a style nonce does not
      # turn off the canvas's own CSSOM writes.
      policy.default_src :self
      policy.script_src :self, :wasm_unsafe_eval
      policy.connect_src :self
      policy.img_src :self, :data, :blob
      policy.style_src :self, *slint_style_hashes
      policy.font_src :self
      policy.object_src :none
      policy.base_uri :self
      policy.form_action :self
      policy.frame_ancestors :none
    else
      # The same policy as the desktop app's (tauri.conf.json), except that the
      # web app only talks to its own server and an extension index over https,
      # and allows inline styles for the custom CSS preference.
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
  end

  def show
    slint? ? show_slint : show_solid
  end

  private

  def slint?
    Aquamarine.web_client == "slint"
  end

  def boot
    device = Current.identity.sessions.devices.find_or_create_by!(name: Session::WEB_APP_NAME)
    { server: request.base_url, token: device.token, account: Current.account.id }
  end

  def show_slint
    page = SLINT_INDEX.exist? && SLINT_INDEX.read
    unless page && page.include?(SLINT_MODULE_SCRIPT)
      return render plain: "The web app is not built. Run script/web-build.sh.", status: :service_unavailable
    end
    head_tags = helpers.csrf_meta_tags
    data = boot
    # Reading the flash uses it up, as a rendered page does.
    messages = flash.filter_map { |kind, message| { kind: kind, message: message.to_s } if message.present? }
    data[:flash] = messages if messages.any?
    boot_tag = %(<script type="application/json" id="boot">#{ERB::Util.json_escape(data.to_json)}</script>)
    module_tag = %(<script type="module" nonce="#{content_security_policy_nonce}">)
    html = page.sub("<head>", "<head>#{head_tags}").sub(SLINT_MODULE_SCRIPT, "#{boot_tag}\n#{module_tag}")
    response.headers["Cache-Control"] = "no-store"
    render html: html.html_safe, layout: false
  end

  def slint_style_hashes
    return [] unless SLINT_INDEX.exist?
    SLINT_INDEX.read.scan(%r{<style>(.*?)</style>}m).map { |(css)| "'sha256-#{Digest::SHA256.base64digest(css)}'" }
  end

  def show_solid
    unless INDEX.exist?
      return render plain: "The client is not built. Run pnpm build in clients/app.", status: :service_unavailable
    end
    head_tags = %(<base href="/client/">#{helpers.javascript_tag(bootstrap(boot), nonce: true)})
    render html: INDEX.read.sub("<head>", "<head>#{head_tags}").html_safe, layout: false
  end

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
