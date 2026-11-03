class Settings::MembersController < Settings::BaseController
  before_action :require_manager, only: %i[create destroy]

  def index
    @memberships = Current.account.memberships.includes(user: :identity).order(:created_at)
    @invitations = Current.account.invitations.pending.order(:created_at)
  end

  def create
    email = params[:email_address].to_s
    identity = Identity.find_by(email_address: email.strip.downcase)
    if identity&.user
      Current.account.add_member(identity.user)
      redirect_to account_settings_members_path(Current.account), notice: "#{identity.user.name} added."
    else
      invitation = Current.account.invitations.create!(email_address: email)
      InvitationMailer.invite(invitation).deliver_later
      redirect_to account_settings_members_path(Current.account), notice: "Invitation sent."
    end
  rescue ActiveRecord::RecordInvalid
    redirect_to account_settings_members_path(Current.account), alert: "That email address does not look right."
  end

  def destroy
    membership = Current.account.memberships.find(params[:id])
    if membership.owner?
      redirect_to account_settings_members_path(Current.account), alert: "The owner cannot be removed."
    else
      membership.destroy!
      redirect_to account_settings_members_path(Current.account), notice: "Removed."
    end
  end
end
