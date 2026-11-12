# The MCP server for one workspace and one token. Every tool names the
# ApiScope it needs; McpController refuses a call whose scope the token lacks
# before the message reaches the server, and `tools/list` shows a token only
# the tools it can call. Resources are read through `aquamarine://` URIs.
class McpWorkspace
  URI_PREFIX = "aquamarine://"

  TEXT = { type: "string" }.freeze
  ID = { type: "string", description: "The record's id" }.freeze
  TAGS = { type: "array", items: { type: "string" }, description: "Tag names; replaces the record's tags" }.freeze
  RECORD_REFS = { type: "array", maxItems: RecordRefs::LIMIT, items: { type: "string" },
                  description: "Linked records, each \"<extension id>/<record id>\" (for example a person from the People extension, or \"aquamarine/note-<id>\" for a note); replaces the record's links" }.freeze

  TASK_FIELDS = {
    title: TEXT, notes: { type: "string", description: "Markdown" }, priority: { type: "integer", minimum: 0, maximum: 3 },
    due_on: { type: "string", description: "YYYY-MM-DD" }, scheduled_at: { type: "string", description: "ISO 8601 time" },
    duration_minutes: { type: "integer" }, project_id: ID, page_id: ID, parent_id: ID, tags: TAGS, record_refs: RECORD_REFS
  }.freeze

  PAGE_FIELDS = { title: TEXT, body: { type: "string", description: "Markdown; Obsidian frontmatter is kept" }, parent_id: ID, tags: TAGS }.freeze

  PUBLICATION_FIELDS = {
    display: { type: "object", description: "What the public page shows; each key is true or false",
               properties: Publication::DISPLAY.index_with { { type: "boolean" } } },
    password: { type: "string", description: "4 to 72 characters; an empty string removes it" },
    expires_at: { type: "string", description: "ISO 8601 time; an empty string clears it" },
    slug: { type: "string", description: "Lowercase a-z, 0-9 and dashes, 3 to 80 characters; the old address redirects here" },
    domain_id: { type: "string", description: "A verified custom domain's id; an empty string is the main address" }
  }.freeze

  EVENT_FIELDS = {
    title: TEXT, starts_at: { type: "string", description: "ISO 8601 time" }, ends_at: { type: "string", description: "ISO 8601 time" },
    all_day: { type: "boolean" }, location: TEXT, meeting_url: TEXT, tags: TAGS, record_refs: RECORD_REFS
  }.freeze

  TOOLS = {
    "notes_list" => { scope: "read:notes", description: "List active notes, newest first, without bodies. `query` searches titles and bodies.",
                      properties: { query: TEXT, limit: { type: "integer", minimum: 1, maximum: 200 } } },
    "notes_get" => { scope: "read:notes", description: "A note with its body, tags and links.", properties: { id: ID }, required: %w[id] },
    "notes_create" => { scope: "write:notes", description: "Create a note.", properties: PAGE_FIELDS, required: %w[title] },
    "notes_update" => { scope: "write:notes", description: "Change a note's title, body, parent or tags.", properties: { id: ID }.merge(PAGE_FIELDS), required: %w[id] },
    "notes_publication_get" => { scope: "read:notes",
                                 description: "A note's publication, or null, and the links that would not work for visitors if it were published now.",
                                 properties: { id: ID }, required: %w[id] },
    "notes_publish" => { scope: "publish:notes",
                         description: "Publish a note, or republish it with its current text. Keeps the URL and settings. When links would not work for visitors it fails with the list; call again with `confirm: true` to publish anyway.",
                         properties: { id: ID, confirm: { type: "boolean" } }.merge(PUBLICATION_FIELDS), required: %w[id] },
    "notes_unpublish" => { scope: "publish:notes",
                           description: "Take a published note offline. When other published notes link to it, it fails with their list; call again with `confirm_takedown: true`.",
                           properties: { id: ID, confirm_takedown: { type: "boolean" } }, required: %w[id] },
    "tasks_list" => { scope: "read:tasks", description: "List top-level tasks. `status` is inbox, planned or done; `date` lists the tasks scheduled on a day.",
                      properties: { status: { type: "string", enum: Task::STATUSES }, date: { type: "string", description: "YYYY-MM-DD" } } },
    "tasks_get" => { scope: "read:tasks", description: "A task with its subtasks.", properties: { id: ID }, required: %w[id] },
    "tasks_create" => { scope: "write:tasks", description: "Create a task.", properties: TASK_FIELDS, required: %w[title] },
    "tasks_update" => { scope: "write:tasks", description: "Change a task's fields.", properties: { id: ID }.merge(TASK_FIELDS), required: %w[id] },
    "tasks_complete" => { scope: "write:tasks", description: "Mark a task done.", properties: { id: ID }, required: %w[id] },
    "tasks_reopen" => { scope: "write:tasks", description: "Reopen a done task.", properties: { id: ID }, required: %w[id] },
    "routines_list" => { scope: "read:routines", description: "List active routines with their steps.", properties: {} },
    "routines_get" => { scope: "read:routines", description: "A routine with its steps and the id of its running run.", properties: { id: ID }, required: %w[id] },
    "routines_start" => { scope: "write:routines", description: "Start a routine, or answer the run already going.",
                          properties: { id: ID, finish_by: { type: "string", description: "ISO 8601 time to finish by" } }, required: %w[id] },
    "events_list" => { scope: "read:calendar", description: "List calendar events overlapping a range of days, 14 days from today by default.",
                       properties: { from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD, inclusive" } } },
    "events_create" => { scope: "write:calendar", description: "Create a calendar event.", properties: EVENT_FIELDS, required: %w[title starts_at ends_at] },
    "events_update" => { scope: "write:calendar", description: "Change or reschedule a calendar event.", properties: { id: ID }.merge(EVENT_FIELDS), required: %w[id] },
    "events_delete" => { scope: "write:calendar", description: "Delete a calendar event.", properties: { id: ID }, required: %w[id] },
    "search" => { scope: ApiScope::ANY_READ, description: "Search notes, tasks, projects and routines; only the families the token can read are searched.",
                  properties: { query: TEXT }, required: %w[query] }
  }.freeze

  # Only the in-app AI runs these, and only after the user accepts each
  # write; the /mcp endpoint and its tokens never see them.
  AI_TOOLS = {
    "notes_move" => { scope: "write:notes", description: "Move a page or folder into a folder or section, or to the top level when `parent_id` is null.",
                      properties: { id: ID, parent_id: { type: %w[string null], description: "The new parent's id, or null for the top level" },
                                    position: { type: "integer", minimum: 0 } }, required: %w[id parent_id] },
    "notes_archive" => { scope: "write:notes", description: "Archive a page or folder. A folder's pages move up to where the folder was.",
                         properties: { id: ID }, required: %w[id] }
  }.freeze

  AGENT_TOOLS = TOOLS.merge(AI_TOOLS).freeze

  RESOURCES = { "notes" => "read:notes", "tasks" => "read:tasks", "routines" => "read:routines" }.freeze

  TOOL_CLASSES = TOOLS.to_h do |name, tool|
    klass = MCP::Tool.define(name: name, description: tool[:description],
      input_schema: { properties: tool[:properties], required: tool[:required] || [] }) do |server_context:, **args|
      server_context[:workspace].call(name, args)
    end
    [ name, klass ]
  end.freeze

  TEMPLATES = RESOURCES.keys.map do |family|
    MCP::ResourceTemplate.define(uri_template: "#{URI_PREFIX}#{family}/{id}", name: family, mime_type: "application/json",
      description: "One #{family.singularize} as JSON, the same shape the REST API answers.")
  end.freeze

  # The scope an extension tool needs: reading for list and get, writing
  # for the rest.
  def self.extension_scope(tool)
    ExtensionInstall::READ_ACTIONS.include?(tool["action"]) ? "read:extensions" : "write:extensions"
  end

  # Extension tools of the workspace by MCP name: [install, tool].
  def self.extension_tools(account)
    account.extension_installs.order(:extension_id).each_with_object({}) do |install, tools|
      install.tools.each { |tool| tools[install.tool_name(tool)] = [ install, tool ] }
    end
  end

  def self.extension_input(install, tool)
    schema = install.schema_for(tool["collection"])
    case tool["action"]
    when "list" then { properties: { query: { type: "string", description: "Text any field contains" },
      filter: { type: "object", description: "Keep records whose fields contain these values; a list matches when it holds every item" },
      limit: { type: "integer", minimum: 1, maximum: ExtensionRecord::LIST_LIMIT },
      offset: { type: "integer", minimum: 0, description: "Matching records to skip, for the next page" } } }
    when "get", "delete" then { properties: { id: ID }, required: %w[id] }
    when "create" then schema
    when "update" then schema.except("required").merge("properties" => { "id" => ID }.merge(schema["properties"] || {}), "required" => %w[id])
    end
  end

  # The scopes a parsed JSON-RPC message needs from `session`, or nil when it
  # has them. A message the server will refuse anyway (unknown tool, unknown
  # URI) needs none.
  def self.denial(message, session, account)
    return if session.full?
    params = message[:params].is_a?(Hash) ? message[:params] : {}
    case message[:method]
    when "tools/call"
      name = params[:name].to_s
      scope = TOOLS.dig(name, :scope) || extension_tools(account)[name]&.then { extension_scope(_1.last) } or return
      if scope.equal?(ApiScope::ANY_READ)
        { error: "a read scope is required", scopes: ApiScope::READ } unless session.allows_any?(ApiScope::READ)
      elsif !session.allows?(scope)
        { error: "scope #{scope} required", scopes: [ scope ] }
      end
    when "resources/read"
      scope = RESOURCES[params[:uri].to_s.delete_prefix(URI_PREFIX).split("/").first] or return
      { error: "scope #{scope} required", scopes: [ scope ] } unless session.allows?(scope)
    end
  end

  def initialize(account, session)
    @account = account
    @session = session
  end

  def server
    server = MCP::Server.new(name: "aquamarine", title: @account.name, version: "1",
      instructions: "Notes, tasks, routines and extension records of the Aquamarine workspace \"#{@account.name}\". Dates are in #{@account.timezone}.",
      tools: TOOL_CLASSES.select { |name, _| allowed?(TOOLS[name][:scope]) }.values + extension_tool_classes,
      resource_templates: TEMPLATES.select { |t| allowed?(RESOURCES[t.name_value]) }, server_context: { workspace: self })
    server.resources_list_handler { |_params| list_resources }
    server.resources_read_handler { |params| read_resource(params[:uri].to_s) }
    server
  end

  # A tool call from an MCP client. A write goes through Ai::Executor, so it
  # is recorded with what undo needs and the user can take it back in the app.
  def call(name, args)
    user = @session.identity.user
    tool = Ai::Toolbox.new(user, @account).workspace_tool(name)
    return run(name, args) unless tool&.write
    return call_encrypted(name, args, tool, user) if tool.extension&.encrypted?(tool.extension_tool["collection"]) || sealed_tool?(name)

    args = tool.sent_args(args)
    action = AiAction.create!(user: user, account: @account, session: @session, client: @session.name.presence || "MCP client",
      tool: name, arguments: args, summary: Ai::Summary.for(tool, args, @account))
    executor = Ai::Executor.new(action)
    executor.apply!
    executor.response || failure(action.error || "failed")
  end

  # A write to an end-to-end encrypted collection skips the undo log, which
  # would keep the arguments, a summary naming the record, and the old data
  # in plain text. The change list shows only which tool ran on which id.
  def call_encrypted(name, args, tool, user)
    response = run(name, args)
    unless response.error?
      id = args[:id] || response.structured_content&.dig(:id) || response.structured_content&.dig("id")
      AiAction.create!(user: user, account: @account, session: @session, client: @session.name.presence || "MCP client",
        tool: name, arguments: { "id" => id }.compact, status: "applied", applied_at: Time.current,
        summary: tool.extension ? "#{tool.extension.name}: #{tool.extension_tool['name'].tr('_', ' ')} (end-to-end encrypted record)" : "#{name.tr('_', ' ')} (end-to-end encrypted)")
    end
    response
  end

  # A note or event write while pages or calendar events are end-to-end
  # encrypted, whose undo snapshot would hold their text in plain.
  def sealed_tool?(name)
    collection = name.start_with?("notes_") ? "pages" : name.start_with?("events_") ? "calendar_events" : nil
    collection && @account.core_install&.encrypted?(collection)
  end

  # `sealed`: an event's id, ciphertext and key_version, encrypted by the app
  # when the user accepted the AI's events_create on an encrypted calendar.
  def run(name, args, sealed: nil)
    if (install, tool = extension_tools[name])
      return answer(run_extension(install, tool, args))
    end

    result = case name
    when "notes_list"
      scope = @account.pages.active.includes(:tags)
      limit = (args[:limit] || 50).to_i.clamp(1, 200)
      pages = args[:query].present? ? Page.matching(scope, args[:query], limit) : scope.recent.limit(limit)
      pages.map { serialize(_1).except(:body, :ciphertext) }
    when "notes_get" then serialize(@account.pages.find(args[:id]))
    when "notes_create" then serialize(@account.pages.create!(page_attrs(args)))
    when "notes_update"
      page = @account.pages.find(args[:id])
      page.update!(page_attrs(args))
      serialize(page)
    when "notes_publication_get"
      page = @account.pages.find(args[:id])
      { publication: page.publication && serialize(page.publication), check: Publication.check(page) }
    when "notes_publish"
      access = args.slice(:password, :expires_at, :slug, :domain_id)
      serialize(Publication.publish_checked!(@account.pages.find(args[:id]), by: Current.user, confirm: args[:confirm], display: args[:display], access: access))
    when "notes_unpublish"
      publication = @account.pages.find(args[:id]).publication or raise ActiveRecord::RecordNotFound
      serialize(publication.unpublish!(args[:confirm_takedown]))
    when "notes_move"
      page = @account.pages.find(args[:id])
      parent_id = args[:parent_id].present? ? @account.pages.find(args[:parent_id]).id : nil
      attrs = { parent_id: parent_id }
      attrs[:position] = args[:position] if args[:position]
      page.update!(attrs)
      serialize(page).except(:body, :ciphertext)
    when "notes_archive" then serialize(@account.pages.find(args[:id]).tap(&:archive!)).except(:body, :ciphertext)
    when "events_list"
      from = args[:from].present? ? Date.parse(args[:from]) : Time.zone.today
      to = args[:to].present? ? Date.parse(args[:to]) : from + 13
      @account.calendar_events.includes(:tags).occurring(from.beginning_of_day, (to + 1).beginning_of_day).first(500).map { serialize(_1) }
    when "events_create" then serialize(sealed ? create_sealed_event(args, sealed) : @account.calendar_events.create!(event_attrs(args)))
    when "events_update"
      event = @account.calendar_events.find(args[:id])
      event.update!(event_attrs(args))
      serialize(event)
    when "events_delete" then serialize(@account.calendar_events.find(args[:id]).tap(&:destroy!))
    when "tasks_list"
      scope = @account.tasks.roots.includes(:tags)
      scope = scope.where(status: args[:status]) if args[:status].present?
      scope = scope.scheduled_on(Date.parse(args[:date])) if args[:date].present?
      scope.ordered.limit(500).map { serialize(_1) }
    when "tasks_get"
      task = @account.tasks.find(args[:id])
      serialize(task).merge(subtasks: task.subtasks.map { serialize(_1) })
    when "tasks_create" then serialize(@account.tasks.create!(task_attrs(args)))
    when "tasks_update"
      task = @account.tasks.find(args[:id])
      task.update!(task_attrs(args))
      serialize(task)
    when "tasks_complete" then serialize(@account.tasks.find(args[:id]).tap(&:complete!))
    when "tasks_reopen" then serialize(@account.tasks.find(args[:id]).tap(&:reopen!))
    when "routines_list" then Routine.with_predictions(@account.routines.active.ordered).map { serialize(_1) }
    when "routines_get"
      routine = @account.routines.find(args[:id])
      serialize(routine).merge(running_run_id: routine.running_run&.id)
    when "routines_start"
      routine = @account.routines.find(args[:id])
      finish_by = args[:finish_by].present? ? Time.zone.parse(args[:finish_by]) : nil
      serialize(routine.running_run || routine.start!(finish_by: finish_by))
    when "search" then search(args[:query].to_s)
    end
    answer(result)
  rescue ActiveRecord::RecordNotFound
    failure("not found")
  rescue Publication::LinksNeedConfirming => e
    failure(e.message, items: e.items)
  rescue Publication::ConfirmationNeeded => e
    failure(e.message, **e.details)
  rescue ActiveRecord::RecordInvalid => e
    failure(e.record.errors.full_messages.to_sentence)
  rescue ActiveRecord::RecordNotUnique
    failure("a record with that id already exists")
  rescue ArgumentError, Date::Error, ExtensionRecord::Locked => e
    failure(e.message)
  end

  private

  def extension_tools
    @extension_tools ||= self.class.extension_tools(@account)
  end

  def extension_tool_classes
    extension_tools.filter_map do |name, (install, tool)|
      next unless allowed?(self.class.extension_scope(tool))
      MCP::Tool.define(name: name, description: "#{install.name}: #{tool['description']}", input_schema: self.class.extension_input(install, tool)) do |server_context:, **args|
        server_context[:workspace].call(name, args)
      end
    end
  end

  def run_extension(install, tool, args)
    collection = tool["collection"]
    # A token that carries keys reaches only the collections it has keys for.
    holds = install.encrypted?(collection) && Current.key_ring&.holds?(install.extension_id, collection, install.key_version(collection))
    if (install.encrypted?(collection) || Current.key_ring) && !holds
      raise ExtensionRecord::Locked, "this token does not carry the key for #{install.extension_id}'s #{collection}"
    end
    records = install.records(collection)
    data = args.except(:id).deep_stringify_keys
    case tool["action"]
    when "list" then ExtensionRecord.search(records, query: args[:query], filter: args[:filter], limit: args[:limit], offset: args[:offset]).map { serialize(_1) }
    when "get" then serialize(records.find(args[:id]))
    when "create" then serialize(records.create!(payload: data))
    when "update"
      record = records.find(args[:id])
      record.update!(payload: record.payload.merge(data).compact)
      serialize(record)
    when "delete"
      records.find(args[:id]).destroy!
      { deleted: args[:id] }
    end
  end

  def allowed?(scope)
    scope.equal?(ApiScope::ANY_READ) ? @session.allows_any?(ApiScope::READ) : @session.allows?(scope)
  end

  def list_resources
    return [] unless allowed?("read:notes")
    @account.pages.active.recent.limit(200).map do |page|
      MCP::Resource.new(uri: "#{URI_PREFIX}notes/#{page.id}", name: page.title, mime_type: "application/json")
    end
  end

  def read_resource(uri)
    family, id = uri.delete_prefix(URI_PREFIX).split("/", 2)
    record = case family
    when "notes" then @account.pages.find(id)
    when "tasks" then @account.tasks.find(id)
    when "routines" then @account.routines.find(id)
    else raise ActiveRecord::RecordNotFound
    end
    [ { uri: uri, mimeType: "application/json", text: JSON.pretty_generate(serialize(record).as_json) } ]
  rescue ActiveRecord::RecordNotFound
    raise MCP::Server::RequestHandlerError.new("no resource at #{uri}", { uri: uri }, error_type: :invalid_params)
  end

  def search(query)
    {
      pages: allowed?("read:notes") ? Page.matching(@account.pages.active.includes(:tags), query, 20).map { serialize(_1).except(:body, :ciphertext) } : [],
      tasks: allowed?("read:tasks") ? @account.tasks.includes(:tags).search(query).order(status: :asc, updated_at: :desc).limit(20).map { serialize(_1) } : [],
      projects: allowed?("read:projects") ? @account.projects.active.where("name ILIKE ?", "%#{Project.sanitize_sql_like(query)}%").map { serialize(_1) } : [],
      routines: allowed?("read:routines") ? @account.routines.active.where("name ILIKE ?", "%#{Routine.sanitize_sql_like(query)}%").map { serialize(_1) } : []
    }
  end

  def page_attrs(args)
    attrs = args.slice(:title, :body)
    attrs[:parent_id] = @account.pages.find(args[:parent_id]).id if args[:parent_id].present?
    attrs[:tag_names] = Array(args[:tags]).join(",") if args.key?(:tags)
    attrs
  end

  def task_attrs(args)
    attrs = args.slice(:title, :notes, :priority, :due_on, :scheduled_at, :duration_minutes)
    attrs[:project_id] = @account.projects.find(args[:project_id]).id if args[:project_id].present?
    attrs[:page_id] = @account.pages.find(args[:page_id]).id if args[:page_id].present?
    attrs[:parent_id] = @account.tasks.find(args[:parent_id]).id if args[:parent_id].present?
    attrs[:tag_names] = Array(args[:tags]).join(",") if args.key?(:tags)
    attrs[:record_refs] = RecordRefs.from_param(args[:record_refs]) if args.key?(:record_refs)
    attrs
  end

  def create_sealed_event(args, sealed)
    event = @account.calendar_events.new(event_attrs(args.except(*CalendarEvent.sealed_fields.map(&:to_sym))).merge(id: sealed[:id]))
    event.assign_ciphertext(sealed[:ciphertext], sealed[:key_version])
    event.save!
    event
  end

  def event_attrs(args)
    attrs = args.slice(:title, :all_day, :location, :meeting_url)
    %i[starts_at ends_at].each do |key|
      next unless args[key].present?
      attrs[key] = Time.zone.parse(args[key].to_s) or raise ArgumentError, "#{key} is not a time"
    end
    attrs[:tag_names] = Array(args[:tags]).join(",") if args.key?(:tags)
    attrs[:record_refs] = RecordRefs.from_param(args[:record_refs]).join(",") if args.key?(:record_refs)
    attrs
  end

  def serialize(record)
    Api::V1::Serializer.serialize(record)
  end

  def answer(result)
    data = result.as_json
    MCP::Tool::Response.new([ { type: "text", text: JSON.pretty_generate(data) } ], structured_content: data.is_a?(Hash) ? data : { items: data })
  end

  def failure(message, **details)
    text = details.empty? ? message : "#{message}\n#{JSON.pretty_generate(details.as_json)}"
    MCP::Tool::Response.new([ { type: "text", text: text } ], error: true)
  end
end
