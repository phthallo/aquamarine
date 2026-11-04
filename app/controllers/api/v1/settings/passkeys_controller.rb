# Registration is two requests: `options` answers the WebAuthn creation
# options plus a signed `challenge_token`, and `create` takes the browser's
# attestation with that token. The token carries the challenge, since token
# clients have no cookie session to keep it in.
class Api::V1::Settings::PasskeysController < Api::V1::Settings::BaseController
  CHALLENGE_LIFETIME = 5.minutes

  def index
    render json: Current.identity.passkeys.order(:created_at).map { serialize(_1) }
  end

  def options
    options = Passkey.registration_options(Current.identity)
    render json: options.as_json.merge(challenge_token: challenge_verifier.generate(options.challenge, expires_in: CHALLENGE_LIFETIME))
  end

  def create
    challenge = challenge_verifier.verified(params[:challenge_token].to_s)
    return render json: { error: "The registration request expired. Start again." }, status: :unprocessable_entity unless challenge

    passkey = Passkey.register(Current.identity, params.require(:credential).permit!.to_h, challenge: challenge, name: params[:name])
    render json: serialize(passkey), status: :created
  rescue WebAuthn::Error => e
    render json: { error: "Registration failed: #{e.message}" }, status: :unprocessable_entity
  end

  def update
    passkey = Current.identity.passkeys.find(params[:id])
    passkey.update!(name: params.require(:name))
    render json: serialize(passkey)
  end

  def destroy
    Current.identity.passkeys.find(params[:id]).destroy!
    head :no_content
  end

  private

  def challenge_verifier
    Rails.application.message_verifier("webauthn_registration")
  end
end
