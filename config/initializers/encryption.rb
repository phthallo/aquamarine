# Platform-level secrets come from the environment. Development and test fall
# back to fixed keys so a fresh checkout boots without setup.
Rails.application.configure do
  fallback = Rails.env.production? ? nil : "aquamarine-#{Rails.env}-key-not-for-production"

  config.active_record.encryption.primary_key = ENV.fetch("AQUAMARINE_ENCRYPTION_PRIMARY_KEY") { fallback }
  config.active_record.encryption.deterministic_key = ENV.fetch("AQUAMARINE_ENCRYPTION_DETERMINISTIC_KEY") { fallback }
  config.active_record.encryption.key_derivation_salt = ENV.fetch("AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT") { fallback }
end
