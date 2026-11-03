require "test_helper"

class NoteQueryTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("ask@aquamarine.test")
    Current.account = @account
    @account.update!(ai_enabled: true, ai_api_key: "sk-ant-test")
    @account.pages.create!(title: "Reading list", body: "Read Dune in spring")
    @account.pages.create!(title: "Groceries", body: "milk eggs")
  end

  test "sends the matching pages to the model and returns its answer" do
    stub = stub_request(:post, "https://api.anthropic.com/v1/messages")
      .with(headers: { "Authorization" => "Bearer sk-ant-test" }) { |req|
        body = JSON.parse(req.body)
        body["model"] == "claude-opus-5-5" && body["messages"][0]["content"].include?("Dune") && !body["messages"][0]["content"].include?("milk")
      }
      .to_return(json_response({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn",
        content: [ { type: "text", text: "Dune, in spring. [Reading list]" } ], usage: { input_tokens: 1, output_tokens: 1 } }))
    answer = NoteQuery.new(@account).ask("what should I read")
    assert_requested stub
    assert_equal "Dune, in spring. [Reading list]", answer.text
    assert_equal [ "Reading list" ], answer.pages.map(&:title)
    assert_nil answer.error
  end

  test "a rejected key becomes a plain message" do
    stub_request(:post, "https://api.anthropic.com/v1/messages").to_return(status: 401, body: { error: { message: "bad" } }.to_json, headers: { "Content-Type" => "application/json" })
    answer = NoteQuery.new(@account).ask("read")
    assert_match(/key was rejected/, answer.error)
  end

  test "does nothing without a key" do
    @account.update!(ai_api_key: nil)
    answer = NoteQuery.new(@account).ask("read")
    assert_match(/Settings > Ask/, answer.error)
    assert_not_requested :post, "https://api.anthropic.com/v1/messages"
  end

  test "only the account's own pages are considered" do
    _, _, other = create_workspace("other@aquamarine.test")
    other.pages.create!(title: "Secret", body: "Read Dune")
    assert_equal [ "Reading list" ], NoteQuery.new(@account).pick("Dune").map(&:title)
  end
end
