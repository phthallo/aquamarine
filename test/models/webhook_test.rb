require "test_helper"

class WebhookTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("hook@aquamarine.test")
    Current.account = @account
    @webhook = @account.webhooks.create!(url: "https://hooks.example.test/aquamarine", events: %w[task.created task.completed])
  end

  test "only known events are accepted" do
    bad = @account.webhooks.new(url: "https://x.test", events: [ "task.exploded" ])
    assert_not bad.valid?
    assert_not @account.webhooks.new(url: "ftp://x", events: []).valid?
  end

  test "a webhook cannot point at a private or local address when the deployment refuses them" do
    ENV["AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS"] = "false"
    hook = @account.webhooks.new(url: "https://169.254.169.254/latest/meta-data", events: [])
    assert_not hook.valid?
    assert_match(/private or local/, hook.errors[:url].first)
  ensure
    ENV.delete("AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS")
  end

  test "task writes dispatch the matching events" do
    assert_enqueued_with job: DeliverWebhookJob, args: ->(args) { args[1] == "task.created" } do
      @task = Task.create!(title: "Hooked")
    end
    assert_enqueued_with job: DeliverWebhookJob, args: ->(args) { args[1] == "task.completed" } do
      @task.complete!
    end
    assert_no_enqueued_jobs only: DeliverWebhookJob do
      Page.create!(title: "Not subscribed")
    end
  end

  test "deliveries are signed with the webhook secret" do
    task = Task.create!(title: "Signed")
    sent = nil
    stub_request(:post, @webhook.url).with { |req| sent = req; true }.to_return(status: 204)
    DeliverWebhookJob.perform_now(@webhook, "task.created", "Task", task.id)
    assert_equal "task.created", sent.headers["X-Aquamarine-Event"]
    assert_equal "sha256=#{@webhook.signature_for(sent.body)}", sent.headers["X-Aquamarine-Signature"]
    assert_equal "Signed", JSON.parse(sent.body).dig("record", "title")
    assert_equal 204, @webhook.reload.last_status
  end
end
