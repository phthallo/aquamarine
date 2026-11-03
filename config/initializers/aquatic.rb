require "aquatic"

Rails.application.configure do
  config.action_mailer.default_url_options = Aquatic.url_options
  config.action_mailer.default_options = { from: Aquatic.mail_from }
  config.hosts << Aquatic.host if Rails.env.production?
end

Rails.application.routes.default_url_options = Aquatic.url_options
