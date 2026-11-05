# The search API one user's AI calls through the web_search tool, for model
# providers that have no search of their own. One per user; the key never
# leaves the server. Each kind is a request style several services share:
# a Brave-compatible endpoint can point `brave` at another base URL.
class WebSearchProvider < ApplicationRecord
  class Error < StandardError; end

  Result = Struct.new(:title, :url, :snippet, keyword_init: true)

  KINDS = %w[brave tavily exa serper searxng].freeze
  DEFAULT_BASE_URLS = {
    "brave" => "https://api.search.brave.com/res/v1",
    "tavily" => "https://api.tavily.com",
    "exa" => "https://api.exa.ai",
    "serper" => "https://google.serper.dev"
  }.freeze
  # Pasted full request URLs are cut back to the base the request path is appended to.
  REQUEST_PATHS = { "brave" => "/web/search", "tavily" => "/search", "exa" => "/search", "serper" => "/search", "searxng" => "/search" }.freeze
  MAX_RESULTS = 10
  SNIPPET_LIMIT = 1_000

  belongs_to :user

  encrypts :api_key

  validates :kind, inclusion: { in: KINDS }
  validates :api_key, length: { maximum: 2_000 }
  validates :api_key, presence: true, unless: -> { kind == "searxng" }
  validates :base_url, presence: { message: "is required for SearXNG" }, if: -> { kind == "searxng" }
  validate :base_url_is_reachable_from_here

  before_validation do
    url = base_url.to_s.strip.chomp("/")
    url = url.delete_suffix(REQUEST_PATHS[kind]) if REQUEST_PATHS[kind]
    self.base_url = url.chomp("/").presence
  end

  def endpoint
    base_url || DEFAULT_BASE_URLS[kind]
  end

  def key_hint
    api_key.present? ? "…#{api_key.last(4)}" : nil
  end

  def search(query, count: 5)
    count = count.to_i.clamp(1, MAX_RESULTS)
    response = send_request(query.to_s, count)
    raise Error, failure(response.status) unless response.success?
    results(JSON.parse(response.body)).first(count)
  rescue Faraday::Error
    raise Error, "Could not reach the web search API."
  rescue JSON::ParserError, NoMethodError, TypeError
    raise Error, "The web search API sent an answer that could not be read."
  rescue OutboundUrl::Refused => e
    raise Error, e.message
  end

  def as_json(*)
    { kind: kind, base_url: base_url, endpoint: endpoint, key_set: api_key.present?, key_hint: key_hint }
  end

  private

  def send_request(query, count)
    case kind
    when "brave" then connection("X-Subscription-Token" => api_key).get("web/search", q: query, count: count)
    when "tavily" then connection("Authorization" => "Bearer #{api_key}").post("search", { query: query, max_results: count }.to_json)
    when "exa"
      connection("x-api-key" => api_key).post("search", { query: query, numResults: count, contents: { text: { maxCharacters: SNIPPET_LIMIT } } }.to_json)
    when "serper" then connection("X-API-KEY" => api_key).post("search", { q: query, num: count }.to_json)
    when "searxng"
      connection(api_key.present? ? { "Authorization" => "Bearer #{api_key}" } : {}).get("search", q: query, format: "json")
    end
  end

  def results(body)
    rows, title, url, snippet = case kind
    when "brave" then [ body.dig("web", "results"), "title", "url", "description" ]
    when "exa" then [ body["results"], "title", "url", "text" ]
    when "serper" then [ body["organic"], "title", "link", "snippet" ]
    else [ body["results"], "title", "url", "content" ]
    end
    Array(rows).filter_map do |row|
      next unless row.is_a?(Hash) && row[url].present?
      Result.new(title: clean(row[title]), url: row[url].to_s, snippet: clean(row[snippet]).first(SNIPPET_LIMIT))
    end
  end

  # Brave and SearXNG mark matched words with HTML.
  def clean(text)
    CGI.unescapeHTML(ActionController::Base.helpers.strip_tags(text.to_s)).squish
  end

  def failure(status)
    case status
    when 401, 403 then "The web search API rejected the key. Check it in Settings > AI."
    when 404 then "The web search API was not found at #{endpoint}. Check the base URL."
    when 429 then "The web search API is rate limiting requests. Try again in a minute."
    else "The web search API returned an error (#{status})."
    end
  end

  def connection(auth)
    headers = { "Accept" => "application/json", "Content-Type" => "application/json" }.merge(auth)
    Faraday.new(url: "#{endpoint}/", headers: headers) do |f|
      OutboundUrl.faraday(f)
      f.options.timeout = 30
      f.options.open_timeout = 10
    end
  end

  def base_url_is_reachable_from_here
    return if base_url.blank?
    problem = OutboundUrl.problem(base_url) and errors.add(:base_url, problem)
  end
end
