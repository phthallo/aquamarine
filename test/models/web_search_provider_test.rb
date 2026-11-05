require "test_helper"

class WebSearchProviderTest < ActiveSupport::TestCase
  setup do
    _identity, @user, _account = create_workspace("search@aquamarine.test")
  end

  test "each kind sends its API's request and reads its API's response" do
    {
      "brave" => [ :get, "https://api.search.brave.com/res/v1/web/search?q=rails&count=2", { "X-Subscription-Token" => "k" },
        { web: { results: [ { title: "<strong>Rails</strong>", url: "https://rubyonrails.org", description: "A &amp; B" } ] } } ],
      "tavily" => [ :post, "https://api.tavily.com/search", { "Authorization" => "Bearer k" },
        { results: [ { title: "Rails", url: "https://rubyonrails.org", content: "A & B" } ] } ],
      "exa" => [ :post, "https://api.exa.ai/search", { "x-api-key" => "k" },
        { results: [ { title: "Rails", url: "https://rubyonrails.org", text: "A & B" } ] } ],
      "serper" => [ :post, "https://google.serper.dev/search", { "X-API-KEY" => "k" },
        { organic: [ { title: "Rails", link: "https://rubyonrails.org", snippet: "A & B" } ] } ],
      "searxng" => [ :get, "https://searx.example.com/search?q=rails&format=json", {},
        { results: [ { title: "Rails", url: "https://rubyonrails.org", content: "A & B" }, { title: "no url" } ] } ]
    }.each do |kind, (verb, url, headers, body)|
      provider = WebSearchProvider.new(user: @user, kind: kind, api_key: kind == "searxng" ? nil : "k",
        base_url: kind == "searxng" ? "https://searx.example.com" : nil)
      assert provider.valid?, "#{kind}: #{provider.errors.full_messages}"
      stub = stub_request(verb, url)
      stub = stub.with(headers: headers) if headers.any?
      stub = stub.to_return(body: body.to_json, headers: { "Content-Type" => "application/json" })

      results = provider.search("rails", count: 2)

      assert_requested stub
      assert_equal [ [ "Rails", "https://rubyonrails.org", "A & B" ] ], results.map { [ _1.title, _1.url, _1.snippet ] }, kind
    end
  end

  test "a pasted Brave-compatible request URL is saved as its base URL" do
    provider = WebSearchProvider.create!(user: @user, kind: "brave", api_key: "k", base_url: "https://search.example.com/res/v1/web/search/")
    assert_equal "https://search.example.com/res/v1", provider.endpoint
  end

  test "a rejected key becomes an error the user can act on" do
    stub_request(:get, /api.search.brave.com/).to_return(status: 401)
    provider = WebSearchProvider.new(user: @user, kind: "brave", api_key: "bad")
    error = assert_raises(WebSearchProvider::Error) { provider.search("x") }
    assert_match "rejected the key", error.message
  end
end
