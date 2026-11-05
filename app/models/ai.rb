module Ai
  class ProviderError < StandardError; end

  # One model reply: its text, the tools it asked to call, the message to
  # append to the transcript, and whether it was cut off at the token limit.
  Turn = Struct.new(:text, :tool_calls, :message, :truncated, keyword_init: true)
end
