# Every session of the signed-in identity: device tokens, extension tokens
# and browser sessions. The token of a new one is in the create response
# only. A new token takes `scopes`; without them it is as wide as the
# token asking, and a scoped token cannot hand out a scope it lacks. A
# scoped token is bound to the workspace it was made in.
class Api::V1::Settings::DevicesController < Api::V1::Settings::BaseController
  before_action :require_full_session, only: :destroy

  def index
    render json: Current.identity.sessions.includes(:collection_keys).order(created_at: :desc).map { serialize(_1) }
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
    return create_key_token(scopes) if params.key?(:key_token)
    device = Current.identity.sessions.create!(kind: kind, name: params[:name].presence || "Device", scopes: scopes, extension_id: extension_id, account: account)
    render json: serialize(device).merge(token: device.token), status: :created
  end

  # A token that carries collection keys. The device made its secret, key
  # pair and wrapped keys; the server gets the secret's digest, the public
  # key, the private key encrypted under the secret, and the wrapped keys,
  # and answers with the session id the device builds the token from.
  def create_key_token(scopes)
    return render(json: { error: "only the app's own sessions can make a token that carries keys" }, status: :forbidden) unless Current.session.full?
    unless Current.identity.identity_key&.full_grant_for?(Current.session)
      return render(json: { error: "only a desktop device that holds the whole account key can make a token that carries keys" }, status: :forbidden)
    end
    key = params.require(:key_token)
    grants = Array(key[:grants])
    raise CollectionKeyGrants::Invalid, "a token that carries keys needs a read scope" unless scopes&.any? { _1.start_with?("read:") }
    raise CollectionKeyGrants::Invalid, "a token that carries keys needs at least one key" if grants.empty?
    raise CollectionKeyGrants::Invalid, "each grant must be an object" unless grants.all? { _1.respond_to?(:to_unsafe_h) }
    ActiveRecord::Base.transaction do
      device = Current.identity.sessions.create!(kind: "device", name: params[:name].presence || "MCP client", scopes: scopes, account: Current.account,
        secret_digest: key[:secret_digest], public_key: key[:public_key], encrypted_private_key: key[:encrypted_private_key], expires_at: key[:expires_at],
        token_certificate: key[:certificate], token_signer_id: key[:signer_id])
      CollectionKeyGrants.new(Current.account, Current.identity, granter: Current.session).add!(grants.map { _1.to_unsafe_h.merge("session_id" => device.id) })
      render json: serialize(device.reload), status: :created
    end
  rescue CollectionKeyGrants::Invalid => e
    render json: { error: e.message }, status: :unprocessable_entity
  end

  # The session making the request signs out through DELETE /session instead.
  def destroy
    session_record = Current.identity.sessions.find(params[:id])
    return render json: { error: "This device is the one you are using. Sign out instead." }, status: :unprocessable_entity if session_record == Current.session

    session_record.destroy!
    head :no_content
  end
end
