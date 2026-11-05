# One record an extension stores, such as a recipe or a person. `data` is a
# JSON object checked against the collection's schema and encrypted at rest,
# so listing filters and searches in Ruby after decrypting rather than in SQL.
class ExtensionRecord < ApplicationRecord
  include AccountScoped
  include Tracked

  MAX_BYTES = 256.kilobytes
  MAX_PER_COLLECTION = 5000
  LIST_LIMIT = 500

  encrypts :data

  validate :data_matches_schema
  validate :collection_has_room, on: :create

  # Records of one collection, newest first. `query` matches any text in the
  # record, case-insensitively; `filter` keeps records whose data contains
  # it, as Postgres's @> would (a list matches when it holds every item).
  def self.search(scope, query: nil, filter: nil, limit: nil, offset: nil)
    needle = query.to_s.strip.downcase.presence
    rows = scope.order(updated_at: :desc, id: :desc).limit(MAX_PER_COLLECTION).to_a
    rows = rows.select { contains?(_1.payload, filter) } if filter.present?
    rows = rows.select { |row| values(row.payload).any? { _1.downcase.include?(needle) } } if needle
    rows.drop(offset.to_i.clamp(0, MAX_PER_COLLECTION)).first((limit || LIST_LIMIT).to_i.clamp(1, LIST_LIMIT))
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
    @payload ||= JSON.parse(data.presence || "{}")
  end

  def payload=(value)
    @payload = value.is_a?(Hash) ? value.deep_stringify_keys : value
    self.data = @payload.to_json
  end

  def reload(*)
    @payload = nil
    super
  end

  def install
    account.extension_installs.find_by(extension_id: extension_id)
  end

  private

  def data_matches_schema
    return errors.add(:data, "must be a JSON object") unless payload.is_a?(Hash)
    return errors.add(:data, "is larger than 256 KB") if data.bytesize > MAX_BYTES
    install = self.install
    return errors.add(:collection, "is not declared by #{extension_id}") unless install&.collection?(collection)
    problems = ExtensionInstall.schemer(install.schema_for(collection)).validate(payload).first(3)
    problems.each { errors.add(:data, _1["error"]) }
  rescue ArgumentError => e
    errors.add(:data, e.message)
  end

  def collection_has_room
    return unless account && account.extension_records.where(extension_id: extension_id, collection: collection).count >= MAX_PER_COLLECTION
    errors.add(:collection, "holds #{MAX_PER_COLLECTION} records already")
  end
end
