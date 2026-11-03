class Week
  attr_reader :account, :start

  def initialize(account, anchor)
    @account = account
    @start = account.week_start == "sunday" ? anchor.beginning_of_week(:sunday) : anchor.beginning_of_week(:monday)
  end

  def dates
    (start..(start + 6)).to_a
  end

  def days
    @days ||= dates.map { |d| Day.new(account, d) }
  end

  def previous
    start - 7
  end

  def next
    start + 7
  end

  def hours
    from = account.work_start.to_i - 1
    to = account.work_end.to_i + 1
    ([ from, 0 ].max..[ to, 23 ].min).to_a
  end

  def to_s
    "#{start.strftime('%-d %b')} to #{(start + 6).strftime('%-d %b %Y')}"
  end
end
