require "aquamarine"

Rails.application.configure do
  config.action_mailer.default_url_options = Aquamarine.url_options
  config.action_mailer.default_options = { from: Aquamarine.mail_from }
  config.hosts << Aquamarine.host if Rails.env.production?
  # Verified custom domains serve published pages; routes keep them there.
  config.host_authorization = { exclude: ->(request) { PublishingDomain.matches?(request) } }
end

Rails.application.routes.default_url_options = Aquamarine.url_options
