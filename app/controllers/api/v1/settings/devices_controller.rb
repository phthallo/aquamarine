# Every session of the signed-in identity: device tokens, extension tokens
# and browser sessions. The token of a new one is in the create response
# only. A new token takes `scopes`; without them it is as wide as the
# token asking, and a scoped token cannot hand out a scope it lacks. A
# scoped token is bound to the workspace it was made in.
class Api::V1::Settings::DevicesController < Api::V1::Settings::BaseController
  def index
    render json: Current.identity.sessions.order(created_at: :desc).map { serialize(_1) }
  end

  def create
    scopes = params.key?(:scopes) ? Array(params[:scopes]).map(&:to_s) : Current.session&.scopes
    unless scopes.nil? || Current.session.nil? || Current.session.allows_all?(scopes)
      return render json: { error: "this token cannot grant #{(scopes - Current.session.scope_list).join(' ')}" }, status: :forbidden
    end
    kind = params[:kind].to_s == "extension" ? "extension" : "device"
    # An extension token reaches that extension's records without a scope,
    # so only a token that can already reach them may mint one.
    extension_id = params[:extension_id].presence
    if extension_id && Current.session && !Current.session.allows_all?(%w[read:extensions write:extensions]) && Current.session.extension_id != extension_id
      return render json: { error: "this token cannot grant access to #{extension_id}'s records" }, status: :forbidden
    end
    account = scopes.nil? ? Current.session&.account : Current.account
    device = Current.identity.sessions.create!(kind: kind, name: params[:name].presence || "Device", scopes: scopes, extension_id: extension_id, account: account)
    render json: serialize(device).merge(token: device.token), status: :created
  end

  # The session making the request signs out through DELETE /session instead.
  def destroy
    session_record = Current.identity.sessions.find(params[:id])
    return render json: { error: "This device is the one you are using. Sign out instead." }, status: :unprocessable_entity if session_record == Current.session

    session_record.destroy!
    head :no_content
  end
end
