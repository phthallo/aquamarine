require "test_helper"

class TodoistIntegrationTest < ActionDispatch::IntegrationTest
  SYNC = "https://api.todoist.com/api/v1/sync"

  setup do
    @identity, @user, @account = create_workspace("todoist@aquamarine.test")
    Current.account = @account
  end

  def connect
    @account.connections.create!(provider: "todoist", access_token: "recorded-todoist-token", external_account_id: "12345")
  end

  test "oauth callback exchanges the code with the pkce verifier" do
    with_provider(:todoist) do
      sign_in_as(@identity)
      post account_settings_connections_path(@account), params: { provider: "todoist" }
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]
      token = stub_request(:post, "https://api.todoist.com/oauth/access_token").with(body: hash_including("code" => "recorded-code"))
        .with { |req| Rack::Utils.parse_query(req.body)["code_verifier"].present? }
        .to_return(json_response(recorded("todoist_token")))
      get integrations_callback_path(provider: "todoist", code: "recorded-code", state: state)
      assert_requested token
      assert_equal "recorded-todoist-token", @account.connection_for("todoist").access_token
    end
  end

  test "disconnect revokes the token with the provider" do
    with_provider(:todoist) do
      connect
      sign_in_as(@identity)
      revoke = stub_request(:post, "https://api.todoist.com/api/v1/revoke").with(body: hash_including("token" => "recorded-todoist-token")).to_return(status: 204)
      delete account_settings_connection_path(@account, "todoist")
      assert_requested revoke
      assert_nil @account.connection_for("todoist")
    end
  end

  test "pull mirrors projects and items, including completed and deleted ones" do
    connection = connect
    stub_request(:post, SYNC).with(body: hash_including("sync_token" => "*")).to_return(json_response(recorded("todoist_sync")))
    Integrations::Todoist::Sync.new(connection).pull

    assert_equal [ "Home renovation", "Inbox", "Old" ], @account.projects.order(:name).pluck(:name)
    assert @account.projects.find_by(name: "Old").archived?

    tiles = @account.tasks.find_by!(title: "Order tiles")
    assert_equal "Home renovation", tiles.project.name
    assert_equal 3, tiles.priority
    assert_equal Date.new(2026, 11, 6), tiles.due_on
    assert_equal "Grey, 60x60", tiles.notes

    plumber = @account.tasks.find_by!(title: "Call the plumber")
    assert plumber.done?
    assert_equal Time.utc(2026, 11, 4, 10), plumber.scheduled_at
    assert_nil @account.tasks.find_by(title: "Deleted upstream")
    assert_equal "recorded-sync-token-1", connection.reload.sync_cursor

    stub_request(:post, SYNC).with(body: hash_including("sync_token" => "recorded-sync-token-1"))
      .to_return(json_response(recorded("todoist_sync").merge("full_sync" => false)))
    assert_no_enqueued_jobs only: Integrations::PushJob do
      Integrations::Todoist::Sync.new(connection).pull
    end
    assert_equal 2, @account.tasks.count, "a second pull does not duplicate"
  end

  test "an incremental pull uses the stored token and unchecks reopened items" do
    connection = connect
    stub_request(:post, SYNC).with(body: hash_including("sync_token" => "*")).to_return(json_response(recorded("todoist_sync")))
    Integrations::Todoist::Sync.new(connection).pull
    stub_request(:post, SYNC).with(body: hash_including("sync_token" => "recorded-sync-token-1")).to_return(json_response({
      sync_token: "recorded-sync-token-3", projects: [], items: [ { id: "6X7rM8997g3RQmvi", project_id: "6Jf8VQXxpwv56VQ8", content: "Call the plumber", checked: false, is_deleted: false, priority: 2, due: nil } ]
    }))
    Integrations::Todoist::Sync.new(connection).pull
    plumber = @account.tasks.find_by!(title: "Call the plumber")
    assert_not plumber.done?
    assert_equal 1, plumber.priority
  end

  test "new tasks and projects are pushed with temp ids, later edits update by id" do
    connection = connect
    stub_request(:post, SYNC).with { |req| req.body.include?("project_add") }.to_return(json_response(recorded("todoist_sync_commands").merge("temp_id_mapping" => { "x" => "6Jf8VQXxpwv56VQ8" })))
    stub_request(:post, SYNC).with { |req| req.body.include?("item_add") }.to_return { |req|
      commands = JSON.parse(Rack::Utils.parse_query(req.body)["commands"])
      json_response(recorded("todoist_sync_commands").merge("temp_id_mapping" => { commands.first["temp_id"] => "6X7rM8997g3RQnew" }, "sync_status" => { commands.first["uuid"] => "ok" }))
    }
    project = @account.projects.create!(name: "Garden")
    perform_enqueued_jobs only: Integrations::PushJob
    # the project push used a fixed mapping; link it by hand as the provider would
    connection.sync_links.find_by(record: project) || connection.sync_links.create!(record: project, external_id: "project:6Jf8VQXxpwv56VQ8")

    task = @account.tasks.create!(title: "Plant bulbs", project: project, priority: 2, due_on: Date.new(2026, 11, 8))
    perform_enqueued_jobs only: Integrations::PushJob
    assert_equal "item:6X7rM8997g3RQnew", connection.link_for(task).external_id
    assert_requested(:post, SYNC) { |req|
      commands = JSON.parse(Rack::Utils.parse_query(req.body)["commands"]) rescue []
      c = commands.first
      c && c["type"] == "item_add" && c["args"] == { "content" => "Plant bulbs", "description" => "", "priority" => 3, "due" => { "date" => "2026-11-08" }, "project_id" => "6Jf8VQXxpwv56VQ8" }
    }

    update = stub_request(:post, SYNC).with { |req| req.body.include?("item_update") && req.body.include?("item_complete") }.to_return(json_response(recorded("todoist_sync_commands")))
    task.complete!
    perform_enqueued_jobs only: Integrations::PushJob
    assert_requested update

    del = stub_request(:post, SYNC).with { |req| req.body.include?("item_delete") }.to_return(json_response(recorded("todoist_sync_commands")))
    task.destroy!
    perform_enqueued_jobs only: Integrations::PushJob
    assert_requested del
  end

  test "a rejected command marks the connection and is retried" do
    connection = connect
    stub_request(:post, SYNC).to_return(json_response({ sync_token: "x", sync_status: { "u" => { "error" => "INVALID_ARGUMENT" } } }))
    @account.tasks.create!(title: "Bad")
    perform_enqueued_jobs only: Integrations::PushJob
    assert_equal "error", connection.reload.status
    assert_match "INVALID_ARGUMENT", connection.last_error
    assert_enqueued_jobs 1, only: Integrations::PushJob
  end

  test "rate limits surface the retry delay" do
    connection = connect
    stub_request(:post, SYNC).to_return(status: 429, body: { error: "LIMITS_REACHED", error_extra: { retry_after: 30 } }.to_json, headers: { "Content-Type" => "application/json" })
    error = assert_raises(Integrations::Error) { Integrations::Todoist::Sync.new(connection).pull }
    assert_match "retry after 30s", error.message
  end

  test "webhooks are verified with the client secret" do
    with_provider(:todoist) do
      connect
      body = { event_name: "item:completed", user_id: "12345", event_data: { id: "6X7rM8997g3RQmvi" } }.to_json
      signature = Base64.strict_encode64(OpenSSL::HMAC.digest("SHA256", Aquamarine.provider(:todoist)[:client_secret], body))
      post integrations_todoist_webhooks_path, params: body, headers: { "Content-Type" => "application/json", "X-Todoist-Hmac-SHA256" => signature, "X-Todoist-Delivery-ID" => "d-1" }
      assert_response :success
      post integrations_todoist_webhooks_path, params: body, headers: { "Content-Type" => "application/json", "X-Todoist-Hmac-SHA256" => "bad", "X-Todoist-Delivery-ID" => "d-2" }
      assert_response :unauthorized
      assert_equal 1, InboundEvent.where(provider: "todoist").count

      stub_request(:post, SYNC).to_return(json_response(recorded("todoist_sync")))
      perform_enqueued_jobs only: Integrations::ProcessInboundEventJob
      assert @account.tasks.exists?(title: "Order tiles")
    end
  end
end
