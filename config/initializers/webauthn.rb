WebAuthn.configure do |config|
  config.allowed_origins = [ Aquamarine.origin ]
  config.rp_name = "Aquamarine"
  config.rp_id = Aquamarine.host
end
