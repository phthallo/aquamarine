# The tools one user's AI can call in one workspace: every McpWorkspace tool,
# the tools of the workspace's extensions, ask_user, web_search when the user
# set up a search API, and the cached tools of
# each enabled, signed-in third-party server. A workspace or extension tool
# that writes, and every remote tool the user has not allowed to run without
# asking, is proposed to the user instead of run.
class Ai::Toolbox
  NAME_LIMIT = 64
  RESULT_LIMIT = 20_000
  ASK = "ask_user".freeze
  ASK_TOOL = {
    name: ASK,
    description: "Ask the user a question and stop until they answer. Use it when the request could mean more than one thing, " \
                 "such as which kind of record it concerns, instead of guessing. Give 2 to 5 short options they can pick with one click; " \
                 "they can also type their own answer.",
    input_schema: {
      type: "object",
      properties: {
        question: { type: "string", description: "One short question" },
        options: { type: "array", maxItems: 5, items: { type: "string", maxLength: 60 }, description: "Answers the user can pick" }
      },
      required: %w[question]
    }
  }.as_json.freeze
  WEB_SEARCH = "web_search".freeze
  WEB_SEARCH_SCHEMA = {
    type: "object",
    properties: {
      query: { type: "string", description: "What to search for" },
      count: { type: "integer", minimum: 1, maximum: WebSearchProvider::MAX_RESULTS, description: "How many results, 5 if left out" }
    },
    required: %w[query]
  }.as_json.freeze

  Tool = Struct.new(:name, :description, :input_schema, :write, :server, :remote_name, :extension, :extension_tool, keyword_init: true) do
    def remote? = server.present?

    # The name stored on an AiAction. Remote tools are keyed by server id, so
    # renaming a server never changes what an action calls, and a removed
    # server can never resolve to a workspace tool.
    def action_tool = remote? ? "#{server.id}__#{remote_name}" : name

    # The input reduced to the fields the tool declares, so what the user
    # reviews is everything that is sent or run.
    def sent_args(input)
      input = (input || {}).to_h.stringify_keys
      properties = input_schema.is_a?(Hash) && input_schema.stringify_keys["properties"]
      properties.is_a?(Hash) ? input.slice(*properties.keys.map(&:to_s)) : input
    end
  end

  def initialize(user, account)
    @user = user
    @account = account
  end

  def tools
    # Without a key ring the assistant cannot change encrypted notes or
    # events: undo would keep their old text in plain form. A new event is
    # sealed by the app when the user accepts it (Ai::Executor).
    @tools ||= workspace_tools.reject { Current.key_ring.nil? && sealed_core_write?(_1.name) } + search_tools + remote_tools
  end

  def definitions
    [ ASK_TOOL.symbolize_keys ] + tools.map { |t| { name: t.name, description: t.description, input_schema: t.input_schema } }
  end

  def find(name)
    tools.find { _1.name == name }
  end

  # A workspace or extension tool by name, without loading remote servers.
  def workspace_tool(name)
    workspace_tools.find { _1.name == name }
  end

  # Runs a tool now; only reads come here. Answers [text, error?].
  def call(tool, input)
    text, error = if tool.remote?
      (@sessions ||= {})[tool.server.id] ||= Ai::RemoteSession.new(tool.server)
      @sessions[tool.server.id].call(tool.remote_name, tool.sent_args(input))
    elsif tool.name == WEB_SEARCH
      web_search(tool.sent_args(input))
    else
      response = workspace.run(tool.name, tool.sent_args(input).symbolize_keys)
      [ response.content.map { _1[:text] }.join("\n"), response.error? ]
    end
    [ text.to_s.first(RESULT_LIMIT), error ]
  rescue Ai::RemoteSession::Error, WebSearchProvider::Error => e
    [ e.message, true ]
  end

  def workspace
    @workspace ||= McpWorkspace.new(@account, Session.new)
  end

  private

  def workspace_tools
    @workspace_tools ||= begin
      tools = McpWorkspace::AGENT_TOOLS.map do |name, tool|
        Tool.new(name: name, description: tool[:description], write: !read_scope?(tool[:scope]),
          input_schema: { type: "object", properties: tool[:properties], required: tool[:required] || [] }.as_json)
      end
      taken = tools.map(&:name).to_set << ASK << WEB_SEARCH
      McpWorkspace.extension_tools(@account).each do |name, (install, tool)|
        # Without a key ring (the in-app assistant) a proposed write would
        # store the record's text in plain form.
        next if install.encrypted?(tool["collection"]) && Current.key_ring.nil?
        next unless taken.add?(name)
        tools << Tool.new(name: name, description: "[#{install.name} extension] #{tool['description']}".first(1_000),
          input_schema: { "type" => "object" }.merge(McpWorkspace.extension_input(install, tool).as_json),
          write: !read_scope?(McpWorkspace.extension_scope(tool)), extension: install, extension_tool: tool)
      end
      tools
    end
  end

  # Anything that is not a read (write:*, publish:*, or a scope added later)
  # is proposed for the user to accept instead of run.
  def read_scope?(scope)
    scope.equal?(ApiScope::ANY_READ) || scope.to_s.start_with?("read:")
  end

  # Tools whose arguments or undo snapshot hold a note's body or an event's text.
  SEALED_TEXT_TOOLS = {
    "notes_create" => "pages", "notes_update" => "pages", "notes_publish" => "pages",
    "events_update" => "calendar_events", "events_delete" => "calendar_events"
  }.freeze

  def sealed_core_write?(name)
    collection = SEALED_TEXT_TOOLS[name]
    collection.present? && @account.core_install&.encrypted?(collection)
  end

  # The user's web search API, when they set one up. Searching only reads,
  # so it runs without asking.
  def search_tools
    return [] unless @user.web_search_provider
    [ Tool.new(name: WEB_SEARCH, write: false, input_schema: WEB_SEARCH_SCHEMA,
        description: "Search the web. Answers each result's title, URL and an excerpt. Use it for facts outside the workspace " \
                     "or newer than your training, and cite the URLs you used.") ]
  end

  def web_search(args)
    query = args["query"].to_s.strip
    return [ "Give a query to search for.", true ] if query.empty?
    results = @user.web_search_provider.search(query, count: args["count"] || 5)
    return [ "No results for #{query}.", false ] if results.empty?
    [ results.each_with_index.map { |r, i| "#{i + 1}. #{r.title}\n#{r.url}\n#{r.snippet}".strip }.join("\n\n"), false ]
  end

  def remote_tools
    taken = workspace_tools.map(&:name).to_set << ASK << WEB_SEARCH
    @user.remote_mcp_servers.enabled.ordered.select(&:authorized?).flat_map do |server|
      server.tool_list.filter_map do |tool|
        name = "#{server.slug}__#{tool['name']}".gsub(/[^A-Za-z0-9_-]/, "_").first(NAME_LIMIT)
        next unless taken.add?(name)
        Tool.new(name: name, description: "[#{server.name}] #{tool['description']}".first(1_000), input_schema: tool["input_schema"] || { "type" => "object" },
          write: !server.allowed_tool?(tool["name"]), server: server, remote_name: tool["name"])
      end
    end
  end
end
