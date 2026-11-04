# What a client needs before anyone is signed in: which sign-in methods this
# deployment offers.
class Api::V1::ServersController < Api::V1::BaseController
  allow_unauthenticated_access
  skip_before_action :set_account

  def show
    render json: {
      name: "Aquamarine",
      origin: Aquamarine.origin,
      sign_in: { github: GithubSignIn.configured?, email: Aquamarine.mail_configured? && !GithubSignIn.configured? }
    }
  end
end
