# PUT /extensions/<extension>/encryption/<collection> moves a collection to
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
  class Conflict < StandardError; end

  def update
    install = account.extension_installs.find_by!(extension_id: params[:extension_id])
    collection = params[:collection].to_s
    raise ActiveRecord::RecordNotFound unless install.collection?(collection)

    ActiveRecord::Base.transaction do
      # Account#add_member takes the same lock, so no member joins between
      # this check and the commit.
      account.lock!
      install.lock!
      current = install.key_version(collection)
      # Grants go only to the caller's own sessions, so turning encryption on
      # would cut other members off. A re-key changes nothing for them: only
      # a holder of the current key can make it.
      if current.nil? && account.memberships.count > 1
        raise CollectionKeyGrants::Invalid, "end-to-end encryption is only available in a workspace with one member"
      end
      version = (current || 0) + 1
      raise CollectionKeyGrants::Invalid, "key version must be #{version}" unless params[:key_version].to_i == version
      if current && !previous_holders(install, collection).exists?(id: Current.session.id)
        raise CollectionKeyGrants::Invalid, "only a device that holds the current key can move the collection to a new one"
      end

      revoked = Current.identity.sessions.where(id: Array(params[:revoke_session_ids]))
      raise CollectionKeyGrants::Invalid, "the session making this change cannot revoke itself" if revoked.include?(Current.session)
      keeping = previous_holders(install, collection).where.not(id: revoked.select(:id))

      install.update!(encrypted_collections: install.encrypted_collections.merge(collection => version))
      grants = CollectionKeyGrants.new(account, Current.identity).add!(Array(params.require(:grants)))
      missing = keeping.where.not(id: grants.map(&:session_id)).pluck(:name)
      raise CollectionKeyGrants::Invalid, "the new key must be wrapped for #{missing.map { _1 || 'a device' }.join(', ')} too" if missing.any?
      raise CollectionKeyGrants::Invalid, "the new key must be wrapped for this device" unless grants.any? { _1.session_id == Current.session.id }

      rewrite_records(install, collection, version)
      install.redact_ai_history(collection) if version == 1
      CollectionKey.where(account: account).for_collection(install.extension_id, collection).where("key_version < ?", version).delete_all
      revoked.destroy_all
      render json: serialize(install)
    end
  rescue CollectionKeyGrants::Invalid => e
    render json: { error: e.message }, status: :unprocessable_entity
  rescue Conflict => e
    render json: { error: e.message }, status: :conflict
  end

  private

  # Sessions of any identity that hold the collection's current key.
  def previous_holders(install, collection)
    version = install.key_version(collection) or return Session.none
    Session.where(id: CollectionKey.where(account: account).for_collection(install.extension_id, collection).where(key_version: version).select(:session_id))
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
