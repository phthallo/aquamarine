# Collection keys wrapped to the signed-in identity's key holders: devices
# that registered a public key, and tokens that carry keys. The server only
# stores and hands out wrapped keys; devices wrap and unwrap them. Scoped
# tokens have no rule in ApiScope, so only the app's own sessions get here.
#
#   GET  /collection_keys         this session's own wrapped keys, and every
#                                 key holder with the key versions it holds
#   PUT  /collection_keys/device  register this session's public key, once
#   POST /collection_keys         add wrapped keys for key holders
class Api::V1::CollectionKeysController < Api::V1::BaseController
  def index
    holders = Current.identity.sessions.where.not(public_key: nil).includes(:collection_keys).order(:created_at)
    render json: {
      public_key: Current.session.public_key,
      keys: Current.session.collection_keys.where(account: account).map { grant_json(_1) },
      holders: holders.map { |s| serialize(s) }
    }
  end

  def device
    session_record = Current.session
    public_key = params.require(:public_key).to_s
    # Locked so two requests at once cannot both see no key; sending the
    # registered key again succeeds.
    conflict = session_record.with_lock do
      next session_record.public_key != public_key if session_record.public_key.present?
      session_record.update!(public_key: public_key)
      false
    end
    return render(json: { error: "this session already has a public key" }, status: :conflict) if conflict
    render json: serialize(session_record)
  end

  def create
    grants = CollectionKeyGrants.new(account, Current.identity, granter: Current.session).add!(Array(params.require(:grants)))
    render json: grants.map { grant_json(_1) }, status: :created
  rescue CollectionKeyGrants::Invalid => e
    render json: { error: e.message }, status: :unprocessable_entity
  end

  private

  def grant_json(grant)
    grant.slice(:id, :session_id, :extension_id, :collection, :key_version, :ephemeral_public_key, :wrapped_key)
  end
end
