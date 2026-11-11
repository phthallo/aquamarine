# One record an extension stores, such as a recipe or a person. `data` is a
# JSON object checked against the collection's schema and encrypted at rest,
# so listing filters and searches in Ruby after decrypting rather than in SQL.
#
# In an end-to-end encrypted collection the record is `ciphertext` instead,
# encrypted on a device under the collection's key (see CollectionCrypto).
# The server reads or writes its data only during a request whose token
# carries that key; any other client sends and receives the ciphertext.
class ExtensionRecord < ApplicationRecord
  include AccountScoped
  include Tracked

  # The request's token does not carry the key for this record's collection.
  class Locked < StandardError; end

  MAX_BYTES = 256.kilobytes
  # Base64 adds a third, plus the version and IV.
  MAX_CIPHERTEXT_BYTES = MAX_BYTES * 4 / 3 + 64
  MAX_PER_COLLECTION = 5000
  LIST_LIMIT = 500

  encrypts :data

  validate :data_matches_schema
  validate :collection_has_room, on: :create

  before_validation :require_key_for_payload, if: -> { @payload_assigned }
  before_save :encrypt_payload, if: -> { @encrypt_on_save }
  before_save :match_current_key, if: -> { data_changed? || ciphertext_changed? || key_version_changed? }

  # Records of one collection, newest first. `query` matches any text in the
  # record, case-insensitively; `filter` keeps records whose data contains
  # it, as Postgres's @> would (a list matches when it holds every item).
  def self.search(scope, query: nil, filter: nil, limit: nil, offset: nil)
    needle = query.to_s.strip.downcase.presence
    offset = offset.to_i.clamp(0, MAX_PER_COLLECTION)
    limit = (limit || LIST_LIMIT).to_i.clamp(1, LIST_LIMIT)
    ordered = scope.order(updated_at: :desc, id: :desc)
    return ordered.offset(offset).limit(limit.clamp(0, MAX_PER_COLLECTION - offset)).to_a if needle.nil? && filter.blank?

    rows = ordered.limit(MAX_PER_COLLECTION).to_a
    rows = rows.select { contains?(_1.payload, filter) } if filter.present?
    rows = rows.select { |row| values(row.payload).any? { _1.downcase.include?(needle) } } if needle
    rows.drop(offset).first(limit)
  end

  def self.values(node)
    case node
    when Hash then node.values.flat_map { values(_1) }
    when Array then node.flat_map { values(_1) }
    when String then [ node ]
    else []
    end
  end

  def self.contains?(value, wanted)
    case wanted
    when Hash then value.is_a?(Hash) && wanted.all? { |k, v| value.key?(k.to_s) && contains?(value[k.to_s], v) }
    when Array then value.is_a?(Array) && wanted.all? { |w| value.any? { contains?(_1, w) } }
    else value == wanted
    end
  end

  def payload
    @payload ||= JSON.parse(ciphertext.present? ? decrypted_json : data.presence || "{}")
  end

  def payload=(value)
    @payload = value.is_a?(Hash) ? value.deep_stringify_keys : value
    @client_ciphertext = false
    @payload_assigned = true
    self.data = @payload.to_json
  end

  # A record a device encrypted itself; the server cannot check its schema.
  def assign_ciphertext(value, version)
    @payload = nil
    @payload_assigned = false
    @encrypt_on_save = false
    @client_ciphertext = true
    self.data = nil
    self.ciphertext = value.to_s
    self.key_version = version.to_i
  end

  # Whether this request can read the record's data.
  def readable?
    ciphertext.blank? || key_for(key_version).present?
  end

  def encrypted_collection?
    install&.encrypted?(collection) || false
  end

  def reload(*)
    @payload = nil
    @install = nil
    super
  end

  def install
    return @install if defined?(@install) && @install&.extension_id == extension_id
    @install = account.extension_installs.find_by(extension_id: extension_id)
  end

  def aad(version = key_version)
    CollectionCrypto.record_aad(account_id: account_id, extension_id: extension_id, collection: collection, record_id: id, key_version: version)
  end

  private

  def key_for(version)
    version && Current.key_ring&.key_for(extension_id, collection, version)
  end

  def locked_message
    "#{extension_id}'s #{collection} are end-to-end encrypted, and this token does not carry their key"
  end

  def decrypted_json
    key = key_for(key_version) or raise Locked, locked_message
    CollectionCrypto.decrypt(key, ciphertext, aad)
  end

  # Raises Locked for an end-to-end collection the request holds no key for,
  # so plain text never reaches the database in its place.
  def require_key_for_payload
    return unless encrypted_collection?
    raise Locked, locked_message unless key_for(install.key_version(collection))
    @encrypt_on_save = true
  end

  def encrypt_payload
    self.id ||= SecureRandom.uuid
    version = install.key_version(collection)
    self.key_version = version
    self.ciphertext = CollectionCrypto.encrypt(key_for(version), @payload.to_json, aad(version))
    self.data = nil
    @encrypt_on_save = false
    @payload_assigned = false
  end

  # Re-reads the collection's key version under a share lock, so a write
  # that races a move to a new key either lands before it (and the move
  # sees the record changed) or fails here instead of storing plain text or
  # a ciphertext under a key that was just dropped.
  def match_current_key
    current = ExtensionInstall.lock("FOR SHARE").find_by(account_id: account_id, extension_id: extension_id)&.key_version(collection)
    matches = current ? data.nil? && ciphertext.present? && key_version == current : ciphertext.nil?
    raise Locked, "#{extension_id}'s #{collection} moved to a new key while this was saved; read them again and retry" unless matches
  end

  def data_matches_schema
    return ciphertext_is_acceptable if @client_ciphertext
    # An encrypted record saved without new data has nothing to check.
    return if ciphertext.present? && !@encrypt_on_save
    return errors.add(:data, "must be a JSON object") unless payload.is_a?(Hash)
    return errors.add(:data, "is larger than 256 KB") if payload.to_json.bytesize > MAX_BYTES
    install = self.install
    return errors.add(:collection, "is not declared by #{extension_id}") unless install&.collection?(collection)
    problems = ExtensionInstall.schemer(install.schema_for(collection)).validate(payload).first(3)
    problems.each { errors.add(:data, _1["error"]) }
  rescue ArgumentError => e
    errors.add(:data, e.message)
  end

  def ciphertext_is_acceptable
    install = self.install
    return errors.add(:collection, "is not declared by #{extension_id}") unless install&.collection?(collection)
    return errors.add(:ciphertext, "is only for an end-to-end encrypted collection") unless install.encrypted?(collection)
    return errors.add(:key_version, "must be #{install.key_version(collection)}, the collection's current key") unless key_version == install.key_version(collection)
    return errors.add(:ciphertext, "is larger than 256 KB") if ciphertext.bytesize > MAX_CIPHERTEXT_BYTES
    errors.add(:ciphertext, "is not an encrypted value") unless CollectionCrypto.well_formed?(ciphertext)
  end

  def collection_has_room
    return unless account && account.extension_records.where(extension_id: extension_id, collection: collection).count >= MAX_PER_COLLECTION
    errors.add(:collection, "holds #{MAX_PER_COLLECTION} records already")
  end
end
