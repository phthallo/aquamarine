# The WebAuthn challenge lives in the Rails session between the options request
# and the verification request, which is what the webauthn gem expects.
module PasskeyChallenges
  private

  def store_challenge(options)
    session[:webauthn_challenge] = options.challenge
    options
  end

  def take_challenge
    session.delete(:webauthn_challenge)
  end
end
