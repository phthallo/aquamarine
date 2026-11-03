require "aquamarine"

Rails.application.configure do
  config.action_mailer.default_url_options = Aquamarine.url_options
  config.action_mailer.default_options = { from: Aquamarine.mail_from }
  config.hosts << Aquamarine.host if Rails.env.production?
end

Rails.application.routes.default_url_options = Aquamarine.url_options
