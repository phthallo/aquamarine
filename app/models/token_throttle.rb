# Counts failed aqm_ token checks per IP address and refuses further checks
# from an address over the limit until the window passes.
module TokenThrottle
  LIMIT = 20
  WINDOW = 10.minutes

  module_function

  def blocked?(ip)
    store.read(key(ip)).to_i >= LIMIT
  end

  def failed!(ip)
    store.increment(key(ip), 1, expires_in: WINDOW)
  end

  def key(ip)
    "token_throttle:#{ip}"
  end

  # The test environment's cache stores nothing, so the throttle keeps its
  # own counts there.
  def store
    Rails.cache.is_a?(ActiveSupport::Cache::NullStore) ? (@memory ||= ActiveSupport::Cache::MemoryStore.new) : Rails.cache
  end

  def reset!
    @memory&.clear
  end
end
