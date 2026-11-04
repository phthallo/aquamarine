# Pages that set a content security policy (AppController) get a fresh
# script nonce per request for their inline scripts.
Rails.application.configure do
  config.content_security_policy_nonce_generator = ->(_request) { SecureRandom.base64(16) }
  config.content_security_policy_nonce_directives = %w[script-src]
end
