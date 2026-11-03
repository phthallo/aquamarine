# Registry for the provider integrations. Each provider has an OAuth class
# (connect, refresh, revoke) and a Sync class (pull, push, handle events).
module Integrations
  class Error < StandardError; end

  PROVIDERS = Connection::PROVIDERS

  DESCRIPTIONS = {
    "slack" => {
      name: "Slack",
      summary: "React to a message to send it to your inbox. Post today's plan to a channel.",
      settings: {
        "emoji" => { label: "Capture emoji", type: :text, default: "white_check_mark" },
        "plan_channel" => { label: "Channel for the daily plan", type: :text, default: "" },
        "reply_on_done" => { label: "Reply in the thread when a captured task is done", type: :boolean, default: true }
      }
    },
    "google_calendar" => {
      name: "Google Calendar",
      summary: "Events show in your calendar. Scheduled tasks become events.",
      settings: {
        "push_tasks" => { label: "Add scheduled tasks to the calendar", type: :boolean, default: true },
        "calendar_id" => { label: "Calendar", type: :text, default: "primary" }
      }
    },
    "todoist" => {
      name: "Todoist",
      summary: "Tasks and projects sync both ways.",
      settings: {
        "push_tasks" => { label: "Send new Aquamarine tasks to Todoist", type: :boolean, default: true }
      }
    }
  }.freeze

  def self.describe(provider)
    DESCRIPTIONS.fetch(provider.to_s)
  end

  def self.oauth_for(provider)
    "Integrations::#{provider.to_s.camelize}::OAuth".constantize.new
  end

  def self.sync_for(connection)
    "Integrations::#{connection.provider.camelize}::Sync".constantize.new(connection)
  end

  def self.client_for(connection)
    "Integrations::#{connection.provider.camelize}::Client".constantize.new(connection)
  end

  # Settings arrive from forms as strings; booleans are cast here so callers can test them directly.
  def self.setting(connection, key)
    description = describe(connection.provider)[:settings].fetch(key.to_s, {})
    value = connection.settings[key.to_s]
    return description[:default] if value.nil?
    description[:type] == :boolean ? ActiveModel::Type::Boolean.new.cast(value) : value
  end

  def self.http
    Faraday.new do |f|
      f.request :url_encoded
      f.response :json, content_type: /\bjson$/
      f.options.timeout = 15
      f.options.open_timeout = 5
    end
  end
end
