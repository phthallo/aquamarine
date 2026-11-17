ENV["RAILS_ENV"] ||= "test"
require_relative "../config/environment"
require "rails/test_help"
require "webmock/minitest"
require "webauthn/fake_client"

WebMock.disable_net_connect!(allow_localhost: false)

module ActiveSupport
  class TestCase
    parallelize(workers: 2)
    include ActiveJob::TestHelper
    include ActionMailer::TestHelper

    PROVIDER_ENV = {
      "slack" => %w[AQUAMARINE_SLACK_CLIENT_ID AQUAMARINE_SLACK_CLIENT_SECRET AQUAMARINE_SLACK_SIGNING_SECRET],
      "google_calendar" => %w[AQUAMARINE_GOOGLE_CALENDAR_CLIENT_ID AQUAMARINE_GOOGLE_CALENDAR_CLIENT_SECRET],
      "todoist" => %w[AQUAMARINE_TODOIST_CLIENT_ID AQUAMARINE_TODOIST_CLIENT_SECRET],
      "github" => %w[AQUAMARINE_GITHUB_CLIENT_ID AQUAMARINE_GITHUB_CLIENT_SECRET]
    }.freeze

    # Identity + user + owned workspace, onboarded, ready for scoped records.
    def create_workspace(email, name: email.split("@").first.capitalize, account_name: "#{name}'s workspace", timezone: "UTC")
      identity = Identity.create!(email_address: email)
      user = User.create!(identity: identity, name: name, timezone: timezone)
      account = Account.create!(name: account_name, timezone: timezone, onboarded_at: Time.current)
      account.add_member(user, role: :owner)
      [ identity, user, account ]
    end

    def as_account(account)
      previous = Current.account
      Current.account = account
      yield
    ensure
      Current.account = previous
    end

    # Deploy-time provider credentials, present only inside the block.
    def with_provider(provider)
      keys = PROVIDER_ENV.fetch(provider.to_s)
      saved = keys.index_with { |k| ENV[k] }
      keys.each { |k| ENV[k] = "test-#{k.downcase}" }
      yield
    ensure
      saved.each { |k, v| v.nil? ? ENV.delete(k) : ENV[k] = v }
    end

    def recorded(name)
      ::JSON.parse(file_fixture("providers/#{name}.json").read)
    end

    def json_response(body, status: 200)
      { status: status, body: body.to_json, headers: { "Content-Type" => "application/json" } }
    end
  end
end

class ActionDispatch::IntegrationTest
  # Signs in through the real magic link flow so the signed cookie is set the
  # way the app sets it.
  def sign_in_as(identity)
    link = identity.magic_links.create!
    post session_magic_link_path, params: { code: link.code, email: identity.email_address }
    identity.sessions.where(kind: "browser").order(:created_at).last
  end

  def sign_out
    delete session_path
  end

  # Begins a provider's OAuth round trip the way the client does: it asks the
  # API for a start URL and opens it in the signed-in browser.
  def start_oauth(provider, account, user)
    get integrations_start_path(provider: provider, token: OauthStart.token_for(provider, account, user))
  end

  def device_headers(identity, account = nil)
    token = identity.sessions.create!(kind: "device", name: "Test device").token
    { "Authorization" => "Bearer #{token}", "X-Aquamarine-Account" => account&.id, "Accept" => "application/json" }.compact
  end

  def json
    ::JSON.parse(response.body)
  end
end
