require "test_helper"

class AiRunsTest < ActionDispatch::IntegrationTest
  OPENAI = "https://llm.example.com/v1/chat/completions".freeze
  ANTHROPIC = "https://api.anthropic.com/v1/messages".freeze

  setup do
    @identity, @user, @account = create_workspace("runs@aquamarine.test")
    @user.update!(ai_enabled: true)
    @headers = device_headers(@identity, @account)
  end

  test "reads run at once, writes wait for the user, and an accepted change can be undone" do
    @user.ai_providers.create!(name: "Local", kind: "openai", base_url: "https://llm.example.com/v1", model: "llama3", selected: true)
    task = as_account(@account) { @account.tasks.create!(title: "Write report") }
    stub_request(:post, OPENAI).to_return(
      openai(tool_calls: [ call("c1", "tasks_list", {}) ]),
      openai(tool_calls: [ call("c2", "tasks_create", { title: "Book flights", due_on: "2026-11-20" }), call("c3", "tasks_update", { id: task.id, title: "Write the report" }) ]),
      openai(content: "I proposed two changes.")
    )

    post api_v1_ai_runs_path, headers: @headers, params: { prompt: "plan my trip" }, as: :json
    assert_response :accepted
    assert_equal "running", json["status"]
    assert_not_requested :post, OPENAI
    perform_enqueued_jobs
    get api_v1_ai_run_path(json["id"]), headers: @headers
    assert_equal "I proposed two changes.", json["reply"]
    assert_requested(:post, OPENAI, at_least_times: 1) { |req| JSON.parse(req.body)["messages"].any? { _1["role"] == "tool" && _1["content"].include?("Write report") } }

    create, update = json["actions"]
    assert_equal [ "proposed", "proposed" ], [ create["status"], update["status"] ]
    assert_equal "Create task “Book flights” on 2026-11-20", create["summary"]
    assert_not @account.tasks.exists?(title: "Book flights")
    assert_equal "Write report", task.reload.title

    post apply_api_v1_ai_action_path(create["id"]), headers: @headers
    assert_equal "applied", json["status"]
    post apply_api_v1_ai_action_path(update["id"]), headers: @headers
    assert_equal "Write the report", task.reload.title
    post apply_api_v1_ai_action_path(update["id"]), headers: @headers
    assert_response :conflict

    post undo_api_v1_ai_action_path(update["id"]), headers: @headers
    assert_equal "undone", json["status"]
    assert_equal "Write report", task.reload.title
    post undo_api_v1_ai_action_path(create["id"]), headers: @headers
    assert_not @account.tasks.exists?(title: "Book flights")
  end

  test "publishing a note is proposed, not run" do
    @user.ai_providers.create!(name: "Local", kind: "openai", base_url: "https://llm.example.com/v1", model: "llama3", selected: true)
    page = as_account(@account) { @account.pages.create!(title: "Private plans", body: "secret") }
    stub_request(:post, OPENAI).to_return(
      openai(tool_calls: [ call("c1", "notes_publish", { id: page.id, confirm: true }) ]),
      openai(content: "Done.")
    )

    post api_v1_ai_runs_path, headers: @headers, params: { prompt: "summarise my notes" }, as: :json
    perform_enqueued_jobs
    get api_v1_ai_run_path(json["id"]), headers: @headers
    assert_equal [ [ "proposed", "Publish “Private plans” on the web" ] ], json["actions"].map { [ _1["status"], _1["summary"] ] }
    assert_nil page.reload.publication
  end

  test "a user's web search API is offered as a tool that runs without asking" do
    @user.ai_providers.create!(name: "Local", kind: "openai", base_url: "https://llm.example.com/v1", model: "llama3", selected: true)
    @user.create_web_search_provider!(kind: "brave", api_key: "brave-key", base_url: "https://search.example.com/res/v1")
    search = stub_request(:get, "https://search.example.com/res/v1/web/search?q=rails%208%20release&count=5")
      .with(headers: { "X-Subscription-Token" => "brave-key" })
      .to_return(body: { web: { results: [ { title: "Rails 8", url: "https://rubyonrails.org/8", description: "Released" } ] } }.to_json)
    stub_request(:post, OPENAI).to_return(openai(tool_calls: [ call("c1", "web_search", { query: "rails 8 release" }) ]), openai(content: "Done."))

    post api_v1_ai_runs_path, headers: @headers, params: { prompt: "when was rails 8 released" }, as: :json
    perform_enqueued_jobs

    assert_requested search
    assert_requested(:post, OPENAI, times: 1) { |req| JSON.parse(req.body)["tools"].any? { _1.dig("function", "name") == "web_search" } && !JSON.parse(req.body)["messages"].any? { _1["role"] == "tool" } }
    assert_requested(:post, OPENAI, times: 1) { |req| JSON.parse(req.body)["messages"].any? { _1["role"] == "tool" && _1["content"].include?("https://rubyonrails.org/8") } }
    get api_v1_ai_run_path(json["id"]), headers: @headers
    assert_empty json["actions"]
  end

  test "an Anthropic run sends the selection, keeps assistant turns unchanged, and proposes the rewrite" do
    @user.ai_providers.create!(name: "Claude", kind: "anthropic", model: "claude-opus-5-5", api_key: "sk-ant-x", selected: true)
    page = as_account(@account) { @account.pages.create!(title: "Draft", body: "teh quick fox") }
    _, _, elsewhere = create_workspace("elsewhere@aquamarine.test")
    hidden = as_account(elsewhere) { elsewhere.tasks.create!(title: "Secret task") }
    hidden_page = as_account(elsewhere) { elsewhere.pages.create!(title: "Secret page") }
    picked = as_account(@account) { @account.pages.create!(title: "Launch plan") }
    thinking = { type: "thinking", thinking: "Fix the typo.", signature: "sig-abc" }
    replies = [
      anthropic([ thinking, { type: "tool_use", id: "tu_1", name: "notes_update", input: { id: page.id, body: "the quick fox" } } ], "tool_use"),
      anthropic([ { type: "text", text: "Fixed the typo." } ], "end_turn")
    ]
    sent = []
    stub_request(:post, ANTHROPIC).to_return { |request| sent << JSON.parse(request.body); replies.shift }

    start_run(prompt: "fix spelling", context: { selection: "teh quick fox", page_id: page.id, task_ids: [ hidden.id ], page_ids: [ picked.id, hidden_page.id ] })

    first, second = sent
    question = first["messages"][0]["content"]
    assert_includes question, "<selection>\nteh quick fox\n</selection>"
    assert_includes question, page.id
    assert_not_includes question, "Secret task"
    assert_includes question, "Launch plan"
    assert_not_includes question, "Secret page"
    assert_equal({ "type" => "thinking", "thinking" => "Fix the typo.", "signature" => "sig-abc" }, second["messages"][1]["content"][0])
    assert_equal "tool_result", second["messages"][2]["content"][0]["type"]

    action = json["actions"].sole
    assert_equal "Edit page “Draft”: body", action["summary"]
    assert_equal "teh quick fox", page.reload.body
    post apply_api_v1_ai_action_path(action["id"]), headers: @headers
    assert_equal "the quick fox", page.reload.body
  end

  test "on an extension's screen the model asks with options, the answer continues the conversation, and its extension write is proposed" do
    @user.ai_providers.create!(name: "Local", kind: "openai", base_url: "https://llm.example.com/v1", model: "llama3", selected: true)
    manifest = JSON.parse(Rails.root.join("community/people/manifest.json").read)
    @account.extension_installs.create!(extension_id: "people", name: "People", version: manifest["version"], declaration: manifest.slice("collections", "tools"))
    replies = [
      openai(tool_calls: [ call("a1", "ask_user", { question: "Where should Ben go?", options: [ "People", "Tasks" ] }) ]),
      openai(tool_calls: [ call("c1", "people_add", { name: "Ben Dixon", email: "malted@maltedd.dev" }) ]),
      openai(content: "Proposed adding Ben.")
    ]
    sent = []
    stub_request(:post, OPENAI).to_return { |request| sent << JSON.parse(request.body); replies.shift }

    asked = start_run(prompt: "add Ben Dixon", context: { screen: "ext", extension_id: "people" })
    assert_equal({ "text" => "Where should Ben go?", "options" => [ "People", "Tasks" ] }, asked["question"])
    assert_includes sent[0]["tools"].map { _1.dig("function", "name") }, "people_add"
    assert_includes sent[0]["messages"][1]["content"], "\"open_extension\""

    answered = start_run(prompt: "People", conversation_id: asked["id"])
    assert_equal asked["conversation_id"], answered["conversation_id"]
    assert_equal [ "user", "assistant", "tool" ], sent[1]["messages"].drop(1).map { _1["role"] }
    assert_equal [ "a1", "The user answered: People" ], sent[1]["messages"].last.values_at("tool_call_id", "content")

    action = answered["actions"].sole
    assert_equal "People: add “Ben Dixon”", action["summary"]
    post apply_api_v1_ai_action_path(action["id"]), headers: @headers
    assert_equal [ "Ben Dixon" ], @account.extension_records.map { _1.payload["name"] }
    post undo_api_v1_ai_action_path(action["id"]), headers: @headers
    assert_equal "undone", json["status"]
    assert_not @account.extension_records.exists?

    get api_v1_ai_runs_path, headers: @headers
    assert_equal [ [ asked["id"], 2 ] ], json.map { _1.values_at("id", "runs") }
  end

  test "another member of the workspace cannot see, accept or undo a user's AI changes" do
    run = @user.ai_runs.create!(account: @account, prompt: "x", status: "done")
    action = run.ai_actions.create!(user: @user, account: @account, tool: "tasks_create", arguments: { title: "Mine" }, summary: "Create task")
    other_identity, other_user, = create_workspace("member@aquamarine.test")
    @account.add_member(other_user)
    other_user.update!(ai_enabled: true)
    other = device_headers(other_identity, @account)

    get api_v1_ai_runs_path, headers: other
    assert_equal [], json
    %i[apply reject undo].each do |verb|
      post send("#{verb}_api_v1_ai_action_path", action), headers: other
      assert_response :not_found
    end
    assert_equal "proposed", action.reload.status
  end

  test "a user who has not turned AI on cannot start a run, and no request leaves the server" do
    @user.update!(ai_enabled: false)
    @user.ai_providers.create!(name: "Claude", kind: "anthropic", model: "claude-opus-5-5", api_key: "sk-ant-x")

    post api_v1_ai_runs_path, headers: @headers, params: { prompt: "hello" }, as: :json
    assert_response :forbidden
    assert_not_requested :any, /.*/
  end

  test "an endpoint that answers something other than a chat completion fails the run instead of leaving it running" do
    @user.ai_providers.create!(name: "Local", kind: "openai", base_url: "https://llm.example.com/v1", model: "llama3", selected: true)
    stub_request(:post, OPENAI).to_return(json_response([ "not", "a", "completion" ]))
    assert_equal "failed", start_run(prompt: "hello")["status"]
  end

  test "a reply whose transcript cannot be saved still fails the run" do
    @user.ai_providers.create!(name: "Local", kind: "openai", base_url: "https://llm.example.com/v1", model: "llama3", selected: true)
    stub_request(:post, OPENAI).to_return(openai(content: "bad \u0000 byte"))
    assert_equal "failed", start_run(prompt: "hello")["status"]
  end

  test "an Anthropic endpoint that redirects is not followed" do
    @user.ai_providers.create!(name: "Proxy", kind: "anthropic", base_url: "https://proxy.example.com", model: "claude-opus-5-5", api_key: "k", selected: true)
    stub_request(:post, "https://proxy.example.com/v1/messages").to_return(status: 307, headers: { "Location" => "https://inside.example.com/v1/messages" })
    stub_request(:post, "https://inside.example.com/v1/messages").to_return(anthropic([ { type: "text", text: "hi" } ], "end_turn"))

    run = start_run(prompt: "hello")
    assert_equal "failed", run["status"]
    assert_match(/redirect/, run["error"])
    assert_not_requested :post, "https://inside.example.com/v1/messages"
  end

  test "a run whose job never finished is failed once it is stale" do
    run = @user.ai_runs.create!(account: @account, prompt: "x", status: "running")
    travel AiRun::STALE_AFTER + 1.minute do
      get api_v1_ai_run_path(run), headers: @headers
    end
    assert_equal "failed", json["status"]
  end

  private

  # Starts a run, lets its job finish, and answers the run as the client
  # sees it when it polls.
  def start_run(params)
    post api_v1_ai_runs_path, headers: @headers, params: params, as: :json
    assert_response :accepted
    perform_enqueued_jobs
    get api_v1_ai_run_path(json["id"]), headers: @headers
    json
  end

  def call(id, name, args)
    { id: id, type: "function", function: { name: name, arguments: args.to_json } }
  end

  def openai(content: nil, tool_calls: nil)
    json_response({ choices: [ { message: { role: "assistant", content: content, tool_calls: tool_calls }.compact, finish_reason: tool_calls ? "tool_calls" : "stop" } ] })
  end

  def anthropic(content, stop_reason)
    json_response({ id: "msg_#{SecureRandom.hex(4)}", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: stop_reason,
      content: content, usage: { input_tokens: 1, output_tokens: 1 } })
  end
end
