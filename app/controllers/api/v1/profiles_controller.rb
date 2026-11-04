# First sign-in from a native client: name and timezone make the user and
# their personal workspace, the same as the web profile screen.
class Api::V1::ProfilesController < Api::V1::BaseController
  skip_before_action :set_account

  def create
    return render json: { error: "profile already set up" }, status: :conflict if Current.user

    user = User.set_up!(Current.identity, name: params[:name].to_s, timezone: params[:timezone].to_s)
    Current.user = user
    render json: {
      user: { id: user.id, name: user.name },
      accounts: user.accounts.order(:created_at).map { |a| { id: a.id, name: a.name } }
    }, status: :created
  end
end
