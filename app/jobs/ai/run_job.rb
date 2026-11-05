class Ai::RunJob < ApplicationJob
  queue_as :ai
  discard_on ActiveJob::DeserializationError

  def perform(run)
    Ai::Agent.new(run).run!
  end
end
