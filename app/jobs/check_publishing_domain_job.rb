# Looks for a domain's TXT record until it is verified or a week has passed.
class CheckPublishingDomainJob < ApplicationJob
  discard_on ActiveJob::DeserializationError

  def perform(domain)
    return unless domain.check!
    self.class.set(wait: domain.next_check_in).perform_later(domain)
  end
end
