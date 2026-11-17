class Api::V1::Settings::BaseController < Api::V1::BaseController
  private

  # Members and invitations change together, so both answer with the whole list.
  def members_payload
    {
      members: account.memberships.includes(user: :identity).order(:created_at).map { serialize(_1) },
      invitations: account.invitations.pending.order(:created_at).map { serialize(_1) }
    }
  end
end
