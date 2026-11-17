require "test_helper"
require "mcp/client"
require "mcp/client/http"

class McpTest < ActionDispatch::IntegrationTest
  setup do
    @identity, @user, @account = create_workspace("mcp@example.com")
    @page = @account.pages.create!(title: "Plans", body: "# Plans\n\nShip the extension system.")
    @task = @account.tasks.create!(title: "Write the MCP test")
    @routine = @account.routines.create!(name: "Morning", steps_attributes: [ { name: "Coffee", estimated_seconds: 300 } ])
    @event = @account.calendar_events.create!(title: "Standup", starts_at: 1.day.from_now, ends_at: 1.day.from_now + 15.minutes)
  end

  def headers(scopes)
    token = @identity.sessions.create!(kind: "device", name: "MCP client", scopes: scopes).token
    { "Authorization" => "Bearer #{token}", "X-Aquamarine-Account" => @account.id, "Content-Type" => "application/json", "Accept" => "application/json, text/event-stream" }
  end

  def rpc(headers, method, params = {})
    post "/mcp", params: { jsonrpc: "2.0", id: 1, method: method, params: params }.to_json, headers: headers
    json
  end

  def arguments_for(tool)
    case tool
    when "notes_get", "notes_update" then { id: @page.id, title: "Plans" }
    # notes_publish comes before notes_unpublish in TOOLS, so there is a publication to take down.
    when "notes_publication_get", "notes_publish", "notes_unpublish" then { id: @page.id }
    when "notes_create" then { title: "From MCP", tags: [ "mcp" ] }
    when "tasks_get", "tasks_update", "tasks_complete", "tasks_reopen" then { id: @task.id }
    when "tasks_create" then { title: "From MCP" }
    when "routines_get", "routines_start" then { id: @routine.id }
    when "events_create" then { title: "From MCP", starts_at: "2026-11-06T09:00:00Z", ends_at: "2026-11-06T10:00:00Z" }
    when "events_update" then { id: @event.id, title: "Moved standup" }
    when "events_delete" then { id: @event.id }
    when "search" then { query: "plans" }
    else {}
    end
  end

  test "every tool refuses a token without its scope and answers with it" do
    McpWorkspace::TOOLS.each do |name, tool|
      scope = tool[:scope]
      without, with = scope.equal?(ApiScope::ANY_READ) ? [ ApiScope::ALL - ApiScope::READ, %w[read:tasks] ] : [ ApiScope::ALL - [ scope ], [ scope ] ]

      body = rpc(headers(without), "tools/call", { name: name, arguments: arguments_for(name) })
      assert_response :forbidden, name
      assert_includes body["scopes"], with.first, name

      body = rpc(headers(with), "tools/call", { name: name, arguments: arguments_for(name) })
      assert_response :success, name
      assert_nil body["error"], name
      assert_equal false, body.dig("result", "isError"), "#{name}: #{body.dig('result', 'content')}"
    end
  end

  test "a client's write is listed in the app and can be undone there" do
    body = rpc(headers(%w[write:calendar]), "tools/call", { name: "events_update", arguments: { id: @event.id, title: "Moved standup" } })
    assert_equal "Moved standup", body.dig("result", "structuredContent", "title")
    assert_equal "Moved standup", @event.reload.title

    app = device_headers(@identity, @account)
    get api_v1_ai_actions_path, headers: app
    change = json.sole
    assert_equal [ "MCP client", true ], [ change["client"], change["undoable"] ]

    post undo_api_v1_ai_action_path(change["id"]), headers: app
    assert_equal "undone", json["status"]
    assert_equal "Standup", @event.reload.title
  end

  test "tools/list shows a token only the tools it can call" do
    names = rpc(headers(%w[read:tasks]), "tools/list")["result"]["tools"].map { _1["name"] }
    assert_equal %w[search tasks_get tasks_list], names.sort

    names = rpc(headers(nil), "tools/list")["result"]["tools"].map { _1["name"] }
    assert_equal McpWorkspace::TOOLS.keys.sort, names.sort

    templates = rpc(headers(%w[read:tasks]), "resources/templates/list")["result"]["resourceTemplates"].map { _1["name"] }
    assert_equal %w[tasks], templates
  end

  test "a token bound to one workspace cannot name another" do
    other = Account.create!(name: "Second", timezone: "UTC", onboarded_at: Time.current)
    other.add_member(@user, role: :owner)
    bound = headers(%w[read:tasks])
    Session.find_by!(token: bound["Authorization"].delete_prefix("Bearer ")).update!(account: @account)

    rpc(bound.merge("X-Aquamarine-Account" => other.id), "tools/list")
    assert_response :forbidden
    rpc(bound.except("X-Aquamarine-Account"), "tools/call", { name: "tasks_get", arguments: { id: @task.id } })
    assert_response :success
  end

  test "resources need the read scope of their family" do
    uris = { "notes" => @page.id, "tasks" => @task.id, "routines" => @routine.id }
    uris.each do |family, id|
      uri = "aquamarine://#{family}/#{id}"
      rpc(headers(ApiScope::ALL - [ "read:#{family}" ]), "resources/read", { uri: uri })
      assert_response :forbidden, family

      body = rpc(headers([ "read:#{family}" ]), "resources/read", { uri: uri })
      assert_response :success, family
      assert_equal id, JSON.parse(body["result"]["contents"].first["text"])["id"], family
    end

    body = rpc(headers(%w[read:notes]), "resources/read", { uri: "aquamarine://notes/#{@task.id}" })
    assert_response :success
    assert body["error"], "unknown resource is a JSON-RPC error"

    assert_equal [], rpc(headers(%w[read:tasks]), "resources/list")["result"]["resources"]
    assert_equal [ "aquamarine://notes/#{@page.id}" ], rpc(headers(%w[read:notes]), "resources/list")["result"]["resources"].map { _1["uri"] }
  end

  test "publishing and unpublishing through MCP need the same confirmations as the API" do
    @account.pages.create!(title: "Salaries", body: "private")
    @page.update!(body: "See [[Salaries]].")
    full = headers(nil)
    call = ->(name, args) { rpc(full, "tools/call", { name: name, arguments: args })["result"] }

    check = call.("notes_publication_get", { id: @page.id })["structuredContent"]
    assert_nil check["publication"]
    assert_equal [ [ "Salaries", "private" ] ], check["check"].map { [ _1["title"], _1["reason"] ] }

    refused = call.("notes_publish", { id: @page.id })
    assert refused["isError"]
    assert_includes refused["content"].first["text"], "Salaries"
    assert_nil @page.reload.publication

    published = call.("notes_publish", { id: @page.id, confirm: true, password: "open sesame" })
    assert_not published["isError"]
    assert @page.reload.publication.live?
    assert @page.publication.protected?

    linker = @account.pages.create!(title: "Index", body: "Start at [[Plans]].")
    Publication.publish!(linker, by: @user)
    refused = call.("notes_unpublish", { id: @page.id })
    assert refused["isError"]
    assert_includes refused["content"].first["text"], linker.publication.path
    assert @page.publication.reload.live?

    assert_not call.("notes_unpublish", { id: @page.id, confirm_takedown: true })["isError"]
    assert_equal "unpublished", @page.publication.reload.takedown_reason
  end

  test "a registered extension's declared tools are MCP tools behind the extensions scopes" do
    manifest = JSON.parse(Rails.root.join("community/recipes/manifest.json").read)
    @account.extension_installs.create!(extension_id: "recipes", name: manifest["name"], version: manifest["version"],
      declaration: manifest.slice("collections", "tools"))

    assert_equal %w[recipes_get recipes_list], rpc(headers(%w[read:extensions]), "tools/list")["result"]["tools"].map { _1["name"] }.grep(/recipes/).sort
    assert_empty rpc(headers(%w[read:notes]), "tools/list")["result"]["tools"].map { _1["name"] }.grep(/recipes/)

    recipe = { name: "Toast", steps: [ { instruction: "toast", ingredients: [ { amount: 2, unit: "slices", food: "bread" } ] } ] }
    rpc(headers(%w[read:extensions]), "tools/call", { name: "recipes_import", arguments: recipe })
    assert_response :forbidden

    body = rpc(headers(%w[write:extensions]), "tools/call", { name: "recipes_import", arguments: recipe })
    assert_equal false, body.dig("result", "isError"), body.dig("result", "content").to_s
    assert_equal "Toast", @account.extension_records.sole.payload["name"]

    body = rpc(headers(%w[write:extensions]), "tools/call", { name: "recipes_import", arguments: recipe.merge(servings: "two") })
    assert body["error"] || body.dig("result", "isError"), "a recipe that breaks the schema is refused"
    assert_equal 1, @account.extension_records.count

    move = manifest["tools"].find { _1["name"] == "update" }.merge("name" => "move")
    shadow = @account.extension_installs.build(extension_id: "notes", name: "Shadow", version: manifest["version"],
      declaration: { "collections" => manifest["collections"], "tools" => [ move ] })
    assert_not shadow.valid?, "an extension cannot take the AI's notes_move"
  end

  test "a browser session does not sign in and GET is refused" do
    sign_in_as(@identity)
    post "/mcp", params: { jsonrpc: "2.0", id: 1, method: "ping" }.to_json, headers: { "Content-Type" => "application/json" }
    assert_response :unauthorized

    get "/mcp", headers: headers(nil)
    assert_response :method_not_allowed
  end

  test "an MCP client works the workspace through a session" do
    stub_request(:any, %r{\Ahttp://aquamarine\.test/}).to_rack(Rails.application)
    token = @identity.sessions.create!(kind: "device", name: "Claude Code", scopes: %w[read:notes read:tasks write:tasks]).token
    client = MCP::Client.new(transport: MCP::Client::HTTP.new(url: "http://aquamarine.test/mcp",
      headers: { "Authorization" => "Bearer #{token}", "X-Aquamarine-Account" => @account.id }))

    client.connect
    assert_equal "aquamarine", client.server_implementation["name"]
    assert_equal %w[notes_get notes_list notes_publication_get search tasks_complete tasks_create tasks_get tasks_list tasks_reopen tasks_update], client.tools.map(&:name).sort

    result = client.call_tool(name: "tasks_create", arguments: { title: "Review the MCP slice", due_on: "2026-11-05", tags: [ "review" ], record_refs: [ "people/ada-1", "aquamarine/note-#{@page.id}" ] })
    created = result.dig("result", "structuredContent")
    assert_equal "Review the MCP slice", created["title"]
    assert_equal [ "people/ada-1", "aquamarine/note-#{@page.id}" ], created["record_refs"]
    assert_equal [ "review" ], @account.tasks.find(created["id"]).tags.map(&:name)

    contents = client.read_resource(uri: "aquamarine://notes/#{@page.id}")
    assert_includes contents.first["text"], "Ship the extension system"

    error = assert_raises(MCP::Client::RequestHandlerError) { client.call_tool(name: "notes_create", arguments: { title: "Not allowed" }) }
    assert_match(/403|forbidden|write:notes/i, error.message)
    assert_not @account.pages.exists?(title: "Not allowed")
  end
end
