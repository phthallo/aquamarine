WebAuthn.configure do |config|
  config.allowed_origins = [ Aquatic.origin ]
  config.rp_name = "Aquatic"
  config.rp_id = Aquatic.host
end
