# The tools one user's AI can call in one workspace: every McpWorkspace tool,
# plus the cached tools of each enabled, signed-in third-party server. A
# workspace tool that writes, and every remote tool the user has not allowed
# to run without asking, is proposed to the user instead of run.
class Ai::Toolbox
  NAME_LIMIT = 64
  RESULT_LIMIT = 20_000

  Tool = Struct.new(:name, :description, :input_schema, :write, :server, :remote_name, keyword_init: true) do
    def remote? = server.present?

    # The name stored on an AiAction. Remote tools are keyed by server id, so
    # renaming a server never changes what an action calls, and a removed
    # server can never resolve to a workspace tool.
    def action_tool = remote? ? "#{server.id}__#{remote_name}" : name
  end

  def initialize(user, account)
    @user = user
    @account = account
  end

  def tools
    @tools ||= workspace_tools + remote_tools
  end

  def definitions
    tools.map { |t| { name: t.name, description: t.description, input_schema: t.input_schema } }
  end

  def find(name)
    tools.find { _1.name == name }
  end

  # Runs a tool now; only reads come here. Answers [text, error?].
  def call(tool, input)
    text, error = if tool.remote?
      (@sessions ||= {})[tool.server.id] ||= Ai::RemoteSession.new(tool.server)
      @sessions[tool.server.id].call(tool.remote_name, self.class.sent_args(tool, input))
    else
      response = workspace.run(tool.name, self.class.workspace_args(tool.name, input))
      [ response.content.map { _1[:text] }.join("\n"), response.error? ]
    end
    [ text.to_s.first(RESULT_LIMIT), error ]
  rescue Ai::RemoteSession::Error => e
    [ e.message, true ]
  end

  def workspace
    @workspace ||= McpWorkspace.new(@account, Session.new)
  end

  # The model's input reduced to the tool's declared fields, keyed as
  # McpWorkspace#run expects.
  def self.workspace_args(name, input)
    allowed = McpWorkspace::AGENT_TOOLS.fetch(name)[:properties].keys.map(&:to_s)
    (input || {}).to_h.slice(*allowed).transform_keys(&:to_sym)
  end

  # The arguments as they will be sent: only the fields the tool declares, so
  # what the user reviews is everything that leaves.
  def self.sent_args(tool, input)
    input = (input || {}).to_h.stringify_keys
    return workspace_args(tool.name, input).stringify_keys unless tool.remote?
    properties = tool.input_schema.is_a?(Hash) && tool.input_schema.stringify_keys["properties"]
    properties.is_a?(Hash) ? input.slice(*properties.keys.map(&:to_s)) : input
  end

  private

  def workspace_tools
    McpWorkspace::AGENT_TOOLS.map do |name, tool|
      Tool.new(name: name, description: tool[:description], write: tool[:scope].is_a?(String) && tool[:scope].start_with?("write:"),
        input_schema: { type: "object", properties: tool[:properties], required: tool[:required] || [] }.as_json)
    end
  end

  def remote_tools
    taken = McpWorkspace::AGENT_TOOLS.keys.to_set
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
