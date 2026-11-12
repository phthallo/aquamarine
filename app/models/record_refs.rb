# Links from a task or calendar event to extension records, each
# "<extension>/<record id>" as in a note's aquamarine: link.
module RecordRefs
  FORMAT = /\A[a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64}\z/
  LIMIT = 20

  module_function

  # The refs a request sent, as a list; nil when it sent none.
  def from_param(value)
    return nil if value.nil?
    Array(value).map(&:to_s).map(&:strip).reject(&:empty?).uniq
  end

  def valid?(refs)
    refs.size <= LIMIT && refs.all? { FORMAT.match?(_1) }
  end
end
