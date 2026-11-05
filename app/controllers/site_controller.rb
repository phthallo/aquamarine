# The public home and docs pages. Signed-in people are recognised so the
# header can offer the app instead of sign-in.
class SiteController < ApplicationController
  allow_unauthenticated_access
  skip_before_action :require_profile, :set_current_account

  layout "site"

  # The theme selector's script comes from the client build (site.html);
  # the nonce covers the inline script that applies the saved theme before
  # first paint. Themes are written into style tags.
  content_security_policy do |policy|
    policy.default_src :self
    policy.script_src :self
    policy.style_src :self, :unsafe_inline
    policy.img_src :self, :data
    policy.font_src :self, :data
    policy.connect_src :self
    policy.object_src :none
    policy.base_uri :none
    policy.form_action :self
    policy.frame_ancestors :none
  end
end
