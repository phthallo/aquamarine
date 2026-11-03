class Settings::PasskeysController < Settings::BaseController
  include PasskeyChallenges

  def index
    @passkeys = Current.identity.passkeys.order(:created_at)
  end

  def options
    render json: store_challenge(Passkey.registration_options(Current.identity))
  end

  def create
    passkey = Passkey.register(Current.identity, params.require(:credential).permit!.to_h, challenge: take_challenge, name: params[:name])
    render json: { id: passkey.id, name: passkey.name }
  rescue WebAuthn::Error => e
    render json: { error: "Registration failed: #{e.message}" }, status: :unprocessable_entity
  end

  def update
    passkey = Current.identity.passkeys.find(params[:id])
    passkey.update!(name: params.require(:passkey)[:name])
    redirect_to account_settings_passkeys_path(Current.account)
  end

  def destroy
    Current.identity.passkeys.find(params[:id]).destroy!
    redirect_to account_settings_passkeys_path(Current.account), notice: "Passkey removed."
  end
end
