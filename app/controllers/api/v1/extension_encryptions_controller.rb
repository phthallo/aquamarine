# PUT /extensions/<extension>/encryption/<collection> moves a collection to
# a new key; `aquamarine/encryption/pages` and `.../calendar_events` do the
# same for the workspace's pages and its own calendar events (see Sealed).
#
# It moves a collection to
# a new key: the first time, from plain records to end-to-end encryption;
# after that, a re-key. The device sends every record of the collection
# encrypted under the new key, with the updated_at it read, and the new key
# wrapped for every key holder that keeps access. In one transaction the
# server checks nothing changed since the device read the records, writes
# them, drops the old key versions, and signs out the sessions in
# `revoke_session_ids`.
#
# Like CollectionKeysController, only the app's own sessions reach this.
class Api::V1::ExtensionEncryptionsController < Api::V1::BaseController
  include SealedRows
  class Conflict < StandardError; end
  PAGE = 500

  # Every page or app calendar event as moveToNewKey reads extension
  # records: the sealed fields as `data` when plain, else the ciphertext.
  def core_records
    install = ExtensionInstall.core_for(account)
    collection = params[:collection].to_s
    raise ActiveRecord::RecordNotFound unless install.collection?(collection)
    return render json: sealed_stamps(install.records(collection)) if params[:stamps].present?
    rows = if params.key?(:ids)
      install.records(collection).where(id: listed_ids)
    else
      install.records(collection).order(:id).limit(PAGE).offset(params[:offset].to_i.clamp(0, nil))
    end
    render json: rows.map { |row|
      base = { id: row.id, updated_at: row.updated_at.utc.iso8601(3) }
      row.sealed? ? base.merge(ciphertext: row.ciphertext, key_version: row.key_version, **unsealed_fields(row)) : base.merge(data: row.slice(*row.sealed_fields))
    }
  end

  def update
    install = if params[:extension_id] == Sealed::CORE
      ExtensionInstall.core_for(account)
    else
      account.extension_installs.find_by!(extension_id: params[:extension_id])
    end
    collection = params[:collection].to_s
    raise ActiveRecord::RecordNotFound unless install.collection?(collection)

    ActiveRecord::Base.transaction do
      # Account#add_member takes the same lock, so no member joins between
      # this check and the commit.
      account.lock!
      install.lock!
      current = install.key_version(collection)
      mine = Current.identity.identity_key
      # A device that holds only the decrypting half (the web app) reads and
      # writes records but does not choose who gets keys.
      unless mine&.full_grant_for?(Current.session)
        raise CollectionKeyGrants::Invalid, "only a desktop device that holds the whole account key can change a collection's encryption"
      end
      version = (current || 0) + 1
      raise CollectionKeyGrants::Invalid, "key version must be #{version}" unless params[:key_version].to_i == version
      if current && !CollectionKeyGrants.holds?(Current.session, account, install.extension_id, collection, current)
        raise CollectionKeyGrants::Invalid, "only a device that holds the current key can move the collection to a new one"
      end

      revoked = Current.identity.sessions.where(id: Array(params[:revoke_session_ids]))
      raise CollectionKeyGrants::Invalid, "the session making this change cannot revoke itself" if revoked.include?(Current.session)
      # Turning encryption on gives every member the key; a re-key keeps
      # everyone who held the old one, except revoked tokens.
      people = current ? previous_people(install, collection, current) : everyone
      tokens = current ? previous_tokens(install, collection, current).where.not(id: revoked.select(:id)) : Session.none

      install.update!(encrypted_collections: install.encrypted_collections.merge(collection => version))
      # Another member's token gets the new key only if it held the old one.
      holders = Session.where(identity_id: Current.identity.id).or(Session.where(id: tokens.select(:id)))
      grants = CollectionKeyGrants.new(account, Current.identity).add!(Array(params.require(:grants)), sessions: holders)
      missing = people.where.not(id: grants.map(&:identity_key_id)).map { _1.identity.user&.name || _1.identity.email_address } +
        tokens.where.not(id: grants.map(&:session_id)).map { _1.name || "a token" }
      raise CollectionKeyGrants::Invalid, "the new key must be wrapped for #{missing.join(', ')} too" if missing.any?
      raise CollectionKeyGrants::Invalid, "the new key must be wrapped for your account key" unless grants.any? { _1.identity_key_id == mine.id }

      rewrite_records(install, collection, version)
      install.redact_ai_history(collection) if version == 1
      CollectionKey.where(account: account).for_collection(install.extension_id, collection).where("key_version < ?", version).delete_all
      revoked.destroy_all
      account.update_columns(collections_to_rekey: account.collections_to_rekey.reject { _1["extension_id"] == install.extension_id && _1["collection"] == collection })
      render json: serialize(install)
    end
  rescue CollectionKeyGrants::Invalid => e
    render json: { error: e.message }, status: :unprocessable_entity
  rescue Conflict => e
    render json: { error: e.message }, status: :conflict
  end

  private

  # Fields of a row sealed before they joined the sealed ones (a page's
  # title), still plain; the device adds them to the data it re-encrypts.
  def unsealed_fields(row)
    plain = row.sealed_fields.to_h { [ _1, row.read_attribute(_1).to_s ] }.reject { _2.empty? }
    plain.any? ? { data: plain } : {}
  end

  def held(install, collection, version)
    CollectionKey.where(account: account).for_collection(install.extension_id, collection).where(key_version: version)
  end

  def previous_people(install, collection, version)
    IdentityKey.current.where(id: held(install, collection, version).select(:identity_key_id), identity_id: account.users.select(:identity_id))
  end

  # A token from before certificates is left out: the device re-keying
  # cannot tell it from one the server added, so it does not wrap to it.
  def previous_tokens(install, collection, version)
    CollectionKeyGrants.member_tokens(account).where(id: held(install, collection, version).select(:session_id)).where.not(token_certificate: nil)
  end

  # Every member's current identity key; raises when a member has none.
  def everyone
    identities = account.users.pluck(:identity_id)
    keys = IdentityKey.current.where(identity_id: identities)
    lacking = account.users.where.not(identity_id: keys.select(:identity_id)).pluck(:name)
    raise CollectionKeyGrants::Invalid, "#{lacking.join(', ')} must set up an account key before this workspace can encrypt" if lacking.any?
    keys
  end

  def rewrite_records(install, collection, version)
    sent = Array(params[:records]).to_h do |raw|
      raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
      [ raw["id"].to_s, raw ]
    end
    records = install.records(collection).lock.to_a
    stale = records.map(&:id).sort != sent.keys.sort
    stale ||= records.any? { |r| r.updated_at.utc.iso8601(3) != Time.iso8601(sent[r.id]["updated_at"].to_s).utc.iso8601(3) }
    raise Conflict, "records changed since they were read; read them again and retry" if stale
    records.each do |record|
      record.assign_ciphertext(sent[record.id]["ciphertext"], version)
      record.save!
    end
  rescue ArgumentError
    raise Conflict, "records changed since they were read; read them again and retry"
  end
end
