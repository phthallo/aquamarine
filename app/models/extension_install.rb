require "json_schemer"

# An extension registered in a workspace, with the collections and tools
# its manifest declares. The server never runs extension code: a declared
# collection gets REST endpoints and a declared tool becomes an MCP tool,
# both answered by ExtensionRecord against the collection's JSON Schema.
class ExtensionInstall < ApplicationRecord
  include AccountScoped

  ID = /\A[a-z0-9][a-z0-9-]{1,63}\z/
  NAME = /\A[a-z][a-z0-9_]{0,30}\z/
  ACTIONS = %w[list get create update delete].freeze
  READ_ACTIONS = %w[list get].freeze
  MAX_COLLECTIONS = 5
  MAX_TOOLS = 20
  MAX_SCHEMA_BYTES = 32.kilobytes

  validates :extension_id, format: { with: ID }, uniqueness: { scope: :account_id }
  validates :name, presence: true, length: { maximum: 60 }
  validates :version, format: { with: /\A\d+\.\d+\.\d+\z/ }
  validate :declaration_is_valid

  # Disabling an extension deletes its install but keeps its records and
  # wrapped keys, so enabling it again must not treat an encrypted
  # collection as plain.
  before_create :restore_encrypted_collections

  # A JSON Schema the declaration supplied, with references outside the
  # schema itself refused so validation never reaches the network.
  def self.schemer(schema)
    JSONSchemer.schema(schema, ref_resolver: proc { |uri| raise ArgumentError, "schema references #{uri}" })
  end

  def collections
    declaration["collections"] || {}
  end

  def collection?(name)
    collections.key?(name.to_s)
  end

  def schema_for(collection)
    collections.dig(collection.to_s, "schema")
  end

  def tools
    declaration["tools"] || []
  end

  # The MCP name of one of this extension's tools: recipes + import is
  # recipes_import.
  def tool_name(tool)
    "#{extension_id.tr('-', '_')}_#{tool['name']}"
  end

  def tool_names
    tools.map { tool_name(_1) }
  end

  # A collection whose records the server holds only as ciphertext.
  def encrypted?(collection)
    encrypted_collections.key?(collection.to_s)
  end

  def key_version(collection)
    encrypted_collections[collection.to_s]
  end

  # Earlier AI changes to a collection that is now end-to-end encrypted kept
  # its data in their arguments, summary, result and undo snapshot. A run
  # that called one of the collection's tools kept what they returned in its
  # transcript, and its reply may quote it.
  def redact_ai_history(collection)
    names = core? ? CORE_TOOLS.fetch(collection.to_s, []) : tools.select { _1["collection"] == collection.to_s }.map { tool_name(_1) }
    return if names.empty?
    AiAction.where(account_id: account_id, tool: names).find_each do |action|
      action.update_columns(arguments: action.arguments.slice("id"), result: nil, undo: nil,
        summary: "#{name}: #{action.tool.delete_prefix("#{extension_id.tr('-', '_')}_").tr('_', ' ')} (end-to-end encrypted record)")
    end
    # The transcript is in each provider's own shape, but every shape names
    # the tool as a JSON string.
    called = names.map { |n| AiRun.sanitize_sql_array([ "ai_runs.transcript::text LIKE ?", "%#{AiRun.sanitize_sql_like(n.to_json)}%" ]) }.join(" OR ")
    AiRun.where(account_id: account_id).where(called).update_all(transcript: [], question: nil,
      reply: "Removed: this answer read #{name} records that are now end-to-end encrypted.", updated_at: Time.current)
  end

  def records(collection)
    return core_records(collection) if core?
    account.extension_records.where(extension_id: extension_id, collection: collection.to_s)
  end

  # The built-in install that holds the encryption state of pages and
  # calendar events (see Sealed). No extension may take its id.
  def core?
    extension_id == Sealed::CORE
  end

  CORE_COLLECTIONS = { "pages" => Page, "calendar_events" => CalendarEvent }.freeze
  CORE_TOOLS = {
    "pages" => %w[notes_get notes_create notes_update notes_list search],
    "calendar_events" => %w[events_list events_create events_update events_delete]
  }.freeze

  def self.core_for(account)
    account.extension_installs.find_or_create_by!(extension_id: Sealed::CORE) do |install|
      install.name = "Aquamarine"
      install.version = "1.0.0"
      install.declaration = { "collections" => CORE_COLLECTIONS.keys.to_h { [ _1, { "schema" => { "type" => "object" } } ] }, "tools" => [] }
    end
  end

  private

  def core_records(collection)
    model = CORE_COLLECTIONS.fetch(collection.to_s)
    scope = model.where(account_id: account_id)
    model == CalendarEvent ? scope.where(source: "aquamarine") : scope
  end

  def restore_encrypted_collections
    from_records = account.extension_records.where(extension_id: extension_id).where.not(ciphertext: nil).group(:collection).maximum(:key_version)
    from_keys = CollectionKey.where(account_id: account_id, extension_id: extension_id).group(:collection).maximum(:key_version)
    self.encrypted_collections = from_keys.merge(from_records) { |_, a, b| [ a, b ].max }.merge(encrypted_collections)
  end

  def declaration_is_valid
    unless declaration.is_a?(Hash)
      errors.add(:declaration, "must be an object")
      return
    end
    collections_are_valid
    tools_are_valid
  end

  def collections_are_valid
    return errors.add(:declaration, "collections must be an object") unless collections.is_a?(Hash)
    errors.add(:declaration, "declares more than #{MAX_COLLECTIONS} collections") if collections.size > MAX_COLLECTIONS
    collections.each do |name, collection|
      next errors.add(:declaration, "collection #{name.inspect} must be lowercase letters, digits and underscores") unless NAME.match?(name)
      schema = collection.is_a?(Hash) ? collection["schema"] : nil
      next errors.add(:declaration, "collection #{name} needs a schema object") unless schema.is_a?(Hash)
      next errors.add(:declaration, "collection #{name}'s schema is larger than 32 KB") if schema.to_json.bytesize > MAX_SCHEMA_BYTES
      next errors.add(:declaration, "collection #{name}'s schema must have type object") unless schema["type"] == "object"
      next errors.add(:declaration, "collection #{name}'s schema may only reference itself") if outside_refs?(schema)
      errors.add(:declaration, "collection #{name}'s schema is not a valid JSON Schema") unless self.class.schemer(schema).valid_schema?
    end
  end

  def tools_are_valid
    return errors.add(:declaration, "tools must be a list") unless tools.is_a?(Array)
    errors.add(:declaration, "declares more than #{MAX_TOOLS} tools") if tools.size > MAX_TOOLS
    tools.each do |tool|
      next errors.add(:declaration, "every tool must be an object") unless tool.is_a?(Hash)
      label = tool["name"].inspect
      errors.add(:declaration, "tool #{label} must be lowercase letters, digits and underscores") unless NAME.match?(tool["name"].to_s)
      errors.add(:declaration, "tool #{label} needs a description") if tool["description"].to_s.strip.empty? || tool["description"].to_s.length > 1000
      errors.add(:declaration, "tool #{label} names an unknown collection") unless collections.is_a?(Hash) && collection?(tool["collection"].to_s)
      errors.add(:declaration, "tool #{label} action must be one of #{ACTIONS.join(', ')}") unless ACTIONS.include?(tool["action"])
    end
    return if errors.any?

    names = tool_names
    errors.add(:declaration, "declares a tool twice") if names.uniq.size != names.size
    taken = McpWorkspace::AGENT_TOOLS.keys + account.extension_installs.where.not(id: id).flat_map(&:tool_names)
    clash = names & taken
    errors.add(:declaration, "tool #{clash.first} is already taken in this workspace") if clash.any?
  end

  def outside_refs?(node)
    case node
    when Hash then node.any? { |key, value| (key == "$ref" && !value.to_s.start_with?("#")) || outside_refs?(value) }
    when Array then node.any? { outside_refs?(_1) }
    else false
    end
  end
end
