# Thin wrapper over slack-ruby-client with the two tokens a Slack install has.
class Integrations::Slack::Client
  def initialize(connection)
    @connection = connection
  end

  def bot
    @bot ||= ::Slack::Web::Client.new(token: @connection.access_token)
  end

  def user
    @user ||= ::Slack::Web::Client.new(token: @connection.secondary_token.presence || @connection.access_token)
  end

  # Items the connected user reacted to, newest first.
  def reactions(limit: 100)
    items = []
    user.reactions_list(limit: [ limit, 100 ].min, full: true) do |page|
      items.concat(page["items"] || [])
      break if items.size >= limit
    end
    items.first(limit)
  end

  def message(channel, ts)
    bot.conversations_history(channel: channel, latest: ts, oldest: ts, inclusive: true, limit: 1)["messages"]&.first
  end

  def permalink(channel, ts)
    bot.chat_getPermalink(channel: channel, message_ts: ts)["permalink"]
  rescue ::Slack::Web::Api::Errors::SlackError
    nil
  end

  def post(channel, text, thread_ts: nil)
    bot.chat_postMessage({ channel: channel, text: text, thread_ts: thread_ts }.compact)
  end
end
