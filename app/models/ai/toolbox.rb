# The tools one user's AI can call in one workspace: every McpWorkspace tool,
# the tools of the workspace's extensions, ask_user, and the cached tools of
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
    @tools ||= workspace_tools + remote_tools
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
    else
      response = workspace.run(tool.name, tool.sent_args(input).symbolize_keys)
      [ response.content.map { _1[:text] }.join("\n"), response.error? ]
    end
    [ text.to_s.first(RESULT_LIMIT), error ]
  rescue Ai::RemoteSession::Error => e
    [ e.message, true ]
  end

  def workspace
    @workspace ||= McpWorkspace.new(@account, Session.new)
  end

  private

  def workspace_tools
    @workspace_tools ||= begin
      tools = McpWorkspace::AGENT_TOOLS.map do |name, tool|
        Tool.new(name: name, description: tool[:description], write: tool[:scope].is_a?(String) && tool[:scope].start_with?("write:"),
          input_schema: { type: "object", properties: tool[:properties], required: tool[:required] || [] }.as_json)
      end
      taken = tools.map(&:name).to_set << ASK
      McpWorkspace.extension_tools(@account).each do |name, (install, tool)|
        next unless taken.add?(name)
        tools << Tool.new(name: name, description: "[#{install.name} extension] #{tool['description']}".first(1_000),
          input_schema: { "type" => "object" }.merge(McpWorkspace.extension_input(install, tool).as_json),
          write: McpWorkspace.extension_scope(tool).start_with?("write:"), extension: install, extension_tool: tool)
      end
      tools
    end
  end

  def remote_tools
    taken = workspace_tools.map(&:name).to_set << ASK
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
