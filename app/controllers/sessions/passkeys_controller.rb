class Sessions::PasskeysController < ApplicationController
  include PasskeyChallenges

  allow_unauthenticated_access
  skip_before_action :require_profile, :set_current_account
  rate_limit to: 10, within: 3.minutes, only: :create

  def options
    render json: store_challenge(Passkey.authentication_options)
  end

  def create
    passkey = Passkey.authenticate(params.require(:credential).permit!.to_h, challenge: take_challenge)
    if passkey
      start_new_session_for(passkey.identity)
      render json: { redirect: after_sign_in_path }
    else
      render json: { error: "That passkey did not verify." }, status: :unprocessable_entity
    end
  end
end
